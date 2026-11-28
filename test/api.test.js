import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';

let app, base, cookie = '';
async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json();
  return { status: res.status, data };
}
before(async () => {
  app = createApp({ dbFile: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => app.server.close());

test('auth gate and registration', async () => {
  assert.equal((await call('GET', '/api/tracks')).status, 401);
  assert.equal((await call('POST', '/api/register', { username: 'dj', password: 'short' })).status, 400);
  const r = await call('POST', '/api/register', { username: 'digger', password: 'longenough' });
  assert.equal(r.status, 200);
  const b = await call('GET', '/api/bootstrap');
  assert.equal(b.data.genres.length, 19);
});

test('save, dedupe, multi-crate, edit key, status history', async () => {
  const c1 = (await call('POST', '/api/crates', { name: 'Peak Time' })).data;
  const c2 = (await call('POST', '/api/crates', { name: 'To Buy', accent: '#FF8800' })).data;
  assert.equal((await call('POST', '/api/crates', { name: 'peak time' })).status, 409);
  const s1 = await call('POST', '/api/tracks', { track: { artist: 'A', title: 'Song', version: 'Dub Mix', label: 'L1' }, crateIds: [c1.id], discovery: [{ kind: 'artist', label: 'A' }] });
  assert.equal(s1.data.created, true);
  const s2 = await call('POST', '/api/tracks', { track: { artist: 'a', title: 'song', version: 'dub mix', bpm: 140 }, crateIds: [c2.id] });
  assert.equal(s2.data.duplicate, true);
  assert.equal(s2.data.track.id, s1.data.track.id);
  assert.equal(s2.data.track.bpm, 140);
  assert.equal(s2.data.track.crates.length, 2);
  const id = s1.data.track.id;
  const e = await call('PATCH', `/api/tracks/${id}`, { musical_key: 'F# minor', status: 'purchased', tags: ['warm', 'vocal'] });
  assert.equal(e.data.camelot, '11A');
  assert.deepEqual(e.data.tags.sort(), ['vocal', 'warm']);
  assert.equal((await call('PATCH', `/api/tracks/${id}`, { camelot: '14Z' })).status, 400);
  assert.equal((await call('PATCH', `/api/tracks/${id}`, { bpm: 9999 })).status, 400);
  const d = await call('GET', `/api/tracks/${id}`);
  assert.equal(d.data.status_history.length, 2);
  assert.equal(d.data.discovery[0].label, 'A');
  assert.equal(d.data.provenance.camelot, 'manual');
  const other = await call('POST', '/api/tracks', { track: { artist: 'A', title: 'Song', version: 'Original Mix' } });
  assert.equal((await call('PATCH', `/api/tracks/${other.data.track.id}`, { version: 'Dub Mix' })).status, 409);
  const dups = await call('GET', '/api/tracks/duplicates');
  assert.equal(dups.data.length, 1);
  const merged = await call('POST', `/api/tracks/${id}/merge`, { fromId: other.data.track.id });
  assert.equal(merged.status, 200);
  const acq = await call('POST', `/api/tracks/${id}/acquisitions`, { platform: 'Bandcamp', price: '1.5', currency: 'eur', purchased_at: '2026-11-01', file_format: 'WAV' });
  assert.equal(acq.data.acquisitions[0].currency, 'EUR');
  const mv = await call('POST', `/api/crates/${c2.id}/move`, { to: c1.id, ids: [id] });
  assert.equal(mv.status, 200);
  const crates = (await call('GET', '/api/crates')).data;
  assert.equal(crates.find((c) => c.id === c2.id).track_count, 0);
});

test('tracklist store keeps original text and edits', async () => {
  const text = '00:00 A - B\n03:00 ID - ID\nfollow me';
  const tl = (await call('POST', '/api/tracklists', { title: 'Mix', original_text: text })).data;
  assert.equal(tl.entries.length, 2);
  assert.equal(tl.entries[1].status, 'unknown');
  const e = await call('PATCH', `/api/tracklists/${tl.id}/entries/${tl.entries[1].id}`, { artist: 'X', title: 'Y', status: 'confirmed' });
  assert.equal(e.data.edited, true);
  const again = (await call('GET', `/api/tracklists/${tl.id}`)).data;
  assert.equal(again.original_text, text);
});

test('backup and restore round trip', async () => {
  const before = (await call('GET', '/api/tracks')).data;
  const bk = (await call('GET', '/api/backup')).data;
  assert.equal(bk.app, 'y2r-crate-digger');
  const del = await call('POST', '/api/data/delete-all', { confirm: 'DELETE' });
  assert.equal(del.data.tracks, 0);
  const r = await call('POST', '/api/restore', bk);
  assert.equal(r.status, 200);
  const after = (await call('GET', '/api/tracks')).data;
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((t) => [t.artist, t.title, t.camelot, t.crates.length]).sort(), before.map((t) => [t.artist, t.title, t.camelot, t.crates.length]).sort());
  const tl = (await call('GET', '/api/tracklists')).data;
  assert.equal(tl.length, 1);
  assert.equal((await call('POST', '/api/restore', { nope: 1 })).status, 400);
});

test('sample content is labelled and removable', async () => {
  const s = await call('POST', '/api/sample');
  assert.equal(s.data.samples, 5);
  assert.equal((await call('POST', '/api/sample')).status, 409);
  const r = await call('DELETE', '/api/sample');
  assert.equal(r.data.samples, 0);
  assert.equal(r.data.sample_crates, 0);
});

test('settings validation and secret redaction', async () => {
  const r = await call('PATCH', '/api/settings', { bpmTolerance: 8, market: 'gb', discogsToken: 'abc' });
  assert.equal(r.data.settings.discogsToken, '••••');
  assert.equal(r.data.integrations.discogs.state, 'live');
  assert.equal((await call('PATCH', '/api/settings', { bpmTolerance: 99 })).status, 400);
  const bk = (await call('GET', '/api/backup')).data;
  assert.equal(bk.settings.discogsToken, undefined);
});

test('sets: create, add, reorder, notes, remove, backup', async () => {
  const a = (await call('POST', '/api/tracks', { track: { artist: 'Set', title: 'Opener' } })).data.track;
  const b = (await call('POST', '/api/tracks', { track: { artist: 'Set', title: 'Closer' } })).data.track;
  const s = (await call('POST', '/api/sets', { name: 'Friday', trackIds: [a.id] })).data;
  assert.equal(s.entries.length, 1);
  const s2 = (await call('POST', `/api/sets/${s.id}/tracks`, { ids: [b.id, a.id] })).data;
  assert.equal(s2.entries.length, 3); // repeats allowed
  const ids = s2.entries.map((e) => e.id).reverse();
  const s3 = (await call('PUT', `/api/sets/${s.id}/order`, { entryIds: ids })).data;
  assert.deepEqual(s3.entries.map((e) => e.id), ids);
  assert.equal((await call('PUT', `/api/sets/${s.id}/order`, { entryIds: ids.slice(1) })).status, 400);
  const s4 = (await call('PATCH', `/api/sets/${s.id}/entries/${ids[0]}`, { note: 'filter in' })).data;
  assert.equal(s4.entries[0].note, 'filter in');
  const s5 = (await call('POST', `/api/sets/${s.id}/remove`, { entryIds: [ids[1]] })).data;
  assert.deepEqual(s5.entries.map((e) => e.position), [0, 1]);
  const bk = (await call('GET', '/api/backup')).data;
  assert.equal(bk.sets.length, 1);
  assert.equal(bk.set_tracks.length, 2);
  await call('POST', '/api/restore', bk);
  const sets = (await call('GET', '/api/sets')).data;
  assert.equal(sets[0].track_count, 2);
});

test('dig queue', async () => {
  const r = (await call('POST', '/api/dig', { items: [{ text: 'that tune from the Boiler Room', url: 'https://youtu.be/x' }, { text: '', url: '' }, { text: 'bad link', url: 'javascript:alert(1)' }] })).data;
  assert.equal(r.added, 2);
  const bad = r.items.find((i) => i.text === 'bad link');
  assert.equal(bad.url, '');
  const u = (await call('PATCH', `/api/dig/${bad.id}`, { status: 'done' })).data;
  assert.equal(u.status, 'done');
  assert.equal((await call('POST', '/api/dig/delete', { ids: [bad.id] })).data.deleted, 1);
});

test('import adds new tracks and fills existing ones', async () => {
  const existing = (await call('POST', '/api/tracks', { track: { artist: 'Imp', title: 'Known', bpm: 128 } })).data.track;
  const r = (await call('POST', '/api/import', { records: [
    { artist: 'Imp', title: 'Known', bpm: 140, musical_key: 'Am', file_path: 'D:\\M\\k.wav' },
    { artist: 'Imp', title: 'New One', bpm: 125, musical_key: '5A' },
    { title: '' },
  ], options: { mode: 'both', status: 'in_library' } })).data;
  assert.deepEqual([r.created, r.updated, r.skipped, r.errors.length], [1, 1, 1, 0]);
  const k = (await call('GET', `/api/tracks/${existing.id}`)).data;
  assert.equal(k.bpm, 128); // kept, not overwritten
  assert.equal(k.camelot, '8A');
  assert.equal(k.file_path, 'D:\\M\\k.wav');
  const r2 = (await call('POST', '/api/import', { records: [{ artist: 'x', title: 'y', file_path: 'D:\\M\\k.wav', bpm: 130 }], options: { mode: 'update', overwrite: true } })).data;
  assert.equal(r2.updated, 1); // matched by file path
  assert.equal((await call('GET', `/api/tracks/${existing.id}`)).data.bpm, 130);
});

test('tracklist to crate saves identified and queues IDs', async () => {
  const tl = (await call('POST', '/api/tracklists', { title: 'Club Night', original_text: '00:00 Alpha - One\n03:00 ID - ID\n05:00 Beta - ID\n07:00 Gamma - Three' })).data;
  const r = (await call('POST', `/api/tracklists/${tl.id}/crate`, {})).data;
  assert.equal(r.crate.name, 'Club Night');
  assert.equal(r.crate.track_count, 2);
  assert.equal(r.queued, 2);
  const again = (await call('POST', `/api/tracklists/${tl.id}/crate`, {})).data;
  assert.equal(again.crate.name, 'Club Night (2)');
  assert.equal(again.existing, 2);
  const after = (await call('GET', `/api/tracklists/${tl.id}`)).data;
  assert.ok(after.entries.filter((e) => e.track_id).length === 2);
  const dig = (await call('GET', '/api/dig')).data;
  assert.ok(dig.some((d) => d.context === 'Club Night @ 05:00' && d.text === 'Beta - ID'));
});

test('availability and price fields', async () => {
  const t = (await call('POST', '/api/tracks', { track: { artist: 'P', title: 'Q', availability: 'free', expected_price: '0', price_currency: 'gbp' } })).data.track;
  assert.equal(t.availability, 'free');
  assert.equal(t.price_currency, 'GBP');
  assert.equal((await call('PATCH', `/api/tracks/${t.id}`, { availability: 'maybe' })).status, 400);
  assert.equal((await call('PATCH', `/api/tracks/${t.id}`, { availability: 'paid', expected_price: 1.99 })).data.expected_price, 1.99);
});
