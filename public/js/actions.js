// Actions shared by several views: saving tracks, crates, exports.
import { h, clear, btn, dialog, field, input, select, toast, toastError, icon, notice, trackName, extLink, confirmDialog, art, pbadge } from './ui.js';
import { get, post, patch, del } from './api.js';
import { state, refreshCrates, refreshTracks, upsertTrack, getTrail, notifyStats } from './state.js';
import { STATUSES, toCsv, reviewPlaylist, toM3u8, shoppingList, shoppingText, formatTotals } from '/shared/export.js';
import { editQueries, suggestVersionSplit, parseImportText, guessMapping, rowsToTracks, cleanRecord, decodeBytes, IMPORT_FIELDS } from '/shared/dig.js';
import { buildLinks, platformName } from '/shared/platforms.js';
import { describeUrl } from '/shared/normalize.js';
import { formatKey } from '/shared/camelot.js';

export const statusOptions = STATUSES;

// ---------- crate picker used inside dialogs ----------
function cratePicker(selected = new Set()) {
  const list = h('div', { class: 'crate-pick', role: 'group', 'aria-label': 'Crates' });
  const draw = () => {
    list.replaceChildren(...(state.crates.length ? state.crates.map((c) => h('label', null,
      h('input', { type: 'checkbox', value: c.id, checked: selected.has(c.id), onchange: (e) => (e.target.checked ? selected.add(c.id) : selected.delete(c.id)) }),
      h('span', { class: 'dot', style: { width: '9px', height: '9px', 'border-radius': '50%', background: c.accent } }),
      h('span', { class: 'grow' }, c.name), h('span', { class: 'faint small' }, c.track_count))) : [h('p', { class: 'muted small' }, 'No crates yet. Create one below.')]));
  };
  draw();
  const name = input({ placeholder: 'New crate name', 'aria-label': 'New crate name' });
  const add = btn('Create', async () => {
    if (!name.value.trim()) return name.focus();
    try {
      const c = await post('/api/crates', { name: name.value.trim() });
      await refreshCrates();
      selected.add(c.id);
      name.value = '';
      draw();
      toast(`Created crate “${c.name}”`);
    } catch (e) { toastError(e); }
  }, { cls: 'sm', ico: 'plus' });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add.click(); } });
  return { el: h('div', { class: 'stack' }, list, h('div', { class: 'row' }, h('div', { class: 'grow' }, name), add)), selected };
}

function trailView(steps, onChange) {
  const wrap = h('div', { class: 'trail' });
  const draw = () => {
    wrap.replaceChildren(...(steps.length ? steps.flatMap((s, i) => [
      i ? h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→') : null,
      h('span', { class: 'step' }, h('span', { class: 'k' }, s.kind), s.label,
        h('button', { type: 'button', class: 'chip x', 'aria-label': `Remove ${s.label} from trail`, onclick: () => { steps.splice(i, 1); onChange?.(steps); draw(); } }, '×')),
    ]) : [h('span', { class: 'faint small' }, 'No discovery trail. That is fine.')]));
  };
  draw();
  return wrap;
}

/**
 * Save a track (from a search result, URL or tracklist) to the library and crates.
 * data: track fields; opts: { sources, discovery, heading }
 */
export function saveTrackDialog(data, { sources = [], discovery, heading = 'Save track' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const f = {
      artist: input({ value: data.artist || '', required: true, autocomplete: 'off' }),
      title: input({ value: data.title || '', required: true, autocomplete: 'off' }),
      version: input({ value: data.version || '', placeholder: 'Original Mix, Dub, Remix…', autocomplete: 'off' }),
      label: input({ value: data.label || '', autocomplete: 'off' }),
      release: input({ value: data.release || '', autocomplete: 'off' }),
      status: select(STATUSES, data.status || 'wishlist'),
      store: input({ value: data.store || '', placeholder: 'Bandcamp, Beatport…', list: 'store-list' }),
      notes: h('textarea', { rows: 2, value: data.notes || '' }),
    };
    const steps = [...(discovery || getTrail())];
    const picker = cratePicker(new Set(data.crateIds || []));
    const err = h('p', { class: 'error-text', role: 'alert' });
    const meta = [data.year && `Year ${data.year}`, data.genre && data.genre, data.bpm && `${data.bpm} BPM`, data.camelot && formatKey(data.camelot, state.settings.keyNotation)].filter(Boolean).join(' · ');
    const d = dialog({
      title: heading,
      wide: true,
      body: [
        h('div', { class: 'row' }, art(data.artwork_url, { size: 'md' }), h('div', { class: 'grow stack', style: { gap: '4px' } },
          h('strong', trackName(data) || 'New track'),
          sources[0] ? h('span', { class: 'muted small' }, `From ${sources[0].platformName || sources[0].platform}`, sources[0].url ? [' · ', extLink('open', sources[0].url)] : null) : null,
          meta ? h('span', { class: 'faint small' }, meta) : null)),
        h('div', { class: 'grid-3' }, field('Artist', f.artist), field('Title', f.title), field('Version / remix', f.version)),
        h('div', { class: 'grid-4' }, field('Label', f.label), field('Release', f.release), field('Status', f.status), field('Store', f.store)),
        h('datalist', { id: 'store-list' }, ['Bandcamp', 'Beatport', 'Traxsource', 'Juno Download', 'Qobuz', 'Discogs', 'Apple Music'].map((s) => h('option', { value: s }))),
        field('Add to crates', picker.el, 'A track can live in several crates. The library keeps one record.'),
        field('Discovery trail', trailView(steps), 'How you found this track. Remove steps that do not matter.'),
        field('Notes', f.notes),
        err,
      ],
      actions: [
        btn('Cancel', () => d.close(), { cls: 'ghost' }),
        btn('Save', async (e) => {
          if (!f.title.value.trim()) { err.textContent = 'A title is required.'; return f.title.focus(); }
          const track = { ...data, artist: f.artist.value, title: f.title.value, version: f.version.value, label: f.label.value, release: f.release.value, status: f.status.value, store: f.store.value, notes: f.notes.value };
          delete track.crateIds;
          const b = e.currentTarget;
          b.disabled = true;
          try {
            const r = await post('/api/tracks', { track, crateIds: [...picker.selected], discovery: steps, sources: sources.map(({ platformName, ...s }) => s) });
            result = r;
            await Promise.all([refreshCrates(), state.tracks ? refreshTracks() : null]);
            const where = picker.selected.size ? ` and ${picker.selected.size} crate${picker.selected.size > 1 ? 's' : ''}` : '';
            toast(r.created ? `Saved to library${where}` : `Already in your library${where ? `. Added to ${picker.selected.size} crate${picker.selected.size > 1 ? 's' : ''}` : ''}. Empty fields were filled in.`, {
              action: { label: 'View', run: () => import('./router.js').then((m) => m.navigate(`/track/${r.track.id}`)) },
            });
            d.close('saved');
          } catch (ex) { err.textContent = ex.message; b.disabled = false; }
        }, { cls: 'primary', ico: 'check' }),
      ],
      onClose: () => resolve(result),
    });
  });
}

export async function addToCrate(crate, ids) {
  const r = await post(`/api/crates/${crate.id}/tracks`, { ids });
  await Promise.all([refreshCrates(), state.tracks ? refreshTracks() : null]);
  toast(r.added ? `Added ${r.added} track${r.added > 1 ? 's' : ''} to ${crate.name}${r.already ? ` (${r.already} already there)` : ''}` : `Already in ${crate.name}`);
  return r;
}

export function pickCratesDialog(ids, { title = 'Add to crates', exclude } = {}) {
  return new Promise((resolve) => {
    const picker = cratePicker(new Set());
    let done = false;
    const d = dialog({
      title,
      body: [h('p', { class: 'muted' }, `${ids.length} track${ids.length > 1 ? 's' : ''} selected.`), picker.el],
      actions: [btn('Cancel', () => d.close(), { cls: 'ghost' }), btn('Add', async () => {
        if (!picker.selected.size) return toast('Choose at least one crate', { kind: 'bad' });
        try {
          for (const cid of picker.selected) if (cid !== exclude) await post(`/api/crates/${cid}/tracks`, { ids });
          await Promise.all([refreshCrates(), state.tracks ? refreshTracks() : null]);
          toast(`Added to ${picker.selected.size} crate${picker.selected.size > 1 ? 's' : ''}`);
          done = true;
          d.close();
        } catch (e) { toastError(e); }
      }, { cls: 'primary' })],
      onClose: () => resolve(done),
    });
  });
}

function resizeImage(file, max = 600) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return reject(new Error('Choose a PNG, JPEG, WebP or GIF image'));
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => reject(new Error('That image could not be read'));
    img.src = URL.createObjectURL(file);
  });
}

export function crateDialog(crate = null) {
  return new Promise((resolve) => {
    let saved = null;
    let cover = crate?.cover_url || '';
    const f = {
      name: input({ value: crate?.name || '', required: true, maxlength: 80 }),
      description: h('textarea', { rows: 2, value: crate?.description || '' }),
      genre: input({ value: crate?.genre || '', list: 'genre-list' }),
      accent: h('input', { type: 'color', value: crate?.accent || '#A78BFA', 'aria-label': 'Accent colour' }),
      coverUrl: input({ type: 'url', value: cover.startsWith('https://') ? cover : '', placeholder: 'https://…' }),
      file: h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' }),
    };
    const preview = h('div', { class: 'crate-cover single', style: { width: '96px', '--accent': f.accent.value } });
    const drawPreview = () => {
      preview.style.setProperty('--accent', f.accent.value);
      preview.replaceChildren(cover ? h('img', { src: cover, alt: '' }) : h('div', { class: 'ph' }, (f.name.value || '?').slice(0, 1).toUpperCase()));
    };
    drawPreview();
    f.accent.addEventListener('input', drawPreview);
    f.name.addEventListener('input', drawPreview);
    f.coverUrl.addEventListener('change', () => { cover = f.coverUrl.value.trim(); drawPreview(); });
    f.file.addEventListener('change', async () => {
      const file = f.file.files[0];
      if (!file) return;
      try { cover = await resizeImage(file); f.coverUrl.value = ''; drawPreview(); } catch (e) { toastError(e); }
    });
    const err = h('p', { class: 'error-text', role: 'alert' });
    const d = dialog({
      title: crate ? 'Edit crate' : 'New crate',
      body: [
        field('Name', f.name),
        field('Description', f.description),
        h('datalist', { id: 'genre-list' }, state.genres.map((g) => h('option', { value: g.name }))),
        h('div', { class: 'grid-2' }, field('Genre', f.genre), field('Accent colour', f.accent)),
        h('div', { class: 'row', style: { 'align-items': 'flex-end' } }, preview, h('div', { class: 'grow stack' },
          field('Cover image URL', f.coverUrl, 'Or upload an image. Leave empty to use track artwork.'),
          h('div', { class: 'row' }, f.file, cover ? btn('Remove cover', () => { cover = ''; f.coverUrl.value = ''; f.file.value = ''; drawPreview(); }, { cls: 'sm ghost' }) : null))),
        err,
      ],
      actions: [btn('Cancel', () => d.close(), { cls: 'ghost' }), btn(crate ? 'Save' : 'Create crate', async () => {
        if (!f.name.value.trim()) { err.textContent = 'Give the crate a name.'; return f.name.focus(); }
        const body = { name: f.name.value, description: f.description.value, genre: f.genre.value, accent: f.accent.value, cover_url: cover };
        try {
          saved = crate ? await patch(`/api/crates/${crate.id}`, body) : await post('/api/crates', body);
          await refreshCrates();
          toast(crate ? 'Crate updated' : `Created “${saved.name}”`);
          d.close();
        } catch (e) { err.textContent = e.message; }
      }, { cls: 'primary' })],
      onClose: () => resolve(saved),
    });
  });
}

export async function deleteCrate(crate) {
  const ok = await confirmDialog({ title: `Delete “${crate.name}”?`, text: `The crate is removed. Its ${crate.track_count} track${crate.track_count === 1 ? '' : 's'} stay in your library and in any other crates.`, confirm: 'Delete crate' });
  if (!ok) return false;
  await del(`/api/crates/${crate.id}`);
  await Promise.all([refreshCrates(), state.tracks ? refreshTracks() : null]);
  toast('Crate deleted');
  return true;
}

export async function setStatus(ids, status) {
  const r = await post('/api/tracks/bulk', { ids, action: 'update', patch: { status } });
  r.tracks.forEach(upsertTrack);
  toast(`Marked ${ids.length} track${ids.length > 1 ? 's' : ''} as ${STATUSES.find(([k]) => k === status)[1]}`);
}

// ---------- files ----------
const IDB = 'cd-handles';
function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(IDB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('h');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function getExportFolder() {
  try {
    const db = await idb();
    return await new Promise((res) => { const t = db.transaction('h').objectStore('h').get('export'); t.onsuccess = () => res(t.result || null); t.onerror = () => res(null); });
  } catch { return null; }
}
export async function setExportFolder(handle) {
  const db = await idb();
  await new Promise((res, rej) => { const t = db.transaction('h', 'readwrite').objectStore('h')[handle ? 'put' : 'delete'](handle || 'export', handle ? 'export' : undefined); t.onsuccess = res; t.onerror = () => rej(t.error); });
}
export const canPickFolder = typeof window.showDirectoryPicker === 'function';

/** Save into the chosen export folder when allowed, otherwise download. */
export async function saveFile(name, content, type) {
  const prefix = state.settings.exportPrefix ? `${state.settings.exportPrefix}-` : '';
  const filename = `${prefix}${name}`.replace(/[\\/:*?"<>|]+/g, '-');
  const folder = canPickFolder ? await getExportFolder() : null;
  if (folder) {
    try {
      let perm = await folder.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') perm = await folder.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        const fh = await folder.getFileHandle(filename, { create: true });
        const w = await fh.createWritable();
        await w.write(new Blob([content], { type }));
        await w.close();
        toast(`Saved ${filename} to ${folder.name}`);
        return;
      }
    } catch (e) { console.warn('Folder save failed, downloading instead', e); }
  }
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Downloaded ${filename}`);
}
const stamp = () => new Date().toISOString().slice(0, 10);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tracks';

function withCrates(tracks) {
  return tracks.map((t) => ({ ...t, crates: (t.crates || []).map((c) => c.name) }));
}
export function exportCsv(tracks, name = 'tracks') {
  if (!tracks.length) return toast('Nothing to export', { kind: 'bad' });
  saveFile(`${slug(name)}-${stamp()}.csv`, toCsv(withCrates(tracks)), 'text/csv;charset=utf-8');
}

export function exportM3uDialog(tracks, name = 'playlist') {
  const r = reviewPlaylist(tracks, { musicDir: state.settings.musicDir });
  const body = [
    notice('An M3U8 playlist only points at audio files already on your computer. It does not download or move music. rekordbox can import it from File → Import → Import Playlist.', '', 'info'),
    h('p', null, h('strong', `${r.included.length} of ${tracks.length}`), ' tracks will be in the playlist.'),
  ];
  if (r.included.length) body.push(h('details', null, h('summary', 'Included tracks'), h('ul', { class: 'plain small stack', style: { gap: '4px', 'margin-top': '8px' } }, r.included.map((x) => h('li', null, trackName(x.track), h('div', { class: 'raw' }, x.path))))));
  if (r.excluded.length) {
    body.push(h('div', { class: 'stack' }, h('h3', `Excluded (${r.excluded.length})`),
      h('ul', { class: 'plain small stack scroll-list', style: { gap: '4px', 'max-height': '220px' } }, r.excluded.map((x) => h('li', { class: 'row between' }, h('span', { class: 'grow' }, trackName(x.track)), h('span', { class: 'chip warn' }, x.reason)))),
      h('p', { class: 'faint small' }, 'Excluded tracks are left out; no file paths are invented. Set paths on each track, or set your music folder in Settings for relative paths.')));
  }
  const d = dialog({
    title: `Export “${name}” as M3U8`,
    wide: true,
    body,
    actions: [btn('Cancel', () => d.close(), { cls: 'ghost' }), btn('Export M3U8', () => {
      saveFile(`${slug(name)}-${stamp()}.m3u8`, toM3u8(name, r.included), 'audio/x-mpegurl;charset=utf-8');
      d.close();
    }, { cls: 'primary', ico: 'download', disabled: !r.included.length })],
  });
}

export function shoppingDialog(tracks) {
  const groups = shoppingList(tracks, state.settings);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const body = [];
  let section = null;
  for (const g of groups) {
    if (g.kindLabel !== section) { section = g.kindLabel; body.push(h('h2', { style: { 'margin-top': body.length ? '10px' : '0' } }, section)); }
    const tot = formatTotals(g.totals);
    body.push(h('section', { class: 'stack', style: { gap: '6px' } },
      h('h3', `${g.store} · ${g.items.length}`, tot ? h('span', { class: 'muted' }, ` · about ${tot}`) : null),
      h('ul', { class: 'plain stack', style: { gap: '4px' } }, g.items.map((it) => h('li', { class: 'row between' },
        h('span', { class: 'grow' }, trackName(it.track), it.track.label ? h('span', { class: 'faint' }, ` · ${it.track.label}`) : null,
          it.track.expected_price != null ? h('span', { class: 'num muted' }, ` · ${Number(it.track.expected_price).toFixed(2)}${it.track.price_currency ? ` ${it.track.price_currency}` : ''}`) : null),
        it.link ? extLink(h('span', { class: 'row' }, it.linkKind === 'search' ? 'Search' : 'Open', icon('ext')), it.link, { class: 'btn sm' }) : h('span', { class: 'faint small' }, 'No link'))))));
  }
  const d = dialog({
    title: 'Shopping list',
    wide: true,
    body: total ? [h('p', { class: 'faint small' }, 'Mark tracks as free or paid, with a price, on each track page or with the bulk “Availability” action.'), ...body] : [h('p', { class: 'muted' }, 'No wishlist tracks in this selection.')],
    actions: [
      btn('Close', () => d.close(), { cls: 'ghost' }),
      btn('Copy as text', () => navigator.clipboard.writeText(shoppingText(groups)).then(() => toast('Copied'), () => toast('Copy failed', { kind: 'bad' })), { ico: 'copy', disabled: !total }),
      btn('Download', () => saveFile(`shopping-list-${stamp()}.txt`, shoppingText(groups), 'text/plain;charset=utf-8'), { cls: 'primary', ico: 'download', disabled: !total }),
    ],
  });
}

// ---------- find the edit ----------
/**
 * Search for an edit or bootleg (usually only on SoundCloud) and remember the link you find.
 * track: saved track (has id) or plain fields. onSaved(track) is called after saving.
 */
export function findEditDialog(track, { onSaved, discovery } = {}) {
  const queries = editQueries(track);
  const ids = ['soundcloud', 'youtube', 'bandcamp', 'mixcloud'];
  const links = (q) => buildLinks(q, { settings: { ...state.settings, disabledPlatforms: [] } }).flatMap((g) => g.links).filter((l) => ids.includes(l.id))
    .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const url = input({ type: 'url', placeholder: 'https://soundcloud.com/…', 'aria-label': 'Link you found' });
  const free = h('input', { type: 'checkbox' });
  const err = h('p', { class: 'error-text', role: 'alert' });
  const d = dialog({
    title: 'Find the edit',
    wide: true,
    body: [
      h('p', { class: 'muted' }, 'Edits, bootlegs and mashups are usually only on SoundCloud or YouTube. Search with the exact remixer and title, then paste the link you find so it is remembered.'),
      ...queries.map((q, i) => h('div', { class: 'stack', style: { gap: '6px' } },
        h('span', { class: 'small faint' }, i === 0 ? 'Exact' : i === 1 ? 'Without the artist (uploads are often under the remixer)' : 'By remixer'),
        h('div', { class: 'row' }, h('code', { class: 'chip solid' }, q), links(q).map((l) => extLink([pbadge(l.id), ' ', l.name, ' ', icon('ext')], l.href, { class: 'btn sm', 'aria-label': `Search ${l.name} for ${q} (new tab)` }))))),
      field('Link you found', url, 'Saved as the track’s source and store link. Only http(s) links are accepted.'),
      h('label', { class: 'check small' }, free, 'It’s a free download'),
      err,
    ],
    actions: [btn('Close', () => d.close(), { cls: 'ghost' }), btn('Save link', async () => {
      const u = url.value.trim();
      if (!/^https?:\/\/\S+$/i.test(u)) { err.textContent = 'Paste a full link starting with https://'; return url.focus(); }
      const info = describeUrl(u);
      const platform = info?.platform && info.platform !== 'web' ? info.platform : 'web';
      const name = platform === 'web' ? 'Web' : platformName(platform);
      try {
        let saved;
        const patchBody = { source_url: u, source: name, source_confirmed: true, store: name, store_url: u, ...(free.checked ? { availability: 'free' } : {}) };
        if (track.id) {
          await post(`/api/tracks/${track.id}/sources`, { platform, url: u, kind: 'discovered' });
          saved = await patch(`/api/tracks/${track.id}`, patchBody);
        } else {
          const r = await post('/api/tracks', { track: { ...track, ...patchBody }, discovery: discovery || getTrail(), sources: [{ platform, url: u, kind: 'discovered' }] });
          saved = r.track;
        }
        upsertTrack(saved);
        toast(`Link saved to “${saved.title}”`);
        d.close();
        onSaved?.(saved);
      } catch (e) { err.textContent = e.message; }
    }, { cls: 'primary', ico: 'link' })],
  });
}

/** Clickable "split into title + version" suggestions, or null when none apply. */
export function splitChips(track, apply) {
  const opts = suggestVersionSplit(track);
  if (!opts.length) return null;
  return h('div', { class: 'split-chips' }, h('span', { class: 'faint' }, 'Split version?'),
    opts.map((o) => h('button', { type: 'button', class: 'chip', title: `Title “${o.title}”, version “${o.version}”`, onclick: () => apply(o) }, `${o.title} · `, h('strong', o.version))));
}

// ---------- dig queue quick add ----------
export function quickDigDialog() {
  const ta = h('textarea', { rows: 5, placeholder: 'One per line: a link, a half-remembered title, “that tune at 32:10 in …”', 'aria-label': 'Things to dig' });
  const ctx = input({ placeholder: 'Where you heard it (optional)', 'aria-label': 'Context' });
  const d = dialog({
    title: 'Add to dig queue',
    body: [ta, ctx, h('p', { class: 'faint small' }, 'Each line becomes an item. Links are kept as links.')],
    actions: [btn('Cancel', () => d.close(), { cls: 'ghost' }), btn('Add', async () => {
      const items = ta.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
        const m = l.match(/https?:\/\/\S+/);
        return { text: m ? (l.replace(m[0], '').trim() || m[0]) : l, url: m ? m[0] : '', context: ctx.value };
      });
      if (!items.length) return ta.focus();
      try { const r = await post('/api/dig', { items }); state.stats.dig_open = (state.stats.dig_open || 0) + r.added; notifyStats(); toast(`Added ${r.added} to the dig queue`); d.close(); } catch (e) { toastError(e); }
    }, { cls: 'primary', ico: 'plus' })],
  });
}

// ---------- sets ----------
export function addToSetDialog(ids) {
  return new Promise(async (resolve) => {
    let sets = [];
    try { sets = await get('/api/sets'); } catch (e) { toastError(e); return resolve(null); }
    let done = null;
    const choice = select([['', 'New set…'], ...sets.map((x) => [x.id, `${x.name} (${x.track_count})`])], sets[0]?.id || '', { 'aria-label': 'Set' });
    const name = input({ placeholder: 'New set name', value: '' });
    const sync = () => name.classList.toggle('hidden', !!choice.value);
    choice.addEventListener('change', sync); sync();
    const d = dialog({
      title: `Add ${ids.length} track${ids.length > 1 ? 's' : ''} to a set`,
      body: [field('Set', choice), name, h('p', { class: 'faint small' }, 'Tracks are added at the end, in the order shown. Reorder them in the set.')],
      actions: [btn('Cancel', () => d.close(), { cls: 'ghost' }), btn('Add', async () => {
        try {
          if (choice.value) done = await post(`/api/sets/${choice.value}/tracks`, { ids });
          else { if (!name.value.trim()) return name.focus(); done = await post('/api/sets', { name: name.value, trackIds: ids }); }
          toast(`Added to ${done.name}`, { action: { label: 'Open', run: () => import('./router.js').then((m) => m.navigate(`/sets/${done.id}`)) } });
          d.close();
        } catch (e) { toastError(e); }
      }, { cls: 'primary' })],
      onClose: () => resolve(done),
    });
  });
}

// ---------- import ----------
export function importDialog({ onDone } = {}) {
  const file = h('input', { type: 'file', accept: '.csv,.txt,.tsv,.xml,text/csv,text/plain,text/xml,application/xml' });
  const body = h('div', { class: 'stack' });
  const status = select([['in_library', 'In Library'], ['downloaded', 'Downloaded'], ['purchased', 'Purchased'], ['wishlist', 'Wishlist']], 'in_library');
  const mode = select([['both', 'Add new tracks and fill in matching ones'], ['update', 'Only fill in tracks already saved (BPM, key, file path…)'], ['add', 'Only add new tracks']], 'both');
  const overwrite = h('input', { type: 'checkbox' });
  const crate = select([['', 'No crate'], ...state.crates.map((c) => [c.id, c.name])], '');
  let records = null;
  const go = btn('Import', run, { cls: 'primary', ico: 'upload', disabled: true });

  file.addEventListener('change', async () => {
    const f = file.files[0];
    if (!f) return;
    if (f.size > 50_000_000) return toast('That file is too large (50 MB max).', { kind: 'bad' });
    const parsed = parseImportText(decodeBytes(new Uint8Array(await f.arrayBuffer())));
    if (parsed.format === 'rekordbox-xml') {
      records = parsed.records.map(cleanRecord).filter((r) => r.title);
      clear(body, notice(`rekordbox collection: ${records.length} tracks with title, artist, BPM, key, rating and file location.`, 'good', 'check'), preview(records));
      go.disabled = !records.length;
      return;
    }
    if (!parsed.headers.length) { clear(body, notice('No rows found in that file.', 'bad')); return; }
    const mapping = guessMapping(parsed.headers);
    const selects = IMPORT_FIELDS.map(([f2, label]) => {
      const s2 = select([['', '—'], ...parsed.headers.map((hd, i) => [i, hd || `Column ${i + 1}`])], mapping[f2] ?? '', { 'aria-label': `Column for ${label}` });
      s2.addEventListener('change', () => { if (s2.value === '') delete mapping[f2]; else mapping[f2] = Number(s2.value); remap(); });
      return field(label, s2);
    });
    const prev = h('div');
    const remap = () => {
      const r = rowsToTracks(parsed.rows, mapping);
      records = r.tracks;
      go.disabled = !records.length;
      clear(prev, h('p', { class: 'small muted' }, `${records.length} tracks ready${r.skipped.length ? `, ${r.skipped.length} rows without a title skipped` : ''}. Values that cannot be read (for example a BPM of 0) are left empty.`), preview(records));
    };
    clear(body,
      notice(parsed.format === 'rekordbox-txt' ? 'rekordbox playlist export recognised.' : `${parsed.format.toUpperCase()} with ${parsed.rows.length} rows. Check which column goes where.`, 'good', 'check'),
      h('details', { open: parsed.format !== 'rekordbox-txt' }, h('summary', 'Columns'), h('div', { class: 'map-grid', style: { 'margin-top': '10px' } }, selects)),
      prev);
    remap();
  });

  function preview(list) {
    return h('div', { class: 'table-wrap' }, h('table', { class: 'tracks' },
      h('thead', null, h('tr', null, ['Artist', 'Title', 'Version', 'BPM', 'Key', 'File'].map((x) => h('th', x)))),
      h('tbody', null, list.slice(0, 8).map((r) => h('tr', null, h('td', r.artist || '—'), h('td', r.title), h('td', r.version || ''), h('td', { class: 'num' }, r.bpm ?? ''), h('td', r.musical_key || ''), h('td', { class: 'raw' }, r.file_path || ''))))),
      list.length > 8 ? h('p', { class: 'faint small', style: { padding: '6px 10px' } }, `…and ${list.length - 8} more`) : null);
  }

  async function run() {
    go.disabled = true;
    try {
      const r = await post('/api/import', { records, options: { mode: mode.value, overwrite: overwrite.checked, status: status.value, crateId: crate.value ? Number(crate.value) : null, source: file.files[0]?.name ? `Import: ${file.files[0].name}` : 'Import' } });
      await Promise.all([refreshTracks(), refreshCrates()]);
      toast(`${r.created} added, ${r.updated} updated, ${r.unchanged} unchanged${r.skipped ? `, ${r.skipped} skipped` : ''}${r.errors.length ? `, ${r.errors.length} failed` : ''}`, { kind: r.errors.length ? 'bad' : 'good', timeout: 8000 });
      if (r.errors.length) console.warn('Import errors', r.errors);
      d.close();
      onDone?.(r);
    } catch (e) { toastError(e); go.disabled = false; }
  }

  const d = dialog({
    title: 'Import tracks',
    wide: true,
    body: [
      h('p', { class: 'muted' }, 'CSV or spreadsheet exports, rekordbox playlist TXT (File → Export a playlist to a file), or a rekordbox collection XML (File → Export Collection in xml format). Matching tracks are found by artist, title and version, or by file path.'),
      file, body,
      h('div', { class: 'grid-2' }, field('What to do', mode), field('Status for new tracks', status)),
      h('div', { class: 'grid-2' }, field('Also add to crate', crate), h('label', { class: 'check small', style: { 'align-self': 'end', 'padding-bottom': '10px' } }, overwrite, 'Overwrite values I already entered')),
    ],
    actions: [btn('Cancel', () => d.close(), { cls: 'ghost' }), go],
  });
}
