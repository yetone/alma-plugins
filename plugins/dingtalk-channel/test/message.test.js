import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapRobotMessage, ROBOT_TOPIC, stripMention } from '../lib/message.js';
import { robotMessage } from '../test-support/fake-alma.js';

test('ROBOT_TOPIC matches the DingTalk Stream robot topic', () => {
    assert.equal(ROBOT_TOPIC, '/v1.0/im/bot/messages/get');
});

test('stripMention removes a leading @robot mention', () => {
    assert.equal(stripMention('@数字招聘助理 你好'), '你好');
    assert.equal(stripMention('@机器人\u2005帮我看看'), '帮我看看');
    assert.equal(stripMention('  @bot   hello  '), 'hello');
    assert.equal(stripMention('@机器人'), '');
    assert.equal(stripMention('普通消息'), '普通消息');
    assert.equal(stripMention('没有@开头'), '没有@开头');
    assert.equal(stripMention(undefined), '');
});

test('maps a group message: staff id, group kind, stripped @ mention and mentioned flag', () => {
    const raw = robotMessage({
        msgId: 'm-group',
        conversationId: 'cid-group',
        conversationTitle: '招聘群',
        conversationType: '2',
        text: { content: '@数字招聘助理 帮我看看简历' },
        senderId: 'sid-1',
        senderStaffId: 'staff-1',
        senderNick: '张三',
        isInAtList: true,
    });
    const { message } = mapRobotMessage(raw, 'ding-recruit');
    assert.deepEqual(message, {
        id: 'm-group',
        account: 'ding-recruit',
        chatId: 'cid-group',
        chatName: '招聘群',
        kind: 'group',
        sender: { id: 'staff-1', name: '张三' },
        text: '帮我看看简历',
        mentioned: true,
    });
});

test('maps a private message: falls back to senderId, mentioned false, conversationType 1', () => {
    const { message } = mapRobotMessage(robotMessage({
        msgId: 'm-private',
        conversationId: 'cid-private',
        conversationTitle: undefined,
        conversationType: '1',
        text: { content: '帮我查一下年假' },
        senderId: 'sid-2',
        senderStaffId: undefined,
        senderNick: '李四',
        isInAtList: false,
    }), 'ding-hr');
    assert.deepEqual(message, {
        id: 'm-private',
        account: 'ding-hr',
        chatId: 'cid-private',
        chatName: undefined,
        kind: 'private',
        sender: { id: 'sid-2', name: '李四' },
        text: '帮我查一下年假',
        mentioned: false,
    });
});

test('keeps a group message that does not mention the bot (mentioned false)', () => {
    const { message } = mapRobotMessage(robotMessage({
        text: { content: '大家好' },
        isInAtList: false,
        senderNick: undefined,
    }), 'ding-a');
    assert.equal(message.kind, 'group');
    assert.equal(message.mentioned, false);
    assert.equal(message.text, '大家好');
    assert.deepEqual(message.sender, { id: 'staff-1' });
});

test('skips unsupported and empty messages', () => {
    assert.match(mapRobotMessage(robotMessage({ msgtype: 'picture', text: undefined }), 'a').skipped, /unsupported msgtype "picture"/);
    assert.match(mapRobotMessage(robotMessage({ text: { content: '@机器人' } }), 'a').skipped, /empty text/);
    assert.match(mapRobotMessage(robotMessage({ text: undefined }), 'a').skipped, /empty text/);
    assert.match(mapRobotMessage(robotMessage({ msgId: undefined }), 'a').skipped, /missing msgId/);
    assert.match(mapRobotMessage(robotMessage({ conversationId: undefined }), 'a').skipped, /missing msgId or conversationId/);
    assert.match(mapRobotMessage(null, 'a').skipped, /empty payload/);
});
