const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUBLIC_INDEX = path.join(PUBLIC_DIR, 'index.html');

const rooms = new Map();

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
};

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
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(data));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', chunk => {
            raw += chunk;
            if (raw.length > 1e6) {
                req.destroy();
                reject(new Error('Payload too large'));
            }
        });
        req.on('end', () => {
            try {
                resolve(raw ? JSON.parse(raw) : {});
            } catch (e) {
                reject(e);
            }
        });
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);

    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        });
        return res.end();
    }

    // Отдача главной страницы и статики из public/
    if (req.method === 'GET' || req.method === 'HEAD') {
        if (urlPath === '/' || urlPath === '/index.html') {
            return fs.readFile(PUBLIC_INDEX, 'utf8', (err, content) => {
                if (err) {
                    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
                    return res.end('Error loading public/index.html');
                }
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                return req.method === 'HEAD' ? res.end() : res.end(content);
            });
        }

        if (!urlPath.startsWith('/api/')) {
            const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
            const filePath = path.join(PUBLIC_DIR, safePath);
            if (filePath.startsWith(PUBLIC_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                const ext = path.extname(filePath).toLowerCase();
                const contentType = MIME_TYPES[ext] || 'application/octet-stream';
                res.writeHead(200, { 'Content-Type': contentType });
                return req.method === 'HEAD' ? res.end() : fs.createReadStream(filePath).pipe(res);
            }
        }
    }

    try {
        // Создание комнаты ведущим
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
                    name: String(body.hostName || 'Host').trim().slice(0, 24) || 'Host',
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

        // Операции с конкретной комнатой по 6-значному PIN
        const match = urlPath.match(/^\/api\/rooms\/(\d{6})(?:\/(join|start|progress|bots))?$/);
        if (match) {
            const pin = match[1];
            const action = match[2];
            const room = rooms.get(pin);

            if (!room) {
                return sendJson(res, 404, { error: 'Группа с таким PIN не найдена.' });
            }

            // Получение актуального состояния комнаты (polling из index.html)
            if (req.method === 'GET' && !action) {
                return sendJson(res, 200, room);
            }

            // Вход участника в лобби
            if (req.method === 'POST' && action === 'join') {
                if (room.status !== 'lobby') {
                    return sendJson(res, 400, { error: 'Квиз в этой группе уже запущен.' });
                }
                const body = await readBody(req);
                const playerId = genId();
                room.players.push({
                    id: playerId,
                    name: String(body.playerName || 'Player').trim().slice(0, 24) || 'Player',
                    isHost: false,
                    isParticipant: true,
                    correctCount: 0,
                    score: 0,
                    finished: false,
                    finishedAt: null
                });
                return sendJson(res, 200, { room, playerId });
            }

            // Добавление демо-ботов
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

            // Старт квиза ведущим
            if (req.method === 'POST' && action === 'start') {
                room.status = 'started';
                return sendJson(res, 200, room);
            }

            // Синхронизация прогресса и финальных очков игрока
            if (req.method === 'POST' && action === 'progress') {
                const body = await readBody(req);
                const p = room.players.find(x => x.id === body.playerId);
                if (p) {
                    p.correctCount = Number(body.correctCount || 0);
                    p.score = Number(body.score || 0);
                    if (body.finished && !p.finished) {
                        p.finished = true;
                        p.finishedAt = Date.now();
                    }
                }
                return sendJson(res, 200, room);
            }
        }

        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    } catch (e) {
        sendJson(res, 500, { error: 'Internal server error' });
    }
});

// Очистка комнат старше 6 часов
setInterval(() => {
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    for (const [pin, room] of rooms.entries()) {
        if (room.createdAt < cutoff) rooms.delete(pin);
    }
}, 30 * 60 * 1000).unref();

server.listen(PORT, '0.0.0.0', () => {
    console.log(`UK Quiz Server running on http://localhost:${PORT}`);
});