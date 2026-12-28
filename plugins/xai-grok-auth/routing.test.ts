import { expect, test } from 'bun:test';
import { TokenStore } from './lib/token-store';

function fixture(sub: string) {
    return { access_token: sub, refresh_token: sub, expires_at: Date.now() + 86400000 };
}

async function setup() {
    const data = new Map([['xai_account', JSON.stringify({ tokens: fixture('a'), profile: { sub: 'a' } })]]);
    const open = () => new TokenStore({
        async get(key) { return data.get(key); },
        async set(key, value) { data.set(key, value); },
        async delete(key) { data.delete(key); },
    }, () => {});
    const store = open();
    await store.connect(fixture('b'), { sub: 'b' });
    return { store, open };
}

test('preserves the original login, deduplicates and removes only the selected account', async () => {
    const { store, open } = await setup();
    await store.connect(fixture('b'), { sub: 'b' });
    const { accounts, active } = await store.snapshot();
    expect(accounts.map(a => a.sub)).toEqual(['a', 'b']);
    expect(active).toBe(accounts[0]);
    await store.remove(accounts[1]);
    await store.close();
    expect((await open().snapshot()).accounts.map(a => a.sub)).toEqual(['a']);
});

test('reserves concurrent slots, prefers idle accounts and remembers assignments', async () => {
    const { store, open } = await setup();
    await store.select();
    const [a, b] = await Promise.all([store.acquire('one'), store.acquire('two')]);
    expect(a.account).not.toBe(b.account);
    b.release();
    const c = await store.acquire('three');
    expect(c.account).toBe(b.account);
    c.release();
    a.release();
    await store.close();
    const restored = open();
    const next = await restored.acquire('two');
    expect(next.account.id).toBe(b.account.id);
    next.release();
});

test('thread pins override manual mode without affecting unscoped requests', async () => {
    const { store, open } = await setup();
    const { accounts: [a, b] } = await store.snapshot();
    await store.pin('one', b);
    await store.select(a);
    await store.close();
    const restored = open();
    const pinned = await restored.acquire('one');
    const global = await restored.acquire();
    expect(pinned.account.id).toBe(b.id);
    expect(global.account.id).toBe(a.id);
    await restored.pin('one');
    const unpinned = await restored.acquire('one');
    expect(unpinned.account.id).toBe(a.id);
    expect(pinned.account.id).toBe(b.id);
    for (const lease of [pinned, global, unpinned]) lease.release();
});
