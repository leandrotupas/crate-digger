import { h, clear, btn, link, empty, toast, toastError, confirmDialog, art, notice, trackName, menu } from '../ui.js';
import { get, post } from '../api.js';
import { state, ensureTracks, refreshTracks, refreshCrates, subscribe } from '../state.js';
import { setQuery } from '../router.js';
import { trackCollection, statusPill } from '../tracktable.js';
import { exportCsv, exportM3uDialog, shoppingDialog, importDialog } from '../actions.js';

const DAY = 864e5;
export const VIEWS = [
  ['all', 'All tracks', () => true],
  ['recent', 'Recently added', (t) => Date.now() - Date.parse(t.created_at) < 14 * DAY],
  ['updated', 'Recently updated', (t) => t.updated_at !== t.created_at && Date.now() - Date.parse(t.updated_at) < 14 * DAY],
  ['wishlist', 'Wishlist', (t) => t.status === 'wishlist'],
  ['purchased', 'Purchased', (t) => t.status === 'purchased'],
  ['downloaded', 'Downloaded', (t) => t.status === 'downloaded'],
  ['in_library', 'In Library', (t) => t.status === 'in_library'],
  ['missing', 'Missing BPM or key', (t) => !t.bpm || !t.camelot],
  ['unconfirmed', 'Source not confirmed', (t) => !t.source_confirmed],
  ['archived', 'Archived', (t) => t.status === 'archived'],
  ['duplicates', 'Possible duplicates', null],
];

export async function render(root, { query }) {
  let view = VIEWS.some(([k]) => k === query.get('view')) ? query.get('view') : 'all';
  const crateFilter = Number(query.get('crate')) || null;
  await ensureTracks();
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Library views' });
  const body = h('div');
  const sorts = { recent: 'added_desc', updated: 'updated_desc' };
  let coll = null;

  // Five everyday views as tabs; the rest sit in one "More views" menu.
  const PRIMARY = ['all', 'wishlist', 'in_library', 'missing', 'duplicates'];
  const pick = (k) => { view = k; setQuery({ view: k === 'all' ? '' : k, crate: '' }); drawTabs(); drawBody(); };
  const drawTabs = () => {
    const count = (fn) => (fn ? state.tracks.filter(fn).length : null);
    const others = VIEWS.filter(([k]) => !PRIMARY.includes(k));
    clear(tabs,
      VIEWS.filter(([k]) => PRIMARY.includes(k)).map(([k, label, fn]) => {
        const n = count(fn);
        return h('button', { type: 'button', 'aria-selected': String(view === k), role: 'tab', onclick: () => pick(k) }, k === 'missing' ? 'Needs BPM or key' : label, n != null ? h('span', { class: 'faint' }, ` ${n}`) : null);
      }),
      h('select', { 'aria-label': 'More views', class: others.some(([k]) => k === view) ? 'on' : '', onchange: (e) => e.target.value && pick(e.target.value) },
        h('option', { value: '' }, 'More views…'),
        others.map(([k, label, fn]) => h('option', { value: k, selected: view === k }, `${label} (${count(fn)})`))));
  };
  const drawBody = () => {
    if (view === 'duplicates') { coll = null; return duplicates(body, crateFilter); }
    const fn = VIEWS.find(([k]) => k === view)[2];
    coll = trackCollection({
      getTracks: () => state.tracks.filter(fn),
      title: VIEWS.find(([k]) => k === view)[1],
      initialSort: sorts[view],
      emptyState: h('div', { class: 'card' }, view === 'all'
        ? empty('Your library is empty', 'Everything you save from Discover, Tracklists or Explore lands here, whatever crates it is in.', link('Discover music', '/discover', { class: 'btn primary' }), link('Load sample content', '/settings#data', { class: 'btn' }))
        : empty('Nothing here', 'No tracks match this view right now.')),
    });
    clear(body, coll.el);
  };
  const exportAll = () => coll?.current() || state.tracks;
  root.append(
    h('div', { class: 'page-head' },
      h('div', null, h('h1', 'Library'), h('p', 'Every saved track, whatever crate it is in.')),
      h('div', { class: 'row' },
        btn('Import', () => importDialog(), { ico: 'upload', title: 'CSV, rekordbox TXT or rekordbox XML' }),
        menu('Export', [
          { label: 'Playlist (M3U8) for rekordbox', ico: 'download', run: () => exportM3uDialog(exportAll(), 'library') },
          { label: 'Spreadsheet (CSV)', ico: 'download', run: () => exportCsv(exportAll(), 'library') },
          { label: 'Shopping list', ico: 'copy', run: () => shoppingDialog(exportAll()) },
        ], { cls: '', ico: 'download' }))),
    tabs, body);
  drawTabs();
  drawBody();
  return subscribe((w) => { if (w === 'tracks' || w === 'all') { drawTabs(); if (coll) coll.draw(); else if (view === 'duplicates') duplicates(body, crateFilter); } });
}

async function duplicates(body, crateId) {
  clear(body, h('p', { class: 'muted' }, 'Checking…'));
  let groups;
  try { groups = await get('/api/tracks/duplicates'); } catch (e) { return clear(body, notice(e.message, 'bad')); }
  if (crateId) groups = groups.filter((g) => g.some((t) => t.crates.some((c) => c.id === crateId)));
  if (!groups.length) return clear(body, h('div', { class: 'card' }, empty('No duplicates', 'No two saved tracks share an artist and title. Exact duplicates are always merged when saved.')));
  clear(body,
    notice('These tracks share an artist and title but differ in version. Keep them if they are different mixes. Merge them if they are the same record: crates, tags, sources and purchase history move to the track you keep.', ''),
    h('div', { class: 'stack', style: { 'margin-top': '14px' } }, groups.map((g) => h('section', { class: 'card stack' },
      h('h3', `${g[0].artist} – ${g[0].title}`),
      h('div', { class: 'list' }, g.map((t) => h('div', { class: 'list-item' }, art(t.artwork_url, { size: 'sm' }),
        h('div', { class: 'grow' }, link(h('span', { class: 't1' }, trackName(t)), `/track/${t.id}`), h('div', { class: 'small muted' }, [t.label, t.bpm && `${t.bpm} BPM`, t.camelot, `${t.crates.length} crate${t.crates.length === 1 ? '' : 's'}`].filter(Boolean).join(' · '))),
        statusPill(t.status),
        g.length > 1 ? btn('Keep this, merge others', async () => {
          const others = g.filter((x) => x.id !== t.id);
          if (!await confirmDialog({ title: 'Merge duplicates?', text: `Keep “${trackName(t)}” and merge ${others.length} other version${others.length > 1 ? 's' : ''} into it. Empty fields are filled from the others, then they are deleted.`, confirm: 'Merge' })) return;
          try {
            for (const o of others) await post(`/api/tracks/${t.id}/merge`, { fromId: o.id });
            await Promise.all([refreshTracks(), refreshCrates()]);
            toast('Merged');
          } catch (e) { toastError(e); }
        }, { cls: 'sm' }) : null)))))));
}
