#!/usr/bin/env node
// y2r Crate Digger local companion.
// Scans a music folder, estimates BPM and key, matches files to saved tracks
// and (with --apply) writes file paths and estimates back to the app.
import { readdir, stat, readFile, writeFile } from 'node:fs/promises';
import { join, extname, basename, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { analyse } from './analyze.js';
import { parseTrackLine, dedupeKey, normKey } from '../shared/normalize.js';
import { toCamelot } from '../shared/camelot.js';

const AUDIO = new Set(['.mp3', '.wav', '.aif', '.aiff', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.alac']);
const CACHE = join(homedir(), '.crate-digger-companion-cache.json');

const HELP = `y2r Crate Digger companion

Usage:
  npm run companion -- <music folder> [options]

Options:
  --server URL        Crate Digger address (default http://127.0.0.1:4777)
  --user NAME         Your Crate Digger username (password is asked for,
                      or read from CRATE_DIGGER_PASSWORD)
  --apply             Write changes. Without it nothing is changed (dry run).
  --overwrite         Replace BPM, key and paths you already have.
  --add-missing       Add files that match no saved track, as In Library.
  --mark-in-library   Set matched tracks to In Library (a file is on disk).
  --no-analysis       Only match files and paths; skip BPM and key.
  --offline           Analyse and report only; do not contact the app.
  --report FILE       Also write the full report as JSON.

BPM and key are estimates from the audio and are saved as "estimated".
Tags already in the files (BPM, initial key) are used first when present.`;

function args(argv) {
  const o = { server: 'http://127.0.0.1:4777', folder: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--server') o.server = argv[++i];
    else if (a === '--user') o.user = argv[++i];
    else if (a === '--report') o.report = argv[++i];
    else if (a.startsWith('--')) o[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true;
    else o.folder = a;
  }
  return o;
}

async function walk(dir, out = []) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch (e) { console.warn(`  Skipped ${dir}: ${e.code || e.message}`); return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (AUDIO.has(extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

async function loadCache() { try { return JSON.parse(await readFile(CACHE, 'utf8')); } catch { return {}; } }
async function saveCache(c) { try { await writeFile(CACHE, JSON.stringify(c)); } catch (e) { console.warn(`Could not save cache: ${e.message}`); } }

function ask(question, { hidden = false } = {}) {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); res(a); });
  });
}

function client(server) {
  let cookie = '';
  return async (method, path, body) => {
    let res;
    try {
      res = await fetch(new URL(path, server), { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error(`Cannot reach Crate Digger at ${server}. Start it with "npm start" first.`);
    }
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  };
}

/** Who a file says it is: tags first, then "Artist - Title (Version)" from the file name. */
function identity(file, info) {
  if (info.artist && info.title) {
    const p = parseTrackLine(`${info.artist} - ${info.title}`);
    return { artist: p.artist, title: p.title, version: p.version, from: 'tags' };
  }
  const name = basename(file, extname(file)).replace(/^\d{1,3}[\s._-]+/, '').replace(/_/g, ' ');
  const p = parseTrackLine(name);
  if (p.hasArtist && p.title) return { artist: p.artist, title: p.title, version: p.version, from: 'file name' };
  return { artist: info.artist || '', title: info.title || name, version: '', from: info.title ? 'tags' : 'file name' };
}

const samePath = (a, b) => (process.platform === 'win32' || /^[A-Za-z]:/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

async function main() {
  const o = args(process.argv.slice(2));
  if (o.help || !o.folder) { console.log(HELP); process.exit(o.help ? 0 : 1); }
  const folder = resolve(o.folder);
  console.log(`Scanning ${folder} …`);
  const files = await walk(folder);
  if (!files.length) { console.log('No audio files found.'); return; }
  console.log(`${files.length} audio file${files.length === 1 ? '' : 's'}. Reading tags${o.noAnalysis ? '' : ' and estimating BPM and key'} (cached after the first run).`);

  const cache = await loadCache();
  const results = [];
  let done = 0;
  const queue = [...files];
  const worker = async () => {
    while (queue.length) {
      const file = queue.shift();
      const st = await stat(file);
      const key = `${file}|${st.size}|${Math.round(st.mtimeMs)}${o.noAnalysis ? '|tags' : ''}`;
      try {
        let info = cache[key];
        if (!info) {
          info = o.noAnalysis ? { ...(await import('./analyze.js').then((m) => m.probe(file))) } : await analyse(file);
          cache[key] = info;
        }
        results.push({ file, size: st.size, info, id: identity(file, info) });
      } catch (e) {
        results.push({ file, size: st.size, error: e.message });
      }
      done++;
      if (process.stdout.isTTY) process.stdout.write(`\r  ${done}/${files.length}`);
    }
  };
  await Promise.all([worker(), worker()]);
  if (process.stdout.isTTY) process.stdout.write('\n');
  await saveCache(cache);
  const failed = results.filter((r) => r.error);
  if (failed.length && failed.every((r) => /not found/.test(r.error))) { console.error(failed[0].error); process.exit(1); }

  // Duplicate audio files: same identity, or same length and size.
  const dupes = [];
  const byId = new Map();
  const bySig = new Map();
  for (const r of results.filter((x) => !x.error)) {
    const k = dedupeKey(r.id);
    if (!byId.has(k)) byId.set(k, []);
    byId.get(k).push(r);
    const sig = `${Math.round(r.info.duration || 0)}|${r.size}`;
    if (!bySig.has(sig)) bySig.set(sig, []);
    bySig.get(sig).push(r);
  }
  for (const g of byId.values()) if (g.length > 1) dupes.push({ reason: 'same artist, title and version', files: g.map((x) => x.file) });
  for (const g of bySig.values()) if (g.length > 1 && !dupes.some((d) => g.every((x) => d.files.includes(x.file)))) dupes.push({ reason: 'same length and file size', files: g.map((x) => x.file) });

  const report = { folder, files: results.length, failed: failed.map((f) => ({ file: f.file, error: f.error })), duplicates: dupes, matched: [], unmatched: [], changes: [] };

  if (o.offline) {
    for (const r of results.filter((x) => !x.error)) {
      console.log(`${r.id.artist || '?'} – ${r.id.title}${r.id.version ? ` (${r.id.version})` : ''}  ${r.info.bpmTag || r.info.tempo?.bpm || '—'} BPM  ${toCamelot(r.info.keyTag) || toCamelot(r.info.key?.key) || '—'}`);
    }
  } else {
    const api = client(o.server);
    const user = o.user || await ask('Crate Digger username: ');
    const password = process.env.CRATE_DIGGER_PASSWORD || await ask('Password: ', { hidden: true });
    await api('POST', '/api/login', { username: user, password });
    const tracks = await api('GET', '/api/tracks');
    const byKey = new Map(tracks.map((t) => [dedupeKey(t), t]));
    const byArtistTitle = new Map();
    for (const t of tracks) {
      const k = `${normKey(t.artist)}|${normKey(t.title)}`;
      byArtistTitle.set(k, byArtistTitle.has(k) ? null : t); // null = ambiguous
    }
    const toAdd = [];
    const claimed = new Set();
    // Files already linked to a track go first, then shorter names (copies usually have suffixes).
    const ordered = results.filter((x) => !x.error).sort((a, b) => Number(tracks.some((t) => t.file_path && samePath(t.file_path, b.file))) - Number(tracks.some((t) => t.file_path && samePath(t.file_path, a.file))) || a.file.length - b.file.length);
    for (const r of ordered) {
      const t = tracks.find((x) => x.file_path && samePath(x.file_path, r.file)) || byKey.get(dedupeKey(r.id)) || byArtistTitle.get(`${normKey(r.id.artist)}|${normKey(r.id.title)}`);
      if (!t) { report.unmatched.push({ file: r.file, ...r.id }); toAdd.push(r); continue; }
      if (claimed.has(t.id)) { report.matched.push({ file: r.file, track: t.id, name: `${t.artist} – ${t.title}`, note: 'another file was already matched to this track' }); continue; }
      claimed.add(t.id);
      report.matched.push({ file: r.file, track: t.id, name: `${t.artist} – ${t.title}` });
      const patch = {};
      const prov = { ...(t.provenance || {}) };
      if (!t.file_path || (o.overwrite && !samePath(t.file_path, r.file))) patch.file_path = r.file;
      if (!t.file_format) patch.file_format = extname(r.file).slice(1).toUpperCase().replace('AIF', 'AIFF').replace('AIFFF', 'AIFF');
      if (!t.duration_ms && r.info.duration) patch.duration_ms = Math.round(r.info.duration * 1000);
      if (!o.noAnalysis || r.info.bpmTag) {
        const bpm = r.info.bpmTag || r.info.tempo?.bpm;
        if (bpm && (!t.bpm || o.overwrite) && bpm !== t.bpm) { patch.bpm = bpm; prov.bpm = r.info.bpmTag ? 'tag' : 'estimated'; }
        const cam = toCamelot(r.info.keyTag) || toCamelot(r.info.key?.key);
        if (cam && (!t.camelot || o.overwrite) && cam !== t.camelot) { patch.musical_key = cam; prov.camelot = toCamelot(r.info.keyTag) ? 'tag' : 'estimated'; }
      }
      if (o.markInLibrary && t.status !== 'in_library' && t.status !== 'archived') patch.status = 'in_library';
      if (Object.keys(patch).length) {
        if (patch.bpm || patch.musical_key) patch.provenance = prov;
        report.changes.push({ track: t.id, name: `${t.artist} – ${t.title}`, file: r.file, patch });
      }
    }
    console.log(`\nMatched ${report.matched.length} of ${results.length - failed.length} files to saved tracks. ${report.changes.length} track${report.changes.length === 1 ? '' : 's'} would change.`);
    for (const c of report.changes.slice(0, 40)) {
      const bits = Object.entries(c.patch).filter(([k]) => k !== 'provenance').map(([k, v]) => `${k}=${v}`);
      console.log(`  ${c.name}: ${bits.join(', ')}`);
    }
    if (report.changes.length > 40) console.log(`  …and ${report.changes.length - 40} more`);
    if (report.unmatched.length) console.log(`${report.unmatched.length} file${report.unmatched.length === 1 ? '' : 's'} match no saved track${o.addMissing ? ' and will be added' : ' (use --add-missing to add them)'}.`);
    if (o.apply) {
      let ok = 0;
      for (const c of report.changes) {
        try { await api('PATCH', `/api/tracks/${c.track}`, c.patch); ok++; } catch (e) { console.warn(`  Could not update ${c.name}: ${e.message}`); }
      }
      console.log(`Updated ${ok} track${ok === 1 ? '' : 's'}.`);
      if (o.addMissing && toAdd.length) {
        const addList = toAdd.filter((r) => r.id.title);
        const records = addList.map((r) => {
          const cam = toCamelot(r.info.keyTag) || toCamelot(r.info.key?.key);
          return {
            artist: r.id.artist, title: r.id.title, version: r.id.version, label: r.info.label, release: r.info.album, genre: r.info.genre, year: r.info.year,
            file_path: r.file, file_format: extname(r.file).slice(1).toUpperCase(), duration_ms: r.info.duration ? Math.round(r.info.duration * 1000) : undefined,
            bpm: r.info.bpmTag || r.info.tempo?.bpm, musical_key: cam || undefined,
          };
        });
        const res = await api('POST', '/api/import', { records, options: { mode: 'add', status: 'in_library', source: 'Companion scan' } });
        // Mark BPM and key that came from analysis (not tags) as estimates, matching new tracks by file path.
        const fresh = await api('GET', '/api/tracks');
        for (const r of addList) {
          const t = fresh.find((x) => x.file_path && samePath(x.file_path, r.file));
          if (!t) continue;
          const prov = { ...(t.provenance || {}) };
          if (t.bpm) prov.bpm = r.info.bpmTag ? 'tag' : 'estimated';
          if (t.camelot) prov.camelot = toCamelot(r.info.keyTag) ? 'tag' : 'estimated';
          await api('PATCH', `/api/tracks/${t.id}`, { provenance: prov }).catch(() => {});
        }
        console.log(`Added ${res.created} new track${res.created === 1 ? '' : 's'} as In Library.`);
      }
    } else if (report.changes.length || (o.addMissing && toAdd.length)) {
      console.log('\nDry run: nothing was changed. Run again with --apply to write these changes.');
    }
  }

  if (dupes.length) {
    console.log(`\nPossible duplicate audio files (${dupes.length}):`);
    for (const d of dupes.slice(0, 20)) console.log(`  ${d.reason}:\n    ${d.files.join('\n    ')}`);
  }
  if (failed.length) console.log(`\n${failed.length} file${failed.length === 1 ? '' : 's'} could not be read: ${failed[0].error}`);
  if (o.report) { await writeFile(o.report, JSON.stringify(report, null, 2)); console.log(`Report written to ${o.report}`); }
}

main().catch((e) => { console.error(`Error: ${e.message}`); process.exit(1); });
