// СБОРКА ДЛЯ ПЛОЩАДКИ (docs/ARCHITECTURE.md, раздел 37): отдельная копия игры в dist/<площадка>/ и архив
// dist/<площадка>-b<BUILD>.zip. Игра на своём сайте (GitHub Pages, ветка main) — это сам репозиторий, её не собирают.
//
// Запуск:  node dev/build.js yandex          (npm run build:yandex)
//
// Что делает:
//   1. берёт страницу, стили, все модули из js/modules.json (новый файл — node dev/deps.js --write), звуки, музыку
//      и значки — и ничего из dev/, docs/, sw.js, manifest;
//   2. кладёт platforms/<площадка>/platform.js на место js/core/platform.js — сверив, что экспорты те же;
//   3. переделывает страницу правилом площадки (platforms/<площадка>/build.js: html) и проверяет её (check);
//   4. проверяет имена (латиница, без пробелов), размер (maxBytes) и что каждый модуль на месте;
//   5. пакует архив (index.html — в корне).
const fs = require('fs');
const path = require('path');
const { writeZip } = require('./zip.js');

const ROOT = path.join(__dirname, '..');
const name = process.argv[2];
if (!name || !/^[a-z0-9_-]+$/.test(name)) {
  console.error('Какую площадку собрать? node dev/build.js yandex');
  process.exit(2);
}
const PDIR = path.join(ROOT, 'platforms', name);
if (!fs.existsSync(path.join(PDIR, 'build.js'))) {
  console.error(`Нет площадки «${name}»: нужна папка platforms/${name}/ с build.js и platform.js`);
  process.exit(2);
}
const cfg = require(path.join(PDIR, 'build.js'));
const OUT = path.join(ROOT, 'dist', name);
const errors = [];
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(ROOT, p));

// ---------- что войдёт ----------
const modules = JSON.parse(read('js/modules.json'));
const files = new Map(); // путь в сборке → Buffer
const add = (p, data = read(p)) => {
  if (cfg.skip && cfg.skip(p)) return;
  files.set(p, data);
};
for (const m of modules) {
  if (!fs.existsSync(path.join(ROOT, m))) errors.push(`модуля из js/modules.json нет: ${m}`);
  else add(m);
}
add('js/modules.json');
add('css/style.css');
(function walk(dir) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = dir + '/' + e.name;
    if (e.isDirectory()) walk(p);
    else add(p);
  }
})('assets');

// ---------- платформа ----------
const exportsOf = (text) =>
  [...text.matchAll(/^export\s+(?:const|let|function|async function)\s+(\w+)/gm)].map((m) => m[1]).sort();
const webPlatform = read('js/core/platform.js').toString();
const own = fs.readFileSync(path.join(PDIR, 'platform.js'));
const a = exportsOf(webPlatform).join(','),
  b = exportsOf(own.toString()).join(',');
if (a !== b)
  errors.push(`platforms/${name}/platform.js: экспорты не как у js/core/platform.js\n  нужно: ${a}\n  есть:  ${b}`);
if (/^import\s/m.test(own.toString())) errors.push(`platforms/${name}/platform.js: ничего не импортирует (слой core)`);
files.set('js/core/platform.js', own);

// ---------- страница ----------
const html = cfg.html(read('index.html').toString());
files.set('index.html', Buffer.from(html, 'utf8'));
if (cfg.check) for (const e of cfg.check(html)) errors.push('index.html: ' + e);

// ---------- проверки ----------
let total = 0;
for (const [p, data] of files) {
  total += data.length;
  if (!/^[A-Za-z0-9._\-/]+$/.test(p)) errors.push(`имя файла не латиницей или с пробелом: ${p}`);
}
if (cfg.maxBytes && total > cfg.maxBytes)
  errors.push(`сборка ${(total / 1048576).toFixed(1)} МБ — больше ${(cfg.maxBytes / 1048576).toFixed(0)} МБ`);
if (errors.length) {
  console.error(`Сборка «${cfg.name}» не собрана:\n- ` + errors.join('\n- '));
  process.exit(1);
}

// ---------- запись ----------
fs.rmSync(OUT, { recursive: true, force: true });
for (const [p, data] of files) {
  const f = path.join(OUT, p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
}
const BUILD = /BUILD\s*=\s*(\d+)/.exec(read('js/data/build.js').toString())[1];
const zip = path.join(ROOT, 'dist', `${name}-b${BUILD}.zip`);
const sorted = [...files.keys()].sort((x, y) =>
  x === 'index.html' ? -1 : y === 'index.html' ? 1 : x.localeCompare(y),
);
writeZip(
  zip,
  sorted.map((p) => ({ name: p, data: files.get(p) })),
);
console.log(
  `Сборка «${cfg.name}» (BUILD ${BUILD}): ${files.size} файлов, ${(total / 1048576).toFixed(1)} МБ → ${rel(OUT)}/\n` +
    `Архив: ${rel(zip)} (${(fs.statSync(zip).size / 1048576).toFixed(1)} МБ)`,
);
