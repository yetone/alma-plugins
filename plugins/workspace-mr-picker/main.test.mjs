// Run with Node 24+: node --test main.test.mjs (no network or real subprocesses).
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';

let exec;
childProcess.execFile = Object.assign(() => assert.fail('unexpected subprocess'), {
    [promisify.custom]: async (...args) => ({ stdout: await exec(...args) }),
});
childProcess.spawn = () => assert.fail('unexpected spawn');
syncBuiltinESMExports();
globalThis.fetch = () => assert.fail('unexpected network request');
process.env.PATH = '/usr/bin:/bin';
process.env.ALMA_WORKSPACE = process.env.ALMA_PROJECT_PATH = '/wrong';
process.env.ALMA_THREAD_ID = 'wrong-thread';
process.env.ALMA_TURN_FILE = '/wrong/turn';
const { activate } = await import('./main.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));
const disposable = { dispose() {} };
const repo = 'https://gitlab.example.org/group/sub/A';

async function fixture() {
    const calls = [], messages = [], notices = [], commands = {}, tools = {}, events = {};
    const store = new Map([['selected-items', [{ title: 'legacy' }]]]);
    const f = {
        hosts: 'gitlab=gitlab.example.org,gitlab=other.example.org,github=github.example.org,gitea=gitea.example.org',
        calls, messages, notices, commands, tools, events, store, active: 'B',
        info: id => ({ id, workspaceId: id === 'C' ? 'wa' : `w${id.toLowerCase()}` }),
        workspaces: 'wa2  /wrong\nwb  /B\nwa  /project A\n',
        origin: dir => dir === '/project A' ? 'https://user:secret@gitlab.example.org/group/sub/A.git?token=secret' : `git@gitlab.example.org:group${dir}.git`,
        list: url => JSON.stringify([{ iid: 1, title: url, state: 'opened' }]),
        last: () => messages.at(-1),
        async open(threadId) { f.button.onClick({ threadId }); await tick(); },
        async send(type, data = {}) { await f.receive({ type, requestId: f.last()?.requestId, ...data }); await tick(); },
        review: (requestId = f.last().requestId, ids = ['gitlab:1']) => f.send('review', { requestId, ids }),
        sends: () => calls.filter(({ cmd, args }) => cmd === 'alma' && args[0] === 'thread' && args[1] === 'send'),
        dispatch: id => `✅ Started a turn in ${id} with test-model. Join it with: alma thread wait ${id}`,
        save: (key, value) => store.set(key, value),
    };
    exec = (cmd, args, options) => {
        calls.push({ cmd, args, options });
        if (cmd === 'alma' && args.join(' ') === 'models') return f.models?.() ?? '{"data":[]}';
        if (cmd === 'alma' && args[0] === 'thread' && args[1] === 'info') return JSON.stringify(f.info(args[2]));
        if (cmd === 'alma' && args[0] === 'thread' && args[1] === 'send') return f.dispatch(args[2]);
        if (cmd === 'alma' && args.join(' ') === 'workspace list') return f.workspaces;
        if (cmd === 'git') {
            const dir = options.cwd || args[1];
            if (args.includes('rev-parse')) return dir;
            if (args.includes('origin')) return f.origin(dir);
        }
        if (cmd === 'gh' && args[0] === 'api') return f.viewer?.() ?? '';
        if (['glab', 'gh', 'gitee'].includes(cmd)) return f.list(args[args.indexOf('--repo') + 1]);
        throw new Error(`unexpected ${cmd} ${args}`);
    };
    const register = map => (id, handler) => { map[id] = handler; return disposable; };
    f.plugin = await activate({
        settings: { get: (key, fallback) => key === 'customHosts' ? f.hosts : fallback },
        workspace: { rootPath: '/wrong', workspaceFolders: ['/wrong'] },
        chat: {
            getActiveThread: async () => f.active && { id: f.active },
            listThreads: async () => [{ id: 'B', workspaceId: 'wb', updatedAt: '2099-01-01' }],
        },
        logger: { info() {}, error() {} },
        commands: { register: register(commands) }, tools: { register: register(tools) }, events: { on: register(events) },
        storage: { local: { get: key => store.get(key), set: (key, value) => f.save(key, value) } },
        ui: {
            createPanel({ html }) {
                f.html = html;
                return { ...disposable, show() {}, postMessage: m => messages.push(m), onMessage(fn) { f.receive = fn; return disposable; } };
            },
            createToolbarButton(button) { f.button = button; return disposable; },
            showNotification: (text, options) => notices.push({ text, ...options }),
        },
    });
    return f;
}

test('toolbar ID wins over active, recent, global, env and cwd; GUI PATH and explicit credential-free host', async () => {
    const f = await fixture();
    await f.open('A');
    assert.deepEqual(f.calls[0].args, ['thread', 'info', 'A', '--json']);
    assert.deepEqual(f.calls[1].args, ['workspace', 'list']);
    assert.ok(f.calls[0].options.env.PATH.split(':').includes(`${homedir()}/.local/bin`));
    assert.ok(f.calls.at(-1).options.env.PATH.split(':').includes('/opt/homebrew/bin'));
    assert.deepEqual(f.calls.at(-1).args.slice(0, 4), ['mr', 'list', '--repo', repo]);
    assert.equal(f.last().items[0].url, `${repo}/-/merge_requests/1`);
    assert.doesNotMatch(JSON.stringify(f.messages), /secret/);
});

test('ready and activation replay are passive; refresh resolves the bound ID again', async () => {
    const f = await fixture();
    await f.events['thread.activated']({ threadId: 'B' });
    await f.send('ready');
    assert.equal(f.calls.length, 0);
    await f.open('A');
    const before = f.calls.length;
    await f.send('ready');
    assert.equal(f.calls.length, before);
    assert.equal(f.last().project, 'group/sub/A');
    f.info = id => ({ id, workspaceId: 'wb' });
    await f.send('refresh');
    assert.equal(f.calls[before].args[2], 'A');
    assert.equal(f.last().project, 'group/B');
});

test('no unbound toolbar fallback, wrong ID, missing mapping, relative directory or parent retry', async () => {
    for (const setup of [f => { f.info = () => ({ id: 'B', workspaceId: 'wb' }); },
        f => { f.info = () => ({ id: 'A' }); }, f => { f.workspaces = 'wa2 /wrong'; },
        f => { f.workspaces = 'wa relative'; }, f => { f.info = () => { throw Error('CLI failed'); }; }]) {
        const f = await fixture();
        setup(f);
        await f.open('A');
        assert.equal(f.last().type, 'error');
        assert.ok(f.calls.every(call => call.cmd === 'alma'));
    }
    const f = await fixture();
    await f.open('A');
    const before = f.calls.length;
    await f.open(undefined);
    assert.equal(f.last().type, 'error');
    assert.equal(f.calls.length, before);
    await f.review();
    assert.deepEqual(f.sends(), []);
});

test('late success and error cannot replace a new project or send a same-number MR', async () => {
    for (const failure of [false, true]) {
        const f = await fixture();
        await f.open('A');
        const old = f.last();
        const pending = Promise.withResolvers();
        const list = f.list;
        f.list = () => pending.promise;
        const refresh = f.receive({ type: 'refresh', requestId: old.requestId });
        await tick();
        await f.review(old.requestId);
        f.list = list;
        await f.open('B');
        const current = f.last();
        if (failure) pending.reject(Error('stale')); else pending.resolve('[]');
        await refresh;
        await tick();
        assert.equal(f.last(), current);
        assert.equal(current.project, 'group/B');
        await f.review(old.requestId);
        assert.deepEqual(f.sends(), []);
        await f.review(current.requestId);
        assert.match(f.sends()[0].args[3], /group\/B/);
    }
});

test('switch invalidates panel without background fetch; old review and refresh cannot reuse A', async () => {
    const f = await fixture();
    await f.open('A');
    const old = f.last();
    const before = f.calls.length;
    await f.events['thread.activated']({ threadId: 'B' });
    assert.equal(f.calls.length, before);
    assert.notEqual(f.last().type, 'data');
    await f.review(old.requestId);
    assert.equal(f.sends().length, 0);
    await f.send('refresh', { requestId: old.requestId });
    assert.equal(f.calls.length, before);
    await f.send('refresh');
    assert.equal(f.last().project, 'group/B');
    assert.ok(!f.calls.slice(before).some(call => call.args.includes('A')));
});

test('a delayed activation cannot redirect refresh to an unrelated project', async () => {
    const f = await fixture();
    await f.open('B');
    const before = f.calls.length;
    await f.events['thread.activated']({ threadId: 'A' });
    await f.send('refresh', { requestId: f.last().requestId });
    assert.equal(f.last().type, 'error');
    assert.equal(f.calls.length, before);
});

test('a late same-thread refresh cannot overwrite the newer result or an error', async () => {
    const f = await fixture();
    const pending = Promise.withResolvers();
    f.list = () => pending.promise;
    await f.open('A');
    f.list = () => { throw Error('new failure'); };
    await f.send('refresh', { requestId: f.last().requestId });
    const error = f.last();
    assert.equal(error.type, 'error');
    pending.resolve('[]');
    await tick();
    assert.equal(f.last(), error);
});

test('commands resolve their own IDs, not the last panel; missing active thread fails closed', async () => {
    const f = await fixture();
    await f.commands.pickOne({ threadId: 'A' });
    await tick();
    assert.equal(f.last().project, 'group/sub/A');
    await f.commands.pickMany();
    await tick();
    assert.equal(f.last().project, 'group/B');
    await f.commands.refresh({ threadId: 'A' });
    assert.ok(f.calls.at(-1).args.includes(repo));
    assert.equal(f.last().project, 'group/B');
    await f.commands.refresh();
    assert.equal(f.last().project, 'group/B');
    assert.ok(f.calls.at(-1).args.includes('--all'));
    f.active = undefined;
    const before = f.calls.length;
    await f.commands.refresh();
    assert.equal(f.notices.at(-1).type, 'error');
    assert.equal(f.calls.length, before);
});

test('tools require invocation thread; selections isolated by thread and origin, not legacy storage', async () => {
    const f = await fixture();
    const selected = threadId => f.tools.selected.execute({}, { threadId });
    assert.equal((await selected('A')).count, 0);
    await f.open('A');
    f.active = 'A';
    await f.review();
    assert.match((await selected('A')).markdown, /group\/sub\/A/);
    assert.equal((await selected('C')).count, 0);
    assert.equal((await selected('B')).count, 0);
    assert.equal((await f.tools.list.execute({ limit: 3 }, { threadId: 'A' })).project, 'group/sub/A');
    assert.ok(f.calls.at(-1).args.includes('3'));
    f.origin = () => 'git@other.example.org:group/sub/A.git';
    assert.equal((await selected('A')).count, 0);
    await assert.rejects(selected(''), /会话/);
    await assert.rejects(f.tools.list.execute({ threadId: 'A' }, { threadId: '' }), /会话/);
});

function mount(f) {
    const posted = [];
    const element = () => ({ value: '', children: [], listeners: {}, addEventListener(k, fn) { this.listeners[k] = fn; },
        replaceChildren() { this.children = []; }, append(...children) { this.children.push(...children); } });
    const els = {};
    let receive;
    runInNewContext(f.html.split('<script>')[1].split('</script>')[0], {
        alma: { onMessage(fn) { receive = fn; }, postMessage(m) { posted.push(m); } },
        document: { getElementById: id => els[id] = element(), createElement: element },
    });
    return { els, receive, posted };
}

test('Alma Provider 联动模型，仅向面板传安全字段，指定模型只发一次', async () => {
    const f = await fixture();
    const row = { providerId: 'local:team', providerName: '团队', id: 'org/chat-1.2', name: 'Chat', apiKey: 'secret', capabilities: { secret: true } };
    f.models = () => JSON.stringify({ data: [row, row, { providerId: 'b', id: 'other', name: '<secret>' },
        null, { ...row, id: '--file' }, { ...row, providerId: 'bad\nvalue' }] });
    const { els, receive, posted } = mount(f);
    await f.open('B');
    receive(f.last());
    assert.deepEqual(f.last().models, [
        { providerId: 'local:team', providerName: '团队', id: 'org/chat-1.2', name: 'Chat' },
        { providerId: 'b', providerName: 'b', id: 'other', name: 'other' },
    ]);
    assert.doesNotMatch(JSON.stringify(f.messages), /secret/);
    assert.equal(els.provider.value, '');
    assert.ok(els.model.disabled);
    const box = els.list.children[0].children[0];
    box.checked = true;
    box.listeners.change();
    els.provider.value = 'local:team';
    els.provider.listeners.change();
    assert.ok(els.review.disabled);
    assert.deepEqual(els.model.children.map(el => el.value), ['', row.id]);
    els.model.value = row.id;
    els.model.listeners.change();
    els.review.listeners.click();
    assert.ok(els.provider.disabled && els.model.disabled);
    const click = posted.at(-1);
    await Promise.all([f.receive(click), f.receive(click)]);
    receive(f.last());
    assert.equal(f.sends().length, 1);
    const { args, options } = f.sends()[0];
    assert.deepEqual(args.slice(0, -1), ['thread', 'send', 'B', '--model', 'local:team:org/chat-1.2']);
    assert.equal(options.shell, false);
    assert.doesNotMatch(args.at(-1), /local:team|org\/chat/);
    assert.equal(els.provider.value, '');
    assert.equal(els.model.value, '');
    await f.review();
    assert.equal(f.sends()[1].args.length, 4);
});

test('模型加载不阻塞默认审查，刷新后忽略过期结果，失败不泄露 CLI 输出', async () => {
    const f = await fixture();
    const pending = Promise.withResolvers();
    f.models = () => pending.promise;
    await f.open('B');
    assert.equal(f.last().models, null);
    await f.review();
    assert.equal(f.sends()[0].args.length, 4);
    const { els, receive } = mount(f);
    f.models = () => { throw Error('secret'); };
    await f.send('refresh');
    const current = f.last();
    pending.resolve('[{"providerId":"old","id":"old"}]');
    await tick();
    assert.equal(f.last(), current);
    assert.deepEqual(current.models, []);
    receive(current);
    assert.match(els.provider.children[0].textContent, /跟随当前对话.*刷新/);
    assert.doesNotMatch(JSON.stringify(f.messages), /secret/);
    await f.review();
    assert.equal(f.sends().length, 2);
});

test('拒绝伪造、跨 Provider 和不完整模型选择，不降级发送', async () => {
    const f = await fixture();
    f.models = () => '[{"providerId":"a","id":"one"},{"providerId":"b","id":"two"}]';
    await f.open('B');
    for (const choice of [{ providerId: 'a' }, { modelId: 'one' }, { providerId: 'a', modelId: 'two' },
        { model: 'a:unknown' },
        { providerId: 'a', modelId: ['one'] }, { providerId: 'a', modelId: 'one --file' }]) {
        await f.send('review', { ids: ['gitlab:1'], ...choice });
        assert.equal(f.last().review.kind, 'failed');
        assert.equal(f.sends().length, 0);
    }
});

test('模型晚到保留已选 MR，ready 仅回放，不重复查询', async () => {
    const f = await fixture();
    const pending = Promise.withResolvers();
    f.models = () => pending.promise;
    const { els, receive } = mount(f);
    await f.open('B');
    receive(f.last());
    const box = els.list.children[0].children[0];
    box.checked = true;
    box.listeners.change();
    assert.ok(els.provider.disabled && !els.review.disabled);
    pending.resolve('{"data":[{"providerId":"a","id":"one"}]}');
    await tick();
    receive(f.last());
    assert.ok(!els.provider.disabled && !els.review.disabled);
    assert.ok(els.list.children[0].children[0].checked);
    await f.send('ready');
    assert.equal(f.last().models.length, 1);
    assert.equal(f.calls.filter(c => c.args[0] === 'models').length, 1);
    assert.equal(f.sends().length, 0);
});

test('panel DOM separates errors from empty results and clears selection on reload', async () => {
    const f = await fixture();
    const { els, receive } = mount(f);
    await f.open('A');
    receive(f.last());
    const box = els.list.children[0].children[0];
    box.checked = true;
    box.listeners.change();
    assert.equal(els.review.disabled, false);
    f.list = () => { throw Error('provider failed'); };
    await f.send('refresh');
    receive(f.messages.at(-2));
    assert.equal(els.review.disabled, true);
    receive(f.last());
    els.search.listeners.input();
    assert.match(els.list.children[0].textContent, /失败/);
    assert.doesNotMatch(els.count.textContent, /0 个结果/);
    await f.review();
    assert.deepEqual(f.sends(), []);
    f.list = () => '[]';
    await f.send('refresh');
    receive(f.last());
    assert.match(els.list.children[0].textContent, /当前项目没有/);
});

test('manifest declares network and chat access without clipboard access and explains the click', async () => {
    const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
    assert.equal(manifest.version, '1.0.0');
    assert.equal(manifest.contributes.configuration.properties.customHosts.default, '');
    assert.ok(manifest.permissions.includes('network:fetch'));
    assert.ok(manifest.permissions.includes('chat:write'));
    assert.ok(!manifest.permissions.some(p => p.startsWith('clipboard:')));
    const f = await fixture();
    assert.match(f.html, /一键发起 Review/);
    assert.match(f.html, /点击即.*当前 Alma 对话.*只读.*不会.*评论、批准或合并/);
    assert.doesNotMatch(f.html, /复制已选引用/);
    await f.open('B');
    await f.send('copy', { ids: ['gitlab:1'] });
    await f.send('review', { requestId: undefined, ids: ['gitlab:1'] });
    assert.equal(f.sends().length, 0);
});

test('each open resets to open, while panel and command refresh keep search and status', async () => {
    const f = await fixture();
    const { els, receive, posted } = mount(f);
    f.list = () => JSON.stringify([{ iid: 1, state: 'opened' }, { iid: 2, draft: true },
        { iid: 3, state: 'closed', title: 'needle' }, { iid: 4, state: 'closed', title: 'other' }]);
    await f.open('B');
    receive(f.last());
    assert.equal(els.state.value, 'open');
    assert.equal(els.list.children.length, 1);
    assert.match(els.list.children[0].children[1].children[0].textContent, /^#1 /);
    els.search.value = 'needle';
    els.state.value = 'closed';
    els.state.listeners.change();
    els.refresh.listeners.click();
    for (const refresh of [() => f.receive(posted.at(-1)), () => f.commands.refresh()]) {
        await refresh();
        receive(f.messages.at(-2));
        receive(f.last());
        assert.equal(els.state.value, 'closed');
        assert.equal(els.search.value, 'needle');
        assert.equal(els.list.children.length, 1);
        assert.match(els.list.children[0].children[1].children[0].textContent, /^#3 /);
    }
    for (const open of [() => f.open('B'), () => f.commands.pickMany(), () => f.commands.pickOne()]) {
        els.state.value = 'all';
        els.search.value = 'something';
        await open();
        receive(f.last()); // Loading can be missed by a late-mounted webview.
        assert.equal(els.state.value, 'open');
        assert.equal(els.search.value, '');
    }
    assert.equal(f.sends().length, 0);
});

test('自建 GitLab：兼容旧版 HTTP 和新版 HTTPS 链接，严格校验项目和编号', async () => {
    const root = 'https://gitlab.example.org/group/sub/sample';
    const legacy = root.replace('https:', 'http:') + '/merge_requests/17';
    const modern = root + '/-/merge_requests/17';
    const valid = [legacy, modern, legacy.replace('http:', 'https:'), modern.replace('https:', 'http:')];
    for (const web_url of [...valid, legacy.replace('gitlab.', 'other.'), legacy.replace('/sub/', '/other/'),
        legacy + '0', legacy + '?x=1', legacy.replace('http://', 'http://user@')]) {
        const f = await fixture();
        f.origin = () => root + '.git';
        f.list = () => JSON.stringify([{ iid: 17, web_url, state: 'opened' }]);
        await f.open('B');
        await f.review(f.last().requestId, ['gitlab:17']);
        assert.equal(f.sends().length, Number(valid.includes(web_url)), web_url);
        if (valid.includes(web_url)) assert.ok(f.sends()[0].args[3].includes('MR !17 ' + web_url.replace('http:', 'https:')));
    }
});

test('only an explicit click dispatches a single argument with trusted project and selected local numbers', async () => {
    const f = await fixture();
    f.active = 'A';
    const { els, receive, posted } = mount(f);
    const attack = 'UNTRUSTED\n$other --file /tmp/evil';
    f.list = () => JSON.stringify([1, 2, 3].map(iid => ({ iid, id: iid + 10, title: attack, description: attack,
        author: { name: attack }, source_branch: attack, target_branch: attack })));
    await f.open('A');
    receive(f.last());
    for (const index of [0, 2]) {
        const box = els.list.children[index].children[0];
        box.checked = true;
        box.listeners.change();
    }
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'ready');
    assert.equal(f.sends().length, 0);
    els.review.listeners.click();
    els.review.listeners.click();
    assert.equal(posted.length, 2);
    assert.ok(els.review.disabled && els.refresh.disabled && els.list.children[0].children[0].disabled);
    const click = { ...posted[1], prompt: attack, threadId: 'B', project: 'other' };
    await Promise.all([f.receive(click), f.receive(click)]);
    receive(f.last());
    await f.receive(click);
    assert.equal(f.sends().length, 1);
    const { args, options } = f.sends()[0];
    assert.deepEqual(args.slice(0, 3), ['thread', 'send', 'A']);
    assert.equal(args.length, 4);
    assert.equal(options.shell, false);
    assert.ok(options.timeout > 0);
    assert.equal(options.env.ALMA_THREAD_ID, undefined);
    assert.equal(options.env.ALMA_TURN_FILE, undefined);
    const prompt = args[3];
    assert.match(prompt, /^请只读审查/);
    assert.match(prompt, /逐项.*每项先读取并检查完整的实际 diff.*简明中文各写一句.*改了什么.*怎么实现/s);
    assert.match(prompt, /纯文档.*不虚构代码实现.*证据不足.*不凭标题猜测/s);
    assert.match(prompt, /怎么实现.*两句之后.*问题、文件行号和风险/s);
    assert.doesNotMatch(prompt, /^\$/m);
    assert.match(prompt, /禁止写入.*不在代码平台评论、批准或合并/);
    assert.ok(prompt.includes(`当前项目：GitLab ${repo}`));
    for (const iid of [1, 3]) assert.ok(prompt.includes(`MR !${iid} ${repo}/-/merge_requests/${iid}`));
    assert.doesNotMatch(prompt, /secret|UNTRUSTED|other|merge_requests\/2/);
    assert.equal(els.review.disabled, true);
    assert.equal(els.refresh.disabled, false);
    assert.match(els.count.textContent, /已选 0 个/);
    assert.match(els.status.textContent, /已向当前对话发送 2 个/);
    assert.equal((await f.tools.selected.execute({}, { threadId: 'A' })).count, 2);
});

test('reject unknown hosts and malformed origins before any provider request', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => [] }));
    const f = await fixture();
    for (const origin of [
        'https://unknown.example.org/team/project', 'git@gitea.example.org.invalid:team/project',
        'https://github.com.example.org/team/project', 'https://gitea.example.org:8443/team/project',
        'https://gitea.example.org@unknown.example.org/team/project', 'file://gitea.example.org/team/project',
        'https://gitea.example.org/team/../project', 'https://gitea.example.org/team/%2e%2e',
        'https://gitea.example.org/team//project', 'git@gitea.example.org:team/project?x',
    ]) {
        f.origin = () => origin;
        await f.open('A');
        assert.equal(f.last().type, 'error', origin);
    }
    assert.equal(fetch.mock.callCount(), 0);
    assert.ok(f.calls.every(c => ['git', 'alma'].includes(c.cmd)));
});

test('explicit Gitea mapping uses anonymous HTTPS without redirects or origin secrets', async t => {
    const f = await fixture();
    f.hosts = 'gitea=forge.example.org:8443';
    f.origin = () => 'https://user:secret@Forge.example.org:8443/team/project.git?token=secret';
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 403 }));
    await f.open('A');
    assert.deepEqual(fetch.mock.calls[0].arguments, [
        'https://forge.example.org:8443/api/v1/repos/team/project/pulls?state=all&limit=100',
        { credentials: 'omit', redirect: 'error', headers: { accept: 'application/json' } },
    ]);
    assert.match(f.last().message, /403.*匿名 HTTPS/);
    assert.doesNotMatch(f.last().message, /secret|\btea\b/);
});

test('CLI error output stays out of panels, notices and tool errors', async () => {
    const f = await fixture();
    f.list = () => { throw Object.assign(Error('secret args'), { stderr: 'secret token' }); };
    await f.open('A');
    await f.commands.refresh({ threadId: 'B' });
    assert.match(f.last().message, /glab 执行失败/);
    assert.match(f.notices.at(-1).text, /glab 执行失败/);
    assert.doesNotMatch(JSON.stringify([f.messages, f.notices]), /secret/);
    await assert.rejects(f.tools.list.execute({}, { threadId: 'A' }), e => !e.message.includes('secret'));
});

test('GitHub 按当前主机账号标出你，保留其他审查人和团队，刷新后重新判断', async () => {
    const f = await fixture();
    f.origin = () => 'git@github.example.org:team/project.git';
    f.viewer = () => 'Alice\n';
    f.list = () => JSON.stringify([
        { number: 1, author: { login: 'bob' }, reviewRequests: [
            { __typename: 'User', login: 'ALICE' }, { login: 'carol' }, { __typename: 'Team', name: 'Alice' },
        ] },
        { number: 2, author: { login: 'Alice' }, assignees: [{ login: 'Alice' }], reviewRequests: [] },
    ]);
    const { els, receive } = mount(f);
    await f.open('B');
    receive(f.last());
    const meta = i => els.list.children[i].children[1].children[1];
    assert.match(meta(0).textContent, /bob · 审查人：$/);
    assert.deepEqual(meta(0).children.map(el => el.textContent ?? el), ['你', '、', 'carol', '、', '团队 Alice']);
    assert.equal(meta(0).children[0].title, 'ALICE');
    assert.match(meta(1).textContent, /Alice · 审查人：未指派$/);
    const api = f.calls.filter(call => call.cmd === 'gh' && call.args[0] === 'api');
    assert.equal(api.length, 1);
    assert.deepEqual(api[0].args, ['api', '--hostname', 'github.example.org', 'user', '--jq', '.login']);
    assert.ok(f.calls.some(call => call.cmd === 'gh' && call.args.at(-1).split(',').includes('reviewRequests')));
    els.search.value = '你';
    els.search.listeners.input();
    assert.equal(els.list.children.length, 1);
    els.search.value = '';
    f.viewer = () => { throw Error('账号查询超时'); };
    await f.send('refresh');
    receive(f.last());
    assert.equal(meta(0).children[0].textContent, 'ALICE');
    assert.equal(els.list.children.length, 2);
});

test('GitHub, Gitee and Gitea use provider-specific PR links and accept mid-turn receipt', async t => {
    for (const [provider, route] of [['github', 'pull'], ['gitee', 'pulls'], ['gitea', 'pulls']]) {
        const f = await fixture();
        const url = provider === 'gitee' ? 'https://gitee.com/team/project' : `https://${provider}.example.org/team/project`;
        f.origin = () => `${url}.git`;
        f.list = () => '[{"number":7,"title":"untrusted"}]';
        if (provider === 'gitea') t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: () => JSON.parse(f.list()) }));
        f.dispatch = id => `✅ Sent to ${id} (it was mid-turn; the message joins that turn)`;
        await f.open('B');
        await f.review(f.last().requestId, [`${provider}:7`]);
        assert.ok(f.sends()[0].args[3].includes(`PR #7 ${url}/${route}/7`));
        assert.equal(f.last().review.kind, 'success');
    }
});

test('fails closed on unconfirmed active thread, changed workspace, root, origin or late switch', async () => {
    for (const change of [f => { f.active = undefined; }, f => { f.active = 'C'; },
        f => { f.info = () => ({ id: 'B', workspaceId: 'wa' }); },
        f => { f.info = id => ({ id, workspaceId: 'wb' }); f.origin = () => repo; },
        f => { f.workspaces = 'wa /other'; f.origin = () => repo; },
        f => { f.origin = () => 'git@other.example.org:group/sub/A.git'; },
        f => { f.origin = () => { f.active = 'B'; return repo; }; }]) {
        const f = await fixture();
        f.active = 'A';
        await f.open('A');
        change(f);
        await f.review();
        assert.equal(f.sends().length, 0);
        assert.equal(f.last().review.kind, 'failed');
        assert.equal(f.notices.at(-1).type, 'error');
        assert.equal(f.store.size, 1);
    }
});

test('rejects partial, duplicate, foreign, malformed and ambiguous references', async () => {
    for (const [rows, ids] of [[[{ iid: 1 }], []], [[{ iid: 1 }], ['gitlab:1', 'gitlab:8']],
        [[{ iid: 1 }], ['gitlab:1', 'gitlab:1']], [[{ iid: 1 }, { iid: 1 }], ['gitlab:1', 'gitlab:2']],
        [[{ iid: 1, web_url: 'https://other.example.org/p/1' }], ['gitlab:1']],
        [[{ iid: '1\n$other' }], ['gitlab:1\n$other']], [[{ id: 42 }], ['gitlab:42']]]) {
        const f = await fixture();
        f.list = () => JSON.stringify(rows);
        await f.open('B');
        await f.review(f.last().requestId, ids);
        assert.equal(f.sends().length, 0);
        assert.equal(f.last().review.kind, 'failed');
    }
});

test('refresh, reopen, activation and disposal invalidate pending verification before dispatch', async () => {
    for (const invalidate of [f => f.send('refresh'), f => f.open('B'),
        f => f.events['thread.activated']({ threadId: 'A' }), f => f.plugin.dispose()]) {
        const f = await fixture();
        await f.open('B');
        const pending = Promise.withResolvers();
        const origin = f.origin;
        f.origin = () => pending.promise;
        const action = f.review();
        await tick();
        f.origin = origin;
        await invalidate(f);
        const current = f.last();
        pending.resolve(origin('/B'));
        await action;
        assert.equal(f.last(), current);
        assert.equal(f.sends().length, 0);
    }
});

test('a late CLI receipt cannot update a new panel, notify or overwrite stored references', async () => {
    const f = await fixture();
    const pending = Promise.withResolvers();
    const dispatch = f.dispatch;
    f.dispatch = () => pending.promise;
    await f.open('B');
    const action = f.review();
    await tick();
    await f.send('ready');
    assert.equal(f.last().review.kind, 'pending');
    await f.review();
    assert.equal(f.sends().length, 1);
    await f.open('A');
    assert.equal(f.sends()[0].options.signal.aborted, true);
    const current = f.last();
    pending.resolve(dispatch('B'));
    await action;
    assert.equal(f.last(), current);
    assert.equal(f.store.size, 1);
    assert.equal(f.notices.length, 0);
});

test('known rejection retains selection; unknown or timed-out sends cannot replay automatically', async () => {
    for (const [kind, dispatch] of [
        ['failed', () => { throw Object.assign(Error('private'), { stderr: '❌ Send failed: HTTP 403 — private' }); }],
        ['unknown', () => { throw Object.assign(Error('private'), { killed: true, signal: 'SIGTERM' }); }],
        ['unknown', () => '✅ Sent to BA (wrong thread)'], ['unknown', () => ''],
    ]) {
        const f = await fixture();
        f.dispatch = dispatch;
        const { els, receive, posted } = mount(f);
        await f.open('B');
        receive(f.last());
        const box = els.list.children[0].children[0];
        box.checked = true;
        box.listeners.change();
        els.review.listeners.click();
        await f.receive(posted.at(-1));
        receive(f.last());
        assert.equal(f.last().review.kind, kind);
        assert.equal(els.list.children[0].children[0].checked, true);
        assert.equal(els.review.disabled, kind === 'unknown');
        assert.equal(els.refresh.disabled, false);
        assert.match(els.status.textContent, kind === 'unknown' ? /未知.*检查当前对话/ : /失败/);
        assert.doesNotMatch(els.status.textContent, /private/);
        assert.equal(f.notices.at(-1).type, 'error');
        await f.receive(posted.at(-1));
        await f.send('ready');
        if (kind === 'unknown') await f.review();
        assert.equal(f.sends().length, 1);
        assert.equal(f.store.size, 1);
    }
});

test('storage failure after confirmed delivery must not invite resending', async () => {
    const f = await fixture();
    f.save = () => { throw Error('disk full'); };
    await f.open('B');
    const id = f.last().requestId;
    await f.review(id);
    await f.review(id);
    assert.equal(f.sends().length, 1);
    assert.equal(f.last().review.kind, 'success');
    assert.match(f.last().review.message, /未能保存.*请勿重复发送/);
});
