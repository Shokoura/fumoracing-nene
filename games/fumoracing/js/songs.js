// Custom music (not in the original): audio files the site owner puts in the game's music/ folder, offered in
// Options > Audio as the race music and the menu music (js/menu.js, js/main.js).
// The site can't list a folder, so the game finds the files one of two ways:
//   music/list.txt  one file name per line, optionally followed by " | " and the name to show
//                   ("# ..." lines and blank lines are skipped)
//   otherwise       music/1.mp3, music/2.mp3, ... (numbered from 1, up to the first one missing)
// Songs without a name in list.txt show the title from their ID3 tag, or else their file name.
const DIR = 'music/';
const MAX_NUMBERED = 99;
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)$/i;

/** [{ file, url, name }] in list order; [] when there are none (or the folder is missing). */
export async function loadSongs() {
  let list = [];
  try {
    const res = await fetch(DIR + 'list.txt', { cache: 'no-store' });
    if (res.ok && !/html/i.test(res.headers.get('content-type') || '')) list = parseList(await res.text());
  } catch { /* no list */ }
  if (!list.length) list = await numbered();
  const seen = new Set();
  list = list.filter((s) => !seen.has(s.file) && seen.add(s.file));
  // files that are missing (a typo in list.txt) are left out
  await Promise.all(list.map(async (s) => {
    const title = await tagTitle(s.url);
    if (title === null) s.missing = true; else if (!s.name) s.name = title || prettyName(s.file);
  }));
  return list.filter((s) => !s.missing);
}

function parseList(text) {
  const out = [];
  for (let line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    line = line.trim(); if (!line || line.startsWith('#')) continue;
    const bar = line.indexOf('|');
    let file = (bar >= 0 ? line.slice(0, bar) : line).trim(); const name = bar >= 0 ? line.slice(bar + 1).trim() : '';
    file = file.replace(/^\.?\/+/, '').replace(/^music\//i, '');
    if (!file || file.includes('..') || !AUDIO_EXT.test(file)) continue;
    out.push({ file, url: DIR + file.split('/').map(encodeURIComponent).join('/'), name });
  }
  return out;
}

async function numbered() {
  const out = [];
  for (let i = 1; i <= MAX_NUMBERED; i++) {
    const file = `${i}.mp3`, url = DIR + file;
    let ok = false;
    try { const res = await fetch(url, { method: 'HEAD', cache: 'no-store' }); ok = res.ok && !/html|text/i.test(res.headers.get('content-type') || ''); } catch { /* missing */ }
    if (!ok) break;
    out.push({ file, url, name: '' });
  }
  return out;
}

const prettyName = (file) => file.split('/').pop().replace(AUDIO_EXT, '').replace(/[_]+/g, ' ').trim() || file;

/** The title (TIT2) of an ID3v2 tag at the start of the file, read from its first bytes only ('' without one; null
 *  when the file is missing). */
async function tagTitle(url) {
  let reader = null;
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-262143' } });
    if (!res.ok || /html/i.test(res.headers.get('content-type') || '')) return null;
    if (!res.body) return '';
    reader = res.body.getReader();
    const parts = []; let have = 0, need = 10, size = 0;
    while (have < need) {
      const { value, done } = await reader.read(); if (done || !value) break;
      parts.push(value); have += value.length;
      if (!size && have >= 10) {
        const h = join(parts, 10);
        if (h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33) return '';      // "ID3"
        size = 10 + syncsafe(h, 6); need = Math.min(size, 262144);
      }
    }
    return parseTitle(join(parts, Math.min(have, need)));
  } catch { return null; } finally { if (reader) reader.cancel().catch(() => {}); }
}
function join(parts, n) {
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { if (o >= n) break; const k = Math.min(p.length, n - o); out.set(p.subarray(0, k), o); o += k; }
  return out;
}
const syncsafe = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
function parseTitle(b) {
  const ver = b[3], flags = b[5];
  let p = 10;
  if (ver >= 3 && flags & 0x40) p += ver === 4 ? syncsafe(b, 10) : 4 + ((b[10] << 24) | (b[11] << 16) | (b[12] << 8) | b[13]);  // extended header
  const idLen = ver === 2 ? 3 : 4, hdr = ver === 2 ? 6 : 10;
  while (p + hdr <= b.length) {
    const id = String.fromCharCode(...b.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    const len = ver === 2 ? (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5] : ver === 4 ? syncsafe(b, p + 4) : ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]) >>> 0;
    const body = b.subarray(p + hdr, Math.min(b.length, p + hdr + len));
    if (id === 'TIT2' || id === 'TT2') return text(body);
    p += hdr + len;
  }
  return '';
}
function text(body) {
  if (!body.length) return '';
  const enc = body[0], data = body.subarray(1);
  const label = enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : enc === 3 ? 'utf-8' : 'latin1';
  try { return new TextDecoder(label).decode(data).replace(/\u0000.*$/s, '').trim(); } catch { return ''; }
}
