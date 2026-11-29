// «Движок локаций»: движение по пути и ЖИТЕЛИ локации (гуляют возле своего места, уходят и приходят ногами).
//
// В описании локации:  actors: [{ npc, at: [x, y], home, act }]
//   npc     кто (id из data/npcs.js)
//   at      клетка, возле которой житель гуляет днём
//   home    его дом: id здания (встанет у двери) или клетка [x, y]; без home — всегда гуляет у своего места
//   act     действие из реестра, когда хомячок подошёл (по умолчанию 'npc:<id>' — разговор)
//   still   true — не гуляет, всегда на своём месте (русалочка на камне в воде — секретный пляж)
//   roam    гуляет не дальше стольких клеток от at (по умолчанию 3.5) — чтобы не заходил за ёлки и дома
//   free    без расписания — всегда здесь (пробная локация)
// ГДЕ житель — решает движок поведения жителей (core/npc.js: npcDue / npcNow; ARCHITECTURE, раздел 36), не локация:
//   его место — эта локация (точка post — у своего места at, door — у своей двери, fest — праздник) — он здесь;
//   другое место (свой дом, отель, в гостях у хомячка, другая локация) — его здесь нет.
// КАК он приходит и уходит — автомат engine/presence.js: уходит ногами к двери своего дома или здания, куда идёт
// (отель, дом хомячка), приходит оттуда же; пути нет — плавно тает и проявляется; вне кадра — сразу.
// Праздник в городе — locations/holidays_crowd.js (n.hold); n.hold — житель занят своим, автомат его не трогает.
import { G, npcDue, questBadge, npcDress, npcRain } from '../../core/state.js';
import { DEV } from '../../core/dev.js';
import { rnd, dist } from '../../core/util.js';
import { ell } from '../../core/draw.js';
import { NPC_BY_ID, npcLook } from '../../data/index.js';
import { drawHamster, blinkAt } from '../../art/hamster.js';
import { T, PS, OUT, SP, OBJECTS, tileOf, doorX } from './kinds.js';
import { stepPresence, resetPresence, shown, watchPresence } from '../presence.js';

/**
 * Сдвинуть ent ({ x, y, dir, path, moving, walkT }) по его пути. true — в этом шаге дошли до конца.
 * Через «медленные» клетки (кусты) — медленнее.
 */
/**
 * Куда смотрит идущий (З6): шаг вбок — повернулся в его сторону (dir), шаг вверх или вниз — мордочкой прямо
 * (vert = true, рисуется без поворота). Совсем короткие шаги направление не меняют.
 */
export function faceTo(ent, dx, dy) {
  if (Math.abs(dy) > Math.abs(dx) * 1.5 && Math.abs(dy) > 2) ent.vert = true;
  else if (Math.abs(dx) > 2) {
    ent.vert = false;
    ent.dir = dx > 0 ? 1 : -1;
  }
}
/** Направление для позы хомячка: 1 / -1 — повёрнут, 0 — смотрит прямо (идёт или стоит после шага вверх-вниз). */
export const faceDir = (ent) => (ent.vert ? 0 : ent.dir);

export function moveAlong(m, ent, speed, dt) {
  if (!ent.path.length) {
    ent.moving = false;
    return false;
  }
  const so = m.slowAt(ent.x, ent.y);
  if (so) speed *= OBJECTS[so.type].slow;
  let step = speed * dt;
  ent.moving = true;
  ent.walkT += dt * 2.4;
  // Дошли до точки пути — остаток шага тратим на следующий отрезок в этом же кадре.
  // Иначе на каждой точке терялась часть шага, и хомячок запинался.
  while (ent.path.length) {
    const t = ent.path[0],
      dx = t.x - ent.x,
      dy = t.y - ent.y,
      d = Math.hypot(dx, dy);
    faceTo(ent, dx, dy);
    if (d > step) {
      ent.x += (dx / d) * step;
      ent.y += (dy / d) * step;
      return false;
    }
    ent.x = t.x;
    ent.y = t.y;
    step -= d;
    ent.path.shift();
  }
  ent.moving = false;
  return true;
}

/** Помещается ли идущий (стрелками) в точке (px, py): проверяются четыре угла его «следа». */
export function canStand(pass, px, py) {
  const r = 11;
  for (const [ox, oy] of [
    [-r, -6],
    [r, -6],
    [-r, 6],
    [r, 6],
  ])
    if (!pass(tileOf(px + ox), tileOf(py + oy))) return false;
  return true;
}

/** Жители по описанию локации. */
export function makeResidents(m) {
  return (m.desc.actors || []).map((a, i) => {
    if (!NPC_BY_ID[a.npc]) throw new Error(`Локация «${m.id}»: нет жителя «${a.npc}»`);
    const b = typeof a.home === 'string' ? m.bById[a.home] : null;
    return {
      id: a.npc,
      def: a,
      act: a.act || 'npc:' + a.npc,
      hang: a.at,
      home: b ? [Math.floor(b.x + b.w / 2 + doorX(b) / T), b.y + b.h + 1] : Array.isArray(a.home) ? a.home : null,
      ph: 1 + i * 2.3,
      x: (a.at[0] + 0.5) * T,
      y: (a.at[1] + 0.5) * T,
      dir: 1,
      path: [],
      wait: rnd(0, 3),
      walkT: 0,
      moving: false,
      hidden: false, // не виден: его нет в этой локации (выводится из состояния автомата engine/presence.js)
      // автомат прихода и ухода (engine/presence.js): state 'present' | 'leaving' | 'absent', fade 0…1 (прозрачность),
      // place / away — место, где он здесь (или куда ушёл), exit — точка выхода, к которой он идёт
      state: undefined,
      fade: 1,
      place: null,
      away: null,
      exit: null,
      hold: null, // занят своим: { draw(n, t) } — не гуляет, рисуется сам (присел на скамейку рядом с хомячком, этап 17а)
      lead: null, // { x, y } — вышел из дома вместе с хомячком и идёт туда по своим делам (walkOutWith)
    };
  });
}

const cellPx = (c) => ({ x: (c[0] + 0.5) * T, y: (c[1] + 0.5) * T });
const cellDist = (n, c) => dist(n.x, n.y, (c[0] + 0.5) * T, (c[1] + 0.5) * T);
/** Пора ли жителю быть в этой локации (и видимым). Житель без расписания (free — пробная локация) — всегда. */
const dueHere = (sc, n, due) => (n.def.free ? true : !!due && due.scene === sc.name && due.visible);
/** Клетка, у которой житель стоит в месте due: у своей двери (праздник) или у своего места. */
const postOf = (n, due) => (due && due.spot === 'door' && n.home ? n.home : n.hang);
/**
 * Дверь, через которую житель уходит в место p (или приходит из него), — точка мира или null: его дом — своя дверь;
 * здание этой локации (отель, дом хомячка — p.outdoor.where) — дверь здания.
 */
function doorFor(sc, n, p) {
  if (!p) return null;
  if (p.scene === p.house && n.home) return cellPx(n.home);
  const o = p.outdoor,
    b = o && o.scene === sc.name ? sc.map.bById[o.where] : null;
  return b ? sc.map.doorPx(b) : null;
}
/** В кадре ли житель (с запасом в полфигуры). */
function inView(sc, n) {
  const v = sc.cam.visible(70);
  return n.x > v.x0 && n.x < v.x1 && n.y > v.y0 && n.y < v.y1 + 110;
}
/** Что умеет локация для автомата прихода и ухода (engine/presence.js). */
function presenceEnv(sc) {
  const m = sc.map;
  const put = (n, c) => {
    n.x = c.x;
    n.y = c.y;
    n.path = [];
    n.moving = false;
  };
  return {
    snap(n, due) {
      n.exit = null;
      // уже рядом со своим местом — пусть стоит, где стоял
      const c = postOf(n, due);
      if (cellDist(n, c) > T * ((n.def.roam || 3.5) + 0.5)) put(n, cellPx(c));
    },
    enter(n, due, from) {
      n.exit = null;
      n.lead = null;
      n.wait = 0.3;
      const d = n.def.still ? null : doorFor(sc, n, from);
      put(n, d || cellPx(postOf(n, due)));
      return !!d;
    },
    exit(n, due) {
      const d = n.def.still ? null : doorFor(sc, n, due);
      n.exit = d;
      n.lead = null;
      return !!d && m.route(n, d.x, d.y, false, m.dry) && n.path.length > 0;
    },
    arrived: (n) => !!n.exit && !n.path.length && dist(n.x, n.y, n.exit.x, n.exit.y) < T * 1.2,
    inView: (n) => inView(sc, n),
    back(n) {
      n.exit = null;
      n.path = [];
      n.wait = 0.3;
    },
  };
}

/**
 * Хомячок входит в локацию (её здесь не было — могло пройти полдня, или она только что вышла из чьего-то дома):
 * автомат забывает расстановку — в первом кадре все встают по местам сразу, без прогулок.
 */
export function settleResidents(sc) {
  resetPresence(sc.npcs);
  for (const n of sc.npcs) n.exit = null;
  updateResidents(sc, 0);
}

/** Шаг логики жителей: кто здесь, кто приходит и уходит, кто идёт, кому пора выбрать новую точку. */
export function updateResidents(sc, dt) {
  const m = sc.map,
    env = presenceEnv(sc);
  for (const n of sc.npcs) {
    // hold — житель занят своим (присел рядом с хомячком на скамейку — features/relax.js, празднует —
    // locations/holidays_crowd.js): стоит на месте или его водят там, автомат его не трогает
    if (!n.hold || n.state === undefined) {
      const due = n.def.free ? null : npcDue(n.id);
      stepPresence(n, due, dueHere(sc, n, due), env, dt);
    }
    n.hidden = !shown(n);
    if (n.hidden || G.modal || n.def.still || n.hold) continue;
    if (n.state === 'leaving' || n.path.length) {
      if (n.path.length) moveAlong(m, n, 90, dt);
      continue;
    }
    n.wait -= dt;
    if (n.wait > 0) continue;
    n.wait = rnd(2.5, 7);
    // вышел от хомячка по своим делам (walkOutWith): идёт туда; дошёл (или пути нет) — дальше гуляет как обычно
    if (n.lead) {
      if (
        dist(n.x, n.y, n.lead.x, n.lead.y) < T * 1.5 ||
        !m.route(n, n.lead.x, n.lead.y, false, m.dry) ||
        !n.path.length
      )
        n.lead = null;
      continue;
    }
    const [ax, ay] = postOf(n, n.place),
      roam = n.def.roam || 3.5,
      far = dist(n.x, n.y, (ax + 0.5) * T, (ay + 0.5) * T) > T * (roam + 0.5);
    const tx = far ? ax : tileOf(n.x) + Math.round(rnd(-2, 2)),
      ty = far ? ay : tileOf(n.y) + Math.round(rnd(-2, 2));
    if (!far && dist((tx + 0.5) * T, (ty + 0.5) * T, (ax + 0.5) * T, (ay + 0.5) * T) > T * roam) continue;
    const k = m.kindAt(tx, ty);
    if (k && k.wet) continue;
    m.route(n, (tx + 0.5) * T, (ty + 0.5) * T, false, m.dry);
  }
  if (DEV && dt > 0) watchResidents(sc, dt);
}
/** Сторож «никто не исчез на глазах» (engine/presence.js) — только в отладочном режиме, для автотеста. */
function watchResidents(sc, dt) {
  const doors = [];
  for (const n of sc.npcs) {
    if (n.home) doors.push(cellPx(n.home));
    if (n.exit) doors.push(n.exit);
  }
  for (const b of sc.map.buildings) doors.push(sc.map.doorPx(b));
  const near = (n, q) => dist(n.x, n.y, q.x, q.y) < T * 1.6;
  watchPresence(
    sc.name,
    sc.npcs.map((n) => ({
      key: n.id,
      id: n.id,
      x: n.x,
      y: n.y,
      shown: !n.hidden, // занят своим вдали (русалочка уплыла — её рисует локация) — не «исчез»
      alpha: n.fade,
      inView: inView(sc, n),
      atDoor: doors.some((d) => near(n, d)) || near(n, sc.p),
    })),
    dt,
    T * 2.5,
  );
}

/**
 * Гость выходит из дома вместе с хомячком (features/guests.js): житель id встаёт рядом с ней (она только что вышла
 * из двери) и идёт к точке to ({ x, y } — его дело: например, место из его задания) или, без to, по своим делам —
 * к своему месту (днём) или домой (вечером), как обычно. false — такого жителя в этой локации нет.
 */
export function walkOutWith(sc, id, to = null) {
  const n = sc.npcs.find((q) => q.id === id);
  if (!n) return false;
  const p = sc.p,
    pass = sc.pass();
  const spot = [
    [30, 6],
    [-30, 6],
    [0, 24],
    [0, 0],
  ].find(([dx, dy]) => canStand(pass, p.x + dx, p.y + dy)) || [0, 0];
  n.x = p.x + spot[0];
  n.y = p.y + spot[1];
  n.dir = spot[0] < 0 ? 1 : -1;
  n.moving = false;
  n.path = [];
  n.exit = null;
  // он уже здесь — вышел вместе с хомячком (автомат не ставит его «пришедшим» к двери и не сбивает его дело lead)
  n.state = 'present';
  n.fade = 1;
  n.away = null;
  n.wait = 0.5; // постоял рядом — и пошёл
  n.lead = to ? { x: to.x, y: to.y } : null;
  return true;
}

/** Под пальцем ли житель (точка мира w). */
/** На месте ли житель — виден и можно подойти (hold.off — занят вдали от своего места: русалочка уплыла с камня). */
export const residentOn = (n) => !n.hidden && !(n.hold && n.hold.off);
export const hitResident = (n, w) => residentOn(n) && Math.abs(w.x - n.x) < 30 && w.y > n.y - 70 && w.y < n.y + 14;

// Житель из кэша спрайтов. Вместо плавной анимации — готовые кадры: 8 кадров шага или 4 кадра «дыхания»,
// глаза открыты или закрыты (моргание), смотрит влево или вправо. Игрок рисуется «вживую» (render.js).
const WALK_FRAMES = 8,
  IDLE_FRAMES = 4;
export function drawResident(n, t) {
  if (n.hold && n.hold.draw) {
    n.hold.draw(n, t);
    return;
  }
  const nd = NPC_BY_ID[n.id],
    sc = PS * (nd.small ? 0.8 : 1),
    shut = blinkAt(t, n.ph) > 0.5 ? 1 : 0;
  // кадр: 0..7 — шаг, 8..11 — стоит и дышит
  const fr = n.moving
    ? Math.floor((n.walkT % 1) * WALK_FRAMES)
    : WALK_FRAMES + Math.min(IDLE_FRAMES - 1, Math.floor(((Math.sin((t + n.ph) * 2.2) + 1) / 2) * IDLE_FRAMES));
  // в праздник — в праздничном наряде (этап 15): праздник входит в ключ кадра; в дождь — с зонтиком или в дождевике
  const fest = npcDress(),
    rain = n.home ? npcRain(n.id) : null,
    key = `npc:${n.id}:${fest || ''}${rain ? ':rain' : ''}:${faceDir(n)}:${fr}:${shut}`;
  let s = SP.find(key);
  if (!s) {
    // поза кадра: для шага — середина его отрезка фазы; для «дыхания» — время, в которое тело на нужной высоте
    const i = fr - WALK_FRAMES,
      time = i < 0 ? 0 : Math.asin((((i + 0.5) / IDLE_FRAMES) * 2 - 1) * 0.9) / 2.2;
    const pose = { dir: faceDir(n), time, walk: i < 0 ? (fr + 0.5) / WALK_FRAMES : null, blink: shut };
    // зонтик держат справа: купол — до x = 94 (drawUmbrella), рамка шире, иначе край купола срезан в кэше
    const um = rain && rain.umbrella;
    s = SP.get(key, [-66 * sc, (um ? -166 : -124) * sc, (um ? 100 : 66) * sc, 12 * sc], (c) => {
      drawHamster(c, 0, 0, sc, npcLook(n.id, fest, rain), pose);
      if (rain && rain.umbrella) drawUmbrella(c, sc, rain.umbrella);
    });
  }
  SP.draw(s, n.x, n.y + 10);
}

/**
 * На сколько поднять имя и значок над жителем в дождь: под зонтиком — над куполом (верх купола с шишечкой — на
 * 160 единиц рисунка выше лап, и подпись не должна его касаться), в дождевике — чуть выше капюшона. Житель «занят
 * своим» (n.hold) — сколько скажет занятие (hold.lift: за столиком кафе — над его зонтом).
 */
export const umbrellaLift = (n) => {
  if (n.hold) return n.hold.lift || 0;
  const r = n.home && npcRain(n.id);
  return !r ? 0 : r.umbrella ? 64 : 8;
};
/** Зонтик над жителем (в дождь): ручка от лапки и круглый купол с фестонами — в кадр спрайта жителя. s — масштаб. */
export function drawUmbrella(c, s, col) {
  c.save();
  c.scale(s, s);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  // ручка
  c.strokeStyle = OUT;
  c.lineWidth = 5;
  c.beginPath();
  c.moveTo(30, -44);
  c.lineTo(30, -122);
  c.stroke();
  c.strokeStyle = '#c9a26b';
  c.lineWidth = 2.4;
  c.stroke();
  // купол
  c.beginPath();
  c.moveTo(-34, -120);
  c.bezierCurveTo(-30, -172, 90, -172, 94, -120);
  for (let i = 3; i >= 0; i--) c.quadraticCurveTo(-34 + (i + 0.5) * 32, -134, -34 + i * 32, -120);
  c.closePath();
  c.fillStyle = col;
  c.fill();
  c.strokeStyle = OUT;
  c.lineWidth = 2.6;
  c.stroke();
  // спицы и блик
  c.strokeStyle = 'rgba(60,40,30,.25)';
  c.lineWidth = 1.6;
  c.beginPath();
  for (const x of [-2, 30, 62]) {
    c.moveTo(30, -158);
    c.quadraticCurveTo((x + 30) / 2 + (x - 30) * 0.2, -150, x, -124);
  }
  c.stroke();
  c.strokeStyle = 'rgba(255,255,255,.55)';
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(-18, -134);
  c.quadraticCurveTo(-8, -154, 12, -160);
  c.stroke();
  c.fillStyle = OUT;
  c.beginPath();
  c.arc(30, -160, 3, 0, 6.2832);
  c.fill();
  c.restore();
}

/**
 * Значок над жителем (журнал заданий): '!' — у него можно взять задание, '?' — к нему пора с заданием (questBadge
 * в core/state.js). Рисунок — из кэша спрайтов, покачивается целыми шагами.
 */
export function drawBadge(n, t) {
  const mark = questBadge(n.id);
  if (!mark) return;
  const small = NPC_BY_ID[n.id].small ? 0.82 : 1;
  const s = SP.get('badge:' + mark, [-22, -24, 22, 22], (c) => {
    ell(c, 0, 2, 15, 15, 'rgba(60,40,30,.28)');
    ell(c, 0, 0, 15, 15, mark === '!' ? '#ffd43b' : '#8ce99a', OUT, 2.5);
    c.font = '900 22px ui-rounded, "Trebuchet MS", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = OUT;
    c.fillText(mark, 0, 1.5);
  });
  SP.draw(s, n.x, n.y - (96 + umbrellaLift(n)) * small + Math.round(Math.sin(t * 3 + n.ph) * 3));
}
