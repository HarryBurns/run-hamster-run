// Сборка для Яндекс Игр: чем она отличается от игры на своём сайте. Читает dev/build.js (node dev/build.js yandex).
// Что и зачем — docs/YANDEX.md; требования площадки — https://yandex.ru/dev/games/doc/ru/concepts/requirements
module.exports = {
  name: 'Яндекс Игры',
  // архив до 100 МБ в распакованном виде (требование 1.21)
  maxBytes: 100 * 1024 * 1024,
  /**
   * Страница игры для площадки: SDK Яндекс Игр — до запуска игры (адрес /sdk.js отдаёт сама площадка, локально —
   * npx @yandex-games/sdk-dev-proxy); без «приложения на экране Домой» (manifest, мета-теги для iOS) — игра живёт
   * внутри Яндекс Игр.
   */
  html(text) {
    const drop = [
      /\s*<link rel="manifest"[^>]*>/,
      /\s*<link rel="apple-touch-icon"[^>]*>/,
      /\s*<meta name="apple-mobile-web-app-[^>]*>/g,
      /\s*<meta name="mobile-web-app-capable"[^>]*>/,
      /\s*<!-- игра как приложение[^>]*-->/,
      /\s*<!-- во весь экран: игра заходит под строку состояния[^>]*-->/,
    ];
    for (const re of drop) text = text.replace(re, '');
    const boot = text.indexOf('  <script>');
    if (boot < 0) throw new Error('index.html: не нашла скрипт запуска игры');
    return (
      text.slice(0, boot) +
      '  <!-- Яндекс Игры: SDK площадки (platforms/yandex/platform.js) -->\n  <script src="/sdk.js"></script>\n' +
      text.slice(boot)
    );
  },
  /** Что в сборку не нужно (пути от корня игры). */
  skip: (p) => /^assets\/icons\/(apple-touch-icon|icon-maskable)/.test(p),
  /** Проверки готовой страницы: возвращают список ошибок. */
  check(html) {
    const bad = [];
    if (!html.includes('<script src="/sdk.js"></script>')) bad.push('нет SDK /sdk.js');
    if (/manifest|serviceWorker|sw\.js/.test(html)) bad.push('на странице осталось «приложение» (manifest, sw.js)');
    if (/<a\s[^>]*href=["']https?:/i.test(html)) bad.push('внешняя ссылка на странице');
    return bad;
  },
};
