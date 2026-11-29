// ПЛОЩАДКА: ЯНДЕКС ИГРЫ (docs/ARCHITECTURE.md, раздел 37; docs/YANDEX.md). Сборка node dev/build.js yandex кладёт этот
// файл на место js/core/platform.js — экспорты те же (сборка сверяет). SDK подключает index.html сборки:
// <script src="/sdk.js"></script> (адрес отдаёт сама площадка; локально — npx @yandex-games/sdk-dev-proxy).
//
// Что делает (требования модерации 1.1, 1.3, 1.19, 4.7, 1.6.1.8 — https://yandex.ru/dev/games/doc/ru/concepts/requirements):
//   • YaGames.init() — сразу при загрузке модуля; всё остальное ждёт его;
//   • platformReady() → ysdk.features.LoadingAPI.ready() — игра загрузилась (заставка на экране);
//   • setGameplay(on) → GameplayAPI.start() / stop() — только при смене; пока площадка держит паузу — не зовём (она
//     сама зовёт stop() и start()), после — догоняем, если за это время игра поменяла своё состояние;
//   • события game_api_pause / game_api_resume (реклама при запуске игры, переключение вкладки) → platformHeld() и
//     onPlatformHold: игра стоит (features/pause.js), звук молчит (core/audio.js), мини-игры замирают (minigames/kit.js);
//   • окно игры потеряло фокус (нажали на Яндекс вокруг игры — blur) — то же самое, пока фокус не вернётся (требование
//     1.3: «звук выключается при потере фокуса»); GameplayAPI при этом идёт как обычно (stop — игра на паузе);
//   • контекстное меню и выделение по долгому нажатию в игре — выключены.
// Своей рекламы, покупок, облачных сохранений и входа в Яндекс ID в этой версии нет (решение заказчика, 29 ноября).

export const PLATFORM = 'yandex';
// ставить на экран «Домой» и скачивать файлы с площадки нельзя, внешних ссылок быть не должно (требования 8.4.2, 8.4.4)
export const CAN = { install: false, files: false, links: false };

let ysdk = null,
  sdkHeld = false, // площадка прислала game_api_pause
  away = false, // окно игры без фокуса
  held = false, // одно из двух — игра стоит и молчит
  want = false, // идёт ли игра по мнению игры
  sent = false; // что площадка знает от нас (start / stop)
const subs = [];

function hold() {
  const on = sdkHeld || away;
  if (held === on) return;
  held = on;
  for (const fn of subs) {
    try {
      fn(on);
    } catch (e) {
      console.error(e);
    }
  }
  if (!sdkHeld) sync(); // площадка вернула свой start() — если игра за это время встала (или пошла), сказать ей
}
function sync() {
  // пока площадка держит паузу, start() / stop() зовёт она сама; без фокуса — зовём мы (игра встала)
  if (!ysdk || sdkHeld || want === sent) return;
  sent = want;
  const api = ysdk.features && ysdk.features.GameplayAPI;
  if (api) want ? api.start() : api.stop();
}

const ready = (async () => {
  try {
    if (typeof YaGames === 'undefined') throw new Error('нет /sdk.js');
    ysdk = await YaGames.init();
    ysdk.on('game_api_pause', () => {
      sdkHeld = true;
      hold();
    });
    ysdk.on('game_api_resume', () => {
      sdkHeld = false;
      hold();
    });
    sync();
  } catch (e) {
    console.warn('Яндекс Игры: SDK не загрузился —', e && e.message); // игра идёт и без площадки
  }
  return ysdk;
})();

window.addEventListener('blur', () => {
  away = true;
  hold();
});
window.addEventListener('focus', () => {
  away = false;
  hold();
});

// долгое нажатие и правая кнопка: ни контекстного меню, ни выделения (поля ввода имени — как обычно)
const editable = (t) => t && t.closest && t.closest('input, textarea, [contenteditable]');
document.addEventListener('contextmenu', (e) => editable(e.target) || e.preventDefault());
document.addEventListener('selectstart', (e) => editable(e.target) || e.preventDefault());

/** Игра загрузилась и готова (заставка на экране). */
export function platformReady() {
  ready.then((y) => y && y.features && y.features.LoadingAPI && y.features.LoadingAPI.ready());
}
/** Идёт ли сейчас игра (для площадки: разметка геймплея). */
export function setGameplay(on) {
  want = !!on;
  sync();
}
/** Площадка держит игру на паузе. */
export const platformHeld = () => held;
/** Подписаться на «площадка просит паузу / отпустила». */
export function onPlatformHold(fn) {
  subs.push(fn);
}
