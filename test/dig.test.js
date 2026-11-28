import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestVersionSplit, editQueries, isEditLike, parseImportText, guessMapping, rowsToTracks, parseRekordboxXml, rekordboxPath, decodeBytes } from '../shared/dig.js';
import { shoppingList, shoppingText } from '../shared/export.js';

test('version split suggestions', () => {
  const s = suggestVersionSplit({ title: 'do it mach5 2011 remix' });
  assert.deepEqual(s.map((x) => [x.title, x.version]), [['do it mach5 2011', 'remix'], ['do it mach5', '2011 remix'], ['do it', 'mach5 2011 remix']]);
  assert.equal(s[2].remixer, 'mach5 2011');
  assert.deepEqual(suggestVersionSplit({ title: 'Floorfilla Edit' }).map((x) => x.title), ['Floorfilla']);
  assert.deepEqual(suggestVersionSplit({ title: 'Hurt' }), []);
  assert.deepEqual(suggestVersionSplit({ title: 'x remix', version: 'Dub' }), []);
});

test('find-the-edit queries', () => {
  const t = { artist: 'Robyn', title: 'Sexdential', version: 'Mac Aaron Edit' };
  assert.ok(isEditLike(t));
  assert.deepEqual(editQueries(t), ['Robyn Sexdential Mac Aaron Edit', 'Sexdential Mac Aaron Edit']);
  assert.ok(!isEditLike({ title: 'Hurt', version: '' }));
  assert.deepEqual(editQueries({ artist: 'A', title: 'B', version: 'Original Mix' }), ['A B', 'B']);
});

test('csv import with header guessing', () => {
  const p = parseImportText('Artist,Track Name,Mix,BPM,Key,Location,Rating,Price\n"Bicep",Glue,,130,Am,/m/glue.wav,4,"£1.50"\n,,,,,,,\nNo Title,,,,,,,\n');
  assert.equal(p.format, 'csv');
  const m = guessMapping(p.headers);
  assert.equal(m.title, 1);
  assert.equal(m.file_path, 5);
  const r = rowsToTracks(p.rows, m);
  assert.equal(r.tracks.length, 1);
  assert.equal(r.skipped.length, 1);
  assert.deepEqual(r.tracks[0], { artist: 'Bicep', title: 'Glue', bpm: 130, musical_key: 'Am', file_path: '/m/glue.wav', energy: 4, expected_price: 1.5 });
});

test('rekordbox txt (UTF-16, tab separated)', () => {
  const txt = '#\tArtwork\tTrack Title\tArtist\tAlbum\tGenre\tBPM\tRating\tTime\tKey\tDate Added\n1\t\tGlue\tBicep\tBicep\tElectronic\t130.00\t\t04:29\t8A\t2026-11-01\n';
  const bytes = new Uint8Array([0xff, 0xfe, ...[...txt].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
  const p = parseImportText(decodeBytes(bytes));
  assert.equal(p.format, 'rekordbox-txt');
  const r = rowsToTracks(p.rows, guessMapping(p.headers));
  assert.equal(r.tracks[0].title, 'Glue');
  assert.equal(r.tracks[0].bpm, 130);
  assert.equal(r.tracks[0].musical_key, '8A');
  assert.equal(r.tracks[0].duration_ms, 269000);
  assert.equal(r.tracks[0].release, 'Bicep');
});

test('rekordbox xml collection', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="2">
<TRACK TrackID="1" Name="Glue" Artist="Bicep" Album="Bicep" Genre="Electronic" Kind="WAV File" TotalTime="269" AverageBpm="130.00" Tonality="Am" Rating="204" Label="Ninja Tune" Mix="" Location="file://localhost/C:/Music/Bicep%20-%20Glue.wav"><TEMPO Inizio="0.1" Bpm="130.00"/></TRACK>
<TRACK TrackID="2" Name="Tom &amp; Jerry" Artist="X" AverageBpm="0.00" Tonality="" Location="file://localhost/Users/me/Music/t.aiff"/>
</COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT"><NODE Name="Set" Type="1"><TRACK Key="1"/></NODE></NODE></PLAYLISTS></DJ_PLAYLISTS>`;
  const p = parseImportText(xml);
  assert.equal(p.format, 'rekordbox-xml');
  assert.equal(p.records.length, 2);
  assert.equal(p.records[0].file_path, 'C:\\Music\\Bicep - Glue.wav');
  assert.equal(p.records[0].energy, '4');
  assert.equal(p.records[0].label, 'Ninja Tune');
  assert.equal(p.records[1].title, 'Tom & Jerry');
  assert.equal(p.records[1].bpm, '');
  assert.equal(rekordboxPath('file://localhost/Users/me/a%20b.mp3'), '/Users/me/a b.mp3');
  assert.equal(parseRekordboxXml('<x/>'), null);
});

test('shopping list groups free before paid with totals', () => {
  const g = shoppingList([
    { artist: 'A', title: 'Paid 1', status: 'wishlist', availability: 'paid', store: 'Bandcamp', expected_price: 1.5, price_currency: 'GBP' },
    { artist: 'B', title: 'Paid 2', status: 'wishlist', availability: 'paid', store: 'Bandcamp', expected_price: 2, price_currency: 'GBP' },
    { artist: 'C', title: 'Free', status: 'wishlist', availability: 'free', store: 'SoundCloud', store_url: 'https://soundcloud.com/x/y' },
    { artist: 'D', title: 'Owned', status: 'purchased' },
  ]);
  assert.deepEqual(g.map((x) => [x.kind, x.store, x.items.length]), [['free', 'SoundCloud', 1], ['paid', 'Bandcamp', 2]]);
  assert.deepEqual(g[1].totals, { GBP: 3.5 });
  assert.match(shoppingText(g), /# Free downloads[\s\S]*# To buy[\s\S]*about 3\.50 GBP/);
});
