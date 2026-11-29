// Автотест СБОРКИ ДЛЯ ЯНДЕКС ИГР (docs/YANDEX.md, ARCHITECTURE — раздел 37): собранная игра из dist/yandex/ с поддельным
// SDK — он записывает вызовы игры и сам «показывает рекламу» (присылает game_api_pause / game_api_resume).
//
// Запуск:  npm run build:yandex && node dev/smoke_yandex.js          (npm run smoke:yandex — то и другое)
// Сервер поднимается сам (dev/serve.js на свободном порту, папка dist/yandex). Около минуты.
//
// Что проверяется: страница сборки (SDK до игры, нет manifest), LoadingAPI.ready — один раз и после заставки;
// GameplayAPI.start / stop — при входе в игру, паузе и возвращении (и не во время паузы площадки); пауза площадки —
// мир и часы стоят, звук молчит, мини-игра замирает; отпустила — всё идёт; нет «приложения на экран Домой», нет
// «Сохранить в файл» / «Загрузить из файла», в «Авторах» нет внешних ссылок; ошибок на странице нет.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const lib = require('./lib.js');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist', 'yandex');
const PORT = +(process.env.YA_PORT || 8791);
const BASE = `http://localhost:${PORT}`;

// поддельный SDK: те же имена, что у настоящего (https://yandex.ru/dev/games/doc/ru/sdk/sdk-about)
const FAKE_SDK = `
window.__ya = { calls: [], on: {}, fire(ev) { (this.on[ev] || []).forEach((f) => f()); } };
window.YaGames = {
  init: () => Promise.resolve({
    features: {
      LoadingAPI: { ready: () => __ya.calls.push('ready') },
      GameplayAPI: { start: () => __ya.calls.push('start'), stop: () => __ya.calls.push('stop') },
    },
    on: (ev, fn) => (__ya.on[ev] = __ya.on[ev] || []).push(fn),
    off() {},
    environment: { i18n: { lang: 'ru' }, app: { id: 'test' } },
  }),
};`;

(async () => {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('Нет сборки: сначала npm run build:yandex');
    process.exit(2);
  }
  const server = spawn(process.execPath, [path.join(__dirname, 'serve.js'), String(PORT), DIST], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.route('**/sdk.js', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_SDK }));
  await page.addInitScript(() => (window.__fastToasts = true));
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const wait = (ms) => page.waitForTimeout(ms);
  const L = lib({ page, ev, wait, tag: 'yandex' });
  const calls = () => ev(() => window.__ya.calls.slice());
  const fails = [];
  const step = async (name, fn) => {
    const before = errors.length;
    try {
      await fn();
      if (errors.length > before) throw new Error('ошибки на странице: ' + errors.slice(before).join(' | '));
      console.log('ok   ' + name);
    } catch (e) {
      fails.push(name + ': ' + e.message.split('\n')[0]);
      console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]);
    }
  };
  const expect = (ok, msg, data) => {
    if (!ok) throw new Error(msg + (data !== undefined ? ': ' + JSON.stringify(data) : ''));
  };

  try {
    await page.goto(BASE + '/index.html');
    await page.waitForSelector('#title');

    await step('страница сборки: SDK до игры, без manifest и service worker', async () => {
      const html = await (await page.request.get(BASE + '/index.html')).text();
      expect(html.indexOf('<script src="/sdk.js"></script>') < html.indexOf('js/main.js'), 'SDK не раньше игры');
      expect(!/rel="manifest"/.test(html), 'на странице manifest');
      expect((await page.request.get(BASE + '/sw.js')).status() === 404, 'в сборке есть sw.js');
      expect((await page.request.get(BASE + '/dev/smoke.js')).status() === 404, 'в сборке есть dev/');
      const sw = await ev(
        () => navigator.serviceWorker && navigator.serviceWorker.getRegistrations().then((r) => r.length),
      );
      expect(!sw, 'поставлен service worker', sw);
    });

    await step('LoadingAPI.ready — один раз, когда заставка на экране', async () => {
      await L.until(() => window.__ya.calls.includes('ready'), undefined, { timeout: 5000 });
      await wait(500);
      const c = await calls();
      expect(c.filter((q) => q === 'ready').length === 1, 'ready не один раз', c);
      expect(!c.includes('start'), 'на заставке игра «идёт» (GameplayAPI.start)', c);
    });

    await step('заставка: нет «Как приложение» и «Загрузить из файла»', async () => {
      expect(!(await ev(() => !!document.querySelector('[data-act=install], .inst-open'))), 'кнопка «Как приложение»');
      expect(
        !(await ev(() => !!document.querySelector('[data-act=import], .t-import'))),
        'кнопка «Загрузить из файла»',
      );
    });

    await step('новая игра — GameplayAPI.start; пауза (окно без фокуса) — stop; вернулась — start', async () => {
      await L.fresh();
      await L.until(() => window.__ya.calls.slice(-1)[0] === 'start', undefined, { timeout: 3000 });
      await ev(() => {
        window.__dev.F.pauseAuto(true);
        window.dispatchEvent(new Event('blur'));
      });
      await L.until(() => window.__ya.calls.slice(-1)[0] === 'stop', undefined, { timeout: 3000 });
      await ev(() => window.dispatchEvent(new Event('focus')));
      await L.until(() => window.__ya.calls.slice(-1)[0] === 'start', undefined, { timeout: 3000 });
      await ev(() => window.__dev.F.pauseAuto(false));
    });

    await step(
      'пауза площадки (реклама): мир и часы стоят, звук молчит, вызовов нет; отпустила — всё идёт',
      async () => {
        await page.mouse.click(640, 400); // первое нажатие разрешает звук
        await L.until(() => window.__dev.Audio.debugAudio().ctx === 'running', undefined, { timeout: 3000 });
        const n0 = (await calls()).length;
        await ev(() => window.__ya.fire('game_api_pause'));
        await wait(300);
        const p = await ev(() => ({ ...window.__dev.F.pauseInfo(), ctx: window.__dev.Audio.debugAudio().ctx }));
        expect(p.world && p.why === 'platform', 'мир не встал', p);
        expect(p.ctx === 'suspended', 'звук не замолчал', p);
        const m0 = await ev(() => window.__dev.G.state.minutes);
        await wait(1300);
        expect((await ev(() => window.__dev.G.state.minutes)) === m0, 'часы идут во время рекламы');
        await page.mouse.click(640, 400); // нажатие во время рекламы паузу не снимает
        expect((await ev(() => window.__dev.F.pauseInfo().world)) === true, 'нажатие сняло паузу площадки');
        expect((await calls()).length === n0, 'во время паузы площадки игра звала GameplayAPI', await calls());
        await ev(() => window.__ya.fire('game_api_resume'));
        await wait(300);
        const q = await ev(() => ({ ...window.__dev.F.pauseInfo(), ctx: window.__dev.Audio.debugAudio().ctx }));
        expect(!q.on && q.ctx === 'running', 'после рекламы игра не пошла', q);
        await wait(1300);
        expect((await ev(() => window.__dev.G.state.minutes)) > m0, 'после рекламы часы стоят');
        // окно игры потеряло фокус (нажали на Яндекс вокруг игры) — звук молчит (требование 1.3); вернулся — играет
        await ev(() => window.dispatchEvent(new Event('blur')));
        await wait(200);
        expect((await ev(() => window.__dev.Audio.debugAudio().ctx)) === 'suspended', 'без фокуса звук играет');
        await ev(() => window.dispatchEvent(new Event('focus')));
        await wait(200);
        const f = await ev(() => ({ ...window.__dev.F.pauseInfo(), ctx: window.__dev.Audio.debugAudio().ctx }));
        expect(!f.world && f.ctx === 'running', 'фокус вернулся — игра стоит или молчит', f);
      },
    );

    await step('мини-игра замирает на паузе площадки и идёт дальше', async () => {
      await ev(() => {
        window.__dev.F.playMinigame('swim');
      });
      await L.until(() => !!document.querySelector('#mg [data-act="start"]'), undefined, { timeout: 5000 });
      await page.click('#mg [data-act="start"]');
      await wait(700);
      const stamp = () => ev(() => document.querySelector('#mg canvas').toDataURL());
      await ev(() => window.__ya.fire('game_api_pause'));
      await wait(200);
      const a = await stamp();
      await wait(700);
      const b = await stamp();
      await ev(() => window.__ya.fire('game_api_resume'));
      await wait(700);
      const c = await stamp();
      expect(a === b, 'мини-игра рисует кадры во время рекламы');
      expect(c !== b, 'после рекламы мини-игра стоит');
      await L.mgClose();
      await L.closeAll();
    });

    await step('«Мои игры»: нет «Сохранить в файл» и «Загрузить из файла»; «Авторы» — без внешних ссылок', async () => {
      await ev(() => {
        window.__dev.F.showCredits(); // без return: обещание окна Playwright передать не может (вкладка падает)
      });
      await L.untilPanel();
      const links = await ev(() => [...document.querySelectorAll('.overlay a[href]')].map((a) => a.href));
      expect(!links.length, 'в «Авторах» ссылки', links);
      await L.closeAll();
      await ev(() => {
        window.__dev.G.state = null;
      });
      await page.reload();
      await page.waitForSelector('#title');
      const mine = page.locator('#title button', { hasText: 'Мои игры' }).first();
      expect((await mine.count()) === 1, 'на заставке нет «Мои игры»');
      await mine.click();
      await L.untilPanel();
      await page.locator('.g-more').first().click();
      await wait(300);
      const t = await ev(() => document.querySelector('.overlay').textContent);
      expect(/Удалить игру/.test(t), '«⋯» у игры не открылось', t.slice(0, 300));
      expect(!/Сохранить в файл|Загрузить из файла|в файл/.test(t), '«Мои игры» предлагают файлы', t.slice(0, 300));
    });
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(fails.length ? `\nОШИБКИ:\n${fails.join('\n')}` : '\nВСЁ ХОРОШО (сборка для Яндекс Игр)');
  process.exit(fails.length ? 1 : 0);
})();
