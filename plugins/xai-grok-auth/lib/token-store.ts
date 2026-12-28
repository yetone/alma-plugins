/** Account directory and independently encrypted SuperGrok sessions. */
import type { XaiTokens, XaiStoredRecord, XaiAccountProfile, XaiQuota, SecretStorage } from './types';
import { refreshTokens, isTokenExpiring, decodeAccessTokenSub, extractAccountClaims } from './auth';

const INDEX = 'xai_accounts_v2';
const ORIGINAL = 'xai_account';
const LEGACY = 'xai_tokens';

// Keep the original slot in place. Once a directory exists it is authoritative,
// even when empty: an older, superseded login must never reappear on restart.
function key(id: string): string {
    if (id === ORIGINAL || id === LEGACY) return id;
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid xAI account index');
    return `xai_account_${id}`;
}

function subject(tokens: XaiTokens): string | undefined {
    return decodeAccessTokenSub(tokens.access_token) ?? (tokens.id_token && decodeAccessTokenSub(tokens.id_token));
}

export class Account {
    refreshing?: Promise<void>;

    constructor(readonly id: string, public record: XaiStoredRecord) {}

    get profile(): XaiAccountProfile {
        return this.record.profile ?? extractAccountClaims(this.record.tokens);
    }

    get sub(): string | undefined {
        return subject(this.record.tokens) ?? this.record.profile?.sub;
    }

    get catalogKey(): string {
        return this.id === ORIGINAL || this.id === LEGACY ? 'xai-models-cache-v1' : `xai-models-${this.id}`;
    }
}

type Routing = {
    auto: boolean;
    pins: Map<string, string>;
    assignments: Map<string, string>;
};

function routingFromIndex(raw: any, ids: string[]): Routing {
    const restore = (pairs: unknown): Map<string, string> => {
        if (!Array.isArray(pairs) || pairs.some(p => !Array.isArray(p) || p.length !== 2 ||
            typeof p[0] !== 'string' || !p[0] || !ids.includes(p[1]))) {
            throw new Error('Invalid xAI conversation routing');
        }
        return new Map(pairs);
    };
    if (raw === undefined) return { auto: false, pins: new Map(), assignments: new Map() };
    if (typeof raw?.auto !== 'boolean') throw new Error('Invalid xAI routing mode');
    return { auto: raw.auto, pins: restore(raw.pins), assignments: restore(raw.assignments) };
}

export class TokenStore {
    private accounts = new Map<string, Account>();
    private routing = routingFromIndex(undefined, []);
    private busy = new Map<string, number>();
    private active?: string;
    private loaded = false;
    private closed = false;
    private tail = Promise.resolve();

    constructor(private secrets: SecretStorage, private changed: (position: number, auto: boolean) => void) {}

    // Serialize directory edits and read-modify-write operations, not network
    // requests. Publish a change in memory only after storage acknowledges it.
    private run<T>(operation: () => T | Promise<T>): Promise<T> {
        const result = this.tail.then(async () => {
            if (this.closed) throw new Error('xAI plugin unloaded');
            if (!this.loaded) await this.load();
            return operation();
        });
        this.tail = result.then(() => {}, () => {});
        return result;
    }

    close(): Promise<void> {
        this.closed = true;
        return this.tail;
    }

    private notify(): void {
        if (!this.closed) this.changed(this.active ? [...this.accounts.keys()].indexOf(this.active) + 1 : 0, this.routing.auto);
    }

    private async load(): Promise<void> {
        const index = await this.secrets.get(INDEX);
        const accounts = new Map<string, Account>();
        const restore = (id: string, raw: string) => {
            const stored = JSON.parse(raw);
            const record: XaiStoredRecord = id === LEGACY && !stored.tokens ? { tokens: stored } : stored;
            if (!record?.tokens?.access_token || !record.tokens.refresh_token) throw new Error('Invalid xAI account');
            accounts.set(id, new Account(id, record));
        };
        if (index !== undefined && index !== null) {
            const { ids, active, routing } = JSON.parse(index);
            if (!Array.isArray(ids) || new Set(ids).size !== ids.length || (ids.length ? !ids.includes(active) : active !== null)) {
                throw new Error('Invalid xAI account index');
            }
            for (const id of ids) {
                const raw = await this.secrets.get(key(id));
                if (!raw) throw new Error('Missing xAI account data');
                restore(id, raw);
            }
            this.routing = routingFromIndex(routing, ids);
            this.active = active ?? undefined;
        } else {
            for (const id of [ORIGINAL, LEGACY]) {
                const raw = await this.secrets.get(id);
                if (!raw) continue;
                restore(id, raw);
                this.active = id;
                break;
            }
        }
        this.accounts = accounts;
        this.loaded = true;
        this.notify();
    }

    private saveIndex(ids: string[], active?: string, route = this.routing): Promise<void> {
        const routing = { auto: route.auto, pins: [...route.pins], assignments: [...route.assignments] };
        return this.secrets.set(INDEX, JSON.stringify({ ids, active: active ?? null, routing }));
    }

    private async commitRouting(route: Routing, active = this.active): Promise<void> {
        await this.saveIndex([...this.accounts.keys()], active, route);
        this.routing = route;
        this.active = active;
    }

    snapshot(threadId?: string) {
        return this.run(() => ({
            accounts: [...this.accounts.values()],
            active: this.active ? this.accounts.get(this.active) : undefined,
            auto: this.routing.auto,
            pin: threadId ? this.routing.pins.get(threadId) : undefined,
            assigned: threadId ? this.routing.assignments.get(threadId) : undefined,
        }));
    }

    // Selecting a global account switches back to manual. Explicit pins take
    // precedence in both modes; automatic assignments survive a mode change.
    select(account?: Account): Promise<void> {
        return this.run(async () => {
            if (account) this.check(account);
            await this.commitRouting({ ...this.routing, auto: !account }, account?.id);
            this.notify();
        });
    }

    pin(threadId: string, account?: Account): Promise<void> {
        return this.run(async () => {
            if (!threadId) throw new Error('Missing conversation ID');
            if (account) this.check(account);
            const pins = new Map(this.routing.pins);
            if (account) pins.set(threadId, account.id);
            else pins.delete(threadId);
            await this.commitRouting({ ...this.routing, pins });
        });
    }

    forget(threadId: string): Promise<void> {
        // Do not open the credential store for unrelated thread events.
        if (!this.loaded) return Promise.resolve();
        return this.run(async () => {
            const { pins, assignments } = this.routing;
            if (!pins.has(threadId) && !assignments.has(threadId)) return;
            const next = { ...this.routing, pins: new Map(pins), assignments: new Map(assignments) };
            next.pins.delete(threadId);
            next.assignments.delete(threadId);
            await this.commitRouting(next);
        });
    }

    // Pick and reserve inside the same serialized operation. Only the counter
    // lives in memory; it covers token refresh, retries and response streaming.
    acquire(threadId?: string) {
        return this.run(async () => {
            const { pins, assignments, auto } = this.routing;
            let id = threadId && pins.get(threadId);
            if (!id && threadId && auto && this.accounts.size) {
                id = assignments.get(threadId);
                if (!id) {
                    const load = (key: string) => this.busy.get(key) ?? 0;
                    const usage = new Map<string, number>();
                    for (const key of assignments.values()) usage.set(key, (usage.get(key) ?? 0) + 1);
                    id = [...this.accounts.keys()].sort((a, b) => load(a) - load(b) ||
                        (usage.get(a) ?? 0) - (usage.get(b) ?? 0))[0];
                    await this.commitRouting({ ...this.routing, assignments: new Map(assignments).set(threadId, id) });
                }
            }
            const account = this.accounts.get(id || this.active || '');
            if (!account) throw new Error('Connect a SuperGrok account in provider settings.');
            this.busy.set(account.id, (this.busy.get(account.id) ?? 0) + 1);
            let released = false;
            const release = () => {
                if (released) return;
                released = true;
                const count = (this.busy.get(account.id) ?? 1) - 1;
                if (count) this.busy.set(account.id, count);
                else this.busy.delete(account.id);
            };
            return { account, release };
        });
    }

    // Object identity is a session generation: removing or reauthorizing an
    // account invalidates all older refreshes, retries and profile/quota writes.
    check(account: Account): void {
        if (this.closed || this.accounts.get(account.id) !== account) throw new Error('xAI session changed');
    }

    connect(tokens: XaiTokens, profile: XaiAccountProfile): Promise<void> {
        return this.run(async () => {
            const sub = subject(tokens) ?? profile.sub;
            if (profile.sub && profile.sub !== sub) throw new Error('xAI identity mismatch');
            // Never merge on names, email addresses or a shared fallback ID.
            const previous = sub ? [...this.accounts.values()].find(a => a.sub === sub) : undefined;
            const id = previous?.id ?? crypto.randomUUID();
            const record = { tokens, profile: { ...profile, sub }, quota: previous?.record.quota };
            await this.secrets.set(key(id), JSON.stringify(record));
            if (!previous) {
                try {
                    await this.saveIndex([...this.accounts.keys(), id], this.active ?? id);
                } catch (error) {
                    await this.secrets.delete(key(id));
                    throw error;
                }
            }
            this.accounts.set(id, new Account(id, record));
            this.active ??= id;
            this.notify();
        });
    }

    remove(account: Account): Promise<void> {
        return this.run(async () => {
            this.check(account);
            const ids = [...this.accounts.keys()].filter(id => id !== account.id);
            const next = this.active === account.id ? ids[0] : this.active;
            const keep = ([, id]: [string, string]) => id !== account.id;
            const route = {
                auto: this.routing.auto,
                pins: new Map([...this.routing.pins].filter(keep)),
                assignments: new Map([...this.routing.assignments].filter(keep)),
            };
            await this.saveIndex(ids, next, route);
            try {
                await this.secrets.delete(key(account.id));
            } catch (error) {
                await this.saveIndex([...this.accounts.keys()], this.active);
                throw error;
            }
            this.accounts.delete(account.id);
            this.routing = route;
            this.active = next;
            this.notify();
        });
    }

    private update(account: Account, patch: Partial<XaiStoredRecord>): Promise<void> {
        return this.run(async () => {
            this.check(account);
            const record = { ...account.record, ...patch };
            await this.secrets.set(key(account.id), JSON.stringify(record));
            account.record = record;
        });
    }

    setProfile(account: Account, profile: XaiAccountProfile): Promise<void> {
        if (profile.sub && account.sub && profile.sub !== account.sub) throw new Error('xAI identity mismatch');
        return this.update(account, { profile: { ...account.profile, ...profile, sub: account.sub ?? profile.sub } });
    }

    setQuota(account: Account, quota: XaiQuota): Promise<void> {
        const old = account.record.quota;
        if (old && old.rateLimitReached === quota.rateLimitReached && JSON.stringify(old.models) === JSON.stringify(quota.models)) {
            return Promise.resolve();
        }
        return this.update(account, { quota });
    }

    async access(account: Account, rejected?: string): Promise<string> {
        this.check(account);
        const current = account.record.tokens;
        // A late 401 for an already rotated token does not need another refresh.
        if (rejected ? rejected === current.access_token : isTokenExpiring(current)) {
            account.refreshing ??= this.refresh(account).finally(() => { account.refreshing = undefined; });
            await account.refreshing;
        }
        this.check(account);
        return account.record.tokens.access_token;
    }

    private async refresh(account: Account): Promise<void> {
        const current = account.record.tokens;
        let refreshed: XaiTokens;
        try {
            refreshed = await refreshTokens(current.refresh_token);
        } catch (error) {
            // Do not erase accounts or expose endpoint response bodies on failure.
            if (error instanceof Error && error.message.startsWith('xAI token refresh failed (403)')) {
                throw new Error('xAI API access denied for this subscription tier.');
            }
            throw new Error('xAI refresh failed. Retry or reconnect this account.');
        }
        const sub = subject(refreshed);
        if (sub && account.sub && sub !== account.sub) throw new Error('xAI identity mismatch');
        await this.update(account, { tokens: { ...refreshed, id_token: refreshed.id_token ?? current.id_token } });
    }
}
