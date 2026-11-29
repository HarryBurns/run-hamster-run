// Простой упаковщик MP4 (ISO BMFF) для ролика площадок: видео H.264 и звук AAC, уже сжатые браузером (WebCodecs —
// VideoEncoder / AudioEncoder, см. dev/promo.js). Обычный (не «фрагментированный») MP4 с moov в начале файла —
// так его понимают все проигрыватели и консоли площадок. Без B-кадров (их нет у кодировщика Chromium), без списков
// правок; один кадр — один «кусок» (stsc 1-1-1).
//
//   const mp4 = require('./mp4.js');
//   fs.writeFileSync('promo.mp4', mp4.mux({ video, audio }));
//   video: { width, height, timescale, description (avcC), samples: [{ data, dur, key }] }
//   audio: { sampleRate, channels, description (AudioSpecificConfig), samples: [{ data, dur }] } — можно без звука
const u8 = (n) => Buffer.from([n & 255]);
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n >>> 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const zeros = (n) => Buffer.alloc(n);
const str = (s) => Buffer.from(s, 'latin1');
const box = (type, ...parts) => {
  const body = Buffer.concat(parts.flat());
  return Buffer.concat([u32(8 + body.length), str(type), body]);
};
const full = (type, version, flags, ...parts) => box(type, u8(version), u8(flags >> 16), u16(flags & 0xffff), ...parts);
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32);

function stts(samples) {
  const runs = [];
  for (const s of samples) {
    const last = runs[runs.length - 1];
    if (last && last[1] === s.dur) last[0]++;
    else runs.push([1, s.dur]);
  }
  return full('stts', 0, 0, u32(runs.length), ...runs.map(([n, d]) => [u32(n), u32(d)]));
}

// дескриптор MPEG-4 (esds): тег и длина (до 127 байт — одним байтом)
const desc = (tag, ...parts) => {
  const body = Buffer.concat(parts.flat());
  if (body.length > 127) throw new Error('mp4: слишком длинный дескриптор');
  return Buffer.concat([u8(tag), u8(body.length), body]);
};

function sampleEntry(t) {
  if (t.kind === 'video') {
    return box(
      'avc1',
      zeros(6),
      u16(1), // data_reference_index
      zeros(16),
      u16(t.width),
      u16(t.height),
      u32(0x480000),
      u32(0x480000),
      zeros(4),
      u16(1), // кадров в сэмпле
      zeros(32), // имя кодека
      u16(0x18),
      u16(0xffff),
      box('avcC', Buffer.from(t.description)),
      box('pasp', u32(1), u32(1)),
    );
  }
  const asc = Buffer.from(t.description);
  return box(
    'mp4a',
    zeros(6),
    u16(1),
    zeros(8),
    u16(t.channels),
    u16(16),
    zeros(4),
    u32(t.sampleRate * 0x10000),
    full(
      'esds',
      0,
      0,
      desc(
        3,
        u16(0), // ES_ID
        u8(0),
        desc(4, u8(0x40), u8(0x15), zeros(3), u32(t.bitrate || 128000), u32(t.bitrate || 128000), desc(5, asc)),
        desc(6, u8(2)),
      ),
    ),
  );
}

function trak(t, id, offsets, movieDur) {
  const video = t.kind === 'video';
  const dur = t.samples.reduce((a, s) => a + s.dur, 0);
  const stbl = [
    full('stsd', 0, 0, u32(1), sampleEntry(t)),
    stts(t.samples),
    video
      ? full(
          'stss',
          0,
          0,
          u32(t.samples.filter((s) => s.key).length),
          ...t.samples.map((s, i) => (s.key ? u32(i + 1) : null)).filter(Boolean),
        )
      : null,
    full('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1)),
    full('stsz', 0, 0, u32(0), u32(t.samples.length), ...t.samples.map((s) => u32(s.data.length))),
    full('stco', 0, 0, u32(offsets.length), ...offsets.map(u32)),
  ].filter(Boolean);
  return box(
    'trak',
    full(
      'tkhd',
      0,
      3,
      u32(0),
      u32(0),
      u32(id),
      zeros(4),
      u32(movieDur),
      zeros(8),
      u16(0),
      u16(0),
      u16(video ? 0 : 0x100),
      zeros(2),
      ...MATRIX,
      u32(video ? t.width * 0x10000 : 0),
      u32(video ? t.height * 0x10000 : 0),
    ),
    box(
      'mdia',
      full('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(dur), u16(0x55c4), u16(0)),
      full('hdlr', 0, 0, u32(0), str(video ? 'vide' : 'soun'), zeros(12), str(video ? 'Video\0' : 'Sound\0')),
      box(
        'minf',
        video ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4)),
        box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
        box('stbl', ...stbl),
      ),
    ),
  );
}

function mux({ video, audio }) {
  const tracks = [{ kind: 'video', ...video }];
  if (audio && audio.samples.length) tracks.push({ kind: 'audio', timescale: audio.sampleRate, ...audio });
  const MS = 1000; // время всего ролика — в миллисекундах
  const movieDur = Math.max(
    ...tracks.map((t) => Math.round((t.samples.reduce((a, s) => a + s.dur, 0) * MS) / t.timescale)),
  );
  const ftyp = box('ftyp', str('isom'), u32(0x200), str('isom'), str('iso2'), str('avc1'), str('mp41'));
  // сэмплы вперемешку по времени (видео и звук рядом — проигрыватель не прыгает по файлу)
  const order = [];
  for (const [ti, t] of tracks.entries()) {
    let at = 0;
    for (const [si, s] of t.samples.entries()) {
      order.push({ ti, si, time: at / t.timescale });
      at += s.dur;
    }
  }
  order.sort((a, b) => a.time - b.time || a.ti - b.ti);
  const build = (base) => {
    const offs = tracks.map(() => []);
    let p = base;
    for (const o of order) {
      offs[o.ti][o.si] = p;
      p += tracks[o.ti].samples[o.si].data.length;
    }
    return box(
      'moov',
      full(
        'mvhd',
        0,
        0,
        u32(0),
        u32(0),
        u32(MS),
        u32(movieDur),
        u32(0x10000),
        u16(0x100),
        zeros(10),
        ...MATRIX,
        zeros(24),
        u32(tracks.length + 1),
      ),
      ...tracks.map((t, i) => trak(t, i + 1, offs[i], movieDur)),
    );
  };
  // размер moov от смещений не зависит (stco — по 4 байта): считаем дважды
  const size = build(0).length;
  const moov = build(ftyp.length + size + 8);
  const data = order.map((o) => Buffer.from(tracks[o.ti].samples[o.si].data));
  const mdatLen = data.reduce((a, d) => a + d.length, 0);
  return Buffer.concat([ftyp, moov, u32(8 + mdatLen), str('mdat'), ...data]);
}

module.exports = { mux };
