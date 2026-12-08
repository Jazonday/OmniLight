/*
 * Garde-fou contre les clignotements (audit v0.7.2, constats 1 et 2) : au plus 3 éclats par
 * seconde vers une lampe, quelle que soit la source ; animations ralenties s'il le faut.
 * Lancer : npm test
 */

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {Light} from '../../hub/devices/light.js';
import {tuyaCodec} from '../../hub/devices/tuya/format.js';
import {cololightCodec} from '../../hub/devices/cololight/format.js';
import {createDemoLights} from '../../hub/devices/demo.js';
import {CololightDrawings} from '../../hub/cololight-drawings.js';
import {Music} from '../../hub/music/engine.js';
import {hsvToRgb, imageLuminance, rgbLuminance, stateLuminance} from '../../shared/colour.js';
import {FlashGuard, loopFlashes} from '../../shared/flash.js';
import {MIN_INTERVAL, appliedDrawing, flashesPerLoop, minSafeInterval, safeInterval} from '../../shared/cololight-drawing.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/*
 * Éclats d'une suite de luminances datées [{at, l}], comptés à la main (sans FlashGuard) :
 * une montée d'au moins 10 % depuis le dernier creux (sous 80 %), après une descente d'au
 * moins 10 %. Renvoie le plus grand nombre d'éclats sur une seconde glissante.
 */
function worstSecond(timeline) {
  const rises = [];
  let low = timeline[0]?.l ?? 0;
  let high = null; // non nul : on est en montée, sommet en cours
  for (const {at, l} of timeline) {
    if (high === null) {
      if (l - low >= 0.1 && low < 0.8) { rises.push(at); high = l; } else low = Math.min(low, l);
    } else if (high - l >= 0.1) { high = null; low = l; } else high = Math.max(high, l);
  }
  let worst = 0;
  for (let i = 0; i < rises.length; i++) {
    worst = Math.max(worst, rises.filter(at => at >= rises[i] && at - rises[i] < 1000).length);
  }
  return {worst, total: rises.length};
}

// Lampe d'essai : répond tout de suite et note la luminance de chaque envoi.
class ProbeLight extends Light {
  constructor(codec, dps) {
    super({id: 'sonde', name: 'Sonde', codec});
    this.dps = {...dps};
    this.online = true;
    this.sent = [];
  }

  async _send() {
    this.sent.push({at: Date.now(), l: stateLuminance(this.codec.toState(this.dps))});
  }

  async _sendRaw(dps) {
    this.sent.push({at: Date.now(), l: this.codec.rawLuminance(dps, this.dps)});
  }
}

const bulb = () => new ProbeLight(tuyaCodec, {20: false, 21: 'white', 22: 1000, 23: 500, 24: '000003e803e8'});

test('Luminance : éteinte 0, blanc = intensité, bleu sombre, jaune clair, image = moyenne', () => {
  assert.strictEqual(stateLuminance({on: false, mode: 'white', brightness: 100}), 0);
  assert.strictEqual(stateLuminance({on: true, mode: 'white', brightness: 40}), 0.4);
  assert.ok(Math.abs(rgbLuminance(hsvToRgb(240, 100, 100)) - 0.0722) < 0.001);
  assert.ok(rgbLuminance(hsvToRgb(60, 100, 100)) > 0.9);
  assert.ok(Math.abs(imageLuminance([[255, 255, 255], [0, 0, 0]]) - 0.5) < 1e-9);
  assert.strictEqual(stateLuminance({on: true, mode: 'effect'}), 0.5);
});

test('Garde-fou : une 4e montée dans la seconde doit attendre ; un fondu ne compte qu\'une fois', () => {
  const guard = new FlashGuard();
  guard.record(0, 0);
  for (const at of [0, 200, 400]) {
    assert.strictEqual(guard.wait(1, at), 0);
    guard.record(1, at);
    guard.record(0, at + 100);
  }
  assert.strictEqual(guard.wait(1, 600), 450, 'attendre que le 1er éclat ait une seconde (plus 50 ms de marge)');
  assert.ok(Math.abs(guard.ceiling(600) - 0.09) < 1e-9, 'ou rester sous +10 %');
  assert.strictEqual(guard.wait(0.05, 600), 0, 'une petite montée passe');
  assert.strictEqual(guard.wait(1, 1050), 0);
  assert.strictEqual(guard.ceiling(1050), Infinity);

  // Fondu de 0 à 100 % en 20 pas : une seule montée comptée, jamais retardée.
  const fade = new FlashGuard();
  fade.record(0, 0);
  for (let i = 1; i <= 20; i++) {
    assert.strictEqual(fade.wait(i / 20, i * 10), 0);
    fade.record(i / 20, i * 10);
  }
  assert.strictEqual(fade.rises.length, 1);

  // Creux au-dessus de 80 % : pas un éclat (WCAG).
  const bright = new FlashGuard();
  bright.record(1, 0);
  for (let i = 0; i < 10; i++) {
    bright.record(0.85, i * 50);
    assert.strictEqual(bright.wait(1, i * 50 + 25), 0);
    bright.record(1, i * 50 + 25);
  }
  assert.strictEqual(bright.rises.length, 0);
});

test('Constat 1 — bascules en rafale (comme « Répéter { Inverser } ») : au plus 3 éclats par seconde', async () => {
  const light = bulb();
  const notices = [];
  light.on('notice', notice => notices.push(notice.message));
  const started = Date.now();
  let on = false;
  // 10 bascules par seconde pendant 3 s, comme un programme en boucle.
  while (Date.now() - started < 3000) {
    on = !on;
    light.apply({on});
    await sleep(100);
  }
  await sleep(1100);
  const {worst, total} = worstSecond(light.sent);
  assert.ok(worst <= 3, `${worst} éclats dans la pire seconde`);
  assert.ok(total >= 6, `la lampe continue de suivre (${total} éclats en 3 s)`);
  assert.strictEqual(stateLuminance(light.codec.toState(light.dps)), light.sent.at(-1).l, 'et finit dans l\'état demandé en dernier');
  assert.strictEqual(notices.length, 1, 'un seul message');
  assert.match(notices[0], /Sonde : changements trop rapides, limités à 3 éclats par seconde/);
});

test('Constat 1 — bleu / jaune à intensité égale : compté aussi (luminance, pas intensité)', async () => {
  const light = bulb();
  light.on('notice', () => {});
  light.apply({on: true, color: {h: 240, s: 100, v: 100}});
  const started = Date.now();
  let yellow = false;
  while (Date.now() - started < 2000) {
    yellow = !yellow;
    light.apply({color: {h: yellow ? 60 : 240, s: 100, v: 100}});
    await sleep(100);
  }
  await sleep(1100);
  const {worst} = worstSecond(light.sent);
  assert.ok(worst <= 3, `${worst} éclats dans la pire seconde`);
});

test('Constat 1 — un usage normal n\'est pas ralenti : curseur, fondu, 3 bascules par seconde', async () => {
  const light = bulb();
  const notices = [];
  light.on('notice', notice => notices.push(notice.message));
  light.apply({on: true, brightness: 1});
  // Curseur d'intensité monté puis descendu, 20 valeurs par seconde.
  for (let i = 1; i <= 40; i++) {
    light.apply({brightness: i <= 20 ? i * 5 : (40 - i) * 5 + 1});
    await sleep(50);
  }
  // 3 bascules par seconde pendant 2 s (1,5 éclat par seconde).
  for (let i = 0; i < 6; i++) {
    light.apply({on: i % 2 === 1});
    await sleep(333);
  }
  const late = light.sent.slice(1).map((entry, i) => entry.at - light.sent[i].at);
  assert.ok(Math.max(...late) < 420, `aucun envoi retardé (écart max ${Math.max(...late)} ms)`);
  assert.deepStrictEqual(notices, []);
});

test('Constat 1 — envois directs (musique, essais) : l\'éclat de trop est sauté', async () => {
  const light = new ProbeLight(cololightCodec, {on: true, mode: 'colour', color: {h: 0, s: 0, v: 1}});
  const started = Date.now();
  let white = false;
  while (Date.now() - started < 2500) {
    white = !white;
    await light.sendRaw({colour: white ? [255, 255, 255] : [0, 0, 0]});
    await sleep(50); // 20 changements par seconde : 10 éclats par seconde demandés
  }
  const {worst, total} = worstSecond(light.sent);
  assert.ok(worst <= 3, `${worst} éclats dans la pire seconde`);
  assert.ok(total >= 5, `${total} éclats en 2,5 s`);
});

test('Musique : la couleur est assombrie plutôt que retardée quand un éclat serait de trop', () => {
  const music = new Music({lights: [], filePath: null});
  const light = bulb();
  light.flash.record(0.05, 0);
  for (const at of [0, 200, 400]) {
    light.flash.record(0.9, at);
    light.flash.record(0.05, at + 100);
  }
  const loud = {h: 60, s: 100, v: 100};
  const dimmed = music._guard(light, {}, loud, 600);
  const luminance = rgbLuminance(hsvToRgb(dimmed.h, dimmed.s, dimmed.v));
  assert.ok(luminance < 0.05 + 0.1, `luminance ${luminance.toFixed(3)} : pas un éclat de plus`);
  assert.deepStrictEqual([dimmed.h, dimmed.s], [60, 100], 'la teinte est gardée');
  assert.strictEqual(light.flash.wait(luminance, 600), 0, 'la lampe l\'envoie sans attendre');
  assert.deepStrictEqual(music._guard(light, {}, loud, 1100), loud, 'une seconde plus tard : plein éclat');
});

test('Musique : volume qui bat à 5 Hz — au plus 3 éclats par seconde sur la lampe (ampoule et Cololight)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-flash-'));
  const lights = createDemoLights();
  lights.forEach(light => light.start());
  const music = new Music({lights, filePath: path.join(dir, 'music.json')});
  music.start();
  const lamp = lights.find(light => light.id === 'demo-lampe');
  const colo = lights.find(light => light.id === 'demo-cololight');
  const sent = {lamp: [], colo: []};
  const rawLamp = lamp._sendRaw.bind(lamp);
  lamp._sendRaw = (dps, wait) => { sent.lamp.push({at: Date.now(), l: lamp.codec.rawLuminance(dps, lamp.dps)}); return rawLamp(dps, wait); };
  const rawColo = colo._sendRaw.bind(colo);
  colo._sendRaw = dps => { sent.colo.push({at: Date.now(), l: colo.codec.rawLuminance(dps)}); return rawColo(dps); };
  music.enter(lamp, {ambiance: 'spectrum', method: 'music', rate: 10});
  music.enter(colo, {ambiance: 'cl-vu'});
  const handlers = {};
  music.attach({on: (event, fn) => { handlers[event] = fn; }, close: () => handlers.close?.(), send: () => {}});
  const started = Date.now();
  while (Date.now() - started < 3000) {
    const loud = Math.floor((Date.now() - started) / 100) % 2 === 0; // fort / faible toutes les 100 ms
    const level = loud ? 1 : 0.02;
    handlers.message(Buffer.from(JSON.stringify({t: 'f', l: level, ba: level, mi: level, tr: level, bt: loud ? 1 : 0, bs: level, q: false, b: new Array(16).fill(level)})), false);
    await sleep(20);
  }
  handlers.close();
  music.stop();
  fs.rmSync(dir, {recursive: true, force: true});
  for (const [name, timeline] of Object.entries(sent)) {
    const {worst} = worstSecond(timeline.filter(entry => entry.l !== null));
    assert.ok(timeline.length > 20, `${name} : ${timeline.length} envois`);
    assert.ok(worst <= 3, `${name} : ${worst} éclats dans la pire seconde`);
  }
});

// ── Constat 2 : animations ──

const solid = rgb => Array.from({length: 114}, () => rgb);
const BLACK = solid([0, 0, 0]);
const WHITE = solid([255, 255, 255]);

test('Constat 2 — éclats d\'une animation et vitesse permise', () => {
  assert.strictEqual(flashesPerLoop([BLACK, WHITE]), 1);
  assert.strictEqual(minSafeInterval([BLACK, WHITE]), 167, '2 images noir / blanc : 6 img/s au plus, soit 3 éclats/s');
  assert.strictEqual(flashesPerLoop([BLACK, WHITE, BLACK, WHITE, BLACK, WHITE]), 3);
  assert.strictEqual(minSafeInterval([BLACK, WHITE, BLACK, WHITE, BLACK, WHITE]), 167);
  // Fondu noir → blanc → noir en 20 images : un seul éclat par tour, 60 img/s permis.
  const fade = Array.from({length: 20}, (_, i) => solid(new Array(3).fill(Math.round(255 * (1 - Math.abs(i - 10) / 10)))));
  assert.strictEqual(flashesPerLoop(fade), 1);
  assert.strictEqual(minSafeInterval(fade), 17);
  // Couleurs qui tournent d'un hexagone à l'autre : la lumière d'ensemble ne bouge pas.
  const turn = [0, 1, 2].map(step => Array.from({length: 114}, (_, led) => (Math.floor(led / 19) % 3 === step ? [255, 255, 255] : [0, 0, 0])));
  assert.strictEqual(flashesPerLoop(turn), 0);
  assert.strictEqual(minSafeInterval(turn), MIN_INTERVAL, 'toute la plage de vitesses');
  assert.strictEqual(minSafeInterval([WHITE]), MIN_INTERVAL);
  assert.strictEqual(loopFlashes([0.9, 1]), 0, 'creux au-dessus de 80 % : pas un éclat');
  // Vitesse demandée gardée quand elle est permise, ralentie sinon.
  assert.strictEqual(safeInterval([BLACK, WHITE], 10), 167);
  assert.strictEqual(safeInterval([BLACK, WHITE], 500), 500);
  assert.strictEqual(appliedDrawing({frames: [BLACK, WHITE], interval: 10}).interval, 167);
  assert.strictEqual(appliedDrawing({frames: turn, interval: 10}).interval, 10);
});

test('Constat 2 — création enregistrée et relue : vitesse ralentie à 3 éclats par seconde', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-flash-'));
  const file = path.join(dir, 'drawings.json');
  // Ancien fichier avec une animation à 100 img/s (5 à 50 éclats/s avant).
  fs.writeFileSync(file, JSON.stringify({version: 3, drawings: {colo: [{id: 'vieux', name: 'Stroboscope', frames: [BLACK, WHITE], interval: 10}]}}));
  const light = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const drawings = new CololightDrawings({filePath: file, lights: [light]});
  assert.strictEqual(drawings.get('colo', 'vieux').interval, 167, 'ancienne création ralentie à la lecture');
  assert.strictEqual(light.creations[0].interval, 167, 'et l\'interface voit la vraie vitesse');
  const created = drawings.create('colo', {name: 'Flash', frames: [WHITE, BLACK, WHITE, BLACK], interval: 20});
  assert.strictEqual(created.interval, 167);
  const calm = drawings.create('colo', {name: 'Calme', frames: [solid([0, 0, 255]), solid([0, 0, 180])], interval: 20});
  assert.strictEqual(calm.interval, 20, 'une animation qui ne clignote pas garde sa vitesse');
  fs.rmSync(dir, {recursive: true, force: true});
});
