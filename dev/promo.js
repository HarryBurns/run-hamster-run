// МАТЕРИАЛЫ ДЛЯ ПЛОЩАДКИ (docs/YANDEX.md, «Материалы для консоли»): обложка, скриншоты и видео — снимаются с собранной
// игры (dist/<площадка>/, как её увидит игрок; SDK — поддельный, как в dev/smoke_yandex.js).
//
//   npm run build:yandex && node dev/promo.js                  — всё: обложка, скриншоты, видео (5–10 минут)
//   node dev/promo.js cover | shots | video                     — что-то одно (можно через запятую)
//   PROMO_SRC=dist/yandex PROMO_OUT=dist/yandex-promo — откуда и куда (по умолчанию так);
//   PROMO_SCENES=newyear,dive — переснять только эти скриншоты
//
// Что получается (требования Яндекса — https://yandex.ru/dev/games/doc/ru/console/add-new-game/draft):
//   cover.png            — обложка 800×470 (не скриншот: берег с заставки, героиня с друзьями и название);
//   cover-1560x520.png   — обложка на витрину (необязательная);
//   desktop-N.jpg        — скриншоты 16:9, 1920×1080 (компьютер);
//   mobile-N.jpg         — скриншоты 9:16, 1080×1920 (телефон стоя);
//   video.mp4            — горизонтальное видео 16:9, 1920×1080, H.264 + AAC, около 26 с (не больше 28).
// Видео снимается кадр за кадром на остановленных часах (dev/promo_clock.js) — ровно 30 кадров в секунду, сколько
// бы ни снимался каждый; сжимает сам Chromium (WebCodecs), MP4 собирает dev/mp4.js. Музыка — «Kalimba Relaxation
// Music» (Kevin MacLeod, CC0 — без условий, подпись в ролике не нужна).
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const lib = require('./lib.js');
const CLOCK = require('./promo_clock.js');
const mp4 = require('./mp4.js');

const ROOT = path.join(__dirname, '..');
const SRC = path.resolve(ROOT, process.env.PROMO_SRC || 'dist/yandex');
const OUT = path.resolve(ROOT, process.env.PROMO_OUT || 'dist/yandex-promo');
const PORT = +(process.env.PROMO_PORT || 8792);
const BASE = `http://localhost:${PORT}`;
const WHAT = (process.argv[2] || 'cover,shots,video').split(',');
const FPS = 30;
const MUSIC = 'assets/audio/music/kalimba_relaxation.mp3';

const FAKE_SDK = `window.YaGames = { init: () => Promise.resolve({
  features: { LoadingAPI: { ready() {} }, GameplayAPI: { start() {}, stop() {} } },
  on() {}, off() {}, environment: { i18n: { lang: 'ru' }, app: { id: 'promo' } } }) };`;
// подсказки сверху (toasts) — живые и меняются; на снимках и в ролике их нет
const CLEAN = '#toasts { display: none !important; }';

// друзья героини на обложке и в конце ролика: x, y — доли окна, s — размер (при высоте окна 752)
const FRIENDS = [
  { id: 'bob', x: 0.67, y: 0.86, s: 1.9, dir: -1 },
  { id: 'zefirka', x: 0.79, y: 0.92, s: 2.0, dir: -1, happy: true },
  { id: 'ponchik', x: 0.9, y: 0.85, s: 1.85, dir: -1 },
];
const VIDEO_FRIENDS = FRIENDS;

// Кодировщик ролика — в отдельной странице браузера: WebCodecs (H.264 и AAC) и переходы между сценами.
const ENCODER = `(() => {
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const E = (window.__enc = { chunks: { video: [], audio: [] }, vdesc: null, adesc: null, err: null, n: 0, last: null, order: true, lastTs: -1 });
  E.init = async (w, h, fps) => {
    E.w = w; E.h = h; E.fps = fps;
    E.c = new OffscreenCanvas(w, h); E.x = E.c.getContext('2d');
    E.enc = new VideoEncoder({
      output: (ch, md) => {
        if (md && md.decoderConfig && md.decoderConfig.description) E.vdesc = new Uint8Array(md.decoderConfig.description);
        const b = new Uint8Array(ch.byteLength); ch.copyTo(b);
        if (ch.timestamp <= E.lastTs) E.order = false;
        E.lastTs = ch.timestamp;
        E.chunks.video.push({ b, key: ch.type === 'key' });
      },
      error: (e) => (E.err = String(e)),
    });
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
      const cfg = { codec, width: w, height: h, bitrate: 12e6, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' };
      if ((await VideoEncoder.isConfigSupported(cfg)).supported) { E.enc.configure(cfg); return codec; }
    }
    throw new Error('нет кодировщика H.264');
  };
  const FADE = 9; // кадров перехода
  E.add = async (b, fade) => {
    if (E.err) throw new Error(E.err);
    const img = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + b)).blob());
    if (fade) { E.from = E.last; E.k = 0; }
    E.x.globalAlpha = 1;
    E.x.drawImage(img, 0, 0, E.w, E.h);
    if (E.from && E.k < FADE) {
      E.k++;
      E.x.globalAlpha = 1 - E.k / (FADE + 1);
      E.x.drawImage(E.from, 0, 0);
      E.x.globalAlpha = 1;
    }
    E.last = img;
    const f = new VideoFrame(E.c, { timestamp: Math.round((E.n * 1e6) / E.fps), duration: Math.round(1e6 / E.fps) });
    E.enc.encode(f, { keyFrame: E.n % (E.fps * 2) === 0 });
    f.close();
    E.n++;
    while (E.enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 5));
  };
  E.finish = async () => {
    await E.enc.flush();
    if (E.err) throw new Error(E.err);
    return { count: E.chunks.video.length, desc: b64(E.vdesc), order: E.order };
  };
  // музыка: первые secs секунд, плавно в начале и в конце
  E.audio = async (url, secs) => {
    const sr = 48000, len = Math.ceil(secs * sr);
    const ac = new OfflineAudioContext(2, len, sr);
    const src = ac.createBufferSource();
    src.buffer = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
    const g = ac.createGain();
    g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(0.9, 0.5);
    g.gain.setValueAtTime(0.9, secs - 2); g.gain.linearRampToValueAtTime(0, secs);
    src.connect(g).connect(ac.destination); src.start(0);
    const buf = await ac.startRendering();
    const enc = new AudioEncoder({
      output: (ch, md) => {
        if (md && md.decoderConfig && md.decoderConfig.description) E.adesc = new Uint8Array(md.decoderConfig.description);
        const b = new Uint8Array(ch.byteLength); ch.copyTo(b); E.chunks.audio.push({ b });
      },
      error: (e) => (E.err = String(e)),
    });
    enc.configure({ codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: 2, bitrate: 128000 });
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    for (let i = 0; i < len; i += 1024) {
      const n = Math.min(1024, len - i), d = new Float32Array(n * 2);
      d.set(L.subarray(i, i + n), 0); d.set(R.subarray(i, i + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i * 1e6) / sr), data: d });
      enc.encode(ad); ad.close();
    }
    await enc.flush();
    if (E.err) throw new Error(E.err);
    return { count: E.chunks.audio.length, desc: b64(E.adesc), sampleRate: sr };
  };
  E.take = (kind, i, n) => E.chunks[kind].slice(i, i + n).map((c) => ({ b: b64(c.b), key: !!c.key }));
})();`;

// ---------- PNG без прозрачности (24 бита на точку — как просит площадка) ----------
function png24(w, h, rgba) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4,
        o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = rgba[i];
      raw[o + 1] = rgba[i + 1];
      raw[o + 2] = rgba[i + 2];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // бит на канал
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

(async () => {
  if (!fs.existsSync(path.join(SRC, 'index.html'))) {
    console.error(`Нет сборки в ${SRC}: сначала npm run build:yandex`);
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const server = spawn(process.execPath, [path.join(__dirname, 'serve.js'), String(PORT), SRC], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch();
  const problems = [];

  /** Новое окно браузера с игрой: w×h точек CSS, dpr — во сколько раз крупнее снимок. */
  async function open(w, h, dpr, o = {}) {
    const context = await browser.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: dpr,
      hasTouch: !!o.touch,
      isMobile: !!o.touch,
    });
    await context.route('**/sdk.js', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_SDK }));
    await context.addInitScript(CLOCK);
    await context.addInitScript(() => {
      window.__fastToasts = true;
      window.AudioContext = window.webkitAudioContext = undefined; // без звука: в ролике своя музыка
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => problems.push(`${o.tag || ''}: ${e.message}`));
    const ev = (fn, arg) => page.evaluate(fn, arg);
    const L = lib({ page, ev, wait: (ms) => page.waitForTimeout(ms), tag: o.tag || 'promo' });
    await page.goto(BASE + '/index.html');
    await page.waitForSelector('#title');
    const P = { page, ev, L, context, w, h, dpr };
    /** Новая игра летом, 11 утра, солнце; героиня в шляпе и платье в полоску (как на заставке). */
    P.start = async (o2 = {}) => {
      await L.fresh({ minutes: o2.minutes ?? 11 * 60, weather: 'sun', dayFlags: true });
      await ev(() => {
        const d = window.__dev;
        d.actions.mutate((s) => {
          for (const id of ['sunhat', 'dress_sea']) if (!s.clothes.includes(id)) s.clothes.push(id);
          s.look.outfit = { ...s.look.outfit, head: 'sunhat', body: 'dress_sea', acc: null };
          s.wxStrong = '';
        });
        d.emit('look');
        d.emit('hud');
      });
      await page.addStyleTag({ content: CLEAN });
    };
    P.wait = (ms) => page.waitForTimeout(ms);
    /** Пройти клавишей ms миллисекунд (живые часы). */
    P.walk = async (key, ms) => {
      await page.keyboard.down(key);
      await page.waitForTimeout(ms);
      await page.keyboard.up(key);
    };
    P.close = () => context.close();
    return P;
  }

  // ---------------- обложка ----------------
  /**
   * Берег с заставки без кнопок (окно игр скрыто, но место за ним остаётся — справа свободный песок), поверх —
   * друзья героини (рисунок жителей из игры) и название. Снимок окна W×H в 2 раза крупнее и уменьшение до размера.
   */
  async function titleCard(P, friends) {
    await P.ev(() => {
      if (window.__dev) window.__dev.G.state = null;
      localStorage.clear();
    });
    await P.page.reload();
    await P.page.waitForSelector('#title');
    await P.page.addStyleTag({ content: '#title .t-menu, #title .t-town { visibility: hidden !important; }' });
    await P.wait(1500);
    await P.ev(async (friends) => {
      const H = await import(new URL('js/art/hamster.js', location).href);
      const LK = await import(new URL('js/data/looks.js', location).href);
      const cv = document.createElement('canvas'),
        dpr = devicePixelRatio,
        W = innerWidth,
        Hh = innerHeight;
      cv.width = W * dpr;
      cv.height = Hh * dpr;
      cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
      document.querySelector('#title .t-scene').after(cv);
      const ctx = cv.getContext('2d');
      ctx.scale(dpr, dpr);
      for (const f of friends)
        H.drawHamster(ctx, f.x * W, f.y * Hh, (f.s * Hh) / 752, LK.npcLook(f.id), {
          time: 0.3,
          dir: f.dir,
          happy: f.happy,
        });
    }, friends);
  }
  async function cover(file, outW, outH, cssW, friends) {
    const cssH = Math.round((cssW * outH) / outW);
    const dpr = (outW * 2) / cssW;
    const P = await open(cssW, cssH, dpr, { tag: 'cover' });
    await titleCard(P, friends);
    await P.ev(() => window.__clock.freeze());
    const shot = await P.page.screenshot({ type: 'png' });
    // уменьшить в браузере (мягко) и забрать точки
    const px = await P.ev(
      async ([b64, w, h]) => {
        const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob(), {
          resizeWidth: w,
          resizeHeight: h,
          resizeQuality: 'high',
        });
        const c = new OffscreenCanvas(w, h),
          x = c.getContext('2d');
        x.drawImage(img, 0, 0);
        return Array.from(x.getImageData(0, 0, w, h).data);
      },
      [shot.toString('base64'), outW, outH],
    );
    fs.writeFileSync(path.join(OUT, file), png24(outW, outH, Uint8Array.from(px)));
    console.log(`  ${file} — ${outW}×${outH}`);
    await P.close();
  }

  // ---------------- скриншоты ----------------
  // сцены: setup(P) — приготовить кадр (живые часы); у каждой своя новая игра
  const SCENES = {
    villa: async (P) => {
      await P.start();
      await P.ev(() => window.__dev.villaAt(1, 520));
      await P.wait(1500);
    },
    square: async (P) => {
      await P.start();
      await P.L.go('world');
      await P.L.teleport(50, 22);
      await P.wait(2500);
    },
    beach: async (P) => {
      await P.start({ minutes: 12 * 60 });
      await P.L.go('world');
      await P.L.teleport(40, 48);
      await P.wait(2500);
    },
    dive: async (P) => {
      await P.start();
      await P.L.go('world');
      await P.L.teleport(40, 65);
      await P.wait(800);
      await P.ev(() => window.__dev.World.dive());
      await P.wait(1200);
      await P.page.keyboard.down('ArrowDown');
      await P.wait(5000);
      await P.page.keyboard.up('ArrowDown');
      await P.wait(600);
    },
    forest: async (P) => {
      await P.start({ minutes: 10 * 60 });
      await P.L.toPlace('forest');
      await P.L.closeAll();
      await P.walk('ArrowUp', 700); // от звёздочки у входа — на тропинку
      await P.wait(1500);
    },
    jungle: async (P) => {
      await P.start();
      await P.L.toPlace('jungle');
      await P.L.closeAll();
      await P.walk('ArrowDown', 500);
      await P.walk('ArrowLeft', 900); // от звёздочки у причала — на песок
      await P.wait(1500);
    },
    chef: async (P) => {
      await P.start();
      await P.ev(() => {
        window.__dev.F.playMinigame('chef', { spot: 'pier' }); // без return: обещание ждёт конца игры
      });
      await P.L.mgGo();
      await P.wait(2500);
    },
    shop: async (P) => {
      await P.start();
      await P.L.go('world');
      await P.ev(() => {
        window.__dev.enterBuilding('mall_fashion');
      });
      await P.L.untilPanel();
      await P.page.click('.overlay .card');
      await P.wait(600);
    },
    newyear: async (P, minutes = 18 * 60 + 35) => {
      // канун вечера: жители в праздничных колпаках собираются у ёлки, сумерки ещё светлые
      await P.start();
      await P.ev((m) => {
        window.__dev.holiday.to('newyear', 'day', 1, m);
        window.__dev.weather('sun');
      }, minutes);
      await P.ev(() => {
        const d = window.__dev;
        d.actions.mutate((s) => {
          for (const id of ['beanie_red', 'jw_blue', 'scarf_yellow']) if (!s.clothes.includes(id)) s.clothes.push(id);
          s.look.outfit = { ...s.look.outfit, head: 'beanie_red', body: 'jw_blue', acc: 'scarf_yellow' };
        });
        d.emit('look');
      });
      await P.L.go('world');
      await P.L.teleport(50, 22); // у фонтана, рядом с толпой у ёлки — героиню видно
      await P.wait(3000);
    },
  };

  // PROMO_SCENES=newyear,dive — переснять только эти (номера в именах файлов — прежние)
  const ONLY = process.env.PROMO_SCENES ? process.env.PROMO_SCENES.split(',') : null;
  async function shots(kind, list, w, h, dpr, touch) {
    for (const [i, name] of list.entries()) {
      if (ONLY && !ONLY.includes(name)) continue;
      const P = await open(w, h, dpr, { tag: kind + ':' + name, touch });
      try {
        await SCENES[name](P);
        await P.ev(() => window.__clock.freeze());
        const file = `${kind}-${i + 1}-${name}.jpg`;
        await P.page.screenshot({ path: path.join(OUT, file), type: 'jpeg', quality: 92 });
        console.log(`  ${file} — ${w * dpr}×${h * dpr}`);
      } catch (e) {
        problems.push(`${kind}:${name}: ${e.message.split('\n')[0]}`);
      }
      await P.close();
    }
  }

  try {
    if (WHAT.includes('cover')) {
      console.log('Обложка…');
      await cover('cover.png', 800, 470, 1280, FRIENDS);
      await cover('cover-1560x520.png', 1560, 520, 1560, [
        { id: 'myata', x: 0.6, y: 0.9, s: 1.5, dir: -1 },
        { id: 'bob', x: 0.7, y: 0.86, s: 1.5, dir: -1 },
        { id: 'zefirka', x: 0.8, y: 0.92, s: 1.6, dir: -1, happy: true },
        { id: 'ponchik', x: 0.9, y: 0.86, s: 1.5, dir: -1 },
      ]);
    }
    if (WHAT.includes('shots')) {
      console.log('Скриншоты…');
      await shots(
        'desktop',
        ['villa', 'square', 'dive', 'forest', 'jungle', 'chef', 'shop', 'newyear'],
        1280,
        720,
        1.5,
      );
      await shots('mobile', ['square', 'villa', 'dive', 'jungle'], 432, 768, 2.5, true);
    }
    if (WHAT.includes('video')) {
      console.log('Видео…');
      await video();
    }
  } finally {
    await browser.close();
    server.kill();
  }
  if (problems.length) console.log('\nЗАМЕЧАНИЯ:\n' + problems.join('\n'));
  console.log(`\nГотово: ${path.relative(ROOT, OUT)}`);

  // ---------------- видео ----------------
  /**
   * Ролик из коротких сцен (каждая — своя новая игра): приготовить сцену на живых часах, остановить их и снимать кадр
   * за кадром, двигая часы на 1/30 с; по ходу — нажатия клавиш (steps: { at: секунда, do(P) }). Сцены сменяются
   * мягким переходом (последний кадр прошлой тает поверх новой). В конце — заставка с названием и друзьями.
   */
  async function video() {
    const W = 1280,
      H = 720,
      DPR = 1.5;
    const encPage = await (await browser.newContext()).newPage();
    encPage.on('pageerror', (e) => problems.push('кодировщик: ' + e.message));
    await encPage.goto(BASE + '/promo-encoder'); // пустая страница того же адреса (WebCodecs — только на https/localhost)
    await encPage.addScriptTag({ content: ENCODER });
    const codec = await encPage.evaluate(([w, h, fps]) => window.__enc.init(w, h, fps), [W * DPR, H * DPR, FPS]);
    let frames = 0;
    const down = (k) => (P) => P.page.keyboard.down(k);
    const up = (k) => (P) => P.page.keyboard.up(k);

    async function clip(name, secs, setup, steps = []) {
      const P = await open(W, H, DPR, { tag: 'видео:' + name });
      await setup(P);
      await P.ev(() => window.__clock.freeze());
      const n = Math.round(secs * FPS);
      const todo = steps.map((s) => ({ ...s }));
      for (let i = 0; i < n; i++) {
        for (const s of todo) if (!s.done && i / FPS >= s.at) ((s.done = true), await s.do(P));
        const jpg = await P.page.screenshot({ type: 'jpeg', quality: 92 });
        await encPage.evaluate(
          ([b, fade]) => window.__enc.add(b, fade),
          [jpg.toString('base64'), i === 0 && frames > 0],
        );
        await P.ev((ms) => window.__clock.run(ms), 1000 / FPS);
        frames++;
      }
      await P.close();
      console.log(`  ${name}: ${secs} с`);
    }

    await clip(
      'площадь',
      3.8,
      async (P) => {
        await P.start();
        await P.L.go('world');
        await P.L.teleport(45, 20);
        await P.wait(2000);
      },
      [
        { at: 0.1, do: down('ArrowRight') },
        { at: 1.6, do: down('ArrowDown') },
        { at: 2.6, do: up('ArrowDown') },
      ],
    );
    await clip(
      'под водой',
      4.2,
      async (P) => {
        await P.start();
        await P.L.go('world');
        await P.L.teleport(40, 65);
        await P.wait(1500);
        await P.ev(() => window.__dev.World.dive());
        await P.wait(1000);
      },
      [
        { at: 0, do: down('ArrowDown') },
        { at: 2.6, do: up('ArrowDown') },
        { at: 2.6, do: down('ArrowRight') },
      ],
    );
    await clip(
      'лес',
      3.6,
      async (P) => {
        await P.start({ minutes: 10 * 60 });
        await P.L.toPlace('forest');
        await P.L.closeAll();
        await P.wait(1500);
      },
      [{ at: 0.1, do: down('ArrowUp') }],
    );
    await clip(
      'вилла',
      3.2,
      async (P) => {
        await P.start();
        await P.ev(() => window.__dev.villaAt(1, 330));
        await P.wait(1200);
      },
      [{ at: 0.2, do: down('ArrowRight') }],
    );
    await clip(
      'джунгли',
      3.4,
      async (P) => {
        await P.start();
        await P.L.toPlace('jungle');
        await P.L.closeAll();
        await P.walk('ArrowDown', 500);
        await P.wait(1000);
      },
      [{ at: 0.1, do: down('ArrowLeft') }],
    );
    await clip(
      'Новый год',
      3.8,
      async (P) => {
        await SCENES.newyear(P);
      },
      [
        { at: 0.2, do: down('ArrowLeft') },
        { at: 1.4, do: up('ArrowLeft') },
      ],
    );
    await clip('заставка', 3.2, async (P) => {
      await titleCard(P, VIDEO_FRIENDS);
      await P.wait(500);
    });

    const v = await encPage.evaluate(() => window.__enc.finish());
    console.log(`  музыка…`);
    const a = await encPage.evaluate(
      ([url, secs]) => window.__enc.audio(url, secs),
      [BASE + '/' + MUSIC, frames / FPS],
    );
    const take = async (kind, n) => {
      const out = [];
      for (let i = 0; i < n; i += 50)
        out.push(...(await encPage.evaluate(([k, i]) => window.__enc.take(k, i, 50), [kind, i])));
      return out.map((c) => ({ data: Buffer.from(c.b, 'base64'), key: c.key, dur: c.dur }));
    };
    const vs = await take('video', v.count),
      as = await take('audio', a.count);
    const file = mp4.mux({
      video: {
        width: W * DPR,
        height: H * DPR,
        timescale: FPS * 1000,
        description: Buffer.from(v.desc, 'base64'),
        samples: vs.map((s) => ({ ...s, dur: 1000 })),
      },
      audio: {
        sampleRate: a.sampleRate,
        channels: 2,
        bitrate: 128000,
        description: Buffer.from(a.desc, 'base64'),
        samples: as.map((s) => ({ ...s, dur: 1024 })),
      },
    });
    fs.writeFileSync(path.join(OUT, 'video.mp4'), file);
    console.log(
      `  video.mp4 — ${W * DPR}×${H * DPR}, ${(frames / FPS).toFixed(1)} с, ${codec}, ${(file.length / 1048576).toFixed(1)} МБ` +
        (v.order ? '' : ' (ВНИМАНИЕ: кадры не по порядку)'),
    );
    await encPage.context().close();
  }
})();
