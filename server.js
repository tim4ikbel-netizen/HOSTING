const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_INDEX = path.join(__dirname, 'public', 'index.html');
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

const rooms = new Map();

function genId() {
    return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
}

function genPin() {
    let pin;
    do {
        pin = String(Math.floor(100000 + Math.random() * 900000));
    } while (rooms.has(pin));
    return pin;
}

function sanitizeName(value, fallback) {
    const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
    return (cleaned || fallback).slice(0, 24);
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate'
    });
    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        let tooLarge = false;

        req.on('data', chunk => {
            if (tooLarge) return;
            raw += chunk;
            if (raw.length > 1e6) {
                tooLarge = true;
                req.destroy();
                reject(new Error('Payload too large'));
            }
        });

        req.on('end', () => {
            if (tooLarge) return;
            if (!raw.trim()) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (e) {
                const err = new Error('Invalid JSON body');
                err.statusCode = 400;
                reject(err);
            }
        });

        req.on('error', err => {
            if (!tooLarge) reject(err);
        });
    });
}

function serveIndexHtml(res) {
    fs.readFile(PUBLIC_INDEX, 'utf8', (err, content) => {
        if (err) {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('Error loading public/index.html');
        }
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache'
        });
        res.end(content);
    });
}

const server = http.createServer(async (req, res) => {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];

    if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
        return serveIndexHtml(res);
    }

    if (req.method === 'GET' && urlPath === '/healthz') {
        return sendJson(res, 200, { ok: true, uptime: process.uptime() });
    }

    try {
        if (req.method === 'POST' && urlPath === '/api/rooms') {
            const body = await readBody(req);
            const pin = genPin();
            const playerId = genId();
            const hostIsPlaying = body.hostIsPlaying !== false;
            const questionIds = Array.isArray(body.questionIds)
                ? body.questionIds.slice(0, 50)
                : [];

            const room = {
                pin,
                status: 'lobby',
                questionIds,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                players: [{
                    id: playerId,
                    name: sanitizeName(body.hostName, 'Host'),
                    isHost: true,
                    isParticipant: hostIsPlaying,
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

            if (!room) {
                return sendJson(res, 404, { error: 'Группа с таким PIN не найдена.' });
            }

            if (req.method === 'GET' && !action) {
                return sendJson(res, 200, room);
            }

            if (req.method === 'POST' && action === 'join') {
                if (room.status !== 'lobby') {
                    return sendJson(res, 400, { error: 'Квиз в этой группе уже запущен.' });
                }

                const body = await readBody(req);
                const playerId = genId();
                const player = {
                    id: playerId,
                    name: sanitizeName(body.playerName, 'Player'),
                    isHost: false,
                    isParticipant: true,
                    correctCount: 0,
                    score: 0,
                    finished: false,
                    finishedAt: null
                };

                room.players.push(player);
                room.updatedAt = Date.now();
                return sendJson(res, 200, { room, playerId });
            }

            if (req.method === 'POST' && action === 'bots') {
                const botNames = ['Alex (Bot)', 'Maria (Bot)', 'Dima (Bot)'];
                const maxQuestions = room.questionIds.length > 0 ? room.questionIds.length : 10;

                botNames.forEach((bn, idx) => {
                    if (!room.players.some(p => p.name === bn)) {
                        const correct = Math.min(
                            maxQuestions,
                            Math.max(1, Math.floor(Math.random() * Math.min(5, maxQuestions)) + Math.ceil(maxQuestions / 2))
                        );
                        const penalty = Math.random() > 0.5 ? 0.5 : 0;
                        const botScore = Math.max(correct * 0.5, correct - penalty);

                        room.players.push({
                            id: genId(),
                            name: bn,
                            isHost: false,
                            isBot: true,
                            isParticipant: true,
                            correctCount: correct,
                            score: Number(botScore.toFixed(1)),
                            finished: true,
                            finishedAt: Date.now() + idx * 1200 + Math.floor(Math.random() * 2000)
                        });
                    }
                });

                room.updatedAt = Date.now();
                return sendJson(res, 200, room);
            }

            if (req.method === 'POST' && action === 'start') {
                room.status = 'started';
                room.startedAt = Date.now();
                room.updatedAt = Date.now();
                return sendJson(res, 200, room);
            }

            if (req.method === 'POST' && action === 'progress') {
                const body = await readBody(req);
                const player = room.players.find(p => p.id === body.playerId);

                if (player) {
                    const nextCorrect = Number(body.correctCount);
                    const nextScore = Number(body.score);

                    if (Number.isFinite(nextCorrect) && nextCorrect >= 0) {
                        player.correctCount = Math.floor(nextCorrect);
                    }
                    if (Number.isFinite(nextScore) && nextScore >= 0) {
                        player.score = Number(nextScore.toFixed(2));
                    }
                    if (body.finished) {
                        player.finished = true;
                        if (!player.finishedAt) {
                            player.finishedAt = Date.now();
                        }
                    }
                    room.updatedAt = Date.now();
                }

                return sendJson(res, 200, room);
            }
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    } catch (err) {
        if (err && err.statusCode === 400) {
            return sendJson(res, 400, { error: 'Некорректный формат запроса.' });
        }
        console.error('Request error:', err);
        return sendJson(res, 500, { error: 'Internal server error' });
    }
});

const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - ROOM_TTL_MS;
    for (const [pin, room] of rooms.entries()) {
        const lastActivity = room.updatedAt || room.createdAt || 0;
        if (lastActivity < cutoff) {
            rooms.delete(pin);
        }
    }
}, 30 * 60 * 1000);

cleanupTimer.unref();

server.listen(PORT, () => {
    console.log(`UK Quiz Server running on http://localhost:${PORT}`);
});

function shutdown(signal) {
    console.log(`Received ${signal}, shutting down server...`);
    clearInterval(cleanupTimer);
    server.close(() => {
        process.exit(0);
    });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));