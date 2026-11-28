// Small single-series line charts for a set or crate: energy curve and BPM flow.
// Two separate charts (never two scales on one), one series each, hover tooltips per point.
import { h } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, text) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
};

/**
 * points: [{ y: number|null, label: string, detail: string }]
 * opts: { title, yMin, yMax, yTicks: number[], format(y) }
 */
export function lineChart(points, { title, yMin, yMax, yTicks, format = String, empty = 'No data yet' }) {
  const W = 640; const H = 170;
  const pad = { l: 40, r: 14, t: 12, b: 24 };
  const known = points.filter((p) => p.y != null);
  const wrap = h('figure', { class: 'chart' }, h('figcaption', { class: 'chart-title' }, title));
  if (known.length < 1) { wrap.append(h('p', { class: 'faint small' }, empty)); return wrap; }
  const lo = yMin ?? Math.min(...known.map((p) => p.y));
  const hi = yMax ?? Math.max(...known.map((p) => p.y));
  const span = hi - lo || 1;
  const x = (i) => pad.l + (points.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const y = (v) => pad.t + (1 - (v - lo) / span) * (H - pad.t - pad.b);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': `${title}: ${known.map((p) => `${p.label} ${format(p.y)}`).join(', ')}` });
  // Recessive grid and y labels.
  for (const t of yTicks || [lo, hi]) {
    svg.append(el('line', { x1: pad.l, x2: W - pad.r, y1: y(t), y2: y(t), class: 'grid' }));
    svg.append(el('text', { x: pad.l - 8, y: y(t) + 4, 'text-anchor': 'end', class: 'axis' }, format(t)));
  }
  // x labels: position numbers, thinned so they never collide.
  const every = Math.ceil(points.length / 16);
  points.forEach((p, i) => { if (i % every === 0 || i === points.length - 1) svg.append(el('text', { x: x(i), y: H - 6, 'text-anchor': 'middle', class: 'axis' }, i + 1)); });
  // Line segments only between consecutive known points; gaps stay gaps.
  let d = '';
  points.forEach((p, i) => {
    if (p.y == null) return;
    const prev = points[i - 1];
    d += `${prev && prev.y != null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`;
  });
  svg.append(el('path', { d, class: 'line' }));
  // Points with large hit targets and a tooltip.
  const tip = h('div', { class: 'chart-tip', role: 'status', hidden: true });
  points.forEach((p, i) => {
    if (p.y == null) return;
    const g = el('g', { class: 'pt', tabindex: 0, 'aria-label': `${i + 1}. ${p.label}: ${format(p.y)}` });
    g.append(el('circle', { cx: x(i), cy: y(p.y), r: 14, class: 'hit' }));
    g.append(el('circle', { cx: x(i), cy: y(p.y), r: 4.5, class: 'dot' }));
    const show = () => {
      tip.hidden = false;
      tip.replaceChildren(h('strong', `${i + 1}. ${format(p.y)}`), h('div', p.label), p.detail ? h('div', { class: 'faint' }, p.detail) : null);
      const left = (x(i) / W) * 100;
      tip.style.setProperty('left', `${Math.min(Math.max(left, 12), 88)}%`);
      tip.style.setProperty('top', `${(y(p.y) / H) * 100}%`);
    };
    g.addEventListener('pointerenter', show);
    g.addEventListener('focus', show);
    g.addEventListener('pointerleave', () => { tip.hidden = true; });
    g.addEventListener('blur', () => { tip.hidden = true; });
    svg.append(g);
  });
  wrap.append(h('div', { class: 'chart-box' }, svg, tip));
  const missing = points.length - known.length;
  if (missing) wrap.append(h('p', { class: 'faint small' }, `${missing} track${missing > 1 ? 's' : ''} without a value ${missing > 1 ? 'are' : 'is'} shown as a gap.`));
  return wrap;
}

const name = (t) => [t.artist, t.title].filter(Boolean).join(' – ');

export function energyChart(tracks) {
  return lineChart(tracks.map((t) => ({ y: t.energy || null, label: name(t), detail: t.bpm ? `${t.bpm} BPM${t.camelot ? ` · ${t.camelot}` : ''}` : '' })),
    { title: 'Energy curve', yMin: 1, yMax: 5, yTicks: [1, 2, 3, 4, 5], format: (v) => String(v), empty: 'Rate energy (1–5) on tracks to see the curve.' });
}

export function bpmChart(tracks) {
  const vals = tracks.map((t) => t.bpm).filter(Boolean);
  const lo = vals.length ? Math.floor(Math.min(...vals) / 5) * 5 : 0;
  const hi = vals.length ? Math.ceil(Math.max(...vals) / 5) * 5 : 1;
  const ticks = lo === hi ? [lo] : [lo, Math.round((lo + hi) / 2), hi];
  return lineChart(tracks.map((t) => ({ y: t.bpm || null, label: name(t), detail: t.camelot || '' })),
    { title: 'BPM flow', yMin: lo === hi ? lo - 5 : lo, yMax: lo === hi ? hi + 5 : hi, yTicks: ticks, format: (v) => String(Math.round(v * 10) / 10), empty: 'Add BPM to tracks to see the tempo flow.' });
}
