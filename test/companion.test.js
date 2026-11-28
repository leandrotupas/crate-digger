import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateBpm, estimateKey } from '../companion/analyze.js';

const SR = 11025;
function synth(bpm, freqs, seconds = 30) {
  const out = new Float32Array(SR * seconds);
  const beat = 60 / bpm;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const kick = 0.6 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-25 * (t % beat));
    let pad = 0;
    for (const f of freqs) pad += 0.12 * Math.sin(2 * Math.PI * f * t);
    out[i] = kick + pad;
  }
  return out;
}

test('tempo estimates within 1% across the DJ range', () => {
  for (const bpm of [100, 124, 128, 140, 150, 174]) {
    const r = estimateBpm(synth(bpm, [220]));
    assert.ok(Math.abs(r.bpm - bpm) / bpm < 0.01, `${bpm} → ${r.bpm}`);
  }
});

test('key estimates for clear triads', () => {
  assert.equal(estimateKey(synth(128, [220, 261.63, 329.63, 110])).key, 'Am');
  assert.equal(estimateKey(synth(128, [196, 246.94, 293.66, 98])).key, 'G');
  assert.equal(estimateKey(synth(128, [174.61, 207.65, 261.63, 87.31])).key, 'Fm');
  assert.equal(estimateKey(new Float32Array(SR * 5)), null);
});
