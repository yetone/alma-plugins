export const ROBOT_TOPIC = '/v1.0/im/bot/messages/get';

/**
 * Remove the leading "@robot" that DingTalk puts in front of a group message
 * when the bot is mentioned. DingTalk separates the mention with U+2005 or a
 * regular space; both match \s in JavaScript.
 *
 * Note: the robot's display name is not part of the payload, so a bot name
 * containing spaces would lose only its first word here.
 */
export function stripMention(text) {
    const s = typeof text === 'string' ? text.trim() : '';
    if (!s.startsWith('@')) return s;
    const match = /^@\S+\s+/.exec(s);
    if (match) return s.slice(match[0].length).trim();
    // The message contains nothing but the mention.
    if (/^@\S+$/.test(s)) return '';
    return s;
}

/**
 * Map a DingTalk Stream robot message payload to Alma's ChannelMessage.
 * Returns `{ message }` or `{ skipped: reason }`.
 */
export function mapRobotMessage(raw, account) {
    if (!raw || typeof raw !== 'object') return { skipped: 'empty payload' };
    const msgtype = raw.msgtype;
    if (msgtype && msgtype !== 'text') {
        return { skipped: `unsupported msgtype "${msgtype}" (only text is supported)` };
    }
    const id = raw.msgId;
    const chatId = raw.conversationId;
    if (!id || !chatId) return { skipped: 'missing msgId or conversationId' };
    const content = raw.text && typeof raw.text.content === 'string' ? raw.text.content : '';
    const text = stripMention(content);
    if (!text) return { skipped: 'empty text after removing the @mention' };

    const kind = raw.conversationType === '2' ? 'group' : 'private';
    const senderId = raw.senderStaffId || raw.senderId || '';
    return {
        message: {
            id: String(id),
            account,
            chatId: String(chatId),
            chatName: raw.conversationTitle || undefined,
            kind,
            sender: {
                id: String(senderId),
                ...(raw.senderNick ? { name: String(raw.senderNick) } : {}),
            },
            text,
            mentioned: raw.isInAtList === true,
        },
    };
}
