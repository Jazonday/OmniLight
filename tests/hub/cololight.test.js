/*
 * Pilote Cololight : on vérifie qu'il envoie les bonnes commandes UDP (allumage, couleur,
 * blanc, effet, dessin) et qu'il lit l'état, en le branchant sur une fausse Cololight locale.
 */

import assert from 'node:assert';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {CololightLight} from '../../hub/devices/cololight/light.js';
import {CololightSocket, commands, decodeState, imageFrame, perLedGroups} from '../../hub/devices/cololight/protocol.js';
import {colourRgb, whiteRgb} from '../../hub/devices/cololight/format.js';
import {CololightShapes} from '../../hub/cololight-shapes.js';
import {CololightDrawings} from '../../hub/cololight-drawings.js';
import {CENTER_LED, LED_ROTATIONS, NATIVE_LED_LAYOUT, isLedLayout, layoutsOf, nativeLayouts, rotateLayout} from '../../shared/cololight-shape.js';
import {hexColour} from '../../shared/cololight-drawing.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Fausse Cololight : note les commandes reçues, répond à l'état et au nombre de LED.
// ackDirect : accuse réception des images du flux direct (application 0x8001), comme la vraie.
// lamp.dead = true : ne reçoit plus rien (coupée) ; lamp.lose = n : les n prochaines commandes
// se perdent en route ; lamp.state.on : état relu (bouton de la lampe).
function fakeLamp({beads = 114, on: startOn = true, brightness = 25, ackDirect = false} = {}) {
  const received = [];
  const lamp = {received, dead: false, lose: 0, state: {on: startOn}};
  const socket = dgram.createSocket('udp4');
  socket.on('message', (message, sender) => {
    if (lamp.dead) return;
    if (message.toString('latin1', 0, 4) !== 'SZ00') return;
    const app = message.readUInt16BE(4);
    const sn = message[26];
    const content = message.subarray(27);
    const reply = (data = []) => {
      const out = Buffer.alloc(39 + data.length);
      out.write('SZ00', 0, 'latin1');
      out.writeUInt16BE(0x8000 | app, 4);
      out.writeUInt32BE(out.length - 10, 6);
      out[26] = sn; out[27] = 0; out[38] = data.length;
      Buffer.from(data).copy(out, 39);
      socket.send(out, sender.port, sender.address);
    };
    if (app === 1) {
      received.push({kind: 'direct', bytes: [...content]});
      if (ackDirect) reply();
      return;
    }
    const verb = content[9], data = [...content.subarray(12, 12 + content[11])];
    if (verb === 0x0b && data[0] === 0x86) return reply([0x86, beads >> 8, beads & 255]);
    if (verb === 0x03) return reply(lamp.state.on ? [0x01, 0xcf, brightness] : [0x01, 0xce, 0x1e]);
    if (lamp.lose > 0) { lamp.lose -= 1; return undefined; }
    const kind = data[0] === 0x01 && data[1] === 0xce ? 'off'
      : data[0] === 0x01 && data[1] === 0xcf ? 'brightness'
      : data[0] === 0x02 && data[1] === 0xff && data[2] === 0x00 ? 'colour'
      : data[0] === 0x02 && data[1] === 0xff ? 'effect'
      : data[0] === 0x02 && data[1] === 0x80 ? 'arm' : 'other';
    if (kind === 'brightness') lamp.state.on = true;
    if (kind === 'off') lamp.state.on = false;
    received.push({kind, data, verb});
    reply();
  });
  const ready = new Promise(resolve => socket.bind(0, () => resolve(socket.address().port)));
  return Object.assign(lamp, {ready, close: () => socket.close()});
}

async function settle(light) {
  for (let i = 0; i < 50 && (light.sending || light.pending); i++) await sleep(20);
  await sleep(20);
}

async function withLamp(options, run) {
  const lamp = fakeLamp(options);
  const port = await lamp.ready;
  const light = new CololightLight({name: 'Cololight', ip: '127.0.0.1', port, replyTimeoutMs: options?.replyTimeoutMs});
  light.start();
  for (let i = 0; i < 50 && !light.online; i++) await sleep(20);
  try {
    await run(light, lamp);
  } finally {
    light.stop();
    lamp.close();
  }
}

test('Cololight : se connecte, lit le nombre de LED et l\'état', async () => {
  await withLamp({beads: 114, on: true, brightness: 25}, async light => {
    assert.strictEqual(light.online, true);
    assert.strictEqual(light.beads, 114);
    assert.strictEqual(light.snapshot().features.leds, 114);
    assert.strictEqual(light.snapshot().type, 'cololight');
    assert.strictEqual(light.snapshot().on, true);
  });
});

test('Cololight : couleur, blanc, extinction envoient les bonnes commandes', async () => {
  await withLamp({}, async (light, lamp) => {
    lamp.received.length = 0;
    light.apply({color: {h: 120, s: 100, v: 100}});
    await settle(light);
    const colour = lamp.received.find(message => message.kind === 'colour');
    assert.ok(colour, 'commande couleur envoyée');
    assert.deepStrictEqual(colour.data.slice(3), colourRgb({h: 120, s: 100, v: 100}));

    lamp.received.length = 0;
    light.apply({mode: 'white', brightness: 80, temperature: 100});
    await settle(light);
    const white = lamp.received.find(message => message.kind === 'colour');
    assert.deepStrictEqual(white.data.slice(3), whiteRgb(100, 80));

    lamp.received.length = 0;
    light.apply({on: false});
    await settle(light);
    assert.ok(lamp.received.some(message => message.kind === 'off'));
  });
});

test('Cololight : effet et dessin (02 80 + flux direct)', async () => {
  await withLamp({}, async (light, lamp) => {
    lamp.received.length = 0;
    light.apply({effect: 'sunrise'});
    await settle(light);
    const effect = lamp.received.find(message => message.kind === 'effect');
    assert.ok(effect, 'commande effet envoyée');
    assert.deepStrictEqual(effect.data, [0x02, 0xff, 0x01, 0xc1, 0x0a, 0x00]); // Lever de soleil

    lamp.received.length = 0;
    const leds = Array.from({length: 114}, (_, i) => [i, 0, 255 - i]);
    light.apply({drawing: {id: 'test', leds}});
    await settle(light);
    assert.ok(lamp.received.some(message => message.kind === 'arm'), '02 80 (mode image) envoyé');
    const frame = lamp.received.find(message => message.kind === 'direct');
    assert.ok(frame, 'image du flux direct envoyée');
    assert.strictEqual(frame.bytes[0], 0x02);
    assert.strictEqual(frame.bytes.length, 1 + 114 * 5); // 1 + 5 octets par LED
    assert.deepStrictEqual(frame.bytes.slice(1, 6), [1, 1, 0, 0, 255]); // 1re LED : [first,last,r,g,b]
  });
});

test('Cololight : aperçu (éditeur de forme) sans changer l\'état retenu, puis retour à l\'état', async () => {
  await withLamp({on: false}, async (light, lamp) => {
    assert.strictEqual(light.snapshot().on, false);
    lamp.received.length = 0;
    const frame = Array.from({length: 114}, (_, i) => (i < 19 ? [255, 255, 255] : [0, 0, 0]));
    await light.preview(frame);
    await settle(light);
    assert.ok(lamp.received.some(m => m.kind === 'brightness'), 'allumée pour l\'aperçu');
    assert.ok(lamp.received.some(m => m.kind === 'arm'), '02 80 envoyé');
    const shown = lamp.received.find(m => m.kind === 'direct');
    assert.deepStrictEqual(shown.bytes.slice(1, 6), [1, 1, 255, 255, 255]);
    // L'état retenu ne bouge pas, même si la lampe répond « allumée » pendant l'aperçu.
    await light._poll();
    assert.strictEqual(light.snapshot().on, false, 'état retenu inchangé');

    lamp.received.length = 0;
    light.endPreview();
    await settle(light);
    assert.ok(lamp.received.some(m => m.kind === 'off'), 'rendue éteinte à la fin de l\'aperçu');
  });
});

test('Cololight : dessin animé joué en boucle à la cadence voulue, arrêté au changement de mode', async () => {
  await withLamp({}, async (light, lamp) => {
    // Rouges sombres : la lumière d'ensemble varie peu, l'animation ne clignote pas.
    const frames = [0, 1, 2].map(n => Array.from({length: 114}, () => [n * 40, 0, 0]));
    lamp.received.length = 0;
    light.apply({drawing: {id: 'anim', leds: frames[0], frames, interval: 20}});
    await settle(light);
    await new Promise(resolve => setTimeout(resolve, 170));
    const reds = lamp.received.filter(m => m.kind === 'direct').map(m => m.bytes[3]); // rouge de la 1re LED
    assert.ok(reds.length >= 6, `plusieurs images envoyées (${reds.length})`);
    assert.deepStrictEqual(reds.slice(0, 6), [0, 40, 80, 0, 40, 80], 'dans l\'ordre, en boucle');

    // Même état renvoyé (ex. réglage sans effet sur le dessin) : l'animation continue sans repartir.
    const playing = light._animation;
    light.apply({drawing: {id: 'anim', leds: frames[0], frames, interval: 20}});
    await settle(light);
    assert.strictEqual(light._animation, playing);

    light.apply({effect: 'sunrise'});
    await settle(light);
    assert.strictEqual(light._animation, null, 'animation arrêtée');
    lamp.received.length = 0;
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.strictEqual(lamp.received.filter(m => m.kind === 'direct').length, 0, 'plus aucune image');
  });
});

test('Cololight : aperçu d\'une animation, puis la lampe reprend son état', async () => {
  await withLamp({}, async (light, lamp) => {
    light.apply({effect: 'sunrise'});
    await settle(light);
    const frames = [0, 1].map(n => Array.from({length: 114}, () => [0, 0, n * 200])); // bleu : ne clignote pas
    lamp.received.length = 0;
    await light.preview(frames, 20);
    await new Promise(resolve => setTimeout(resolve, 100));
    const blues = lamp.received.filter(m => m.kind === 'direct').map(m => m.bytes[5]);
    assert.ok(blues.includes(0) && blues.includes(200), 'les deux images passent');
    light.endPreview();
    await settle(light);
    assert.strictEqual(light._animation, null);
    assert.strictEqual(light.snapshot().mode, 'effect');
  });
});

test('Cololight : la musique envoie une couleur par image', async () => {
  await withLamp({}, async (light, lamp) => {
    lamp.received.length = 0;
    await light.sendRaw(light.codec.live('colour', {h: 300, s: 100, v: 100}), {wait: false});
    await settle(light);
    const colour = lamp.received.find(message => message.kind === 'colour');
    assert.deepStrictEqual(colour.data.slice(3), colourRgb({h: 300, s: 100, v: 100}));
  });
});

test('Dessins natifs : retirés de « Mes créations » s\'ils y avaient été ajoutés (version 2 → 3)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-draw-'));
  const file = path.join(dir, 'drawings.json');
  const frame = Array.from({length: 114}, () => [1, 2, 3]);
  fs.writeFileSync(file, JSON.stringify({version: 2, examples: true, drawings: {colo: [
    {id: 'mon-dessin', name: 'Mon dessin', frames: [frame]},
    {id: 'exemple-arc', name: 'Arc-en-ciel', frames: [frame]},
    {id: 'exemple-tour', name: 'Tour de piste', frames: [frame, frame], interval: 150},
  ]}}));
  const light = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const drawings = new CololightDrawings({filePath: file, lights: [light]});
  assert.deepStrictEqual(drawings.list('colo').map(item => item.id), ['mon-dessin']);
  assert.strictEqual(light.nativeDrawings.length, 5);
  // Fichier écrit sans indentation (avec des animations, il pèse vite plusieurs Mo).
  drawings.create('colo', {name: 'Autre', frames: [frame, frame], interval: 200});
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('\n') && JSON.parse(text).drawings.colo.length === 2, 'une seule ligne, relisible');
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Formes Cololight : enregistrement, validation, effacement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-shape-'));
  const file = path.join(dir, 'shapes.json');
  const light = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const shapes = new CololightShapes({filePath: file, lights: [light]});

  const valid = {hexes: [{q: 0, r: 0}, {q: 1, r: 0}, {q: 1, r: -1}, {q: 0, r: -1}, {q: -1, r: 0}, {q: -1, r: 1}]};
  shapes.set('colo', valid);
  assert.deepStrictEqual(light.shape, valid);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).shapes.colo.hexes.length, 6);

  // Rien sur la face du fil (0,1), premier hexagone à l'origine.
  assert.throws(() => shapes.set('colo', {hexes: [{q: 0, r: 0}, {q: 0, r: 1}]}), /fil/);
  assert.throws(() => shapes.set('colo', {hexes: [{q: 1, r: 0}, {q: 0, r: 0}]}), /origine/);

  // Moins d'hexagones que la lampe : permis (une Cololight marche dès un hexagone).
  assert.strictEqual(shapes.set('colo', {hexes: [{q: 0, r: 0}]}).hexes.length, 1);
  assert.strictEqual(shapes.set('colo', {hexes: [{q: 0, r: 0}, {q: 1, r: 0}]}).hexes.length, 2);
  // Plus d'hexagones que les 114 LED annoncées : permis aussi (pas de plafond à 6).
  const seven = [{q: 0, r: 0}, {q: 1, r: 0}, {q: 1, r: -1}, {q: 0, r: -1}, {q: -1, r: 0}, {q: -1, r: -1}, {q: -2, r: 0}];
  assert.strictEqual(shapes.set('colo', {hexes: seven}).hexes.length, 7);

  shapes.clear('colo');
  assert.strictEqual(light.shape, null);

  // Rechargé depuis le fichier.
  const light2 = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const reloaded = new CololightShapes({filePath: file, lights: [light2]});
  shapes.set('colo', valid);
  const again = new CololightShapes({filePath: file, lights: [light2]});
  assert.ok(again.get('colo'));
  assert.strictEqual(light2.shape.hexes.length, 6);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Formes Cololight : repérage des LED gardé, vérifié, oublié si la forme change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-leds-'));
  const file = path.join(dir, 'shapes.json');
  const light = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const shapes = new CololightShapes({filePath: file, lights: [light]});
  const two = [{q: 0, r: 0}, {q: 1, r: 0}];
  const order = Array.from({length: 19}, (_, k) => 18 - k);
  const turned = rotateLayout(order, 2);

  shapes.set('colo', {hexes: two, leds: [order, turned]});
  assert.deepStrictEqual(light.shape.leds, [order, turned]);

  // Mauvais repérage : refusé (doublon, mauvais nombre d'hexagones).
  assert.throws(() => shapes.set('colo', {hexes: two, leds: [order, order.map(() => 0)]}), /./);
  assert.throws(() => shapes.set('colo', {hexes: two, leds: [order]}), /./);

  // Même forme renvoyée sans leds (éditeur de forme) : le repérage reste.
  shapes.set('colo', {hexes: two});
  assert.deepStrictEqual(light.shape.leds, [order, turned]);
  // Rechargé depuis le fichier.
  const light2 = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  new CololightShapes({filePath: file, lights: [light2]});
  assert.deepStrictEqual(light2.shape.leds, [order, turned]);

  // Forme changée : le repérage ne vaut plus.
  shapes.set('colo', {hexes: [...two, {q: 1, r: -1}]});
  assert.strictEqual(light.shape.leds, undefined);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Repérage des LED : les 6 rotations sont des permutations, la couleur suit la LED centrale', () => {
  assert.strictEqual(LED_ROTATIONS.length, 6);
  for (const rotation of LED_ROTATIONS) assert.ok(isLedLayout(rotation));
  assert.ok(LED_ROTATIONS.every(rotation => rotation[CENTER_LED] === CENTER_LED));
  // La LED physique 3 est au centre : sa couleur fait celle de l'hexagone.
  const layout = Array.from({length: 19}, (_, k) => k);
  layout[3] = CENTER_LED;
  layout[CENTER_LED] = 3;
  const frame = Array.from({length: 19}, (_, k) => (k === 3 ? [9, 8, 7] : [0, 0, 0]));
  assert.deepStrictEqual(hexColour(frame, 0, layout), [9, 8, 7]);
});

test('Ordre d\'origine des LED : retrouve le repérage fait sur la lampe de Jazonday (rotation selon la face d\'arrivée du câble)', () => {
  // Repérage relevé sur la vraie lampe le 8 novembre 2026 (anneau de 6 hexagones).
  const hexes = [{q: 0, r: 0}, {q: 1, r: -1}, {q: 1, r: -2}, {q: 0, r: -2}, {q: -1, r: -1}, {q: -1, r: 0}];
  const measured = [
    [9, 5, 10, 14, 13, 8, 4, 1, 2, 6, 11, 15, 18, 17, 16, 12, 7, 3, 0],
    [9, 10, 14, 13, 8, 4, 5, 6, 11, 15, 18, 17, 16, 12, 7, 3, 0, 1, 2],
    [9, 5, 10, 14, 13, 8, 4, 1, 2, 6, 11, 15, 18, 17, 16, 12, 7, 3, 0],
    [9, 4, 5, 10, 14, 13, 8, 3, 0, 1, 2, 6, 11, 15, 18, 17, 16, 12, 7],
    [9, 8, 4, 5, 10, 14, 13, 12, 7, 3, 0, 1, 2, 6, 11, 15, 18, 17, 16],
    [9, 13, 8, 4, 5, 10, 14, 17, 16, 12, 7, 3, 0, 1, 2, 6, 11, 15, 18],
  ];
  assert.deepStrictEqual(nativeLayouts(hexes), measured);
  assert.ok(isLedLayout(NATIVE_LED_LAYOUT));
  // Sans repérage : l'ordre d'origine ; avec : le repérage.
  assert.deepStrictEqual(layoutsOf({hexes}), measured);
  const custom = measured.map(() => Array.from({length: 19}, (_, k) => k));
  assert.deepStrictEqual(layoutsOf({hexes, leds: custom}), custom);
  assert.deepStrictEqual(layoutsOf(null), [NATIVE_LED_LAYOUT]);
});

test('Créations Cololight : ajout, nom, validation, modification, suppression, rechargement', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-draw-'));
  const file = path.join(dir, 'drawings.json');
  fs.writeFileSync(file, JSON.stringify({version: 2, examples: true, drawings: {}})); // exemples déjà donnés
  const light = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const drawings = new CololightDrawings({filePath: file, lights: [light]});
  assert.deepStrictEqual(light.creations, []);

  const frame = Array.from({length: 114}, (_, i) => [i, 0, 255 - i]);
  const first = drawings.create('colo', {frames: [frame]});
  assert.strictEqual(first.name, 'Dessin 1', 'nom proposé');
  const second = drawings.create('colo', {name: '  Ma  vague ', frames: [frame, frame], interval: 50});
  assert.strictEqual(second.name, 'Ma vague');
  assert.strictEqual(second.interval, 50);
  const third = drawings.create('colo', {frames: [frame]});
  assert.strictEqual(third.name, 'Dessin 2');

  // Résumé léger pour l'interface : couleur de chaque hexagone (LED centrale) par image.
  const [summary1, summary2] = light.creations;
  assert.strictEqual(summary1.frameCount, 1);
  assert.strictEqual(summary1.frames, undefined, 'pas toutes les LED dans l\'état');
  assert.deepStrictEqual(summary1.hexColours, [[[0, 0, 255]]], 'sans forme : un hexagone, sa LED n°0 (centre)');
  assert.strictEqual(summary2.frameCount, 2);
  assert.strictEqual(summary2.interval, 50);

  // Mauvais nombre de LED : refusé ; couleurs bornées à 0–255.
  assert.throws(() => drawings.create('colo', {frames: [[[1, 2, 3]]]}), /114 LED/);
  const clamped = drawings.update('colo', first.id, {frames: [Array.from({length: 114}, () => [300, -5, 128])]});
  assert.deepStrictEqual(clamped.frames[0][0], [255, 0, 128]);
  assert.strictEqual(clamped.name, 'Dessin 1', 'le nom reste si on n\'en donne pas');

  drawings.remove('colo', third.id);
  assert.strictEqual(light.creations.length, 2);
  assert.throws(() => drawings.get('colo', third.id), /introuvable/);

  // Rechargé depuis le fichier.
  const light2 = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const reloaded = new CololightDrawings({filePath: file, lights: [light2]});
  assert.deepStrictEqual(reloaded.list('colo').map(item => item.name), ['Dessin 1', 'Ma vague']);
  assert.strictEqual(light2.creations[1].frameCount, 2);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Créations Cololight : l\'ancien dessin unique (version 1) devient « Mon dessin » ; dessins natifs à part', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-draw-'));
  const file = path.join(dir, 'drawings.json');
  const frame = Array.from({length: 114}, () => [9, 9, 9]);
  fs.writeFileSync(file, JSON.stringify({version: 1, drawings: {colo: {frames: [frame], mesh: 'fine'}}}));
  const light = {id: 'colo', type: 'cololight', beads: 114, shape: null, _emitChange() {}, _emitDetails() {}};
  const drawings = new CololightDrawings({filePath: file, lights: [light]});
  assert.deepStrictEqual(drawings.list('colo')[0], {id: 'mon-dessin', name: 'Mon dessin', frames: [frame], mesh: 'fine'});
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).version, 3);
  // Les dessins natifs d'OmniLight ne sont pas des créations : à part, ni modifiables ni supprimables.
  assert.deepStrictEqual(light.nativeDrawings.map(item => item.name), ['Arc-en-ciel', 'Soleil couchant', 'Forêt', 'Bleu nuit', 'Tour de piste']);
  assert.strictEqual(drawings.get('colo', 'exemple-tour').frames.length, 6, 'affichable comme une création');
  assert.throws(() => drawings.remove('colo', 'exemple-foret'), /natif/);
  assert.throws(() => drawings.update('colo', 'exemple-foret', {frames: [frame]}), /natif/);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('Dessins natifs : s\'adaptent au nombre d\'hexagones de la forme, en dégradé du premier au dernier', async () => {
  const {exampleCreations} = await import('../../hub/cololight-examples.js');
  for (const count of [1, 6, 13, 40, 255]) {
    const natives = exampleCreations(114, count);
    const size = Math.max(114, count * 19);
    for (const native of natives) {
      assert.ok(native.frames.every(frame => frame.length === size), `${native.name}, ${count} hexagones : ${size} LED`);
    }
    const tour = natives.find(item => item.id === 'exemple-tour');
    assert.strictEqual(tour.frames.length, Math.min(count, 60), `Tour de piste, ${count} hexagones`);
  }
  // Soleil couchant sur 40 hexagones : des nuances toutes différentes, de l'orange au violet.
  const sunset = exampleCreations(114, 40).find(item => item.id === 'exemple-couchant').frames[0];
  const hexColours = Array.from({length: 40}, (_, hex) => sunset[hex * 19].join(','));
  assert.ok(new Set(hexColours).size >= 38, `nuances : ${new Set(hexColours).size}`);
  assert.deepStrictEqual(sunset[0], [255, 170, 20], 'orange au premier');
  assert.deepStrictEqual(sunset[39 * 19], [70, 10, 120], 'violet au dernier');
  // Sans forme : d'après les LED de la lampe (114 = 6 hexagones).
  assert.strictEqual(exampleCreations(114).find(item => item.id === 'exemple-tour').frames.length, 6);
});

test('Image du flux direct : pas de numéro de LED au-delà de 255 (un octet)', async () => {
  const {imageFrame, perLedGroups} = await import('../../hub/devices/cololight/protocol.js');
  const {direct} = imageFrame(perLedGroups(300), Array.from({length: 300}, () => [1, 2, 3]));
  assert.strictEqual((direct.length - 1) / 5, 255);
  assert.ok(direct.every(byte => byte >= 0 && byte <= 255));
});

// ── Fiabilité (audit v0.7.2) ──

test('Cololight : un paquet perdu est renvoyé une fois, sans message d\'erreur', async () => {
  await withLamp({replyTimeoutMs: 150}, async (light, lamp) => {
    const notices = [];
    light.on('notice', notice => notices.push(notice.message));
    light.apply({color: {h: 0, s: 100, v: 100}});
    await settle(light);
    lamp.received.length = 0;
    lamp.lose = 1;
    light.apply({color: {h: 120, s: 100, v: 100}});
    await sleep(400);
    await settle(light);
    assert.deepStrictEqual(lamp.received.filter(command => command.kind === 'colour').map(command => command.data.slice(3)), [[0, 255, 0]], 'reçue au second envoi');
    assert.deepStrictEqual(notices, []);
    assert.strictEqual(light.online, true);
  });
});

test('Cololight : sans réponse, la commande n\'est pas tenue pour appliquée (message, puis renvoi)', async () => {
  await withLamp({replyTimeoutMs: 150}, async (light, lamp) => {
    const notices = [];
    light.on('notice', notice => notices.push(notice.message));
    light.apply({color: {h: 0, s: 100, v: 100}});
    await settle(light);
    lamp.received.length = 0;
    lamp.lose = 2; // l'envoi et son renvoi se perdent
    light.apply({color: {h: 120, s: 100, v: 100}});
    await sleep(500);
    await settle(light);
    assert.strictEqual(lamp.received.length, 0);
    assert.strictEqual(notices.length, 1);
    assert.match(notices[0], /n'a pas appliqué la commande \(pas de réponse de la lampe\)/);
    assert.strictEqual(light.online, true, 'une commande perdue ne suffit pas à la dire hors ligne');
    // La même couleur redemandée repart bien vers la lampe (avant : aucun paquet).
    light.apply({color: {h: 120, s: 100, v: 100}});
    await settle(light);
    assert.ok(lamp.received.some(command => command.kind === 'colour' && command.data.slice(3).join() === '0,255,0'), JSON.stringify(lamp.received));
  });
});

test('Cololight : coupée pendant qu\'on la pilote sans arrêt (Musique), elle passe hors ligne', async () => {
  await withLamp({replyTimeoutMs: 100}, async (light, lamp) => {
    light.on('notice', () => {});
    light.apply({color: {h: 0, s: 100, v: 100}});
    await settle(light);
    lamp.dead = true;
    const started = Date.now();
    let hue = 0;
    // Comme la boucle Musique : une couleur toutes les 100 ms tant que la lampe est en ligne.
    while (light.online && Date.now() - started < 3000) {
      try { light.apply({color: {h: (hue += 30) % 360, s: 100, v: 100}}); } catch { /* hors ligne */ }
      await sleep(100);
    }
    assert.strictEqual(light.online, false, 'hors ligne');
    assert.ok(Date.now() - started < 1500, `en ${Date.now() - started} ms (2 commandes sans réponse)`);
    assert.strictEqual(light.pending, null);
  });
});

test('Cololight : les accusés des images ne passent pas pour la réponse d\'une commande', async () => {
  const lamp = fakeLamp({ackDirect: true, on: true});
  const port = await lamp.ready;
  const socket = new CololightSocket('127.0.0.1', {port});
  try {
    // Pendant une animation : des images partent sans arrêt, la lecture d'état au milieu.
    const image = imageFrame(perLedGroups(114), new Array(114).fill([255, 0, 0]));
    let wrong = 0;
    for (let i = 0; i < 40; i++) {
      socket.send(image);
      socket.send(image);
      const reply = socket.send(commands.state());
      socket.send(image);
      const state = decodeState(await reply);
      if (!state || state.on !== true) wrong += 1;
    }
    assert.strictEqual(wrong, 0, `${wrong} lectures d'état faussées sur 40`);
    lamp.state.on = false; // éteinte au bouton
    socket.send(image);
    assert.deepStrictEqual(decodeState(await socket.send(commands.state())), {on: false, brightness: null});
  } finally {
    socket.close();
    lamp.close();
  }
});

test('Cololight : après la Musique, un réglage identique à celui d\'avant est bien renvoyé', async () => {
  await withLamp({}, async (light, lamp) => {
    light.apply({on: true, temperature: 50, brightness: 80});
    await settle(light);
    const white = lamp.received.filter(command => command.kind === 'colour').at(-1).data.slice(3);
    // La musique envoie ses couleurs en direct (ambiance universelle, méthode Couleur).
    await light.sendRaw({colour: [255, 0, 0]});
    await light.sendRaw({colour: [0, 0, 255]});
    lamp.received.length = 0;
    // On quitte la Musique en reprenant exactement le même blanc qu'avant.
    light.apply({temperature: 50, brightness: 80});
    await settle(light);
    const sent = lamp.received.filter(command => command.kind === 'colour').map(command => command.data.slice(3));
    assert.deepStrictEqual(sent, [white], 'le blanc d\'avant repart (avant : rien, la lampe restait en bleu)');
  });
});

test('Cololight : mode commandes TL1 réactivé (07 02 81) avant une couleur, après une image', async () => {
  await withLamp({}, async (light, lamp) => {
    const sent = () => lamp.received.filter(command => command.kind !== 'direct').map(command => `${command.verb.toString(16).padStart(2, '0')} ${command.data.slice(0, 2).map(byte => byte.toString(16).padStart(2, '0')).join(' ')}`);
    // Au démarrage, on ne sait pas ce que la lampe affiche (une image d'avant ?) : sortie
    // complète du mode image une fois (fin du flux direct, rallumage, mode réactivé).
    light.apply({on: true, color: {h: 0, s: 100, v: 100}});
    await settle(light);
    assert.deepStrictEqual(sent(), ['04 01 cf', '04 01 81', '07 02 81', '04 02 ff']);
    assert.ok(lamp.received.some(command => command.kind === 'direct' && command.bytes.join() === '4,0,215'), 'fin du flux direct (04 00 d7)');
    lamp.received.length = 0;
    light.apply({color: {h: 120, s: 100, v: 100}});
    await settle(light);
    assert.deepStrictEqual(sent(), ['04 02 ff'], 'pas à chaque couleur');
    // Un dessin désactive le mode (02 80) ; le blanc qui suit le réactive avant la couleur.
    lamp.received.length = 0;
    light.apply({drawing: {id: 'x', leds: Array.from({length: 114}, () => [0, 0, 255])}});
    await settle(light);
    assert.deepStrictEqual(sent(), ['07 02 80']);
    lamp.received.length = 0;
    light.apply({temperature: 30, brightness: 90});
    await settle(light);
    assert.deepStrictEqual(sent(), ['04 01 81', '07 02 81', '04 02 ff'], 'sortie du flux direct, mode réactivé, puis le blanc');
    // Effet musical (images) puis couleurs de la musique : réactivé aussi.
    lamp.received.length = 0;
    await light.sendRaw({musicImage: Array.from({length: 114}, () => [255, 0, 0])});
    await light.sendRaw({colour: [0, 255, 0]});
    assert.deepStrictEqual(sent(), ['07 02 80', '04 01 81', '07 02 81', '04 02 ff']);
  });
});
