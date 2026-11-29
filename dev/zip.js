// Маленький упаковщик ZIP без зависимостей (для dev/build.js): файлы сжимаются deflate (zlib), уже сжатые (mp3, png)
// кладутся как есть. Имена — латиница, разделитель «/» (так требуют площадки: Яндекс Игры, требование 1.22).
//   writeZip(путь_к_zip, [{ name: 'js/main.js', data: Buffer }])
const fs = require('fs');
const zlib = require('zlib');

const STORE = /\.(mp3|ogg|png|jpg|jpeg|webp|gif|woff2|zip)$/i;

/** Дата и время файла в формате DOS (ZIP хранит их так). */
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function writeZip(file, entries, when = new Date()) {
  const { time, date } = dosTime(when);
  const parts = [],
    central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'),
      crc = zlib.crc32(e.data) >>> 0,
      store = STORE.test(e.name),
      body = store ? e.data : zlib.deflateRawSync(e.data, { level: 9 }),
      method = store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // нужна версия 2.0
    local.writeUInt16LE(0, 6); // флаги
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4); // кем сделано
    cen.writeUInt16LE(20, 6); // нужна версия
    cen.writeUInt16LE(0, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt16LE(0, 30); // доп. поле
    cen.writeUInt16LE(0, 32); // комментарий
    cen.writeUInt16LE(0, 34); // диск
    cen.writeUInt16LE(0, 36); // внутренние атрибуты
    cen.writeUInt32LE(0, 38); // внешние атрибуты
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + body.length;
  }
  const cenSize = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  fs.writeFileSync(file, Buffer.concat([...parts, ...central, end]));
}

module.exports = { writeZip };
