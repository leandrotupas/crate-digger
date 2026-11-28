import { h, clear, btn, link, art, empty, toast, toastError, confirmDialog, fmtDuration, fmtDate, icon, input, select, energyDots, trackName, skeleton, copyText, crumb, menu } from '../ui.js';
import { get, post, patch, put, del } from '../api.js';
import { state, ensureTracks } from '../state.js';
import { navigate } from '../router.js';
import { matchTracks } from '/shared/camelot.js';
import { exportCsv, exportM3uDialog, saveFile } from '../actions.js';
import { bpmCell, keyPill } from '../tracktable.js';
import { energyChart, bpmChart } from '../charts.js';

export async function render(root, { params }) {
  if (params[0]) return setDetail(root, Number(params[0]));
  return setIndex(root);
}

async function setIndex(root) {
  const body = h('div', null, skeleton(2));
  const name = input({ placeholder: 'e.g. Friday warm-up, Hard house peak hour', 'aria-label': 'New set name', maxlength: 120 });
  root.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', 'Sets'), h('p', 'Put tracks in playing order. Every transition is checked for key and tempo.'))),
    h('form', { class: 'card row', style: { 'margin-bottom': '20px' }, onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) return name.focus();
      try { const s = await post('/api/sets', { name: name.value }); navigate(`/sets/${s.id}`); } catch (err) { toastError(err); }
    } }, h('div', { class: 'grow' }, name), btn('New set', null, { type: 'submit', cls: 'primary', ico: 'plus' })),
    body);
  const sets = await get('/api/sets');
  clear(body, sets.length ? h('div', { class: 'card flush' }, h('div', { class: 'list' }, sets.map((s) => h('div', { class: 'list-item', style: { padding: '12px 16px' } },
    icon('sets'),
    h('div', { class: 'grow' }, link(h('span', { class: 't1' }, s.name), `/sets/${s.id}`), h('div', { class: 'small muted' }, `${s.track_count} track${s.track_count === 1 ? '' : 's'}${s.duration_ms ? ` · ${fmtDuration(s.duration_ms)}` : ''} · updated ${fmtDate(s.updated_at)}`))))))
    : h('div', { class: 'card' }, empty('No sets yet', 'Name a set above, or select tracks in the Library or a crate and choose “Add to set”.')));
}

const TIER = { strong: 'good', partial: 'warn', weak: 'bad' };

async function setDetail(root, id) {
  await ensureTracks();
  let set = await get(`/api/sets/${id}`);
  let anchor = null; // entry id that "suggest next" works from (default: last)
  let direction = 'build';
  let scope = '';
  let addQuery = '';

  const nameIn = input({ value: set.name, 'aria-label': 'Set name', maxlength: 120, class: 'h1-input' });
  nameIn.addEventListener('change', async () => { try { set = await patch(`/api/sets/${id}`, { name: nameIn.value }); toast('Name saved'); } catch (e) { toastError(e); nameIn.value = set.name; } });
  const notes = h('textarea', { rows: 1, value: set.notes, placeholder: 'Notes for this set: venue, slot, mood…', 'aria-label': 'Set notes' });
  notes.addEventListener('change', async () => { try { set = await patch(`/api/sets/${id}`, { notes: notes.value }); toast('Notes saved'); } catch (e) { toastError(e); } });

  const charts = h('div', { class: 'charts' });
  const listEl = h('div');
  const side = h('div', { class: 'stack-lg' });
  const summary = h('p', { class: 'small muted' });
  const tracks = () => set.entries.map((e) => e.track);

  async function apply(promise, msg) {
    try { set = await promise; if (msg) toast(msg); draw(); } catch (e) { toastError(e); }
  }
  const order = (ids) => apply(put(`/api/sets/${id}/order`, { entryIds: ids }));

  function transition(a, b) {
    const m = matchTracks(a.track, b.track, state.settings.bpmTolerance || 6);
    if (!m) return h('div', { class: 'transition' }, h('span', { class: 'faint' }, 'Add BPM and key to both tracks to check this transition.'));
    const bits = [];
    if (m.harmonic) bits.push(m.harmonic.label);
    if (m.tempo) bits.push(`${m.tempo.pct > 0 ? '+' : ''}${m.tempo.pct}%${m.tempo.factor !== 1 ? ` (${m.tempo.relation.toLowerCase()})` : ''}`);
    const e1 = a.track.energy; const e2 = b.track.energy;
    if (e1 && e2) bits.push(e2 > e1 ? `energy ↑ ${e1}→${e2}` : e2 < e1 ? `energy ↓ ${e1}→${e2}` : `energy = ${e1}`);
    return h('div', { class: 'transition', title: [m.harmonic?.why, m.tempo?.why].filter(Boolean).join(' ') },
      h('span', { class: ['chip', TIER[m.overall]] }, m.overall === 'strong' ? 'Smooth' : m.overall === 'partial' ? 'Workable' : 'Rough'), bits.join(' · '));
  }

  function rowFor(e, i) {
    const t = e.track;
    const note = input({ value: e.note, placeholder: 'Transition note', 'aria-label': `Note for ${t.title}`, class: 'small' });
    note.style.setProperty('min-height', '30px');
    note.addEventListener('change', () => apply(patch(`/api/sets/${id}/entries/${e.id}`, { note: note.value }), 'Note saved'));
    const ids = set.entries.map((x) => x.id);
    const move = (d) => { const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; order(ids); };
    const row = h('div', { class: ['set-row', anchor === e.id ? 'selected' : ''], draggable: 'true', dataset: { id: e.id } },
      h('span', { class: 'handle', title: 'Drag to reorder', 'aria-hidden': 'true' }, String(i + 1).padStart(2, '0')),
      art(t.artwork_url, { size: 'sm' }),
      h('div', { style: { 'min-width': '0' } },
        link(h('strong', t.title, t.version ? h('span', { class: 'muted' }, ` (${t.version})`) : null), `/track/${t.id}`),
        h('div', { class: 'small muted row', style: { gap: '6px 10px' } }, t.artist, bpmCell(t), keyPill(t), energyDots(t.energy), t.duration_ms ? h('span', { class: 'num faint' }, fmtDuration(t.duration_ms)) : null),
        note),
      h('div', { class: 'row', style: { gap: '2px', 'flex-wrap': 'nowrap' } },
        btn('', () => move(-1), { cls: 'sm icon ghost', ico: 'back', title: 'Move up', disabled: i === 0, style: { transform: 'rotate(90deg)' } }),
        btn('', () => move(1), { cls: 'sm icon ghost', ico: 'arrow', title: 'Move down', disabled: i === ids.length - 1, style: { transform: 'rotate(90deg)' } }),
        btn('', () => { anchor = anchor === e.id ? null : e.id; draw(); }, { cls: 'sm icon ghost', ico: 'match', title: 'Suggest what comes after this track', 'aria-pressed': String(anchor === e.id) }),
        btn('', () => apply(post(`/api/sets/${id}/remove`, { entryIds: [e.id] }), 'Removed from set'), { cls: 'sm icon ghost', ico: 'x', title: 'Remove from set' })));
    row.addEventListener('dragstart', (ev) => { ev.dataTransfer.setData('text/x-set-entry', String(e.id)); ev.dataTransfer.effectAllowed = 'move'; row.classList.add('dragging'); });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    row.addEventListener('dragover', (ev) => { if (ev.dataTransfer.types.includes('text/x-set-entry')) { ev.preventDefault(); row.classList.add('drop-above'); } });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above'));
    row.addEventListener('drop', (ev) => {
      row.classList.remove('drop-above');
      const from = Number(ev.dataTransfer.getData('text/x-set-entry'));
      if (!from || from === e.id) return;
      ev.preventDefault();
      const list = set.entries.map((x) => x.id).filter((x) => x !== from);
      list.splice(list.indexOf(e.id), 0, from);
      order(list);
    });
    return row;
  }

  function score(ref, cand) {
    const m = matchTracks(ref, cand, state.settings.bpmTolerance || 6);
    if (!m) return null;
    let s = m.score;
    if (ref.energy && cand.energy) {
      const d = cand.energy - ref.energy;
      if (direction === 'build') s += d > 0 ? 8 : d === 0 ? 3 : -8;
      if (direction === 'hold') s += d === 0 ? 8 : Math.abs(d) === 1 ? 2 : -6;
      if (direction === 'cool') s += d < 0 ? 8 : d === 0 ? 3 : -8;
    }
    if (ref.bpm && cand.bpm && m.tempo?.factor === 1) {
      if (direction === 'build' && cand.bpm >= ref.bpm) s += 2;
      if (direction === 'cool' && cand.bpm <= ref.bpm) s += 2;
    }
    return { m, s };
  }

  function drawSide() {
    const anchorEntry = set.entries.find((e) => e.id === anchor) || set.entries[set.entries.length - 1];
    const inSet = new Set(set.entries.map((e) => e.track_id));
    const pool = state.tracks.filter((t) => !inSet.has(t.id) && (!scope || t.crates.some((c) => String(c.id) === String(scope))));
    const addAfter = anchorEntry && anchor ? anchorEntry.id : null;
    const addBtn = (t) => btn('', () => apply(post(`/api/sets/${id}/tracks`, { ids: [t.id], after: addAfter }), `Added ${t.title}`), { cls: 'sm icon', ico: 'plus', title: `Add ${t.title}${addAfter ? ' after the selected track' : ' to the end'}` });
    let suggestions = [];
    if (anchorEntry) {
      suggestions = pool.map((t) => ({ t, r: score(anchorEntry.track, t) })).filter((x) => x.r && x.r.m.overall !== 'weak').sort((a, b) => b.r.s - a.r.s).slice(0, 15);
    }
    const q = input({ type: 'search', value: addQuery, placeholder: 'Search your library to add…', 'aria-label': 'Search library to add' });
    const results = h('div', { class: 'list scroll-list', style: { 'max-height': '280px' } });
    const drawResults = () => {
      const words = addQuery.toLowerCase().split(/\s+/).filter(Boolean);
      const found = words.length ? pool.filter((t) => words.every((w) => [t.artist, t.title, t.version, t.label, t.genre].join(' ').toLowerCase().includes(w))).slice(0, 30) : [];
      clear(results, words.length && !found.length ? h('p', { class: 'muted small' }, 'No matches.') : found.map((t) => h('div', { class: 'list-item' },
        h('div', { class: 'grow' }, h('div', { class: 't1' }, t.title, t.version ? ` (${t.version})` : ''), h('div', { class: 'small muted row', style: { gap: '8px' } }, t.artist, bpmCell(t), keyPill(t))), addBtn(t))));
    };
    q.addEventListener('input', () => { addQuery = q.value; drawResults(); });
    drawResults();
    clear(side,
      h('section', { class: 'card stack' },
        h('div', { class: 'card-head' }, h('h2', 'Suggest next'), anchorEntry ? h('span', { class: 'small muted' }, `After ${anchor ? `#${set.entries.findIndex((e) => e.id === anchor) + 1}` : 'the last track'}: `, h('strong', anchorEntry.track.title)) : null),
        h('div', { class: 'row' },
          select([['build', 'Build energy'], ['hold', 'Hold energy'], ['cool', 'Cool down']], direction, { 'aria-label': 'Energy direction', onchange: (e) => { direction = e.target.value; drawSide(); } }),
          select([['', 'Whole library'], ...state.crates.map((c) => [c.id, c.name])], scope, { 'aria-label': 'Suggest from', onchange: (e) => { scope = e.target.value; drawSide(); } })),
        !anchorEntry ? h('p', { class: 'muted small' }, 'Add a first track and suggestions appear here.')
          : !anchorEntry.track.bpm && !anchorEntry.track.camelot ? h('p', { class: 'muted small' }, 'That track has no BPM or key yet. ', link('Add them', `/track/${anchorEntry.track.id}`), '.')
            : suggestions.length ? h('div', { class: 'list scroll-list', style: { 'max-height': '420px' } }, suggestions.map(({ t, r }) => h('div', { class: 'list-item' },
              h('span', { class: ['chip', TIER[r.m.overall]] }, r.m.overall === 'strong' ? 'Smooth' : 'Workable'),
              h('div', { class: 'grow' }, h('div', { class: 't1' }, t.title, t.version ? ` (${t.version})` : ''),
                h('div', { class: 'small muted row', style: { gap: '8px' } }, t.artist, bpmCell(t), keyPill(t), energyDots(t.energy)),
                h('div', { class: 'why' }, [r.m.harmonic?.label, r.m.tempo ? `${r.m.tempo.pct > 0 ? '+' : ''}${r.m.tempo.pct}% tempo${r.m.tempo.factor !== 1 ? ` (${r.m.tempo.relation.toLowerCase()})` : ''}` : null].filter(Boolean).join(' · '))),
              addBtn(t)))) : h('p', { class: 'muted small' }, 'No strong or workable matches. Add BPM, key and energy to more tracks, or widen the BPM tolerance in Settings.')),
      h('section', { class: 'card stack' }, h('h2', 'Add from library'), q, results));
  }

  function draw() {
    if (anchor && !set.entries.some((e) => e.id === anchor)) anchor = null;
    const total = set.entries.reduce((n, e) => n + (e.track.duration_ms || 0), 0);
    const rough = set.entries.slice(1).filter((e, i) => matchTracks(set.entries[i].track, e.track, state.settings.bpmTolerance || 6)?.overall === 'weak').length;
    summary.textContent = `${set.entries.length} track${set.entries.length === 1 ? '' : 's'}${total ? ` · ${fmtDuration(total)} of known length` : ''}${rough ? ` · ${rough} rough transition${rough > 1 ? 's' : ''}` : ''}`;
    clear(charts, energyChart(tracks()), bpmChart(tracks()));
    clear(listEl, set.entries.length ? h('div', { class: 'card flush' }, set.entries.flatMap((e, i) => [i ? transition(set.entries[i - 1], e) : null, rowFor(e, i)]))
      : h('div', { class: 'card' }, empty('This set is empty', 'Search your library on the right, or select tracks in the Library or a crate and choose “Add to set”.')));
    drawSide();
  }

  const setText = () => set.entries.map((e, i) => `${String(i + 1).padStart(2, '0')}. ${trackName(e.track)}${e.track.bpm ? ` [${e.track.bpm} BPM${e.track.camelot ? `, ${e.track.camelot}` : ''}]` : ''}${e.note ? ` — ${e.note}` : ''}`).join('\n');
  root.append(
    h('div', { class: 'page-head' }, h('div', { class: 'grow stack', style: { gap: '6px' } }, crumb('Sets', '/sets'), h('h1', { class: 'sr' }, set.name), nameIn, summary),
      h('div', { class: 'row' },
        menu('Export', [
          { label: 'Playlist (M3U8) for rekordbox', ico: 'download', run: () => exportM3uDialog(tracks(), set.name) },
          { label: 'Spreadsheet (CSV)', ico: 'download', run: () => exportCsv(tracks(), set.name) },
          { label: 'Copy tracklist', ico: 'copy', run: () => copyText(setText()) },
          { label: 'Download tracklist', ico: 'download', run: () => saveFile(`${set.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-tracklist.txt`, `${set.name}\n\n${setText()}\n`, 'text/plain;charset=utf-8') },
        ], { ico: 'download', cls: '' }),
        menu('More', [
          { label: 'Delete set', ico: 'trash', danger: true, run: async () => {
            if (!await confirmDialog({ title: `Delete “${set.name}”?`, text: 'Only the set is deleted. Its tracks stay in your library.', confirm: 'Delete set' })) return;
            try { await del(`/api/sets/${id}`); toast('Set deleted'); navigate('/sets'); } catch (e) { toastError(e); }
          } },
        ], { cls: 'ghost' }))),
    h('div', { class: 'stack-lg' }, notes, h('div', { class: 'card' }, charts), h('div', { class: 'set-layout' }, h('div', { class: 'stack' }, listEl), side)));
  draw();
}
