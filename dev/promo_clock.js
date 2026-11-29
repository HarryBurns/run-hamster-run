// Часы для съёмки ролика (dev/promo.js): скрипт страницы, подставляется до загрузки игры (addInitScript).
// Два режима:
//   • «живые» (по умолчанию) — время идёт как обычно, всё работает, как у игрока (и помощники dev/lib.js, которые
//     ждут по-настоящему);
//   • «стоп-кадр» — __clock.freeze(): время стоит, кадры и таймеры идут только по __clock.run(мс) — ровно, кадр
//     за кадром (по 1/60 с), как бы медленно ни снимался каждый кадр. __clock.live() — снова живые, без скачка.
// Игровые часы, таймеры, requestAnimationFrame, performance.now и Date.now — все от этих часов.
module.exports = `(() => {
  const rNow = performance.now.bind(performance), rRaf = window.requestAnimationFrame.bind(window), rDate = Date.now;
  let now = rNow(), live = true, base = now, rbase = now, id = 1, rafs = [], frame = 0;
  const D0 = rDate() - now, timers = new Map();
  const cur = () => (live ? base + rNow() - rbase : now);
  performance.now = cur;
  Date.now = () => D0 + Math.floor(cur());
  window.setTimeout = (fn, ms = 0, ...a) => { const i = id++; timers.set(i, { at: cur() + Math.max(0, +ms || 0), fn, a }); return i; };
  window.setInterval = (fn, ms = 0, ...a) => { const i = id++; const every = Math.max(1, +ms || 0); timers.set(i, { at: cur() + every, fn, a, every }); return i; };
  window.clearTimeout = window.clearInterval = (i) => { timers.delete(i); };
  window.requestAnimationFrame = (fn) => { const i = id++; rafs.push({ i, fn }); return i; };
  window.cancelAnimationFrame = (i) => { rafs = rafs.filter((r) => r.i !== i); };
  const call = (fn, ...a) => { try { typeof fn === 'function' ? fn(...a) : 0; } catch (e) { console.error(e); } };
  const due = (lim) => {
    for (;;) {
      let best = null, bi = 0;
      for (const [i, t] of timers) if (t.at <= lim && (!best || t.at < best.at || (t.at === best.at && i < bi))) { best = t; bi = i; }
      if (!best) break;
      now = Math.max(now, best.at);
      if (best.every) best.at += best.every; else timers.delete(bi);
      call(best.fn, ...best.a);
    }
  };
  const paint = (t) => { now = t; frame++; const list = rafs; rafs = []; for (const r of list) call(r.fn, t); };
  const pump = () => {
    if (live) { const t = cur(); due(t); paint(t); }
    rRaf(pump);
  };
  rRaf(pump);
  window.__clock = {
    freeze() { if (live) { now = cur(); live = false; } },
    live() { if (!live) { base = now; rbase = rNow(); live = true; } },
    run(ms) {
      const end = now + ms;
      while (now + 1000 / 60 <= end + 1e-6) { const t = now + 1000 / 60; due(t); paint(t); }
      due(end); now = end;
    },
    get frame() { return frame; },
  };
})();`;
