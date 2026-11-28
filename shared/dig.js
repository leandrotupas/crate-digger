// Digging helpers: version-split suggestions, "find the edit" queries and
// library import parsing (CSV, tab-separated TXT, rekordbox TXT and XML).
import { tidy } from './normalize.js';
import { parseCsv } from './tracklist.js';
import { toCamelot } from './camelot.js';

const EDIT_WORDS = /\b(edit|bootleg|flip|mash-?up|remix|rmx|vip|rework|re-?edit|blend|refix|rerub|dub|cover)\b/i;
const GENERIC_VERSION = /^(original|extended|club|radio|main|short|long)( mix| version| edit)?$/i;

/** True when a track is probably an unofficial edit, bootleg or remix (often only on SoundCloud). */
export function isEditLike(t) {
  return EDIT_WORDS.test(t.version || '') || EDIT_WORDS.test(t.title || '');
}

/** Search queries for tracking down an edit: precise first, then looser. */
export function editQueries(t) {
  const version = GENERIC_VERSION.test(t.version || '') ? '' : (t.version || '');
  const q = (...p) => tidy(p.filter(Boolean).join(' '));
  const out = [q(t.artist, t.title, version), q(t.title, version)];
  if (t.remixer) out.push(q(t.remixer, t.title));
  return [...new Set(out.filter(Boolean))];
}

/**
 * When a title ends in an unbracketed "… remix/edit" and there is no version,
 * suggest ways to split it into title + version (shortest version first).
 * "do it mach5 2011 remix" -> [{title:'do it mach5', version:'2011 remix'}, {title:'do it', version:'mach5 2011 remix'}, …]
 */
export function suggestVersionSplit(t) {
  if (t.version) return [];
  const title = tidy(t.title);
  const m = title.match(/^(.*\S)\s+(remix|rmx|edit|bootleg|flip|rework|mashup|mash-up|vip|refix|re-edit|dub)$/i);
  if (!m) return [];
  const words = m[1].split(/\s+/);
  const out = [];
  // Version = the keyword alone, or with up to two words before it.
  for (let n = 0; n <= Math.min(2, words.length - 1); n++) {
    const versionWords = [...words.slice(words.length - n), m[2]];
    const rest = words.slice(0, words.length - n).join(' ');
    if (!rest) continue;
    out.push({ title: rest, version: versionWords.join(' '), remixer: n ? words.slice(words.length - n).join(' ') : '' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Import

export const IMPORT_FIELDS = [
  ['artist', 'Artist'], ['title', 'Title'], ['version', 'Version / mix'], ['label', 'Label'], ['release', 'Release / album'],
  ['year', 'Year'], ['genre', 'Genre'], ['bpm', 'BPM'], ['musical_key', 'Key'], ['energy', 'Energy / rating'],
  ['status', 'Status'], ['store', 'Store'], ['file_path', 'File path'], ['file_format', 'File format'],
  ['duration_ms', 'Duration'], ['notes', 'Notes'], ['tags', 'Tags'], ['expected_price', 'Price'],
];

const HEADER_ALIASES = {
  artist: ['artist', 'artists', 'artist name', 'band'],
  title: ['title', 'track title', 'track', 'name', 'track name', 'song'],
  version: ['version', 'mix', 'mix name', 'remix', 'mix / version', 'remix / version'],
  label: ['label', 'record label', 'publisher'],
  release: ['release', 'album', 'ep', 'album title', 'release title', 'item title', 'item'],
  year: ['year', 'release year'],
  genre: ['genre', 'style'],
  bpm: ['bpm', 'tempo', 'averagebpm', 'average bpm'],
  musical_key: ['key', 'musical key', 'tonality', 'initial key', 'camelot'],
  energy: ['energy', 'rating', 'stars'],
  status: ['status'],
  store: ['store', 'shop', 'platform', 'purchased from'],
  file_path: ['location', 'file path', 'path', 'file', 'file name', 'filename'],
  file_format: ['format', 'file format', 'file type', 'kind', 'type'],
  duration_ms: ['time', 'duration', 'length', 'totaltime', 'total time'],
  notes: ['notes', 'comment', 'comments', 'my tag'],
  tags: ['tags', 'my tags'],
  expected_price: ['price', 'item price', 'paid', 'amount'],
};

/** Decode a file: rekordbox writes playlist TXT files as UTF-16. */
export function decodeBytes(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length > 3 && b[1] === 0 && b[3] === 0) return new TextDecoder('utf-16le').decode(b);
  return new TextDecoder('utf-8').decode(b).replace(/^﻿/, '');
}

function xmlDecode(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
}

/** rekordbox Location URL -> local path. */
export function rekordboxPath(loc) {
  if (!loc) return '';
  let p = String(loc).replace(/^file:\/\/localhost/i, '').replace(/^file:\/\//i, '');
  try { p = decodeURIComponent(p); } catch { /* keep as is */ }
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1).replace(/\//g, '\\');
  return p;
}

/** Parse the COLLECTION section of a rekordbox XML export. */
export function parseRekordboxXml(text) {
  const col = String(text).match(/<COLLECTION\b[^>]*>([\s\S]*?)<\/COLLECTION>/i);
  if (!col) return null;
  const rows = [];
  for (const m of col[1].matchAll(/<TRACK\b([^>]*?)\/?>/gi)) {
    const a = {};
    for (const am of m[1].matchAll(/([A-Za-z]+)="([^"]*)"/g)) a[am[1]] = xmlDecode(am[2]);
    if (!a.Name && !a.Location) continue;
    rows.push({
      artist: a.Artist || '', title: a.Name || '', version: a.Mix || '', label: a.Label || '', release: a.Album || '', year: a.Year && a.Year !== '0' ? a.Year : '',
      genre: a.Genre || '', bpm: a.AverageBpm && Number(a.AverageBpm) > 0 ? String(Math.round(Number(a.AverageBpm) * 100) / 100) : '', musical_key: a.Tonality || '',
      energy: a.Rating && Number(a.Rating) > 0 ? String(Math.min(5, Math.round(Number(a.Rating) / 51))) : '',
      file_path: rekordboxPath(a.Location), file_format: (a.Kind || '').replace(/\s*File$/i, ''), duration_ms: a.TotalTime ? String(Number(a.TotalTime) * 1000) : '',
      notes: a.Comments || '',
    });
  }
  return rows;
}

/**
 * Turn pasted or uploaded text into { format, headers, rows } (rows are arrays),
 * or { format: 'rekordbox-xml', records } for rekordbox XML.
 */
export function parseImportText(text) {
  const s = String(text || '').replace(/^﻿/, '');
  if (/<DJ_PLAYLISTS\b/i.test(s)) {
    const records = parseRekordboxXml(s) || [];
    return { format: 'rekordbox-xml', records };
  }
  const firstLine = s.split(/\r?\n/).find((l) => l.trim()) || '';
  const tab = firstLine.includes('\t');
  const rows = tab
    ? s.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split('\t').map((c) => c.trim()))
    : parseCsv(s).filter((r) => r.some((c) => String(c).trim())).map((r) => r.map((c) => String(c).trim()));
  if (!rows.length) return { format: tab ? 'tsv' : 'csv', headers: [], rows: [] };
  const headers = rows[0];
  const rekordbox = tab && headers.includes('Track Title') && headers.includes('Artist');
  return { format: rekordbox ? 'rekordbox-txt' : tab ? 'tsv' : 'csv', headers, rows: rows.slice(1) };
}

/** Guess which column feeds which field. Returns { field: columnIndex }. */
export function guessMapping(headers) {
  const map = {};
  const norm = headers.map((h) => String(h || '').toLowerCase().replace(/[_#]+/g, ' ').trim());
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const i = norm.findIndex((h, idx) => aliases.includes(h) && !Object.values(map).includes(idx));
    if (i >= 0) map[field] = i;
  }
  return map;
}

function durationMs(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (/^\d+(:\d{2}){1,2}$/.test(s)) return String(s.split(':').map(Number).reduce((a, n) => a * 60 + n, 0) * 1000);
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return '';
  return String(n > 36000 ? Math.round(n) : Math.round(n * 1000)); // seconds vs ms
}

const STATUS_WORDS = { wishlist: 'wishlist', wanted: 'wishlist', 'to buy': 'wishlist', purchased: 'purchased', bought: 'purchased', downloaded: 'downloaded', 'in library': 'in_library', in_library: 'in_library', library: 'in_library', archived: 'archived' };

/** Map parsed rows into track objects using a column mapping. Rows without a title are skipped. */
export function rowsToTracks(rows, mapping) {
  const get = (r, f) => (mapping[f] != null && mapping[f] !== '' ? String(r[mapping[f]] ?? '').trim() : '');
  const out = [];
  const skipped = [];
  rows.forEach((r, i) => {
    const t = {};
    for (const [f] of IMPORT_FIELDS) { const v = get(r, f); if (v) t[f] = v; }
    if (!t.title) { skipped.push({ row: i + 2, reason: 'No title' }); return; }
    out.push(cleanRecord(t));
  });
  return { tracks: out, skipped };
}

/** Normalise one imported record so the server accepts it. Bad values are dropped, not guessed. */
export function cleanRecord(t) {
  const r = { ...t };
  if (r.bpm) { const b = Number(String(r.bpm).replace(',', '.')); if (b >= 40 && b <= 300) r.bpm = Math.round(b * 100) / 100; else delete r.bpm; }
  if (r.musical_key && !toCamelot(r.musical_key)) delete r.musical_key;
  if (r.energy) { const e = Math.round(Number(r.energy)); if (e >= 1 && e <= 5) r.energy = e; else delete r.energy; }
  if (r.status) { const s = STATUS_WORDS[String(r.status).toLowerCase().trim()]; if (s) r.status = s; else delete r.status; }
  if (r.duration_ms) { const d = durationMs(r.duration_ms); if (d) r.duration_ms = Number(d); else delete r.duration_ms; }
  if (r.tags && typeof r.tags === 'string') r.tags = r.tags.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (r.expected_price) { const p = Number(String(r.expected_price).replace(/[^\d.,-]/g, '').replace(',', '.')); if (Number.isFinite(p) && p >= 0) r.expected_price = p; else delete r.expected_price; }
  if (r.year && !/^\d{4}$/.test(String(r.year).slice(0, 4))) delete r.year; else if (r.year) r.year = String(r.year).slice(0, 4);
  for (const k of Object.keys(r)) if (r[k] === '' || r[k] == null) delete r[k];
  return r;
}
