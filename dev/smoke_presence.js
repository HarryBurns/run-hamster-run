// Шаги автотеста: как житель приходит и уходит (движок поведения жителей, шаг 3 — js/engine/presence.js;
// docs/ARCHITECTURE.md, раздел 36). В кадре житель никогда не пропадает и не появляется «щелчком»: уходит ногами
// к двери своего дома или здания, куда идёт (отель), приходит оттуда же; пути нет — плавно тает; вне кадра — сразу.
// Пока идёт к выходу — он «ещё здесь» (npcNow). Сторож «щелчков» (__dev.npc.pops) dev/smoke.js проверяет после
// каждого шага любой темы; здесь — сами случаи.
// Подключается из dev/smoke.js. Только эти шаги:  node dev/smoke.js <url> "step:жители:"
const lib = require('./lib.js');

module.exports = async function presence(ctx) {
  const { step, ev, expect, fresh, frames, mutate, go, teleport, until, closeAll } = lib(ctx);

  /** День без праздника (и не накануне). */
  const plainDay = () =>
    ev(async () => {
      const D = await import('/js/data/index.js'),
        s = window.__dev.G.state;
      for (let d = 20; d < 60; d++)
        if (!D.holidayOn(d, s.startDay || 0) && !D.holidayOn(d + 1, s.startDay || 0)) return d;
      return 20;
    });
  /** Состояние автомата у жителя в текущей сцене: { state, fade, x, y } или null. */
  const st = (id) => ev((id) => window.__dev.npc.state(id), id);
  /** Обычный солнечный полдень в городе, гостей нет, хомячок стоит на клетке (tx, ty). */
  const noon = async (tx, ty, minutes = 12 * 60) => {
    await fresh({ weather: 'sun', dayFlags: true });
    const day = await plainDay();
    await mutate(`s.day = ${day}; s.minutes = ${minutes}; s.guests = [];`);
    await go('world');
    await teleport(tx, ty);
    await frames(4);
  };
  /** Точка двери здания города (единицы мира). */
  const doorOf = (id) => ev((id) => window.__dev.locations.world.doorOf(id), id);
  const near = (a, b, r) => !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < r;

  await step('жители: вечером уходит к своей двери ногами — пока идёт, он ещё на улице; дошёл — его нет', async () => {
    await noon(45, 36); // рядом с Плюшей у детской площадки
    const s0 = await st('plusha');
    expect(s0 && s0.state === 'present' && s0.fade === 1, 'днём Плюши нет на улице', s0);
    await ev(() => window.__dev.npc.put('plusha', 'home')); // пора домой
    await frames(3);
    const s1 = await st('plusha');
    expect(s1 && s1.state === 'leaving', 'Плюша не пошла домой ногами', s1);
    const now = await ev(() => window.__dev.npc.now('plusha').scene);
    expect(now === 'world', 'пока Плюша идёт к двери, правило уже считает её дома', now);
    await until(() => !window.__dev.npc.state('plusha'), undefined, { timeout: 30000 });
    const door = await ev(() => {
      const sc = window.__dev.locations.world,
        n = sc.npcs.find((q) => q.id === 'plusha');
      return { x: n.x, y: n.y, home: { x: (n.home[0] + 0.5) * 48, y: (n.home[1] + 0.5) * 48 }, fade: n.fade };
    });
    expect(near(door, door.home, 80) && door.fade === 1, 'Плюша пропала не у своей двери', door);
    expect((await ev(() => window.__dev.npc.now('plusha').scene)) === 'home_plusha', 'дошла — а правило не дома');
  });

  await step('жители: в бассейн отеля — уходит к двери отеля (П20-14), возвращается от неё же', async () => {
    await noon(72, 40); // рядом с Сеней у бассейна, отель — на востоке
    expect((await st('senya')) && (await st('senya')).state === 'present', 'днём Сени нет на улице');
    await ev(() => window.__dev.npc.put('senya', 'pool'));
    await frames(3);
    expect((await st('senya')).state === 'leaving', 'Сеня пропал с улицы, а не пошёл в отель');
    await until(() => !window.__dev.npc.state('senya'), undefined, { timeout: 40000 });
    const hotel = await doorOf('hotel');
    const at = await ev(() => {
      const n = window.__dev.locations.world.npcs.find((q) => q.id === 'senya');
      return { x: n.x, y: n.y, hidden: n.hidden };
    });
    expect(at.hidden && near(at, hotel, 80), 'Сеня ушёл не в дверь отеля', { at, hotel });
    // назад: появляется у двери отеля, видимый сразу, и идёт к своему месту
    await teleport(Math.floor(hotel.x / 48), Math.floor(hotel.y / 48) + 2);
    await ev(() => window.__dev.npc.free('senya'));
    await frames(3);
    const back = await st('senya');
    expect(back && back.state === 'present' && back.fade === 1, 'Сеня не вернулся из отеля', back);
    expect(near(back, hotel, 100), 'Сеня вернулся не из двери отеля', { back, hotel });
  });

  await step('жители: вне кадра — переставляется сразу; в кадре без пути — тает, а не пропадает', async () => {
    await noon(20, 12); // у виллы, далеко от Пончика у кафе
    await ev(() => window.__dev.npc.put('ponchik', 'home'));
    await frames(3);
    expect(!(await st('ponchik')), 'Пончик вне кадра не ушёл сразу', await st('ponchik'));
    // русалочка-«still» и без двери: в кадре — тает за доли секунды (FADE), а не щелчком
    await ev(() => window.__dev.npc.free('ponchik'));
    await go('world'); // вошла снова — все по местам сразу
    await teleport(57, 25);
    await frames(3);
    expect((await st('ponchik')).state === 'present', 'Пончик не вернулся к кафе');
    await ev(() => {
      const n = window.__dev.locations.world.npcs.find((q) => q.id === 'ponchik');
      n.def.still = true; // как будто ему некуда идти ногами (русалочка на камне)
      window.__dev.npc.put('ponchik', 'home');
    });
    await frames(2);
    const f = await st('ponchik');
    expect(f && f.state === 'leaving' && f.fade < 1, 'Пончик без пути не тает', f);
    await until(() => !window.__dev.npc.state('ponchik'), undefined, { timeout: 3000 });
    await ev(() => {
      window.__dev.locations.world.npcs.find((q) => q.id === 'ponchik').def.still = false;
      window.__dev.npc.free('ponchik');
    });
  });

  await step('жители: в доме — хозяйка уходит на улицу к входной двери, а не пропадает', async () => {
    await noon(45, 36, 8 * 60 + 20); // утро: Плюша дома
    await ev(() => {
      window.__dev.G.state.friends.plusha.met = true; // знакомы — без разговора на пороге
      void window.__dev.run('home-of:plusha');
    });
    await until(() => window.__dev.sceneName === 'home_plusha', undefined, { timeout: 8000 });
    await closeAll();
    await frames(3);
    const s0 = await st('plusha');
    expect(s0 && s0.state === 'present', 'утром Плюши нет дома', s0);
    // встать рядом с ней — чтобы она была в кадре и на телефоне (вне кадра уходят сразу — это другой случай)
    await ev(() => {
      const sc = window.__dev.scenes.home_plusha,
        g = sc.actors.find((q) => q.id === 'plusha');
      sc.p.f = g.f;
      sc.p.x = g.x + 60;
    });
    await frames(30);
    // хомячок у неё в гостях — хозяйка держится дома (удержание host); снимем его, как будто она ушла по делам
    await ev(() => {
      window.__dev.npc.release('plusha', 'host');
      window.__dev.npc.put('plusha', 'post');
    });
    await frames(3);
    const s1 = await st('plusha');
    expect(s1 && s1.state === 'leaving', 'Плюша пропала из дома, а не пошла к двери', s1);
    expect(
      (await ev(() => window.__dev.npc.now('plusha').scene)) === 'home_plusha',
      'пока идёт к двери — уже на улице',
    );
    await until(() => !window.__dev.npc.state('plusha'), undefined, { timeout: 30000 });
    await ev(() => window.__dev.npc.free('plusha'));
  });
};
