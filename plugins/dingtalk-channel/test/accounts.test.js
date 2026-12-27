import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelIdFor, parseAccounts } from '../lib/accounts.js';

function silentLogger() {
    const lines = [];
    const push = (level) => (...args) => lines.push(`[${level}] ${args.join(' ')}`);
    return {
        logger: { info: push('info'), warn: push('warn'), error: push('error'), debug: push('debug') },
        text: () => lines.join('\n'),
    };
}

test('channelIdFor keeps valid clientIds and hashes anything else', () => {
    assert.equal(channelIdFor('ding-recruit'), 'ding-recruit');
    assert.equal(channelIdFor('ding_hr-2'), 'ding_hr-2');
    assert.equal(channelIdFor('ding-recruit'), channelIdFor('ding-recruit'));
    const hashed = channelIdFor('ding with spaces/and:chars');
    assert.match(hashed, /^acct-[0-9a-f]{16}$/);
    assert.match(hashed, /^[A-Za-z0-9_-]{1,64}$/);
    assert.notEqual(channelIdFor('x'.repeat(80)), 'x'.repeat(80));
});

test('parseAccounts reads a JSON array with name, clientId, clientSecret and enabled', () => {
    const { logger, text } = silentLogger();
    const accounts = parseAccounts(JSON.stringify([
        { name: '数字招聘助理', clientId: ' ding-a ', clientSecret: ' secret-a ' },
        { name: '数字HR助理', clientId: 'ding-b', clientSecret: 'secret-b', enabled: true },
        { name: '停用的', clientId: 'ding-c', clientSecret: 'secret-c', enabled: false },
        { clientId: 'ding-d', clientSecret: 'secret-d' },
    ]), logger);
    assert.deepEqual(accounts, [
        { name: '数字招聘助理', clientId: 'ding-a', clientSecret: 'secret-a', channelId: 'ding-a' },
        { name: '数字HR助理', clientId: 'ding-b', clientSecret: 'secret-b', channelId: 'ding-b' },
        { name: 'DingTalk 4', clientId: 'ding-d', clientSecret: 'secret-d', channelId: 'ding-d' },
    ]);
    assert.equal(accounts[0].channelId, channelIdFor('ding-a'));
    assert.match(text(), /disabled, skipped/);
    assert.equal(text().includes('secret-'), false);
});

test('parseAccounts reports bad entries without leaking secrets', () => {
    const { logger, text } = silentLogger();
    const accounts = parseAccounts(JSON.stringify([
        null,
        { name: '无Id', clientSecret: 'secret-1' },
        { name: '无Secret', clientId: 'ding-nosecret' },
        { name: '重复1', clientId: 'ding-dup', clientSecret: 'secret-2' },
        { name: '重复2', clientId: 'ding-dup', clientSecret: 'secret-3' },
    ]), logger);
    assert.deepEqual(accounts, [
        { name: '重复1', clientId: 'ding-dup', clientSecret: 'secret-2', channelId: 'ding-dup' },
    ]);
    const logs = text();
    assert.match(logs, /expected an object/);
    assert.match(logs, /missing clientId/);
    assert.match(logs, /missing clientSecret/);
    assert.match(logs, /duplicate clientId, skipped/);
    assert.equal(logs.includes('secret-'), false);
});

test('parseAccounts handles empty, malformed and non-array values', () => {
    for (const raw of ['', '   ', '[]', [], undefined, null]) {
        const { logger } = silentLogger();
        assert.deepEqual(parseAccounts(raw, logger), []);
    }
    {
        const { logger, text } = silentLogger();
        assert.deepEqual(parseAccounts('{broken', logger), []);
        assert.match(text(), /not valid JSON/);
        assert.equal(text().includes('hunter2'), false);
    }
    {
        const { logger, text } = silentLogger();
        assert.deepEqual(parseAccounts('{"name":"x"}', logger), []);
        assert.match(text(), /must be a JSON array/);
    }
    {
        const { logger, text } = silentLogger();
        const fromArray = parseAccounts([{ name: 'A', clientId: 'ding-1', clientSecret: 's1' }], logger);
        assert.equal(fromArray.length, 1);
        assert.equal(fromArray[0].channelId, 'ding-1');
        assert.equal(text(), '');
    }
});
