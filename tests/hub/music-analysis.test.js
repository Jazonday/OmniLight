/*
 * Analyse du son et ambiances, avec de la musique de synthèse dont on connaît chaque coup :
 * grosse caisse, ligne de basse sur les contretemps, caisse claire, charleston, accords.
 * Le vrai AudioWorklet (public/js/music/worklet.js) tourne hors navigateur (tests/hub/support/audio.js).
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {createAmbiance} from '../../hub/music/ambiances.js';
import {isSaturatedRed, Music} from '../../hub/music/engine.js';
import {runAnalyser, scoreBeats, synth, SAMPLE_RATE} from './support/audio.js';
import {ALL_COLOURS, isDefaultColours, validateColours} from '../../shared/music.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKLET = path.join(ROOT, 'public/js/music/worklet.js');
const FRAME_SECONDS = 1024 / SAMPLE_RATE;

function join(parts) {
  const samples = new Float32Array(parts.reduce((sum, part) => sum + part.samples.length, 0));
  const kicks = [];
  let offset = 0;
  for (const part of parts) {
    samples.set(part.samples, offset);
    for (const kick of part.kicks) kicks.push(kick + offset / SAMPLE_RATE);
    offset += part.samples.length;
  }
  return {samples, kicks};
}

// Mesures de l'analyse → ambiance ; renvoie les couleurs produites après `from` secondes.
function play(ambiance, frames, from = 2) {
  const outputs = [];
  for (const frame of frames) {
    ambiance.step({l: frame.l, ba: frame.ba, mi: frame.mi, tr: frame.tr, bt: frame.bt === 1, bs: frame.bs, q: frame.q}, FRAME_SECONDS, frame.time * 1000);
    if (frame.time >= from) outputs.push(ambiance.output());
  }
  return outputs;
}

test('Analyse : environ 47 mesures par seconde, valeurs entre 0 et 1', () => {
  const frames = runAnalyser(WORKLET, synth({seconds: 4}).samples);
  assert.ok(Math.abs(frames.length / 4 - 46.9) < 1, `${frames.length / 4} mesures/s`);
  for (const frame of frames.slice(10)) {
    for (const key of ['l', 'ba', 'mi', 'tr', 'bs']) assert.ok(frame[key] >= 0 && frame[key] <= 1, `${key} = ${frame[key]}`);
    assert.strictEqual(frame.b.length, 16);
  }
});

test('Grosse caisse : trouvée, et les notes de basse sur les contretemps ignorées', () => {
  const cases = {
    'mélange habituel': {},
    'basse aussi forte que la grosse caisse': {bass: 0.9},
    'coups forts en début de mesure': {accent: 0.6},
    'grosse caisse courte': {kickSweep: 0.015},
    'grosse caisse « 808 »': {kickStart: 90, kickDecay: 0.4},
    'basse à attaque très sèche': {bassAttack: 0.002},
    '90 BPM': {bpm: 90},
    '174 BPM': {bpm: 174},
  };
  for (const [name, options] of Object.entries(cases)) {
    const {samples, kicks} = synth(options);
    const score = scoreBeats(runAnalyser(WORKLET, samples), kicks);
    assert.ok(score.found >= score.expected * 0.85, `${name} : ${score.found}/${score.expected} coups trouvés`);
    assert.ok(score.falsePositives <= 3, `${name} : ${score.falsePositives} fausses détections`);
  }
});

test('Grosse caisse : après un passage sans elle, les coups sont retrouvés en moins d\'une seconde', () => {
  const {samples, kicks} = join([synth({seconds: 8}), synth({seconds: 4, kick: 0, seed: 2}), synth({seconds: 8, seed: 3})]);
  const frames = runAnalyser(WORKLET, samples);
  const returned = kicks.filter(kick => kick >= 12);
  const found = returned.filter(kick => frames.some(frame => frame.bt && frame.time >= kick && frame.time - kick <= 0.09));
  const missed = returned.filter(kick => !found.includes(kick));
  assert.ok(missed.every(kick => kick < 13), `coups manqués après le retour : ${missed.map(kick => kick.toFixed(2)).join(', ')}`);
  assert.ok(found.length >= returned.length - 2);
});

test('Pulsation : un éclat par coup, la couleur change sur les coups forts ou au plus tard tous les 8 coups', () => {
  for (const [accent, minimum, maximum] of [[0, 3, 5], [0.6, 6, 9]]) {
    const frames = runAnalyser(WORKLET, synth({seconds: 18, accent}).samples);
    const beats = frames.filter(frame => frame.bt && frame.time >= 2).length;
    const outputs = play(createAmbiance('pulse'), frames);
    let changes = 0;
    for (let i = 1; i < outputs.length; i++) if (outputs[i].h !== outputs[i - 1].h) changes += 1;
    assert.ok(changes >= minimum && changes <= maximum, `accent ${accent} : ${changes} changements de couleur pour ${beats} coups`);
    assert.ok(Math.max(...outputs.map(out => out.v)) >= 70, 'éclats visibles');
  }
});

test('Spectre : les couleurs ne restent pas sur une seule teinte', () => {
  const {samples} = join([
    synth({seconds: 8}),
    synth({seconds: 8, kick: 0, snare: 0, bass: 0.6, hats: 0.05, seed: 2}),
    synth({seconds: 8, bass: 0, pad: 0.3, hats: 0.3, kick: 0.5, seed: 3}),
  ]);
  const outputs = play(createAmbiance('spectrum'), runAnalyser(WORKLET, samples));
  const zones = Array(5).fill(0); // rouge, jaune, vert, cyan-bleu, violet (0 → 280°)
  for (const out of outputs) zones[Math.min(4, Math.floor(out.h / 56))] += 1;
  const used = zones.filter(count => count >= outputs.length * 0.05).length;
  assert.ok(used >= 4, `zones de couleur utilisées : ${zones.map(count => Math.round((100 * count) / outputs.length)).join(' / ')} %`);
});

test('Ambiance lente : l\'intensité varie nettement avec la musique', () => {
  const {samples} = join([synth({seconds: 8}), synth({seconds: 8, kick: 0, snare: 0, hats: 0.03, bass: 0.3, seed: 2}), synth({seconds: 8, seed: 3})]);
  const values = play(createAmbiance('slow'), runAnalyser(WORKLET, samples)).map(out => out.v).sort((a, b) => a - b);
  const low = values[Math.floor(values.length * 0.1)];
  const high = values[Math.floor(values.length * 0.9)];
  // Retour de Jazonday (v0.7) : écart trop faible avant (≈ 54 → 90). On veut du tamisé au lumineux.
  assert.ok(high - low >= 50, `intensité de ${low} à ${high}`);
  assert.ok(low <= 35, `le bas doit être nettement tamisé (${low})`);
  const atTop = values.filter(v => v >= 98).length / values.length;
  assert.ok(atTop <= 0.1, `pas collée au maximum (${Math.round(atTop * 100)} % du temps)`);
});

test('Garde-fou : rouge saturé reconnu, au plus 3 passages au rouge par seconde', () => {
  assert.ok(isSaturatedRed({h: 0, s: 100}));
  assert.ok(isSaturatedRed({h: 350, s: 100}));
  assert.ok(!isSaturatedRed({h: 30, s: 100}));
  assert.ok(!isSaturatedRed({h: 0, s: 60}));

  const music = new Music({lights: [], filePath: null});
  const entry = {};
  let reds = 0;
  for (let i = 0; i < 20; i++) {
    // Alternance rouge / bleu à 10 changements par seconde pendant 2 s.
    const out = music._guard({flashCeiling: () => Infinity}, entry, {h: i % 2 ? 240 : 0, s: 100, v: 80}, i * 100);
    if (isSaturatedRed(out)) reds += 1;
  }
  assert.ok(reds <= 6, `${reds} passages au rouge saturé en 2 s`);
});

test('Vitesses : au plus 10 changements par seconde, anciens réglages ramenés à 10', async () => {
  const {MAX_RATE, RATES} = await import('../../shared/music.js');
  assert.strictEqual(MAX_RATE, 10);
  assert.deepStrictEqual(RATES, [2, 4, 6, 8, 10]);


  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-music-'));
  const file = path.join(dir, 'music.json');
  const {createDemoLights} = await import('../../hub/devices/demo.js');
  const lights = createDemoLights();
  fs.writeFileSync(file, JSON.stringify({version: 1, lamps: {[lights[0].id]: {ambiance: 'pulse', method: 'colour', rate: 20, rest: {on: true, mode: 'white', brightness: 50, temperature: 50}, userOff: false}}}));
  const music = new Music({lights, filePath: file});
  assert.strictEqual(music.lamps.get(lights[0].id).rate, 10);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).version, 3);
  assert.throws(() => music.validateOptions({rate: 15}), /rate/);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Couleurs des ambiances : celles de la lampe, changées en direct, gardées, « par défaut »', () => {
  // Pulsation : la couleur suit la liste choisie.
  const pulse = createAmbiance('pulse', 0, [{h: 200, s: 40}, {h: 10, s: 90}]);
  assert.deepStrictEqual([pulse.output().h, pulse.output().s], [200, 40]);
  // Spectre : basses / médiums / aigus = les trois couleurs, mélangées entre deux.
  const spectrum = createAmbiance('spectrum', 0, [{h: 300, s: 100}, {h: 60, s: 100}, {h: 180, s: 50}]);
  spectrum.p = 0;
  assert.strictEqual(spectrum.output().h, 300);
  spectrum.p = 1;
  assert.deepStrictEqual([spectrum.output().h, spectrum.output().s], [180, 50]);
  spectrum.p = 0.25; // entre 300 et 60 par le plus court chemin (via 0)
  assert.strictEqual(spectrum.output().h, 0);
  // Lente : une seule couleur → elle ne bouge pas.
  const slow = createAmbiance('slow', 3, [{h: 30, s: 70}]);
  slow.step({l: 1}, 5);
  assert.deepStrictEqual([slow.output().h, slow.output().s], [30, 70]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-colours-'));
  const file = path.join(dir, 'music.json');
  const light = {id: 'l1', name: 'L1', online: true, music: null, musicColours: null, snapshot() { return {id: 'l1', on: true, musicColours: this.musicColours}; }, wire() { return this.snapshot(); }, _emitChange() {}, on() {}, apply() {}};
  const music = new Music({lights: [light], filePath: file});
  music.setColours(light, 'spectrum', [{h: 1, s: 2}, {h: 3, s: 4}, {h: 5, s: 6}]);
  assert.deepStrictEqual(light.musicColours.spectrum[2], {h: 5, s: 6});
  assert.throws(() => music.setColours(light, 'spectrum', [{h: 1, s: 2}]), /3 couleurs/);
  assert.throws(() => music.setColours(light, 'pulse', [{h: 400, s: 2}]), /Teinte/);
  assert.throws(() => music.setColours(light, 'inconnue', []), /ambiance/);

  // Rechargées depuis le fichier, puis remises à l'origine.
  const light2 = {...light, musicColours: null};
  const again = new Music({lights: [light2], filePath: file});
  assert.deepStrictEqual(light2.musicColours.spectrum[0], {h: 1, s: 2});
  again.setColours(light2, 'spectrum', null);
  assert.strictEqual(light2.musicColours, null);
  music.stop?.();
  again.stop?.();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('« Toutes les couleurs » : pulsation à l\'angle d\'or, ambiance lente en continu, refusé pour le spectre', () => {
  assert.strictEqual(validateColours('pulse', ALL_COLOURS), null);
  assert.strictEqual(validateColours('slow', ALL_COLOURS), null);
  assert.match(validateColours('spectrum', ALL_COLOURS), /rôle/);
  assert.ok(isDefaultColours('pulse', ALL_COLOURS) && isDefaultColours('slow', ALL_COLOURS), 'd\'origine');

  // Pulsation : chaque changement de couleur avance de 137,5° (jamais deux fois la même).
  const pulse = createAmbiance('pulse', 0, ALL_COLOURS);
  const hues = [];
  let now = 0;
  for (let beat = 0; beat < 40; beat++) {
    now += 500;
    pulse.step({l: 0.5, ba: 0.5, mi: 0, tr: 0, bt: true, bs: 1}, 0.5, now);
    hues.push(pulse.output().h);
  }
  const distinct = new Set(hues);
  assert.ok(distinct.size >= 15, `teintes vues : ${distinct.size}`);

  // Lente : la teinte glisse en continu (pas de paliers), tout autour du cercle.
  const slow = createAmbiance('slow', 0, ALL_COLOURS);
  const seen = new Set();
  for (let i = 0; i < 4000; i++) {
    slow.step({l: 1, ba: 0, mi: 0, tr: 0, bt: false, bs: 0}, 0.05, i * 50);
    seen.add(Math.floor(slow.output().h / 10));
  }
  assert.ok(seen.size >= 30, `tranches de 10° parcourues : ${seen.size}`);
});
