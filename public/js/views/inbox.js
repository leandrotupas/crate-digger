import { h, clear, btn, link, extLink, empty, toast, toastError, confirmDialog, fmtDate, icon, input, skeleton } from '../ui.js';
import { get, post, patch, qs } from '../api.js';
import { state, refreshStats } from '../state.js';
import { parseTrackLine } from '/shared/normalize.js';
import { saveTrackDialog, findEditDialog } from '../actions.js';
import { isEditLike } from '/shared/dig.js';

export async function render(root) {
  let items = [];
  let show = 'open';
  const list = h('div', null, skeleton(3));
  const ta = h('textarea', { rows: 2, placeholder: 'Paste links or titles, one per line', 'aria-label': 'Add to dig queue' });
  const ctx = input({ placeholder: 'Where you heard it (optional)', 'aria-label': 'Context' });
  const filterBtns = h('div', { class: 'row' });

  async function load() {
    items = await get('/api/dig');
    await refreshStats();
    draw();
  }
  async function add(e) {
    e.preventDefault();
    const lines = ta.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return ta.focus();
    const payload = lines.map((l) => { const m = l.match(/https?:\/\/\S+/); return { text: m ? (l.replace(m[0], '').trim() || m[0]) : l, url: m ? m[0] : '', context: ctx.value }; });
    try { const r = await post('/api/dig', { items: payload }); ta.value = ''; toast(`Added ${r.added}`); items = r.items; await refreshStats(); draw(); } catch (err) { toastError(err); }
  }
  async function setStatus(it, status, extra = {}) {
    try { const r = await patch(`/api/dig/${it.id}`, { status, ...extra }); Object.assign(it, r); await refreshStats(); draw(); } catch (e) { toastError(e); }
  }

  function row(it) {
    const p = parseTrackLine(it.text);
    const query = it.url || it.text;
    const trackish = p.hasArtist && p.title && !/^id$/i.test(p.title);
    return h('div', { class: ['inbox-item', it.status === 'done' ? 'done' : ''] },
      h('div', { style: { 'min-width': '0' } },
        h('div', { class: 't1', style: { 'font-family': 'var(--font-display)', 'font-weight': '600', 'overflow-wrap': 'anywhere' } }, it.text),
        h('div', { class: 'small muted row', style: { gap: '4px 12px' } },
          it.url ? extLink(h('span', { class: 'row' }, it.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 50), icon('ext')), it.url) : null,
          it.context ? h('span', null, it.context) : null,
          h('span', { class: 'faint' }, fmtDate(it.created_at)),
          it.track_id ? link('Open saved track', `/track/${it.track_id}`) : null)),
      h('div', { class: 'row', style: { gap: '4px' } },
        link(h('span', { class: 'row' }, icon('search'), 'Dig'), `/discover?${qs({ q: query })}`, { class: 'btn sm' }),
        trackish && isEditLike(p) ? btn('Find the edit', () => findEditDialog({ ...p, source: it.context ? `Dig queue: ${it.context}` : 'Dig queue' }, { onSaved: (t) => setStatus(it, 'done', { track_id: t.id }) }), { cls: 'sm', ico: 'link' }) : null,
        trackish ? btn('', async () => {
          const r = await saveTrackDialog({ artist: p.artist, title: p.title, version: p.version, featured: p.featured, source: it.context || 'Dig queue', source_url: it.url || '', notes: it.context ? `Dug from: ${it.context}` : '' }, { discovery: [{ kind: 'search', label: it.text }] });
          if (r?.track) setStatus(it, 'done', { track_id: r.track.id });
        }, { cls: 'sm icon', ico: 'plus', title: 'Save as track' }) : null,
        btn('', () => setStatus(it, it.status === 'done' ? 'open' : 'done'), { cls: 'sm icon ghost', ico: it.status === 'done' ? 'back' : 'check', title: it.status === 'done' ? 'Reopen' : 'Mark as found' }),
        btn('', async () => {
          try { await post('/api/dig/delete', { ids: [it.id] }); items = items.filter((x) => x.id !== it.id); await refreshStats(); draw(); } catch (e) { toastError(e); }
        }, { cls: 'sm icon ghost', ico: 'trash', title: 'Delete' })));
  }

  function draw() {
    const open = items.filter((i) => i.status === 'open');
    const done = items.filter((i) => i.status === 'done');
    clear(filterBtns,
      ...[['open', `To dig (${open.length})`], ['done', `Found (${done.length})`], ['all', `All (${items.length})`]].map(([k, l]) =>
        h('button', { type: 'button', class: ['chip', show === k ? 'on' : ''], 'aria-pressed': String(show === k), onclick: () => { show = k; draw(); } }, l)),
      done.length ? btn('Clear found', async () => {
        if (!await confirmDialog({ title: `Delete ${done.length} found item${done.length > 1 ? 's' : ''}?`, text: 'Saved tracks are not affected.', confirm: 'Delete' })) return;
        try { await post('/api/dig/delete', { ids: done.map((d) => d.id) }); items = open; await refreshStats(); draw(); } catch (e) { toastError(e); }
      }, { cls: 'sm ghost' }) : null);
    const shown = show === 'all' ? items : show === 'open' ? open : done;
    clear(list, shown.length ? h('div', { class: 'card flush' }, shown.map(row))
      : h('div', { class: 'card' }, empty(show === 'done' ? 'Nothing found yet' : 'Nothing to dig', 'Add links and half-remembered titles here. Unknown IDs from a mix land here when you turn a tracklist into a crate.')));
  }

  root.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', 'Dig queue'), h('p', 'Links, half-remembered titles and unknown IDs to track down later.'))),
    h('form', { class: 'card stack', style: { 'margin-bottom': '20px' }, onsubmit: add }, ta, h('div', { class: 'row' }, h('div', { class: 'grow' }, ctx), btn('Add', null, { type: 'submit', cls: 'primary', ico: 'plus' }))),
    h('div', { style: { 'margin-bottom': '12px' } }, filterBtns),
    list);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ta.form.requestSubmit(); });
  try { await load(); } catch (e) { toastError(e); }
}

export { state };
