/*
 * Mise à niveau des données des versions précédentes (data/*.json).
 * Lancer : npm test
 */

process.env.TZ = 'Europe/Paris';

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createDemoLights} from '../../hub/devices/demo.js';
import {Favorites} from '../../hub/favorites.js';
import {Programs} from '../../hub/programs/engine.js';
import {migrateProgram} from '../../hub/programs/migrations.js';
import {Music} from '../../hub/music/engine.js';
import {loadVersioned} from '../../hub/storage.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-mig-'));
const file = name => path.join(dir, name);
const write = (name, data) => fs.writeFileSync(file(name), JSON.stringify(data));
const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));
const lights = createDemoLights();

// Mardi 3 novembre 2026, 10:00 : le lundi de la semaine est le 2.
const ARMED = new Date(2026, 10, 3, 10, 0).getTime();

const oldSimple = {
  id: 'a1', name: 'Ancien', enabled: true, editor: 'simple', armedAt: ARMED,
  simple: {
    kind: 'alarm', timer: {hours: 0, minutes: 30}, alarm: {time: '07:00', days: [1, 2], date: ''},
    sun: {event: 'sunset', offset: 0, direction: -1, days: []}, action: 'favorite', favorite: 'white:w1', lamps: ['*'], fade: 0,
  },
  scripts: [{trigger: {type: 'every', n: 1, unit: 'weeks', time: '07:00', days: [1, 2]}, steps: [{type: 'favorite', targets: ['*'], mode: 'white', id: 'w1', fade: 0}]}],
};

const oldBlocks = {
  id: 'b1', name: 'Blocs', enabled: true, editor: 'blocks', armedAt: ARMED,
  workspace: {blocks: {languageVersion: 0, blocks: [{type: 'ml_when_schedule', id: 's', x: 0, y: 0,
    fields: {N: 2, UNIT: 'weeks', TIME: '06:30', D1: true, D2: false, D3: true, D4: false, D5: false, D6: false, D7: false},
    next: {block: {type: 'ml_white', id: 'w', fields: {BRIGHTNESS: 55, KELVIN: 4200, FADE: 3, FADE_UNIT: '1'}, inputs: {TARGETS: {block: {type: 'ml_all', id: 'a'}}}}}}]}},
  scripts: [{trigger: {type: 'every', n: 2, unit: 'weeks', time: '06:30', days: [1, 3]}, steps: [{type: 'white', targets: ['*'], brightness: 55, kelvin: 4200, fade: 3}]}],
};

test('Favoris v0 → numéro de version ajouté, contenu gardé', () => {
  write('favorites.json', {white: [{id: 'w1', brightness: 40, temperature: 20}], colour: []});
  const favorites = new Favorites(file('favorites.json'));
  assert.strictEqual(favorites.list().white[0].id, 'w1');
  assert.strictEqual(read('favorites.json').version, 1);
});

test('Programmes v0 (simple liste) → { version, programs }, formulaires et blocs mis à niveau', () => {
  write('favorites.json', {white: [{id: 'w1', brightness: 40, temperature: 20}], colour: []});
  write('programs.json', [oldSimple, oldBlocks]);
  const favorites = new Favorites(file('favorites.json'));
  const programs = new Programs({filePath: file('programs.json'), lights, favorites, location: null});
  const saved = read('programs.json');
  assert.strictEqual(saved.version, 1);
  assert.strictEqual(saved.programs.length, 2);

  const simple = programs.get('a1').simple;
  assert.deepStrictEqual(simple.alarm.repeat, {weeks: 1, days: [[1, 2]]});
  assert.strictEqual(simple.alarm.days, undefined);
  assert.deepStrictEqual(simple.sun.repeat, {weeks: 1, days: [[1, 2, 3, 4, 5, 6, 7]]}, 'v0.3 : aucun jour = tous les jours');
  assert.deepStrictEqual([simple.action, simple.look], ['look', {mode: 'white', brightness: 40, kelvin: 3460}]);
  assert.deepStrictEqual(programs.get('a1').scripts, oldSimple.scripts, 'les étapes exécutées ne changent pas');
  programs.stopAll();

  const blocks = programs.get('b1').workspace.blocks.blocks[0];
  assert.deepStrictEqual([blocks.type, blocks.extraState], ['ml_when_cycle', {weeks: 2, anchor: '2026-11-02'}]);
  assert.deepStrictEqual([blocks.fields.W1D1, blocks.fields.W1D3, blocks.fields.W2D1, blocks.fields.TIME], [true, true, false, '06:30']);
  assert.deepStrictEqual(blocks.next.block.type, 'ml_look');
  assert.deepStrictEqual(blocks.next.block.fields.LOOK, {mode: 'white', brightness: 55, kelvin: 4200});
});

test('Mise à niveau sans effet sur un programme déjà à jour', () => {
  const once = migrateProgram(oldBlocks);
  const twice = migrateProgram(once);
  assert.deepStrictEqual(twice, once);
});

test('Programme envoyé dans l\'ancien format (page restée ouverte) : mis à niveau à l\'enregistrement', () => {
  const programs = new Programs({filePath: file('programs-2.json'), lights, favorites: null, location: null});
  const created = programs.create({...oldBlocks, id: undefined});
  programs.stopAll();
  assert.strictEqual(created.workspace.blocks.blocks[0].type, 'ml_when_cycle');
});

test('Musique v0 → numéro de version ajouté, lampes gardées, vitesse plafonnée à 10', () => {
  write('music.json', {lamps: {
    'demo-lampe': {ambiance: 'slow', method: 'colour', rate: 10, rest: {mode: 'colour', color: {h: 10, s: 100, v: 100}}, userOff: false},
    'demo-plafonnier': {ambiance: 'pulse', method: 'realtime', rate: 15, rest: {mode: 'white', brightness: 50, temperature: 50}, userOff: false},
  }});
  const music = new Music({lights, filePath: file('music.json')});
  assert.strictEqual(music.lamps.get('demo-lampe').ambiance, 'slow');
  assert.strictEqual(music.lamps.get('demo-plafonnier').rate, 10);
  assert.strictEqual(read('music.json').version, 3);
});

test('Fichier d\'une version plus récente : lu tel quel, pas réécrit', () => {
  write('future.json', {version: 99, value: 1});
  const data = loadVersioned(file('future.json'), [data => data], {});
  assert.strictEqual(data.version, 99);
  assert.strictEqual(read('future.json').version, 99);
});

test('Fichier abîmé : mis de côté, pas écrasé par l\'enregistrement suivant', () => {
  // favorites.json tronqué en pleine écriture (coupure de courant…) : 3 favoris dedans.
  const whole = JSON.stringify({version: 1, white: [], colour: [{id: 'a', h: 1, s: 2, v: 3}, {id: 'b', h: 4, s: 5, v: 6}, {id: 'c', h: 7, s: 8, v: 9}]}, null, 2);
  const broken = whole.slice(0, whole.length - 25);
  fs.writeFileSync(file('abime.json'), broken);
  const errors = [];
  const original = console.error;
  console.error = message => errors.push(message);
  let favorites;
  try {
    favorites = new Favorites(file('abime.json'));
  } finally {
    console.error = original;
  }
  assert.deepStrictEqual(favorites.list(), {white: [], colour: []}, 'on repart de zéro');
  assert.match(errors.join(' '), /abime\.json unreadable.*set aside/);
  favorites.add('colour', {h: 120, s: 100, v: 80});
  assert.strictEqual(read('abime.json').colour.length, 1, 'le nouveau favori est enregistré');
  const aside = fs.readdirSync(dir).filter(name => name.startsWith('abime.json.unreadable-'));
  assert.strictEqual(aside.length, 1, 'une copie du fichier abîmé');
  assert.strictEqual(fs.readFileSync(file(aside[0]), 'utf8'), broken, 'avec les 3 favoris à récupérer à la main');
  // Fichier absent : rien à mettre de côté.
  assert.deepStrictEqual(new Favorites(file('absent.json')).list(), {white: [], colour: []});
  assert.strictEqual(fs.readdirSync(dir).filter(name => name.startsWith('absent')).length, 0);
});

test('Nettoyage', () => {
  fs.rmSync(dir, {recursive: true, force: true});
});
