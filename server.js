const { timingSafeEqual } = require('node:crypto');
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');

function createRelayServer({ token, logger = console, heartbeatMs = 30000, maxBufferedBytes = 1024 * 1024 } = {}) {
    let online = false;
    const status = () => ({ type: 'bot_status', online });
    const expected = token ? Buffer.from(`Bearer ${token}`) : null;
    const server = http.createServer((req, res) => {
        res.writeHead(online ? 200 : 503, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
        });
        res.end(online ? 'Le bot Livechat est réveillé !' : 'Le bot Discord est déconnecté.');
    });
    const wss = new WebSocketServer({
        server, maxPayload: 16 * 1024,
        verifyClient({ req }) {
            if (!expected) return true;
            const received = Buffer.from(req.headers.authorization || '');
            return received.length === expected.length && timingSafeEqual(received, expected);
        },
    });
    server.on('error', error => logger.error('Erreur du serveur HTTP :', error.message));
    wss.on('error', error => logger.error('Erreur du serveur WebSocket :', error.message));
    wss.on('connection', ws => {
        ws.isAlive = true;
        ws.on('pong', () => { ws.isAlive = true; });
        ws.on('error', error => logger.error('Erreur du client WebSocket :', error.message));
        broadcast(status(), [ws]);
    });
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (!ws.isAlive) { ws.terminate(); continue; }
            if (ws.readyState !== WebSocket.OPEN) continue;
            ws.isAlive = false;
            ws.ping(() => {});
        }
    }, heartbeatMs);
    heartbeat.unref();
    wss.on('close', () => clearInterval(heartbeat));

    function setOnline(value) {
        if (online === value) return;
        online = value;
        broadcast(status());
    }

    function broadcast(payload, clients = wss.clients) {
        const data = JSON.stringify(payload);
        const bytes = Buffer.byteLength(data);
        let queued = 0;
        for (const ws of clients) {
            if (ws.readyState !== WebSocket.OPEN) continue;
            if (ws.bufferedAmount + bytes > maxBufferedBytes) {
                ws.terminate();
                continue;
            }
            try {
                ws.send(data, error => {
                    if (error) {
                        logger.error('Échec d’envoi WebSocket :', error.message);
                        ws.terminate();
                    }
                });
                queued++;
            } catch (error) {
                logger.error('Échec d’envoi WebSocket :', error.message);
                ws.terminate();
            }
        }
        return queued;
    }

    function listen(port, host) {
        return new Promise((resolve, reject) => {
            const onError = error => { server.off('listening', onListening); reject(error); };
            const onListening = () => { server.off('error', onError); resolve(server.address()); };
            server.once('error', onError);
            server.once('listening', onListening);
            server.listen(port, host);
        });
    }

    let closePromise;
    function close() {
        if (!closePromise) closePromise = (async () => {
            clearInterval(heartbeat);
            for (const ws of wss.clients) ws.terminate();
            await new Promise(resolve => wss.close(resolve));
            await new Promise(resolve => {
                server.close(resolve);
                server.closeAllConnections();
            });
        })();
        return closePromise;
    }
    return { listen, close, broadcast, setOnline };
}

module.exports = { createRelayServer };
