/*
 * Effets musicaux propres à la Cololight (v0.7.1) : images entières à partir du son.
 * Lancer : npm test
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createDemoLights} from '../../hub/devices/demo.js';
import {Music} from '../../hub/music/engine.js';
import {createImageEffect, ledMap, spectrumHue} from '../../hub/music/cololight-effects.js';
import {COLOLIGHT_AMBIANCE_IDS} from '../../shared/music.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const RING = {hexes: [{q: 0, r: 0}, {q: 1, r: -1}, {q: 1, r: -2}, {q: 0, r: -2}, {q: -1, r: -1}, {q: -1, r: 0}]};
const lamp = {shape: RING, beads: 114};
const frame = extra => ({l: 0, ba: 0, mi: 0, tr: 0, bt: false, bs: 0, q: false, b: new Array(16).fill(0), ...extra});
const brightness = colour => Math.max(...colour);
const run = (effect, frames, dt = 0.05) => {
  let now = 1000;
  for (const f of frames) {
    now += dt * 1000;
    effect.step(f, dt, now);
  }
  return effect.image();
};

test('Carte des LED : 114 LED, chacune une fois, positions entre 0 et 1, anneaux de chaque hexagone', () => {
  const map = ledMap(RING, 114);
  assert.strictEqual(map.leds.length, 114);
  assert.strictEqual(new Set(map.leds.map(led => led.index)).size, 114);
  assert.ok(map.leds.every(led => led.x >= 0 && led.x <= 1 && led.y >= 0 && led.y <= 1 && led.d >= 0 && led.d <= 1));
  // Ordre d'origine : la LED n°0 de chaque hexagone est au centre (anneau 0).
  for (let hex = 0; hex < 6; hex++) {
    assert.strictEqual(map.leds.find(led => led.index === hex * 19).ring, 0);
  }
  assert.deepStrictEqual([0, 1, 2].map(ring => map.leds.filter(led => led.ring === ring).length), [6, 36, 72]);
  // L'hexagone du fil (n°1) est en bas de l'anneau.
  const low = map.leds.filter(led => led.hex === 0).reduce((sum, led) => sum + led.y, 0) / 19;
  assert.ok(low < 0.3, `hexagone du fil en bas (y moyen ${low.toFixed(2)})`);
});

test('Les 3 effets (sans égaliseur) : une image de 114 LED, sombre dans le silence', () => {
  assert.deepStrictEqual(COLOLIGHT_AMBIANCE_IDS, ['cl-spread', 'cl-wave', 'cl-vu']);
  for (const id of COLOLIGHT_AMBIANCE_IDS) {
    const {leds, v} = run(createImageEffect(id, lamp), Array.from({length: 20}, () => frame()));
    assert.strictEqual(leds.length, 114, id);
    assert.ok(leds.every(colour => colour.length === 3 && colour.every(c => Number.isInteger(c) && c >= 0 && c <= 255)), id);
    // La vague garde, comme la pulsation, une lueur de 8 % entre deux coups.
    assert.ok(leds.every(colour => brightness(colour) <= 25), `${id} : sombre sans son`);
    assert.ok(v >= 1 && v <= 100, id);
  }
});

test('VU-mètre : plus de LED allumées quand le volume monte, du bas vers le haut', () => {
  const lit = level => {
    const {leds} = run(createImageEffect('cl-vu', lamp), Array.from({length: 30}, () => frame({l: level})));
    return leds.filter(colour => brightness(colour) > 128).length;
  };
  const [low, mid, high] = [lit(0.2), lit(0.5), lit(0.95)];
  assert.ok(low < mid && mid < high, `LED allumées : ${low} < ${mid} < ${high}`);
  const map = ledMap(RING, 114);
  const {leds} = run(createImageEffect('cl-vu', lamp), Array.from({length: 30}, () => frame({l: 0.4})));
  const litY = map.leds.filter(led => brightness(leds[led.index]) > 128).map(led => led.y);
  const darkY = map.leds.filter(led => brightness(leds[led.index]) === 0).map(led => led.y);
  assert.ok(Math.max(...litY) < Math.min(...darkY) + 0.1, 'allumé en bas, éteint en haut');
});

test('Vague sur les coups : un coup lance un anneau qui part du centre vers les bords', () => {
  const map = ledMap(RING, 114);
  const effect = createImageEffect('cl-wave', lamp);
  const centre = (leds) => map.leds.filter(led => led.d < 0.4).reduce((sum, led) => sum + brightness(leds[led.index]), 0);
  const edge = (leds) => map.leds.filter(led => led.d > 0.8).reduce((sum, led) => sum + brightness(leds[led.index]), 0);
  effect.step(frame({bt: true, bs: 1}), 0.05, 1000);
  effect.step(frame(), 0.05, 1040);
  const early = effect.image().leds;
  effect.step(frame(), 0.05, 1130);
  const late = effect.image().leds;
  assert.ok(centre(early) > centre(late), 'au début, près du centre');
  assert.ok(edge(late) > edge(early), 'ensuite, vers les bords');
});

test('Vague sur les coups : toute la lampe s\'éclaire dès le coup, l\'onde atteint le bord en 0,15 s', () => {
  const map = ledMap(RING, 114);
  const effect = createImageEffect('cl-wave', lamp);
  effect.step(frame(), 0.05, 950);
  const before = effect.image().leds;
  effect.step(frame({bt: true, bs: 1}), 0.05, 1000);
  const atBeat = effect.image().leds;
  const edgeLeds = map.leds.filter(led => led.d > 0.9);
  assert.ok(edgeLeds.every(led => brightness(atBeat[led.index]) > 3 * brightness(before[led.index]) + 40),
    'au coup même, les LED du bord sont déjà allumées');
  effect.step(frame(), 0.05, 1150);
  const front = effect.image().leds;
  const edgeLight = leds => edgeLeds.reduce((sum, led) => sum + brightness(leds[led.index]), 0);
  assert.ok(edgeLight(front) > edgeLight(atBeat), 'l\'onde arrive au bord 0,15 s après le coup');
  effect.step(frame(), 0.05, 1700);
  assert.ok(edgeLight(effect.image().leds) < edgeLight(atBeat) / 3, 'puis tout retombe');
});

test('VU-mètre : vert en bas, jaune au milieu, rouge en haut (un tiers chacun)', () => {
  const map = ledMap(RING, 114);
  const {leds} = run(createImageEffect('cl-vu', lamp), Array.from({length: 40}, () => frame({l: 1})));
  const zone = (from, to) => map.leds.filter(led => led.y >= from && led.y < to && brightness(leds[led.index]) > 200).map(led => leds[led.index]);
  assert.ok(zone(0, 0.28).every(([r, g]) => g > 200 && r < 60), 'vert en bas');
  assert.ok(zone(0.4, 0.6).every(([r, g, b]) => r > 200 && g > 180 && b < 60), 'jaune au milieu');
  assert.ok(zone(0.72, 1.01).every(([r, g]) => r > 200 && g < 60), 'rouge en haut');
  assert.ok(zone(0.4, 0.6).length > 0 && zone(0.72, 1.01).length > 0);
  // Jamais de blanc ni de demi-teinte : chaque LED est éteinte ou de la couleur de sa zone.
  const vu = createImageEffect('cl-vu', lamp);
  for (const level of [1, 0.6, 0.3, 0.45]) {
    const {leds: image} = run(vu, Array.from({length: 6}, () => frame({l: level})));
    for (const [r, g, b] of image) {
      assert.ok(b === 0, 'pas de bleu donc pas de blanc');
      assert.ok((r === 0 && g === 0) || Math.max(r, g) === 255, `allumée ou éteinte : ${[r, g, b]}`);
    }
  }
});

test('Vague sur les coups : mêmes règles que la pulsation (au plus 3 vagues par seconde, couleurs de la pulsation)', () => {
  const effect = createImageEffect('cl-wave', lamp, 0, [{h: 120, s: 100}]); // pulsation réglée en vert
  let waves = 0;
  let now = 1000;
  for (let i = 0; i < 20; i++) { // coups toutes les 50 ms pendant 1 s
    now += 50;
    const before = effect.waves.length;
    effect.step(frame({bt: true, bs: 1, l: 0.8}), 0.05, now);
    if (effect.waves.length > before) waves += 1;
  }
  assert.ok(waves >= 2 && waves <= 3, `vagues en 1 s : ${waves}`);
  const lit = effect.image().leds.filter(colour => brightness(colour) > 100);
  assert.ok(lit.length > 0 && lit.every(([r, g, b]) => g > r && g > b), 'en vert, la couleur de la pulsation');
});

test('Spectre réparti : chaque hexagone suit son groupe de fréquences, basses sur le premier', () => {
  const effect = createImageEffect('cl-spread', lamp);
  run(effect, Array.from({length: 10}, () => frame({b: new Array(16).fill(0.5)})));
  const {leds} = run(effect, Array.from({length: 20}, () => frame({b: Array.from({length: 16}, (_, k) => (k < 3 ? 0.5 : 0))})));
  const hexLight = hex => leds.slice(hex * 19, hex * 19 + 19).reduce((sum, colour) => sum + brightness(colour), 0);
  assert.ok(hexLight(0) > 0, 'hexagone des basses allumé');
  assert.ok(hexLight(0) > 5 * (hexLight(5) + 1), 'hexagone des aigus éteint');
  assert.ok(leds[0][0] > leds[0][2], 'basses en rouge');
});

// Nom de couleur d'une teinte (pour vérifier l'arc-en-ciel du spectre réparti).
const nameOf = hue => (hue < 15 ? 'rouge' : hue < 42 ? 'orange' : hue < 75 ? 'jaune' : hue < 165 ? 'vert' : hue < 255 ? 'bleu' : hue < 300 ? 'violet' : 'rouge');

test('Spectre réparti : du rouge au violet, couleurs nommées selon le nombre d\'hexagones', () => {
  const names = count => Array.from({length: count}, (_, i) => nameOf(spectrumHue(i / (count - 1))));
  assert.deepStrictEqual(names(6), ['rouge', 'orange', 'jaune', 'vert', 'bleu', 'violet']);
  assert.deepStrictEqual(names(3), ['rouge', 'jaune', 'violet']);
  assert.deepStrictEqual(names(2), ['rouge', 'violet']);
  // Plus d'hexagones : des couleurs intermédiaires, toujours dans l'ordre, sans revenir en arrière.
  const many = Array.from({length: 13}, (_, i) => spectrumHue(i / 12));
  assert.ok(many.every((hue, i) => i === 0 || hue > many[i - 1]), many.join(', '));
  assert.ok(new Set(many.map(nameOf)).size === 6, 'toutes les couleurs nommées présentes');

  // Sur la lampe (6 hexagones), toutes les bandes à fond : chaque hexagone de sa couleur.
  const effect = createImageEffect('cl-spread', lamp);
  const {leds} = run(effect, Array.from({length: 40}, () => frame({b: new Array(16).fill(0.8)})));
  const hueOf = ([r, g, b]) => {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(hex => nameOf(hueOf(leds[hex * 19]))), ['rouge', 'orange', 'jaune', 'vert', 'bleu', 'violet']);
});

test('Spectre réparti : le spectre est partagé à parts égales, plage large avec peu d\'hexagones', () => {
  // Seules les 4 premières bandes (sur 16) jouent : le quart grave du spectre.
  const lowQuarter = Array.from({length: 16}, (_, k) => (k < 4 ? 0.8 : 0));
  const lit = shape => {
    const effect = createImageEffect('cl-spread', {shape, beads: shape.hexes.length * 19});
    run(effect, Array.from({length: 10}, () => frame({b: new Array(16).fill(0.8)})));
    const {leds} = run(effect, Array.from({length: 60}, () => frame({b: lowQuarter})));
    return shape.hexes.map((_, hex) => leds[hex * 19].some(channel => channel > 40));
  };
  const line = count => ({hexes: Array.from({length: count}, (_, i) => ({q: i, r: 0}))});
  // 2 hexagones : le premier couvre tout le grave (la moitié du spectre) → seul lui s'allume.
  assert.deepStrictEqual(lit(line(2)), [true, false]);
  // 8 hexagones : 2 bandes chacun → les 2 premiers.
  assert.deepStrictEqual(lit(line(8)), [true, true, false, false, false, false, false, false]);
  // 12 hexagones : 4 bandes / 12 → 3 hexagones, sans déborder sur le 4e.
  assert.deepStrictEqual(lit(line(12)).slice(0, 5), [true, true, true, false, false]);
});

test('Moteur : effet réservé à la Cololight ; images envoyées 20 fois par seconde avec le son', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-clm-'));
  const lights = createDemoLights();
  lights.forEach(light => light.start());
  const music = new Music({lights, filePath: path.join(dir, 'music.json')});
  music.start();
  const bulb = lights.find(light => light.id === 'demo-lampe');
  const colo = lights.find(light => light.id === 'demo-cololight');
  assert.throws(() => music.enter(bulb, music.validateOptions({ambiance: 'cl-spread'})), /réservé à la Cololight/);

  music.enter(colo, music.validateOptions({ambiance: 'cl-wave'}));
  assert.strictEqual(colo.snapshot().music.ambiance, 'cl-wave');
  const handlers = {};
  music.attach({on: (event, fn) => { handlers[event] = fn; }, close: () => handlers.close?.(), send: () => {}});
  const send = obj => handlers.message(Buffer.from(JSON.stringify(obj)), false);
  colo.musicImages = 0;
  const start = Date.now();
  let beat = 0;
  while (Date.now() - start < 1000) {
    send({t: 'f', l: 0.6, ba: 0.5, mi: 0.4, tr: 0.3, bt: beat++ % 10 === 0 ? 1 : 0, bs: 0.8, q: false, b: new Array(16).fill(0.4)});
    await sleep(21);
  }
  assert.ok(colo.musicImages >= 18 && colo.musicImages <= 22, `images en 1 s : ${colo.musicImages} (20 réglées)`);
  assert.strictEqual(colo.musicImage.length, 114);
  // Persistance : l'effet est relu au redémarrage (pour une Cololight seulement).
  const again = new Music({lights, filePath: path.join(dir, 'music.json')});
  assert.strictEqual(again.lamps.get(colo.id).ambiance, 'cl-wave');
  handlers.close();
  music.stop();
  again.stop?.();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Aperçu en Musique : le hub envoie aux écrans ce que la lampe affiche, au plus 10 fois par seconde', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-clm-'));
  const lights = createDemoLights();
  lights.forEach(light => light.start());
  const music = new Music({lights, filePath: path.join(dir, 'music.json')});
  music.start();
  const bulb = lights.find(light => light.id === 'demo-lampe');
  const colo = lights.find(light => light.id === 'demo-cololight');
  const frames = {bulb: [], colo: []};
  bulb.on('frame', frame => frames.bulb.push({at: Date.now(), ...frame}));
  colo.on('frame', frame => frames.colo.push({at: Date.now(), ...frame}));
  // Ampoule : méthode « Musique » (DP 27), qui n'écrit pas l'état ; Cololight : effet en images.
  music.enter(bulb, music.validateOptions({ambiance: 'spectrum', method: 'music', rate: 10}));
  music.enter(colo, music.validateOptions({ambiance: 'cl-spread'}));
  const handlers = {};
  music.attach({on: (event, fn) => { handlers[event] = fn; }, close: () => handlers.close?.(), send: () => {}});
  const started = Date.now();
  let i = 0;
  while (Date.now() - started < 2000) {
    const level = 0.3 + 0.5 * Math.abs(Math.sin(i++ / 5));
    handlers.message(Buffer.from(JSON.stringify({t: 'f', l: level, ba: level, mi: 0.4, tr: 0.3, bt: 0, bs: 0.5, q: false, b: Array.from({length: 16}, (_, k) => (k % 3 ? level : 0.1))})), false);
    await sleep(20);
  }
  handlers.close();
  music.stop();
  fs.rmSync(dir, {recursive: true, force: true});

  for (const [name, list] of Object.entries(frames)) {
    assert.ok(list.length >= 12 && list.length <= 21, `${name} : ${list.length} aperçus en 2 s`);
    const gaps = list.slice(1).map((frame, k) => frame.at - list[k].at);
    assert.ok(Math.min(...gaps) >= 95, `${name} : au plus 10 par seconde (écart min ${Math.min(...gaps)} ms)`);
  }
  // Ampoule : sa couleur et son intensité ; Cololight : une couleur par hexagone, qui varie.
  assert.ok(frames.bulb.every(frame => frame.id === 'demo-lampe' && frame.rgb.length === 3 && frame.v > 0));
  assert.ok(frames.colo.every(frame => frame.id === 'demo-cololight' && frame.hexes.length === 6));
  assert.ok(new Set(frames.colo.map(frame => JSON.stringify(frame.hexes))).size > 3, 'l\'aperçu change avec la musique');
  assert.deepStrictEqual(frames.colo.at(-1).hexes.map(rgb => rgb.length), [3, 3, 3, 3, 3, 3]);
});
