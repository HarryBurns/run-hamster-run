// Сервер для разработки: раздаёт корень репозитория как GitHub Pages (статика, без сборки).
// Запуск:  node dev/serve.js [порт] [папка]     (по умолчанию 8765 и корень репозитория; npm run serve)
//
// Зачем свой, а не «python -m http.server»: у питоновского очередь входящих соединений — 5, и под нагрузкой полного
// автотеста (SMOKE_SIZE=parallel: два браузера, у игры ~280 модулей) Windows отвечает на лишние соединения
// ERR_CONNECTION_REFUSED — шаги падают пачками с самого начала. Этот — на Node, без зависимостей, с длинной очередью.
// Только для своего компьютера: слушает 127.0.0.1 и ::1 (localhost), отдаёт файлы только изнутри папки.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = +(process.argv[2] || process.env.PORT || 8765);
const ROOT = path.resolve(process.argv[3] || path.join(__dirname, '..'));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
};

function serve(req, res) {
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch (e) {
    res.writeHead(400).end();
    return;
  }
  let file = path.join(ROOT, rel);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) {
      if (!rel.endsWith('/')) {
        res.writeHead(301, { Location: rel + '/' }).end();
        return;
      }
      file = path.join(file, 'index.html');
    }
    fs.stat(file, (err2, st2) => {
      if (err2 || !st2.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
        return;
      }
      // заголовки кэша — как у python -m http.server (только Last-Modified и ответ 304): с «Cache-Control: no-cache»
      // service worker при установке переспрашивает сервер о каждом из ~300 файлов, и шаг автотеста «без сети»
      // (dev/smoke_pwa.js) отключал сеть раньше, чем звуки попадали в кэш
      const mod = new Date(Math.floor(st2.mtimeMs / 1000) * 1000),
        since = Date.parse(req.headers['if-modified-since'] || '');
      if (since && mod.getTime() <= since) {
        res.writeHead(304).end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st2.size,
        'Last-Modified': mod.toUTCString(),
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(file).pipe(res);
    });
  });
}
// localhost бывает и 127.0.0.1, и ::1 — слушаем оба (второго может не быть: без IPv6 — не беда)
http
  .createServer(serve)
  .listen({ port: PORT, host: '127.0.0.1', backlog: 1024 }, () =>
    console.log(`Пушистая жизнь: http://localhost:${PORT}/  (папка ${ROOT})`),
  );
http
  .createServer(serve)
  .on('error', () => {})
  .listen({ port: PORT, host: '::1', backlog: 1024 });
