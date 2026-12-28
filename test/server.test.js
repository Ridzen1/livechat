const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { createRelayServer } = require('../server');

async function setup(t, options = {}) {
    const relay = createRelayServer({ logger: { error() {} }, ...options });
    t.after(() => relay.close());
    const address = await relay.listen(0, '127.0.0.1');
    return { relay, url: `ws://127.0.0.1:${address.port}`, port: address.port };
}

async function connect(t, url, options, online = false) {
    const ws = new WebSocket(url, options);
    t.after(() => ws.terminate());
    const [data] = await once(ws, 'message');
    assert.deepEqual(JSON.parse(data), { type: 'bot_status', online });
    return ws;
}

test('only the correct bearer header authorizes a protected socket, without logging failures', { timeout: 5000 }, async t => {
    const error = t.mock.fn();
    const { url } = await setup(t, { token: 'secret', logger: { error } });
    await assert.rejects(connect(t, url), /Unexpected server response: 401/);
    await assert.rejects(connect(t, `${url}/?token=secret`), /Unexpected server response: 401/);
    for (const authorization of ['Basic secret', 'Bearer x', 'Bearer Secret']) {
        await assert.rejects(connect(t, url, { headers: { authorization } }), /Unexpected server response: 401/);
    }
    await connect(t, url, { headers: { Authorization: 'Bearer secret' } });
    assert.equal(error.mock.callCount(), 0);
});

test('HTTP health and WebSocket status follow Discord transitions only', { timeout: 5000 }, async t => {
    const { relay, url, port } = await setup(t);
    const ws = await connect(t, url);
    const health = () => fetch(`http://127.0.0.1:${port}`);
    let response = await health();
    assert.equal(response.status, 503);
    assert.match(response.headers.get('content-type'), /charset=utf-8/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    await response.text();
    const ready = once(ws, 'message');
    relay.setOnline(false);
    relay.setOnline(true);
    assert.deepEqual(JSON.parse((await ready)[0]), { type: 'bot_status', online: true });
    response = await health();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /réveillé/);
    const offline = once(ws, 'message');
    relay.setOnline(true);
    const other = await connect(t, url, {}, true);
    const otherOffline = once(other, 'message');
    relay.setOnline(false);
    for (const [data] of await Promise.all([offline, otherOffline])) {
        assert.deepEqual(JSON.parse(data), { type: 'bot_status', online: false });
    }
    response = await health();
    assert.equal(response.status, 503);
    await response.text();
});

test('broadcast counts only open WebSocket clients and preserves the payload', { timeout: 5000 }, async t => {
    const { relay, url } = await setup(t);
    const payload = { type: 'play_media', url: null, text: 'Bonjour !', author: 'Alice', avatar: 'https://example.com/a.png' };
    assert.equal(relay.broadcast(payload), 0);
    const clients = await Promise.all([connect(t, url), connect(t, url)]);
    const received = clients.map(ws => once(ws, 'message'));
    assert.equal(relay.broadcast(payload), 2);
    for (const [data] of await Promise.all(received)) {
        assert.deepEqual(JSON.parse(data), payload);
    }
    const closed = once(clients[0], 'close');
    clients[0].close();
    await closed;
    const next = once(clients[1], 'message');
    assert.equal(relay.broadcast({ type: 'play_media', text: 'Encore' }), 1);
    assert.equal(JSON.parse((await next)[0]).text, 'Encore');
});

test('heartbeat disconnects an unresponsive connection', { timeout: 5000 }, async t => {
    const { url } = await setup(t, { heartbeatMs: 40 });
    const ws = await connect(t, url, { autoPong: false });
    await once(ws, 'close');
});

test('heartbeat keeps responsive connections open and shutdown closes them', { timeout: 5000 }, async t => {
    const { relay, url } = await setup(t, { heartbeatMs: 40 });
    const ws = await connect(t, url);
    await once(ws, 'ping');
    await once(ws, 'ping');
    assert.equal(ws.readyState, WebSocket.OPEN);
    const closed = once(ws, 'close');
    await relay.close();
    await closed;
    await relay.close();
});

test('bounds outgoing queues and accepts the existing overlay JSON pings', { timeout: 5000 }, async t => {
    const { relay, url } = await setup(t, { maxBufferedBytes: 64 });
    const ws = await connect(t, url);
    ws.send(JSON.stringify({ type: 'ping' }));
    const received = once(ws, 'message');
    relay.broadcast({ type: 'play_media', text: 'ok' });
    assert.equal(JSON.parse((await received)[0]).text, 'ok');
    const closed = once(ws, 'close');
    assert.equal(relay.broadcast({ text: 'x'.repeat(100) }), 0);
    await closed;
});

test('oversized incoming frames disconnect only the offending client', { timeout: 5000 }, async t => {
    const { relay, url } = await setup(t);
    const ws = await connect(t, url);
    const closed = once(ws, 'close');
    ws.send('x'.repeat(17000));
    const [code] = await closed;
    assert.equal(code, 1009);
    const healthy = await connect(t, url);
    const received = once(healthy, 'message');
    relay.broadcast({ text: 'ok' });
    assert.equal(JSON.parse((await received)[0]).text, 'ok');
});

test('reports an occupied port and can close after a failed listen', async t => {
    const { port } = await setup(t);
    const second = createRelayServer({ logger: { error() {} } });
    t.after(() => second.close());
    await assert.rejects(second.listen(port, '127.0.0.1'), { code: 'EADDRINUSE' });
    await second.close();
});
