// Audio analysis for the local companion. Decodes with ffmpeg, then estimates
// tempo (onset autocorrelation) and key (chroma + Krumhansl–Kessler profiles).
// Results are estimates and are always stored as such.
import { spawn } from 'node:child_process';

const SR = 11025;

function run(cmd, args, { binary = false } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`${cmd} was not found. Install FFmpeg and make sure ${cmd} is on your PATH.`) : e));
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`${cmd} failed: ${err.trim().split('\n').pop()}`));
      const buf = Buffer.concat(out);
      resolve(binary ? buf : buf.toString('utf8'));
    });
  });
}

/** Tags and duration via ffprobe. */
export async function probe(file) {
  const json = JSON.parse(await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-select_streams', 'a:0', file]));
  const tags = Object.fromEntries(Object.entries({ ...(json.streams?.[0]?.tags || {}), ...(json.format?.tags || {}) }).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    duration: Number(json.format?.duration) || null,
    format: (json.format?.format_name || '').split(',')[0],
    codec: json.streams?.[0]?.codec_name || '',
    bitrate: Number(json.format?.bit_rate) || null,
    artist: tags.artist || tags.album_artist || '',
    title: tags.title || '',
    album: tags.album || '',
    label: tags.label || tags.publisher || tags.organization || '',
    genre: tags.genre || '',
    year: (tags.date || tags.year || '').slice(0, 4),
    bpmTag: Number(tags.tbpm || tags.bpm) || null,
    keyTag: tags.initialkey || tags.tkey || tags.key || '',
  };
}

/** Decode up to `seconds` of mono audio starting at `offset`. */
export async function decode(file, { offset = 0, seconds = 60 } = {}) {
  const buf = await run('ffmpeg', ['-v', 'error', '-ss', String(offset), '-t', String(seconds), '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { binary: true });
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
}

// ---------------------------------------------------------------------------
// Tempo

/**
 * Estimate BPM from mono PCM at 11025 Hz. Returns { bpm, confidence } or null.
 * Onset strength = half-wave rectified change in log energy; tempo = best autocorrelation lag,
 * refined with parabolic interpolation, then folded into 85–175 BPM (the usual DJ range).
 */
export function estimateBpm(pcm, sr = SR) {
  const hop = 64;
  const win = 256;
  const frames = Math.floor((pcm.length - win) / hop);
  if (frames < 200) return null;
  const env = new Float64Array(frames);
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    let e = 0;
    const o = f * hop;
    for (let i = 0; i < win; i++) e += pcm[o + i] * pcm[o + i];
    const le = Math.log(1e-9 + e);
    env[f] = Math.max(0, le - prev);
    prev = le;
  }
  // Remove the local mean so sustained sounds do not dominate.
  const mean = env.reduce((a, b) => a + b, 0) / frames;
  for (let f = 0; f < frames; f++) env[f] -= mean;
  const fps = sr / hop;
  const minLag = Math.floor((fps * 60) / 200);
  const maxLag = Math.ceil((fps * 60) / 60);
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let f = 0; f + lag < frames; f++) s += env[f] * env[f + lag];
    ac[lag] = s / (frames - lag);
  }
  let best = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) if (ac[lag] > ac[best]) best = lag;
  if (ac[best] <= 0) return null;
  // Full autocorrelation lookup with linear interpolation for fractional lags.
  const acAt = (() => {
    const cache = new Map();
    const raw = (lag) => {
      if (cache.has(lag)) return cache.get(lag);
      let s2 = 0;
      for (let f = 0; f + lag < frames; f++) s2 += env[f] * env[f + lag];
      const v = s2 / (frames - lag);
      cache.set(lag, v);
      return v;
    };
    return (x) => { const i = Math.floor(x); const t = x - i; return raw(i) * (1 - t) + raw(i + 1) * t; };
  })();
  // Comb score: a steady beat lines up at 1, 2, 3 and 4 periods.
  const comb = (bpm2) => { const per = (60 * fps) / bpm2; let sc = 0; for (let k = 1; k <= 4; k++) if (k * per < frames / 2) sc += acAt(k * per) / k; return sc; };
  const refine = (center) => {
    let bestBpm = center; let bestScore = -Infinity;
    for (let x = center * 0.96; x <= center * 1.04; x += 0.05) { const sc = comb(x); if (sc > bestScore) { bestScore = sc; bestBpm = x; } }
    return { bpm: bestBpm, score: bestScore };
  };
  let cand = (60 * fps) / best;
  while (cand < 85) cand *= 2;
  while (cand > 180) cand /= 2;
  let r = refine(cand);
  // Half/double-time ambiguity: prefer the faster tempo if it is nearly as strong and still in range.
  if (r.bpm * 2 <= 180) { const d = refine(r.bpm * 2); if (d.score >= 0.8 * r.score) r = d; }
  let bpm = r.bpm;
  let energy = 0;
  for (let lag = minLag; lag <= maxLag; lag++) energy += Math.max(0, ac[lag]);
  const b = ac[best];
  const confidence = Math.min(1, b / (energy / (maxLag - minLag + 1)) / 6);
  return { bpm: Math.round(bpm * 10) / 10, confidence: Math.round(confidence * 100) / 100 };
}

// ---------------------------------------------------------------------------
// Key

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang); const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1; let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k]; const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** 12-bin pitch-class profile (C = 0). */
export function chroma(pcm, sr = SR) {
  const N = 8192;
  const hop = 4096;
  const out = new Float64Array(12);
  const hann = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const re = new Float64Array(N); const im = new Float64Array(N);
  const binPc = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = (k * sr) / N;
    if (f < 55 || f > 2000) continue;
    binPc[k] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; // A = 9
  }
  for (let o = 0; o + N <= pcm.length; o += hop) {
    for (let i = 0; i < N; i++) { re[i] = pcm[o + i] * hann[i]; im[i] = 0; }
    fft(re, im);
    const frame = new Float64Array(12);
    for (let k = 1; k < N / 2; k++) if (binPc[k] >= 0) frame[binPc[k]] += Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    const sum = frame.reduce((a, b) => a + b, 0) || 1;
    for (let p = 0; p < 12; p++) out[p] += frame[p] / sum;
  }
  return out;
}

// Krumhansl–Kessler key profiles.
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function corr(a, b) {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let n = 0; let da = 0; let db = 0;
  for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return n / Math.sqrt(da * db || 1);
}

/** Returns { key: 'Am', score, margin } or null when there is no tonal content. */
export function estimateKey(pcm, sr = SR) {
  const c = chroma(pcm, sr);
  if (c.every((x) => x === 0)) return null;
  const scores = [];
  for (let t = 0; t < 12; t++) {
    const rot = Array.from({ length: 12 }, (_, i) => c[(i + t) % 12]);
    scores.push({ key: NAMES[t], score: corr(rot, MAJOR) });
    scores.push({ key: `${NAMES[t]}m`, score: corr(rot, MINOR) });
  }
  scores.sort((a, b) => b.score - a.score);
  return { key: scores[0].key, score: Math.round(scores[0].score * 100) / 100, margin: Math.round((scores[0].score - scores[1].score) * 100) / 100, runnerUp: scores[1].key };
}

/** Analyse one file: tags, duration, BPM and key estimates. */
export async function analyse(file) {
  const info = await probe(file);
  const offset = info.duration && info.duration > 90 ? Math.min(30, info.duration * 0.15) : 0;
  const pcm = await decode(file, { offset, seconds: 60 });
  return { ...info, tempo: estimateBpm(pcm), key: estimateKey(pcm) };
}
