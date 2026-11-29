// «Движок домов»: сцена «вид сбоку, как кукольный домик» по описанию дома.
//
//   const villa = createSideScene(описание);  registerScene(villa.name, villa);
//
// ОПИСАНИЕ ДОМА (interiors/*.js) — обычный объект:
//   id            имя сцены
//   floors        число этажей;  width — ширина жилой части;  lift: true — справа шахта лифта
//                 (без лифта дом может быть только одноэтажным)
//   rooms         [{ id, f, x0, x1, name, wall, floor: 'wood' | 'tile' | 'check', win: x | null,
//                    paper: 'planks' | 'tile' | 'stripes', glass: true, main: true }]
//                 main — «своя спальня»: там хомячок просыпается
//   built         встроенные предметы: [{ type, f, x, … }] — см. fixtures.js
//   furniture     чья мебель:
//                   { key, editable, keepOneBed, start }  своя: лежит в сохранении под ключом key
//                        ('villa' — вилла, остальные — state.homes[key]); editable — есть режим «Обустроить»;
//                        start — [[id, этаж, x, y?], …] — что стоит в начале
//                   { fixed: [[id, этаж, x, y?], …], noUse: ['sleep', …] }  чужая: стоит как в описании,
//                        переставить нельзя; noUse — чем нельзя пользоваться (по умолчанию кровать, шкаф, холодильник)
//   door          { f, x } — где стоит хомячок, войдя с улицы
//   exit          действие из реестра для двери ('scene:world', 'home-exit'); без него — назад, откуда пришли
//   persist       true — сцена кладёт в сохранение свою позицию (в ней можно начать игру после перезагрузки)
//                 и место снаружи, откуда в дом вошли (поле out); иначе в сохранении остаётся место снаружи, у двери
//   owner         чей это дом (id жителя) — для занятий: реплики хозяина, «изюминки» дома
//   guests        { f, enterX, gap, first, roam } — сюда приходят приглашённые друзья (см. actors.js)
//   actors        [{ npc, f, x, roam, act, spot }] — кто здесь живёт или работает (spot — точка из его расписания)
//   shell         { wall, roof, chimneyX, bushes, flat, ground, trees } — дом снаружи (см. rooms.js)
//   variant       () => описание, которое действует сейчас (дом достраивается — вилла, interiors/villa.js): сцена
//                 пересобирается при входе и по событию villaUp (sc.regrow)
//   fitMin        при каком масштабе дом ещё показывать целиком (по умолчанию 0,66; планшет — 0,5–0,55)
//   maxZoom       не приближать сильнее (для маленьких домов);  music — дневная музыка ('villa' | 'town' | 'forest' |
//                 'mountain' | 'desert' | 'jungle' | 'cove' | 'island');  ambience — что ещё слышно ({ sea, drips, wind…})
//   lamps, dim, night   свет вечером и ночью (light.js): свои лампы, «темно и днём», насколько темнеет ночью
//   art           { back(ctx, sc, t), mid(ctx, sc, t), front(ctx, sc, t) } — свой рисунок позади всех, между жильцами
//                 и хомячком (стойка, за которой стоит работник, а хомячок проходит перед ней) и поверх хомячка;
//                 что сейчас на экране — sc.view ({ x0, y0, x1, y1 } в единицах дома): невидимое можно не рисовать
//
// Сцена умеет: ходьбу по нажатию и стрелками, лифт, «дойти и сделать», мебель и встроенные предметы,
// гостей и жильцов, режим «Обустроить» с кладовкой, сон (событие wake), HUD и звук.
import { G, cal, playerLook, houseItems, walkK, sneezePhase, weatherAt } from '../../core/state.js';
import { initHouse } from '../../core/actions.js';
import { emit, scope } from '../../core/events.js';
import { run } from '../../core/registry.js';
import { go, scenes } from '../../core/loop.js';
import { keys, axisX } from '../../core/input.js';
import { Camera } from '../../core/camera.js';
import { clamp, lerp, rnd, TAU } from '../../core/util.js';
import { ell, heart } from '../../core/draw.js';
import { sfx } from '../../core/audio.js';
import { FURN_BY_ID } from '../../data/index.js';
import { drawHamster, blinkAt } from '../../art/hamster.js';
import { geometry, drawSky, drawHouseGround, drawHouseStill, drawHouseLive, houseBox, drawLift, HS } from './rooms.js';
import { LayerCache } from './cache.js';
import { buildFixtures } from './fixtures.js';
import { hitItem, useItem, drawItems, isParty, SEAT_H } from './items.js';
import {
  makeResidents,
  syncGuests,
  actorHappy,
  hitActor,
  updateActors,
  drawActors,
  actorHere,
  settleActors,
} from './actors.js';
import { setDecor, decorDown, decorMove, decorUp } from './decor.js';
import { drawLight } from './light.js';

/** Погода «без погоды» — для домов под землёй. */
const CALM = { kind: 'sun', force: 0, cloud: 0, mist: 0, warm: false };

/**
 * ОБЩИЕ ЧАСТИ ВСЕХ ДОМОВ — addSidePart(часть), как addWorldPart у локаций: так занятия добавляют своё во все дома, не
 * трогая описаний (гирлянды праздника — locations/holidays_lands.js, шарики на день рождения — features/holidays_bday.js,
 * питомец — features/pet.js). Все крюки необязательны:
 *   back(ctx, sc, t)   позади мебели, сразу после art.back описания
 *   front(ctx, sc, t)  перед мебелью, но за жильцами и хомячком (украшение праздника у двери)
 *   draw(ctx, sc, t)   между жильцами и хомячком
 *   tap(sc, w)         нажатие (w — точка в единицах дома) → true — обработано; зовётся первым, до жильцов и мебели
 *                      (не в режиме «Обустроить»)
 * Части зовутся в порядке добавления.
 */
const SIDE_PARTS = [];
export function addSidePart(part) {
  SIDE_PARTS.push(part);
}

export function createSideScene(desc0) {
  // Описание может расти (вилла, «Вилла растёт»): variant() — какое описание дома сейчас. Всё, что выводится
  // из описания (размеры, встроенные предметы, дверь), собирает setup(): при создании, при входе и по событию villaUp.
  let desc, geo, FH, W, WTOT, EX, floors, fy, fixtures, zones, drawOrder, door, poses;
  const furn = desc0.furniture || {};
  const owned = !!furn.key; // мебель своя и лежит в сохранении
  const fixed = owned
    ? null
    : (furn.fixed || []).map(([id, floor, x, y], i) => ({ uid: -1 - i, id, floor, x, y: y || 0 }));
  const noUse = new Set(furn.noUse || (owned ? [] : ['sleep', 'wardrobe', 'fridge']));
  /** Собрать дом по описанию d. true — описание сменилось (или это первый раз). */
  function setup(d) {
    if (d === desc) return false;
    desc = d;
    geo = geometry(desc);
    ({ FH, W, WTOT, EX, floors, fy } = geo);
    if (floors > 1 && !geo.lift) throw new Error(`Дом «${desc.id}»: больше одного этажа — нужен лифт (lift: true)`);
    ({ fixtures, zones, drawOrder } = buildFixtures(desc.built));
    door = desc.door || { f: 0, x: 100 };
    // как рисовать хомячка в ванне, сауне и т. п. — берём у встроенных предметов, которые есть в доме
    poses = {};
    for (const b of fixtures) if (b.def.state && b.def.pose) poses[b.def.state] = b.def.pose;
    return true;
  }
  /** Описание, которое действует сейчас; у обычного дома — оно само. Можно звать до начала игры (тогда — как есть). */
  const variantNow = () => (desc0.variant && G.state ? desc0.variant() : desc0);
  setup(variantNow());
  const sub = scope(); // подписки на события, пока сцена — текущая

  // кэш неподвижного рисунка (От12): коробка дома с обоями и полами, неподвижные части art (sc.still)
  const cache = new LayerCache();
  const sc = {
    name: desc0.id,
    desc,
    geo,
    owned,
    editable: owned && furn.editable !== false,
    houseKey: furn.key || null,
    cam: new Camera(),
    // хомячок: x, этаж f; path — куда идём; state — idle | sit | wheel | состояние встроенного предмета
    p: {
      x: door.x,
      f: door.f,
      dir: 1,
      path: [],
      walkT: 0,
      state: 'idle',
      item: null,
      fix: null,
      lift: null,
      pending: null,
      happy: 0,
    },
    actors: makeResidents(desc),
    parts: [], // частицы: сердечки, пузырьки, пар
    liftY: 0,
    stateT: 0,
    down: null,
    back: null, // позиция снаружи, откуда пришли
    /**
     * Погода за окнами и над открытой террасой: места, где дом стоит (по цепочке «откуда вошли» — sc.back до локации:
     * хижина на острове — погода острова), без него (вилла, вход кнопкой «Домой») — погода города. { kind, force, cloud … }
     */
    wxOut() {
      for (let s = sc, i = 0; s && i < 5; i++) {
        if (s.wx) return s.desc && s.desc.sky === false ? CALM : s.wx(); // под землёй (пещеры) — без погоды
        const b = s.back;
        s = b && typeof b.scene === 'string' && scenes[b.scene] !== s ? scenes[b.scene] : null;
      }
      return weatherAt('world');
    },
    decor: { on: false, sel: null, drag: null, pan: null, tray: null },
    // Временное состояние мебели (крутится колесо, качнулась игрушка) живёт в сцене, а не в сохранении:
    live: new WeakMap(), // предмет → { on, t: сколько секунд осталось (0 — пока не выключат) }

    /** Встроенные предметы ({ f, x, w, def … }) — где они стоят (украшение праздника ищет свободный пол). */
    fixtures,
    /**
     * Дом достроили (описание с variant): пересобрать сцену по новому описанию. Хомячок остаётся на месте (или у двери,
     * если его этажа или места больше нет). true — дом сменился.
     */
    regrow() {
      if (!setup(variantNow())) return false;
      sc.desc = desc;
      sc.geo = geo;
      sc.fixtures = fixtures;
      sc.actors = makeResidents(desc);
      cache.clear();
      resetPlayer();
      if (sc.p.f >= floors || sc.p.x > WTOT - 40) {
        sc.p.f = door.f;
        sc.p.x = door.x;
      }
      sc.liftY = fy(sc.p.f);
      return true;
    },
    /** Мебель этого дома. */
    items: () => (owned ? houseItems(furn.key) : fixed),
    /** Можно ли пользоваться предметом с таким описанием. */
    canUse: (d) => !!d.act && d.act !== 'none' && !noUse.has(d.act),
    burst(x, y, kind, n = 6) {
      for (let i = 0; i < n; i++)
        sc.parts.push({
          x: x + rnd(-24, 24),
          y: y + rnd(-10, 10),
          vx: rnd(-30, 30),
          vy: rnd(-70, -30),
          life: rnd(0.8, 1.5),
          t: 0,
          kind,
          r: rnd(4, 9),
        });
    },
    /** Хомячок устроился во встроенном предмете (ванна, сауна…): состояние, сам предмет, где сидит. */
    settle(state, b, x) {
      sc.p.state = state;
      sc.p.fix = b.fix || b;
      sc.p.x = x;
    },
    /** Сидит ли хомячок сейчас в этом встроенном предмете. */
    using: (b) => sc.p.fix === b && sc.p.state === b.def.state,
    standUp() {
      const p = sc.p;
      if (p.item && p.state === 'wheel') sc.live.delete(p.item);
      p.state = 'idle';
      p.item = null;
      p.fix = null;
    },
    playerHappy() {
      sc.p.happy = 2;
      sc.burst(sc.p.x, fy(sc.p.f) - 130, 'heart', 5);
    },
    /** Выйти из дома через дверь. */
    exit() {
      if (desc.exit) run(desc.exit, { scene: sc });
      else if (sc.back) go(sc.back.scene, { pos: sc.back });
    },

    // ---------- интерфейс сцены ----------
    enter(from, params = {}) {
      sc.regrow();
      if (owned) initHouse(furn.key, furn.start);
      // откуда пришли. Если нас возвращают на сохранённое место (params.pos), «откуда» не меняется:
      // дверь по-прежнему ведёт туда, откуда в дом вошли (к двери его здания в городе).
      if (params.back && !params.pos) sc.back = params.back;
      resetPlayer();
      if (params.wake) toBed();
      else if (!params.pos || !sc.restorePos(params.pos)) {
        // вошли с улицы — стоим у входной двери
        sc.p.f = door.f;
        sc.p.x = door.x;
        sc.p.dir = 1;
      }
      sc.liftY = fy(sc.p.f);
      syncGuests(sc);
      setDecor(sc, false);
      snapCam();
      settleActors(sc);
      sub.off();
      sub.on('guests', () => syncGuests(sc));
      sub.on('guestHappy', ({ id }) => actorHappy(sc, id));
      sub.on('happy', sc.playerHappy);
      sub.on('wake', wake);
      // строители закончили, пока хомячок дома (спала — утром дом уже больше)
      sub.on('villaUp', () => {
        if (sc.regrow()) {
          syncGuests(sc);
          setDecor(sc, false);
          snapCam();
        }
      });
    },
    leave() {
      setDecor(sc, false);
      settleActors(sc, false);
      sub.off();
      // кэш неподвижного — только у текущего дома: домов много (с этапа 13 — ещё дома тайных мест и номера отеля),
      // и если каждый держит свои канвы, память браузера кончается (на планшете и в автотесте вкладка падала)
      cache.clear();
    },
    savePos() {
      // посреди поездки в лифте — как будто уже приехали: после загрузки хомячок стоит у лифта на полу этажа
      const here = { scene: sc.name, floor: sc.p.lift ? sc.p.lift.to : sc.p.f, x: sc.p.x };
      // свой дом без постоянного выхода помнит, куда ведёт дверь, и после перезагрузки страницы
      if (desc.persist && sc.back && sc.back.scene !== sc.name) here.out = sc.back;
      return desc.persist ? here : sc.back || here;
    },
    restorePos(pos) {
      if (!pos || !Number.isFinite(pos.x) || !Number.isInteger(pos.floor) || pos.floor < 0 || pos.floor >= floors)
        return false;
      sc.p.f = pos.floor;
      sc.p.x = pos.x;
      if (pos.out && typeof pos.out.scene === 'string') sc.back = pos.out;
      return true;
    },
    update,
    draw,
    pointerDown(sx, sy) {
      if (sc.decor.on) decorDown(sc, sx, sy);
      else sc.down = { sx, sy };
    },
    pointerMove(sx, sy) {
      if (sc.decor.on) decorMove(sc, sx, sy);
    },
    pointerUp,
    interact,
    hud() {
      if (!sc.editable) return {};
      const on = sc.decor.on;
      return { main: { icon: '🔨', label: 'Обустроить', on, fn: () => setDecor(sc, !on) }, cls: on ? 'decor' : '' };
    },
    sound: () => ({
      force: isParty(sc) ? 'party' : null,
      day: desc.music || 'villa',
      sea: 0,
      rain: 0.3,
      ...desc.ambience,
    }),
    /** Можно ли сейчас впустить гостя, который пришёл сам. */
    canHostGuests: () => !!desc.guests && !sc.decor.on,

    // ---------- для HUD, занятий и тестов ----------
    setDecor: (on) => setDecor(sc, on),
    isDecor: () => sc.decor.on,
    syncGuests: () => syncGuests(sc),
    /** Кто из жильцов и гостей сейчас здесь (виден): объекты жильцов — для занятий и тестов. */
    here: () => sc.actors.filter(actorHere),
    /** Для тестов: где на экране точка дома. */
    debugScreen: (wx, wy) => sc.cam.toScreen(wx, wy),
    /**
     * Неподвижная часть рисунка дома — из кэша (От12): крюки art зовут sc.still(ключ, [x0, y0, x1, y1], paint) вместо
     * того, чтобы рисовать линиями каждый кадр. Рамка — в единицах дома; ключ — всё, от чего зависит рисунок
     * («снят ли номер»…); сезон и масштаб кэш учитывает сам.
     */
    still: (key, box, paint) => cache.layer(key, box, paint),
    /** Подвижная картинка из кэша (кадры жителей — actors.js): вокруг точки (0, 0), встаёт в точку дома (x, y). */
    sprite: (key, box, paint, x, y) => cache.sprite(key, box, paint, x, y),
    /** Для тестов: кэш неподвижного (stats) и рисование мимо кэша (off: true). */
    debugCache: (off) => {
      if (off !== undefined) cache.off = !!off;
      return cache.stats();
    },
  };

  // ---------- вход, сон ----------
  function resetPlayer() {
    const p = sc.p;
    p.path = [];
    p.state = 'idle';
    p.item = null;
    p.fix = null;
    p.pending = null;
    p.lift = null;
  }
  /** Поставить хомячка у кровати: сначала ищем её в «своей спальне» (комната с main: true). */
  function toBed() {
    const beds = sc.items().filter((i) => FURN_BY_ID[i.id] && FURN_BY_ID[i.id].act === 'sleep');
    const room = desc.rooms.find((r) => r.main);
    const bed = (room && beds.find((b) => b.floor === room.f && b.x >= room.x0 && b.x < room.x1)) || beds[0] || null;
    if (bed) {
      sc.p.f = bed.floor;
      sc.p.x = bed.x + 30;
    }
  }
  /** Утро (событие wake после сна): хомячок просыпается у своей кровати. */
  function wake() {
    resetPlayer();
    toBed();
    sc.liftY = fy(sc.p.f);
    syncGuests(sc);
    setDecor(sc, false);
    snapCam();
  }

  // ---------- камера ----------
  function layout() {
    const { w, h } = G.view;
    const fit = Math.min(w / (WTOT + 90), h / (floors * FH + 230));
    // Планшет стоя (В12): экран узкий и высокий — дом по ширине помещается только мельче, зато сверху и снизу пусто.
    // Хомячок и мебель на планшете крупные и при масштабе 0,5, поэтому одноэтажный дом показываем целиком;
    // а большой дом (вилла, отель), который не помещается, — не так крупно, как на телефоне: видно бóльшую часть
    // ширины, камера следит за хомячком.
    // Планшет лёжа (Т8; 1024×768, 1180×820 — экран не вытянут, как у компьютера 16:9): вилла помещается целиком
    // при масштабе 0,55–0,65, а отель шире — показываем все этажи по высоте и следим за хомячком по ширине.
    // Компьютер (16:9, 16:10; Т8б): не помещается только отель — как на планшете лёжа, все этажи по высоте и камера
    // по ширине (1280×720: 0,68 и 88 % ширины вместо 1,05 и 57 %); целиком при 0,57 надписи на дверях слишком мелкие.
    // Остальные дома на компьютере помещаются (порог 0,66 прежний) и не меняются. Телефон — как было.
    const tall = h > w * 1.1 && w >= 600;
    const pad = w >= h && h >= 700 && w < h * 1.5;
    const desk = w >= h * 1.5 && h >= 600; // телефон лёжа ниже
    // fitMin в описании — свой порог «показывать целиком» (вилла с мансардой: четыре этажа на компьютере)
    const minFit = Math.min(tall ? 0.5 : pad ? 0.55 : 0.66, desc.fitMin || 1);
    const hFit = h / (floors * FH + 230); // все этажи по высоте
    // дом целиком помещается на экран — показываем целиком; иначе крупно и следим за хомячком
    let z =
      fit >= minFit
        ? fit
        : tall
          ? Math.max(fit, clamp(w / 1150, 0.62, 1.05))
          : pad || desk
            ? Math.max(fit, clamp(hFit, 0.62, 1.05))
            : clamp(Math.min(w, h) / 470, 0.62, 1.05);
    if (sc.decor.on && fit < minFit) z = Math.max(fit, z * 0.72); // в режиме обустройства видно побольше
    if (desc.maxZoom) z = Math.min(z, desc.maxZoom);
    sc.cam.setZoom(z);
    // в режиме обустройства камеру можно увести ниже — под домом лежит панель кладовки
    sc.cam.setBounds(-60, -(floors * FH) - 190, WTOT + 60, 90 + (sc.decor.on ? 150 / z : 0), { centerDy: -20 });
  }
  const camTarget = () => ({ x: sc.p.x, y: (sc.p.lift ? sc.liftY : fy(sc.p.f)) - 110 });
  function snapCam() {
    layout();
    const t = camTarget();
    sc.cam.snap(t.x, t.y);
  }

  // ---------- движение и действия ----------
  /**
   * Идти в точку x на этаже f (если этаж другой — через лифт); pending — что сделать, когда дойдём.
   * Хомячок уже едет в лифте — из кабины не выходит: лифт поворачивает к этажу новой цели (хоть и обратно, откуда
   * поехал), там хомячок выходит и идёт к цели. Раньше путь начинался с «идти по этажу» прямо из кабины —
   * хомячок шагал по воздуху между этажами, а лифт так и висел.
   */
  function goTo(x, f, pending) {
    const p = sc.p;
    sc.standUp();
    if (!geo.lift) f = p.f;
    p.pending = pending || null;
    p.path = [];
    if (p.lift) {
      p.lift.to = f;
      p.path.push({ t: 'lift', f }, { t: 'walk', x: clamp(x, 34, WTOT - 40) });
      return;
    }
    x = clamp(x, 34, f === p.f ? WTOT - 40 : W - 34);
    if (f !== p.f) p.path.push({ t: 'walk', x: EX }, { t: 'lift', f });
    p.path.push({ t: 'walk', x });
  }
  function arrive() {
    const p = sc.p,
      pd = p.pending;
    p.pending = null;
    if (!pd) return;
    if (pd.actor) run(pd.actor.act, { scene: sc, actor: pd.actor });
    else if (pd.zone) useZone(pd.zone);
    else if (pd.item) useItem(sc, pd.item);
  }
  /** Встроенный предмет: либо действие из реестра, либо своё поведение предмета. */
  function useZone(z) {
    if (z.act) run(z.act, { scene: sc, fixture: z.fix });
    else if (z.use) z.use(sc, z);
  }
  function hitZone(wx, wy) {
    for (const b of zones) {
      const y = fy(b.f);
      if (wx >= b.x - b.w / 2 && wx <= b.x + b.w / 2 && wy >= y - b.h && wy <= y - (b.up || 0) + 6) return b;
    }
    return null;
  }

  // ---------- ввод ----------
  function pointerUp(sx, sy) {
    if (sc.decor.on) {
      decorUp(sc);
      return;
    }
    if (!sc.down) return;
    const moved = Math.hypot(sx - sc.down.sx, sy - sc.down.sy) > 14;
    sc.down = null;
    if (moved) return;
    const w = sc.cam.toWorld(sx, sy),
      p = sc.p;
    if (geo.lift && w.x > W && w.x < WTOT + 20) {
      // лифт
      goTo(EX, geo.floorAt(w.y));
      sfx('tap');
      return;
    }
    for (const part of SIDE_PARTS) if (part.tap && part.tap(sc, w)) return;
    const f = geo.floorAt(w.y, 12);
    const g = hitActor(sc, w.x, w.y);
    if (g) {
      goTo(g.x + (p.x < g.x ? -70 : 70), g.f, { actor: g });
      sfx('tap');
      return;
    }
    const it = hitItem(sc, w.x, w.y, false);
    if (it) {
      goTo(it.x, it.floor, { item: it });
      sfx('tap');
      return;
    }
    const b = hitZone(w.x, w.y);
    if (b) {
      goTo(b.x, b.f, { zone: b });
      sfx('tap');
      return;
    }
    goTo(w.x, f);
    sfx('step');
  }
  /** Клавиша E: потрогать то, что ближе всего на этом этаже. */
  function interact() {
    if (sc.decor.on) return; // в режиме «Обустроить» мебелью не пользуемся
    const p = sc.p;
    if (p.lift) return; // едем в лифте — трогать нечего, сначала доедем
    let best = null,
      bd = 90;
    for (const it of sc.items()) {
      const d = FURN_BY_ID[it.id];
      if (!d || !sc.canUse(d) || it.floor !== p.f) continue;
      const dd = Math.abs(it.x - p.x);
      if (dd < bd) {
        bd = dd;
        best = { item: it };
      }
    }
    for (const b of zones) {
      if (b.f !== p.f) continue;
      const dd = Math.abs(b.x - p.x) - (b.w > 300 ? b.w / 2 - 60 : 0);
      if (dd < bd) {
        bd = dd;
        best = { zone: b };
      }
    }
    for (const g of sc.actors) {
      if (g.f !== p.f || !actorHere(g)) continue;
      const dd = Math.abs(g.x - p.x);
      if (dd < bd + 20) {
        bd = dd;
        best = { actor: g };
      }
    }
    if (best) {
      p.pending = best;
      p.path = [];
      arrive();
    }
  }

  // ---------- обновление ----------
  function update(dt) {
    const p = sc.p;
    sc.stateT += dt;
    if (!sc.decor.on) {
      const kx = axisX();
      if (kx && !p.lift) {
        if (p.state !== 'idle' && p.state !== 'swim') sc.standUp();
        p.path = [];
        p.pending = null;
        p.x = clamp(p.x + kx * 320 * walkK() * dt, 34, WTOT - 40); // простуженная — медленнее (Ф1)
        p.dir = kx;
        p.walkT += dt * 2.6;
        p.moving = true;
      } else if (!p.path.length) p.moving = false;
      if (geo.lift) {
        if ((keys.has('ArrowUp') || keys.has('KeyW')) && !p.path.length && !p.lift && p.f < floors - 1)
          goTo(p.x > W ? EX : p.x, p.f + 1);
        if ((keys.has('ArrowDown') || keys.has('KeyS')) && !p.path.length && !p.lift && p.f > 0)
          goTo(p.x > W ? EX : p.x, p.f - 1);
      }
    }
    // Лифт никогда не застревает между этажами: если путь сбросили посреди поездки (режим «Обустроить», чужое
    // занятие), кабина сама доезжает туда, куда ехала, и хомячок выходит на пол этажа.
    if (p.lift && (!p.path.length || p.path[0].t !== 'lift')) p.path.unshift({ t: 'lift', f: p.lift.to });
    // путь: идём по этажу или едем в лифте
    if (p.path.length) {
      const st = p.path[0];
      if (st.t === 'walk') {
        const dx = st.x - p.x,
          step = 340 * walkK() * dt;
        p.moving = true;
        p.walkT += dt * 2.6;
        if (Math.abs(dx) <= step) {
          p.x = st.x;
          p.path.shift();
          if (!p.path.length) {
            p.moving = false;
            arrive();
          }
        } else {
          p.x += Math.sign(dx) * step;
          p.dir = Math.sign(dx);
        }
      } else if (st.t === 'lift') {
        p.moving = false;
        if (!p.lift) {
          p.x = EX; // в кабину заходят посередине шахты
          p.lift = { to: st.f };
          sfx('door');
          sfx('lift');
        }
        const ty = fy(st.f),
          dy = ty - sc.liftY,
          step = 460 * dt;
        if (Math.abs(dy) <= step) {
          sc.liftY = ty;
          p.f = st.f;
          p.lift = null;
          p.path.shift();
          sfx('ding');
        } else sc.liftY += Math.sign(dy) * step;
      }
    } else if (!p.lift) sc.liftY = lerp(sc.liftY, fy(p.f), Math.min(1, dt * 8));
    if (p.happy > 0) p.happy -= dt;
    // звуки шагов и колеса
    p.stepT = (p.stepT || 0) + dt;
    if (p.state === 'wheel') {
      if (p.stepT > 0.22) {
        p.stepT = 0;
        sfx('wheel');
      }
    } else if (p.moving && !p.lift && p.stepT > 0.3) {
      p.stepT = 0;
      sfx(p.state === 'swim' ? 'paddle' : 'stepWood');
    }
    if (p.state === 'wheel') {
      p.walkT += dt * 4;
      if (sc.stateT > 2.5 && !p.wheelDone) {
        p.wheelDone = true;
        emit('wheel');
      }
    } else p.wheelDone = false;
    // встроенные предметы: сначала тот, в котором сидит хомячок, потом всё, что живёт само (джакузи бурлит)
    if (p.fix && p.fix.def.whileUsed && p.state === p.fix.def.state) p.fix.def.whileUsed(sc, p.fix, dt);
    for (const b of fixtures) if (b.def.ambient) b.def.ambient(sc, b, dt);
    // предметы с таймером
    for (const it of sc.items()) {
      const lv = sc.live.get(it);
      if (lv && lv.t > 0) {
        lv.t -= dt;
        if (lv.t <= 0) sc.live.delete(it);
      }
    }
    updateActors(sc, dt);
    // частицы
    for (const q of sc.parts) {
      q.t += dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
    }
    sc.parts = sc.parts.filter((q) => q.t < q.life);
    // камера
    layout();
    if (!sc.decor.on) {
      const t = camTarget();
      sc.cam.follow(t.x, t.y, dt, 5);
    } else sc.cam.clamp();
  }

  // ---------- рисование ----------
  function drawPlayer(ctx, t) {
    const p = sc.p,
      look = playerLook();
    const base = {
      time: t,
      dir: p.dir,
      blink: blinkAt(t),
      happy: p.happy > 0,
      armsUp: p.happy > 0 && Math.sin(t * 10) > 0,
      sneeze: sneezePhase(),
    };
    let y = fy(p.f),
      pose = { ...base, walk: p.moving ? p.walkT : null };
    if (p.lift) y = sc.liftY;
    if (p.state === 'sit') {
      y -= SEAT_H[FURN_BY_ID[p.item.id].kind] || 34;
      pose = { ...base, sit: true, shadow: false };
    } else if (p.state === 'wheel') {
      const d = FURN_BY_ID[p.item.id];
      drawHamster(ctx, p.x, y - d.h * 0.52 + d.w * 0.46 - 12, 1.02, look, {
        ...base,
        walk: p.walkT,
        shadow: false,
        dir: 1,
      });
      return;
    } else if (poses[p.state]) {
      const q = poses[p.state](base, p, t);
      y += q.dy;
      pose = q.pose;
    }
    drawHamster(ctx, p.x, y, HS, look, pose);
  }
  function drawParts(ctx) {
    for (const q of sc.parts) {
      const k = 1 - q.t / q.life;
      ctx.globalAlpha = Math.min(1, k * 1.6);
      if (q.kind === 'heart') heart(ctx, q.x, q.y, q.r, '#ff5c8a');
      else if (q.kind === 'bubble') ell(ctx, q.x, q.y, q.r, q.r, 'rgba(255,255,255,.7)', '#a5d8ff', 1.2);
      else if (q.kind === 'steam') ell(ctx, q.x, q.y, q.r, q.r * 0.8, 'rgba(255,255,255,.5)');
      else if (q.kind === 'note') {
        ctx.fillStyle = '#845ef7';
        ctx.font = '800 26px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('♪', q.x, q.y);
      } else {
        ctx.fillStyle = '#ffd43b';
        ctx.beginPath();
        ctx.arc(q.x, q.y, q.r * 0.5, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }
  function draw(ctx) {
    const { w, h } = G.view,
      t = G.time,
      wx = sc.wxOut();
    drawSky(ctx, w, h, wx);
    ctx.save();
    // координаты дома со сдвигом камеры в целых пикселях устройства (как cam.apply, но без дробной части) —
    // тогда неподвижное из кэша (engine/side/cache.js) ложится 1:1 и совпадает с рисунком линиями (От12)
    const cam = sc.cam,
      dpr = G.view.dpr || 1,
      k = cam.k,
      tx = Math.round(dpr * cam.ax - k * cam.x),
      ty = Math.round(dpr * cam.ay - k * cam.y);
    ctx.setTransform(k, 0, 0, k, tx, ty);
    ctx.lineJoin = 'round';
    // что видно на экране (единицы дома, с запасом): комнаты и встроенные предметы других этажей не рисуем
    const view = (sc.view = sc.cam.visible(40));
    const floorSeen = (f) => fy(f) - geo.RH - 60 < view.y1 && fy(f) + geo.SLAB + 20 > view.y0;
    cache.begin(ctx, k, tx, ty, cal().season);
    drawHouseGround(ctx, desc, geo);
    cache.tiles('house', houseBox(desc, geo), view, (c) => drawHouseStill(c, desc, geo));
    drawHouseLive(ctx, desc, geo, view, wx);
    if (geo.lift) drawLift(ctx, geo, sc.liftY);
    if (desc.art && desc.art.back) desc.art.back(ctx, sc, t);
    for (const part of SIDE_PARTS) if (part.back) part.back(ctx, sc, t);
    for (const b of drawOrder)
      if (b.def.back && floorSeen(b.f)) b.def.back(ctx, b.x - (b.def.ref || 0), fy(b.f), t, sc, b);
    drawItems(ctx, sc, t);
    // Передняя стенка ванны, джакузи, бассейна закрывает хомячка, только пока он в них сидит (плавает). Кто просто
    // проходит мимо (хомячок, жители, гости, питомец), идёт по полу перед ними — как мимо шкафа или холодильника.
    // У предмета без своего состояния (реквизит с front) передний рисунок — всегда поверх: так задумано в описании.
    const over = (b) => !b.def.state || sc.using(b);
    for (const b of drawOrder)
      if (b.def.front && !over(b) && floorSeen(b.f)) b.def.front(ctx, b.x - (b.def.ref || 0), fy(b.f), t, sc, b);
    for (const part of SIDE_PARTS) if (part.front) part.front(ctx, sc, t);
    drawActors(ctx, sc, t);
    for (const part of SIDE_PARTS) if (part.draw) part.draw(ctx, sc, t);
    if (desc.art && desc.art.mid) desc.art.mid(ctx, sc, t);
    drawPlayer(ctx, t);
    for (const b of drawOrder)
      if (b.def.front && over(b) && floorSeen(b.f)) b.def.front(ctx, b.x - (b.def.ref || 0), fy(b.f), t, sc, b);
    if (desc.art && desc.art.front) desc.art.front(ctx, sc, t);
    drawParts(ctx);
    drawLight(ctx, sc, view);
    ctx.restore();
  }

  return sc;
}
