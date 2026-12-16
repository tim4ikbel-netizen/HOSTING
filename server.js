const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC_INDEX = path.join(__dirname, 'public', 'index.html');

const rooms = new Map();

function genId() {
    return 'p_' + Math.random().toString(36).slice(2, 10);
}

function genPin() {
    let pin;
    do {
        pin = String(Math.floor(100000 + Math.random() * 900000));
    } while (rooms.has(pin));
    return pin;
}

function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', chunk => {
            raw += chunk;
            if (raw.length > 1e6) req.destroy();
        });
        req.on('end', () => {
            try { resolve(raw ? JSON.parse(raw) : {}); }
            catch (e) { reject(e); }
        });
    });
}

const server = http.createServer(async (req, res) => {
    const urlPath = req.url.split('?')[0];

    if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
        fs.readFile(PUBLIC_INDEX, 'utf8', (err, content) => {
            if (err) {
                res.writeHead(500);
                return res.end('Error loading index.html');
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(content);
        });
        return;
    }

    try {
        if (req.method === 'POST' && urlPath === '/api/rooms') {
            const body = await readBody(req);
            const pin = genPin();
            const playerId = genId();
            const room = {
                pin,
                status: 'lobby',
                questionIds: Array.isArray(body.questionIds) ? body.questionIds : [],
                createdAt: Date.now(),
                players: [{
                    id: playerId,
                    name: String(body.hostName || 'Host').slice(0, 24),
                    isHost: true,
                    isParticipant: body.hostIsPlaying !== false,
                    correctCount: 0,
                    score: 0,
                    finished: false,
                    finishedAt: null
                }]
            };
            rooms.set(pin, room);
            return sendJson(res, 200, { room, playerId });
        }

        const match = urlPath.match(/^\/api\/rooms\/(\d{6})(?:\/(join|start|progress|bots))?$/);
        if (match) {
            const pin = match[1];
            const action = match[2];
            const room = rooms.get(pin);
            if (!room) return sendJson(res, 404, { error: 'Группа с таким PIN не найдена.' });

            if (req.method === 'GET' && !action) {
                return sendJson(res, 200, room);
            }

            if (req.method === 'POST' && action === 'join') {
                if (room.status !== 'lobby') {
                    return sendJson(res, 400, { error: 'Квиз в этой группе уже запущен.' });
                }
                const body = await readBody(req);
                const playerId = genId();
                room.players.push({
                    id: playerId,
                    name: String(body.playerName || 'Player').slice(0, 24),
                    isHost: false,
                    isParticipant: true,
                    correctCount: 0,
                    score: 0,
                    finished: false,
                    finishedAt: null
                });
                return sendJson(res, 200, { room, playerId });
            }

            if (req.method === 'POST' && action === 'bots') {
                ['Alex (Bot)', 'Maria (Bot)', 'Dima (Bot)'].forEach(bn => {
                    if (!room.players.some(p => p.name === bn)) {
                        const correct = Math.floor(Math.random() * 5) + 5;
                        const botScore = Math.max(correct * 0.5, correct - (Math.random() > 0.5 ? 0.5 : 0));
                        room.players.push({
                            id: genId(),
                            name: bn,
                            isHost: false,
                            isBot: true,
                            isParticipant: true,
                            correctCount: correct,
                            score: Number(botScore.toFixed(1)),
                            finished: true,
                            finishedAt: Date.now() + Math.floor(Math.random() * 5000)
                        });
                    }
                });
                return sendJson(res, 200, room);
            }

            if (req.method === 'POST' && action === 'start') {
                room.status = 'started';
                return sendJson(res, 200, room);
            }

            if (req.method === 'POST' && action === 'progress') {
                const body = await readBody(req);
                const p = room.players.find(x => x.id === body.playerId);
                if (p) {
                    p.correctCount = Number(body.correctCount || 0);
                    p.score = Number(body.score || 0);
                    if (body.finished) {
                        p.finished = true;
                        p.finishedAt = Date.now();
                    }
                }
                return sendJson(res, 200, room);
            }
        }

        res.writeHead(404);
        res.end('Not found');
    } catch (e) {
        sendJson(res, 500, { error: 'Internal server error' });
    }
});

setInterval(() => {
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    for (const [pin, room] of rooms.entries()) {
        if (room.createdAt < cutoff) rooms.delete(pin);
    }
}, 30 * 60 * 1000);

server.listen(PORT, () => {
    console.log(`UK Quiz Server running on http://localhost:${PORT}`);
});
