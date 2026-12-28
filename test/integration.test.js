const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, on, once } = require('node:events');
const { Events, Status } = require('discord.js');
const { WebSocket } = require('ws');
const { createRelay } = require('../index');

test('Discord events drive the connected overlay and only remove the last relayed message', { timeout: 5000 }, async t => {
    const client = new EventEmitter();
    client.ws = { shards: [{ status: Status.Ready }] };
    const relay = createRelay(client, { token: 'secret' });
    t.after(() => relay.close());
    const { port } = await relay.listen(0, '127.0.0.1');
    const replies = [];
    const send = (id, content, reply = text => replies.push(text)) => client.emit(Events.MessageCreate, {
        id, content, reply, guildId: '1', channel: { name: 'livechat' }, attachments: new Map(),
        author: { displayName: 'Alice', displayAvatarURL: () => 'https://example.com/avatar.png' },
    });
    send('1', '!livechat Bonjour');
    assert.deepEqual(replies, ['Aucun overlay connecté.']);

    const url = `ws://127.0.0.1:${port}`;
    await assert.rejects(once(new WebSocket(url), 'open'), /401/);
    const ws = new WebSocket(url, { headers: { Authorization: 'Bearer secret' } });
    t.after(() => ws.terminate());
    const frames = on(ws, 'message');
    const next = async () => JSON.parse((await frames.next()).value[0]);
    assert.deepEqual(await next(), { type: 'bot_status', online: false });
    client.emit(Events.MessageDelete, { id: '1' });
    for (const [event, online] of [
        [Events.ClientReady, true], [Events.ShardReconnecting, false], [Events.ShardResume, true],
    ]) {
        client.emit(event);
        assert.deepEqual(await next(), { type: 'bot_status', online });
    }

    const link = 'https://example.com/clip.mp4';
    send('2', link);
    const media = await next();
    assert.equal(media.type, 'play_media');
    assert.equal(media.messageId, '2');
    assert.equal(media.url, link);
    assert.equal(replies.length, 1);
    send('3', '!livechat Salut');
    assert.deepEqual(await next(), { ...media, messageId: '3', text: 'Salut', url: null });
    assert.equal(replies[1], 'Message transmis à l’overlay.');
    client.emit(Events.MessageDelete, { id: '2' });
    client.emit(Events.MessageDelete, { id: '3' });
    assert.deepEqual(await next(), { type: 'delete_media', messageId: '3' });

    const error = t.mock.method(console, 'error', () => {});
    send('4', '!livechat Encore', async () => { throw new Error('Discord unavailable'); });
    assert.equal((await next()).messageId, '4');
    assert.equal(error.mock.callCount(), 1);
    send('5', link);
    assert.deepEqual(await next(), { ...media, messageId: '5' });
    client.emit(Events.MessageBulkDelete, new Map([['4', {}]]));
    const bulk = new Map([['4', {}], ['5', {}]]);
    client.emit(Events.MessageBulkDelete, bulk);
    client.emit(Events.MessageBulkDelete, bulk);
    assert.deepEqual(await next(), { type: 'delete_media', messageId: '5' });
    client.emit(Events.ShardDisconnect);
    assert.deepEqual(await next(), { type: 'bot_status', online: false });
});
