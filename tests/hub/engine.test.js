/*
 * Moteur des programmes, horaires, soleil, cycles et synchro musicale (lampes de démo).
 * Lancer : npm test
 */

process.env.TZ = 'Europe/Paris'; // les horaires attendus sont ceux de Toulon (mairie)

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createDemoLights} from '../../hub/devices/demo.js';
import {CololightDrawings} from '../../hub/cololight-drawings.js';
import {Favorites} from '../../hub/favorites.js';
import {Programs} from '../../hub/programs/engine.js';
import * as time from '../../hub/programs/time.js';
import {Music} from '../../hub/music/engine.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (label, fn) => test(label, fn);

const lights = createDemoLights();
lights.forEach(l => l.start());
const [plaf, lampe] = lights;
const favorites = new Favorites(path.join(dir, 'fav.json'));
const fav = favorites.add('colour', {h: 120, s: 100, v: 80});
const music = new Music({lights, filePath: path.join(dir, 'music.json')});
music.start();
const drawings = new CololightDrawings({filePath: path.join(dir, 'drawings.json'), lights});
const programs = new Programs({filePath: path.join(dir, 'prog.json'), lights, favorites, location: {latitude: 43.1203, longitude: 5.9325}, music, drawings});
const notices = [];
programs.on('notice', n => notices.push(n.message));
programs.start();
const T = id => [id];

// ── Calcul des horaires (fonctions pures) ──
await check('Tous les jours à 07:00 : prochain = demain 07:00 si 08:00', () => {
  const now = new Date(2026, 10, 4, 8, 0).getTime();
  const at = time.nextFire({type: 'every', n: 1, unit: 'days', time: '07:00', days: []}, now, {anchorMs: now});
  assert.strictEqual(new Date(at).toString(), new Date(2026, 10, 5, 7, 0).toString());
});
await check('Semaines : lun/mer à 22:30, ancrage mercredi → mercredi même jour si avant 22:30', () => {
  const now = new Date(2026, 10, 4, 12, 0).getTime(); // mercredi 4 nov. 2026
  const at = time.nextFire({type: 'every', n: 1, unit: 'weeks', time: '22:30', days: [1, 3]}, now, {anchorMs: now});
  assert.strictEqual(new Date(at).toString(), new Date(2026, 10, 4, 22, 30).toString());
});
await check('Toutes les 2 semaines le lundi : saute la semaine impaire', () => {
  const anchor = new Date(2026, 10, 2, 9, 0).getTime(); // lundi 2 nov.
  const now = new Date(2026, 10, 2, 10, 0).getTime();
  const at = time.nextFire({type: 'every', n: 2, unit: 'weeks', time: '08:00', days: [1]}, now, {anchorMs: anchor});
  assert.strictEqual(new Date(at).toString(), new Date(2026, 10, 16, 8, 0).toString());
});
await check('Toutes les 3 heures depuis l\'activation', () => {
  const anchor = new Date(2026, 10, 4, 9, 0).getTime();
  const now = new Date(2026, 10, 4, 13, 30).getTime();
  const at = time.nextFire({type: 'every', n: 3, unit: 'hours', days: []}, now, {anchorMs: anchor});
  assert.strictEqual(new Date(at).toString(), new Date(2026, 10, 4, 15, 0).toString());
});
await check('Tous les jours à 02:30 le jour du changement d\'heure (29 mars 2026)', () => {
  const now = new Date(2026, 2, 28, 12, 0).getTime();
  const at = time.nextFire({type: 'every', n: 1, unit: 'days', time: '03:30', days: []}, now, {anchorMs: now});
  assert.strictEqual(new Date(at).getHours(), 3);
  assert.strictEqual(new Date(at).getDate(), 29);
});
await check('Coucher du soleil -30 min', () => {
  const now = new Date(2026, 10, 4, 12, 0).getTime();
  const at = time.nextFire({type: 'sun', event: 'sunset', offset: -30, days: []}, now, {anchorMs: now, location: {latitude: 43.1203, longitude: 5.9325}});
  const d = new Date(at);
  assert.strictEqual(`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`, '16:54');
});
await check('Plage horaire qui passe minuit', () => {
  assert.strictEqual(time.inTimeRange(new Date(2026, 10, 4, 23, 0).getTime(), '22:00', '06:00'), true);
  assert.strictEqual(time.inTimeRange(new Date(2026, 10, 4, 12, 0).getTime(), '22:00', '06:00'), false);
});

// ── Validation ──
await check('Programme invalide refusé avec un chemin précis', () => {
  assert.throws(() => programs.create({name: 'x', editor: 'blocks', scripts: [{trigger: {type: 'at', date: '2026-13-01', time: '07:00'}, steps: []}]}), /scripts\[0\]\.trigger\.date/);
  assert.throws(() => programs.create({name: 'x', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [{type: 'power', on: true, targets: []}]}]}), /targets/);
});

// ── Exécution ──
await check('Minuteur simple (2 s) : éteint, puis se désactive', async () => {
  const p = programs.create({name: 'Minuteur', editor: 'simple', scripts: [{trigger: {type: 'timer', seconds: 2}, steps: [{type: 'power', on: false, targets: T(plaf.id)}]}]});
  assert.ok(programs.list().find(x => x.id === p.id).status.nextRun);
  await sleep(2600);
  assert.strictEqual(plaf.snapshot().on, false);
  assert.strictEqual(programs.get(p.id).enabled, false);
  programs.remove(p.id);
});

await check('Lancement manuel : allumer, attendre 1 s, couleur, attendre, restaurer', async () => {
  plaf.apply({on: true, brightness: 40, temperature: 20});
  const p = programs.create({name: 'Pendant', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'save', targets: T(plaf.id)},
    {type: 'colour', targets: T(plaf.id), h: 0, s: 100, v: 100},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'restore'},
  ]}]});
  programs.launch(p.id);
  await sleep(300);
  assert.strictEqual(plaf.snapshot().mode, 'colour');
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.running, true);
  await sleep(1200);
  const s = plaf.snapshot();
  assert.deepStrictEqual([s.mode, s.brightness, s.temperature], ['white', 40, 20]);
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.running, false);
  programs.remove(p.id);
});

await check('Redéclenché pendant qu\'il tourne : ignoré', async () => {
  let starts = 0;
  const p = programs.create({name: 'Long', editor: 'blocks', scripts: [{trigger: {type: 'signal', name: 'go'}, steps: [
    {type: 'wait', until: {type: 'duration', seconds: 1}},
  ]}]});
  programs.on('change', list => { const s = list.find(x => x.id === p.id); if (s && s.status.running) starts++; });
  programs.signal('go');
  const firstStart = programs.list().find(x => x.id === p.id).status.runningSince;
  await sleep(200);
  programs.signal('go');
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.runningSince, firstStart);
  programs.remove(p.id);
});

await check('Arrêter : la boucle infinie s\'arrête', async () => {
  const p = programs.create({name: 'Boucle', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'repeat', times: null, steps: [{type: 'power', on: 'toggle', targets: T(lampe.id)}]},
  ]}]});
  programs.launch(p.id);
  await sleep(2300);
  programs.stop(p.id);
  await sleep(100);
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.running, false);
  programs.remove(p.id);
});

await check('Redémarrer : repart du début', async () => {
  const p = programs.create({name: 'Redem', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'wait', until: {type: 'duration', seconds: 30}},
  ]}]});
  programs.launch(p.id);
  await sleep(300);
  const first = programs.list().find(x => x.id === p.id).status.runningSince;
  programs.restart(p.id);
  await sleep(100);
  const st = programs.list().find(x => x.id === p.id).status;
  assert.strictEqual(st.running, true);
  assert.ok(st.runningSince > first);
  programs.remove(p.id);
});

await check('Signal entre programmes + Attendre un signal avec délai max', async () => {
  lampe.apply({on: false});
  const a = programs.create({name: 'Récepteur', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'wait', until: {type: 'cond', cond: {type: 'signal', name: 'soirée'}}, timeout: 5},
    {type: 'power', on: true, targets: T(lampe.id)},
  ]}]});
  const b = programs.create({name: 'Émetteur', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'signal', name: 'soirée'},
  ]}]});
  programs.launch(a.id);
  programs.launch(b.id);
  await sleep(700);
  assert.strictEqual(lampe.snapshot().on, false);
  await sleep(1200);
  assert.strictEqual(lampe.snapshot().on, true);
  programs.remove(a.id); programs.remove(b.id);
});

await check('Quand une lampe s\'allume → favori appliqué', async () => {
  lampe.apply({on: false});
  const p = programs.create({name: 'Réaction', editor: 'blocks', scripts: [{trigger: {type: 'lamp', lamp: lampe.id, event: 'on'}, steps: [
    {type: 'favorite', targets: T(plaf.id), mode: 'colour', id: fav.id},
  ]}]});
  lampe.apply({on: true});
  await sleep(200);
  const s = plaf.snapshot();
  assert.deepStrictEqual([s.mode, s.color.h, s.color.v], ['colour', 120, 80]);
  programs.remove(p.id);
});

await check('Si / sinon avec « est allumée »', async () => {
  lampe.apply({on: true});
  plaf.apply({on: true});
  const p = programs.create({name: 'Si', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'if', cond: {type: 'lamp', lamp: lampe.id, state: 'off'}, then: [{type: 'power', on: true, targets: T(plaf.id)}], else: [{type: 'power', on: false, targets: T(plaf.id)}]},
  ]}]});
  programs.launch(p.id);
  await sleep(100);
  assert.strictEqual(plaf.snapshot().on, false);
  programs.remove(p.id);
});

await check('Allumer en fondu (2 s) : monte progressivement jusqu\'à l\'intensité d\'avant', async () => {
  plaf.apply({on: true, brightness: 80, temperature: 30});
  await sleep(200);
  plaf.apply({on: false});
  const seen = [];
  const listener = s => { if (s.on) seen.push(s.brightness); };
  plaf.on('change', listener);
  const p = programs.create({name: 'Réveil', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'power', on: true, targets: T(plaf.id), fade: 2},
  ]}]});
  programs.launch(p.id);
  await sleep(2400);
  plaf.off('change', listener);
  assert.strictEqual(seen[0], 1);
  assert.strictEqual(plaf.snapshot().brightness, 80);
  assert.ok(seen.length >= 4, `paliers observés : ${seen.length}`);
  programs.remove(p.id);
});

await check('Éteindre en fondu : descend puis éteint en retrouvant l\'intensité d\'origine', async () => {
  plaf.apply({on: true, brightness: 60});
  const p = programs.create({name: 'Dodo', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'power', on: false, targets: T(plaf.id), fade: 1},
  ]}]});
  programs.launch(p.id);
  await sleep(1400);
  const s = plaf.snapshot();
  assert.deepStrictEqual([s.on, s.brightness], [false, 60]);
  programs.remove(p.id);
});

await check('Mettre en blanc 3 000 K → 7,9 % sur une plage 2 700–6 500 K', async () => {
  const p = programs.create({name: 'Blanc', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'white', targets: ['*'], brightness: 70, kelvin: 3000},
  ]}]});
  programs.launch(p.id);
  await sleep(100);
  assert.deepStrictEqual([plaf.snapshot().temperature, plaf.snapshot().brightness], [7.9, 70]);
  programs.remove(p.id);
});

await check('Lampe hors ligne : action ignorée avec un message, pas d\'erreur', async () => {
  const offline = lights[2];
  const p = programs.create({name: 'HL', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [{type: 'power', on: true, targets: T(offline.id)}]}]});
  programs.launch(p.id);
  await sleep(100);
  assert.ok(notices.some(n => n.includes('hors ligne')), JSON.stringify(notices));
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.lastError, null);
  programs.remove(p.id);
});

await check('Programmes qui se renvoient des signaux : pas de boucle infinie', async () => {
  let starts = 0;
  const a = programs.create({name: 'Ping', editor: 'blocks', scripts: [{trigger: {type: 'signal', name: 'ping'}, steps: [{type: 'signal', name: 'pong'}]}]});
  const b = programs.create({name: 'Pong', editor: 'blocks', scripts: [{trigger: {type: 'signal', name: 'pong'}, steps: [{type: 'wait', until: {type: 'duration', seconds: 1}}, {type: 'signal', name: 'ping'}]}]});
  const count = list => { for (const x of list) if (x.status.running) starts++; };
  programs.on('change', count);
  programs.signal('ping');
  await sleep(2500);
  programs.off('change', count);
  const running = programs.list().filter(x => [a.id, b.id].includes(x.id) && x.status.running).length;
  assert.ok(running <= 1, `encore en cours : ${running}`);
  programs.remove(a.id); programs.remove(b.id);
});

await check('Persistance : programmes relus au redémarrage', async () => {
  const p = programs.create({name: 'Gardé', editor: 'simple', simple: {kind: 'alarm'}, scripts: [{trigger: {type: 'every', n: 1, unit: 'weeks', time: '07:00', days: [1, 2, 3, 4, 5]}, steps: [{type: 'power', on: true, targets: ['*']}]}]});
  const again = new Programs({filePath: path.join(dir, 'prog.json'), lights, favorites, location: null});
  assert.ok(again.list().some(x => x.id === p.id && x.simple.kind === 'alarm'));
  programs.remove(p.id);
});

// ── v0.4 : soleil à une date précise, aperçu ──
const LOC = {latitude: 43.1203, longitude: 5.9325};
await check('Soleil à une date précise (coucher du 10 nov.) ; date passée → null', () => {
  const now = new Date(2026, 10, 4, 12, 0).getTime();
  const at = time.nextFire({type: 'sun', event: 'sunset', offset: 0, days: [], date: '2026-11-10'}, now, {anchorMs: now, location: LOC});
  const d = new Date(at);
  assert.strictEqual(d.getDate(), 10);
  assert.ok(d.getHours() === 17, d.toString());
  assert.strictEqual(time.nextFire({type: 'sun', event: 'sunset', offset: 0, days: [], date: '2026-11-01'}, now, {anchorMs: now, location: LOC}), null);
});
await check('Aperçu : prochain lever, erreur claire sans position, déclencheur invalide refusé', () => {
  const r = programs.preview({type: 'sun', event: 'sunrise', offset: 0});
  assert.ok(r.nextRun > Date.now() && r.nextRun < Date.now() + 26 * 3600e3, JSON.stringify(r));
  const noLoc = new Programs({filePath: path.join(dir, 'prog-noloc.json'), lights, favorites, location: null});
  assert.match(noLoc.preview({type: 'sun', event: 'sunset'}).error, /location/);
  assert.throws(() => programs.preview({type: 'sun', event: 'midi'}), /trigger\.event/);
});
await check('Soleil « une seule fois » (simple) : se désactive après exécution', async () => {
  const p = programs.create({name: 'Une fois', editor: 'simple', scripts: [{trigger: {type: 'sun', event: 'sunset', offset: 0, once: true}, steps: [{type: 'power', on: true, targets: T(plaf.id)}]}]});
  assert.strictEqual(programs.get(p.id).scripts[0].trigger.once, true);
  programs._fire(programs.get(p.id), 0);
  await sleep(300);
  assert.strictEqual(programs.list().find(x => x.id === p.id).enabled, false);
  programs.remove(p.id);
});


// ── v0.5 : cycles de semaines ──
await check('Cycle de 2 semaines (S1 lun–ven, S2 sam) : bonnes dates, ancre = lundi', () => {
  const trigger = {type: 'cycle', time: '07:00', weeks: 2, days: [[1, 2, 3, 4, 5], [6]], anchor: '2026-11-02'};
  const at = d => new Date(time.nextFire(trigger, d.getTime(), {anchorMs: 0}));
  // jeudi 5 nov. 2026 08:00 (semaine 1) → vendredi 6 à 07:00
  assert.strictEqual(at(new Date(2026, 10, 5, 8, 0)).toString(), new Date(2026, 10, 6, 7, 0).toString());
  // vendredi 6 à 08:00 → samedi 14 (semaine 2), pas le samedi 7 (semaine 1)
  assert.strictEqual(at(new Date(2026, 10, 6, 8, 0)).toString(), new Date(2026, 10, 14, 7, 0).toString());
  // samedi 14 à 08:00 → lundi 16 (semaine 1 du cycle suivant)
  assert.strictEqual(at(new Date(2026, 10, 14, 8, 0)).toString(), new Date(2026, 10, 16, 7, 0).toString());
  // dates avant l'ancre : le cycle continue à l'envers
  assert.strictEqual(time.cycleWeek(trigger, new Date(2026, 9, 26)), 1);
});
await check('Cycle : validation (lundi exigé, au moins un jour, nombre de listes)', () => {
  const make = trigger => programs.create({name: 'c', editor: 'blocks', scripts: [{trigger, steps: []}]});
  assert.throws(() => make({type: 'cycle', time: '07:00', weeks: 2, days: [[1], [2]], anchor: '2026-11-03'}), /lundi/);
  assert.throws(() => make({type: 'cycle', time: '07:00', weeks: 2, days: [[], []], anchor: '2026-11-02'}), /au moins un jour/);
  assert.throws(() => make({type: 'cycle', time: '07:00', weeks: 3, days: [[1], [2]], anchor: '2026-11-02'}), /3 liste/);
  const ok = make({type: 'cycle', time: '07:00', weeks: 2, days: [[1], [6, 7]], anchor: '2026-11-02'});
  assert.ok(programs.list().find(x => x.id === ok.id).status.nextRun);
  programs.remove(ok.id);
});
await check('Soleil en cycle de 2 semaines : seulement les samedis de la semaine 2', () => {
  const trigger = {type: 'sun', event: 'sunset', offset: 0, days: [], cycle: {weeks: 2, days: [[], [6]], anchor: '2026-11-02'}};
  const at = new Date(time.nextFire(trigger, new Date(2026, 10, 5, 12, 0).getTime(), {anchorMs: 0, location: LOC}));
  assert.strictEqual(at.getDate(), 14);
});

// ── v0.5 : mode Musique ──
const frame = extra => ({l: 0.6, ba: 0.5, mi: 0.4, tr: 0.3, c: 0.4, bt: 0, bs: 0, q: false, ...extra});
const fakeSocket = () => {
  const handlers = {};
  return {on: (event, fn) => { handlers[event] = fn; }, close: () => handlers.close?.(), send: () => {}, emitMessage: obj => handlers.message(Buffer.from(JSON.stringify(obj)), false)};
};
await check('Musique : entrée, lumière de repos sans son, réaction au son, retour au repos', async () => {
  plaf.apply({on: true, brightness: 40, temperature: 20});
  await sleep(300);
  music.enter(plaf, {ambiance: 'spectrum'});
  assert.strictEqual(plaf.snapshot().music.ambiance, 'spectrum');
  await sleep(200);
  assert.deepStrictEqual([plaf.snapshot().mode, plaf.snapshot().brightness], ['white', 40], 'sans son : lumière d\'avant');
  const ws = fakeSocket();
  music.attach(ws, {agent: 'test'});
  ws.emitMessage({t: 'hello', source: 'Monitor of Easy Effects Sink', sampleRate: 48000});
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    ws.emitMessage({t: 'f', ...frame({l: (i % 5) / 5, c: (i % 7) / 7})});
    await sleep(25);
    const snap = plaf.snapshot();
    if (snap.mode === 'colour') seen.add(`${snap.color.h}/${snap.color.v}`);
  }
  assert.ok(seen.size >= 3, `couleurs vues : ${[...seen].join(' ')}`);
  assert.strictEqual(plaf.snapshot().music.playing, true);
  assert.strictEqual(music.status().source, 'Monitor of Easy Effects Sink');
  ws.close();
  await sleep(400);
  assert.deepStrictEqual([plaf.snapshot().mode, plaf.snapshot().brightness, plaf.snapshot().music.playing], ['white', 40, false]);
});
await check('Musique : éteindre garde le mode, Blanc / Coloré le quitte', async () => {
  music.beforePatch(plaf, {on: false});
  plaf.apply({on: false});
  await sleep(100);
  assert.deepStrictEqual([plaf.snapshot().on, plaf.snapshot().music.userOff], [false, true]);
  music.beforePatch(plaf, {on: true});
  plaf.apply({on: true});
  assert.strictEqual(plaf.snapshot().music.userOff, false);
  music.beforePatch(plaf, {mode: 'colour'});
  plaf.apply({mode: 'colour'});
  assert.strictEqual(plaf.snapshot().music, null);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, 'music.json'), 'utf8')).lamps[plaf.id]);
});
await check('Musique : au plus 3 montées fortes par seconde (coups de basse à 10/s)', async () => {
  music.enter(lampe, {ambiance: 'pulse'});
  const ws = fakeSocket();
  music.attach(ws);
  const values = [];
  const listener = snap => { if (snap.mode === 'colour') values.push({at: Date.now(), v: snap.color.v}); };
  lampe.on('change', listener);
  const start = Date.now();
  while (Date.now() - start < 2000) {
    ws.emitMessage({t: 'f', ...frame({bt: 1, bs: 1})});
    await sleep(100);
    ws.emitMessage({t: 'f', ...frame()});
  }
  lampe.off('change', listener);
  ws.close();
  let rises = 0;
  for (let i = 1; i < values.length; i++) if (values[i].v - values[i - 1].v >= 30) rises++;
  assert.ok(rises <= 7, `montées fortes en 2 s : ${rises}`);
  music.leave(lampe);
});
await check('Musique dans les programmes : étape, éteindre sans fondu, mémoriser / restaurer', async () => {
  const p = programs.create({name: 'Fête', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'save', targets: [lampe.id]},
    {type: 'music', targets: [lampe.id], ambiance: 'slow'},
    {type: 'power', on: false, targets: [lampe.id], fade: 5},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'restore'},
  ]}]});
  const before = lampe.snapshot();
  programs.launch(p.id);
  await sleep(300);
  assert.deepStrictEqual([lampe.snapshot().music?.ambiance, lampe.snapshot().on], ['slow', false], 'en Musique, éteinte sans fondu');
  await sleep(1200);
  assert.strictEqual(lampe.snapshot().music, null, 'restauré : plus en Musique');
  assert.strictEqual(lampe.snapshot().on, before.on);
  assert.throws(() => programs.create({name: 'x', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [{type: 'music', targets: ['*'], ambiance: 'disco'}]}]}), /ambiance/);
  programs.remove(p.id);
});
await check('Programmes et Cololight : effet intégré, dessin natif, création, effet musical ; mémoriser / restaurer un effet', async () => {
  const colo = lights.find(light => light.type === 'cololight');
  colo.apply({on: true, effect: 'sunrise'});
  const notices = [];
  const onNotice = notice => notices.push(notice.message || String(notice));
  programs.on('notice', onNotice);
  const run = steps => {
    const p = programs.create({name: 'Colo', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps}]});
    programs.launch(p.id);
    return p;
  };
  const p1 = run([
    {type: 'save', targets: [colo.id]},
    {type: 'effect', targets: [colo.id, lampe.id], effect: 'rainbow'},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'drawing', targets: [colo.id], id: 'exemple-couchant'},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'drawing', targets: [colo.id], id: 'demo-anim'},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'music', targets: [colo.id], ambiance: 'cl-spread'},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
    {type: 'restore'},
  ]);
  await sleep(300);
  assert.deepStrictEqual([colo.snapshot().mode, colo.snapshot().effect], ['effect', 'rainbow']);
  assert.notStrictEqual(lampe.snapshot().mode, 'effect', 'une ampoule ignore l\'effet');
  await sleep(1000);
  assert.deepStrictEqual([colo.snapshot().mode, colo.snapshot().drawing.id], ['drawing', 'exemple-couchant'], 'dessin natif');
  await sleep(1000);
  assert.deepStrictEqual([colo.snapshot().drawing.id, colo.snapshot().drawing.frames.length], ['demo-anim', 2], 'création animée');
  await sleep(1000);
  assert.strictEqual(colo.snapshot().music?.ambiance, 'cl-spread', 'effet musical de la Cololight');
  await sleep(1100);
  assert.strictEqual(colo.snapshot().music, null);
  assert.deepStrictEqual([colo.snapshot().mode, colo.snapshot().effect], ['effect', 'sunrise'], 'restauré : son effet d\'avant');
  programs.off('notice', onNotice);
  assert.ok(notices.some(message => message.includes('pas une Cololight')), `message pour l'ampoule : ${notices.join(' | ')}`);
  programs.remove(p1.id);
  // Dessin inconnu : ignoré avec un message ; effet inconnu : refusé à l'enregistrement.
  assert.throws(() => programs.create({name: 'x', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [{type: 'effect', targets: ['*'], effect: 'disco'}]}]}), /effect/);
});
await check('Musique : retour à l\'effet ou au dessin d\'avant (Cololight) en quittant le mode Musique', () => {
  const colo = lights.find(light => light.type === 'cololight');
  colo.apply({on: true, effect: 'cocktail'});
  music.enter(colo, {ambiance: 'pulse'});
  music.leave(colo);
  assert.deepStrictEqual([colo.snapshot().mode, colo.snapshot().effect], ['effect', 'cocktail']);
});
await check('Musique : persistance (relue au redémarrage du hub)', () => {
  music.enter(lampe, {ambiance: 'spectrum', method: 'music'});
  const again = new Music({lights: [lampe], filePath: path.join(dir, 'music.json')});
  assert.deepStrictEqual([again.lamps.get(lampe.id).ambiance, again.lamps.get(lampe.id).method, again.lamps.get(lampe.id).rate], ['spectrum', 'music', 6]);
  music.leave(lampe);
});
await check('Essai de vitesse (DP 24, démo) : 5 paliers de 2 à 10/s, confirmations mesurées, lampe restaurée', async () => {
  const before = plaf.snapshot();
  const events = [];
  music.on('test', progress => events.push(progress));
  music.startTest(plaf, 'colour');
  assert.throws(() => music.startTest(lampe, 'colour'), /déjà en cours/);
  while (music.test) await sleep(200);
  const result = events.at(-1).result;
  assert.deepStrictEqual(result.steps.map(step => step.rate), [2, 4, 6, 8, 10]);
  assert.ok(result.steps[0].confirmedPerSecond >= 1.5 && result.steps[4].confirmedPerSecond <= 11, JSON.stringify(result.steps.map(s => s.confirmedPerSecond)));
  assert.ok(result.steps[0].averageLatency >= 50);
  await sleep(300);
  assert.deepStrictEqual([plaf.snapshot().mode, plaf.snapshot().brightness], [before.mode === 'white' ? 'white' : plaf.snapshot().mode, before.brightness]);
});

await check('Musique : cadence réelle = cadence réglée (10/s), pas en dessous', async () => {
  const handlers = {};
  music.attach({on: (event, fn) => { handlers[event] = fn; }, close: () => handlers.close?.(), send: () => {}});
  const frame = () => handlers.message(Buffer.from(JSON.stringify({t: 'f', l: 0.6, ba: 0.5, mi: 0.4, tr: 0.3, bt: 0, bs: 0, q: false})), false);
  lampe.apply({on: true});
  music.enter(lampe, {ambiance: 'spectrum', method: 'music', rate: 10});
  const sendRaw = lampe.sendRaw.bind(lampe);
  const sent = [];
  lampe.sendRaw = (...args) => { sent.push(Date.now()); return sendRaw(...args); };
  const feed = setInterval(frame, 20);
  frame();
  await sleep(300); // mise en route
  sent.length = 0;
  await sleep(3000);
  clearInterval(feed);
  lampe.sendRaw = sendRaw;
  music.leave(lampe);
  handlers.close();
  const gaps = sent.slice(1).map((at, i) => at - sent[i]);
  assert.ok(sent.length >= 29 && sent.length <= 31, `${sent.length} envois en 3 s (30 attendus)`);
  assert.ok(Math.max(...gaps) <= 135 && Math.min(...gaps) >= 65, `écarts de ${Math.min(...gaps)} à ${Math.max(...gaps)} ms`);
});

await check('Musique, effet images : pas de file d\'attente quand la lampe tarde à entrer dans le mode image', async () => {
  const colo = lights.find(light => light.id === 'demo-cololight');
  const handlers = {};
  music.attach({on: (event, fn) => { handlers[event] = fn; }, close: () => handlers.close?.(), send: () => {}});
  const frame = () => handlers.message(Buffer.from(JSON.stringify({t: 'f', l: 0.6, ba: 0.5, mi: 0.4, tr: 0.3, bt: 0, bs: 0, q: false, b: new Array(16).fill(0.4)})), false);
  colo.apply({on: true});
  await sleep(200);
  // La lampe met 600 ms à répondre à la première commande (entrée dans le mode image).
  const original = colo._sendRaw.bind(colo);
  let slow = true;
  const arrivals = [];
  colo._sendRaw = async (...args) => {
    if (slow) { slow = false; await sleep(600); }
    arrivals.push(Date.now());
    return original(...args);
  };
  const warnings = [];
  const onWarning = warning => warnings.push(warning.name);
  process.on('warning', onWarning);
  music.enter(colo, {ambiance: 'cl-spread'});
  const feed = setInterval(frame, 20);
  frame();
  await sleep(1200);
  clearInterval(feed);
  colo._sendRaw = original;
  music.leave(colo);
  handlers.close();
  await sleep(50);
  process.off('warning', onWarning);
  // Avant : ≈ 12 envois attendaient la réponse, puis partaient d'un coup.
  const burst = arrivals.filter(at => at - arrivals[0] < 20).length;
  assert.ok(burst <= 2, `${burst} images parties en moins de 20 ms après l'attente`);
  assert.ok(colo.listenerCount('idle') <= 1, `${colo.listenerCount('idle')} envois en attente`);
  assert.deepStrictEqual(warnings, []);
});

await check('Programme horaire : après une veille du PC, une exécution en retard de plus d\'une minute est ignorée', async () => {
  plaf.apply({on: true});
  await sleep(200);
  const p = programs.create({name: 'Veille', editor: 'blocks', scripts: [{trigger: {type: 'every', n: 1, unit: 'days', time: '07:00', days: []}, steps: [{type: 'power', on: false, targets: T(plaf.id)}]}]});
  const program = programs.get(p.id);
  const next = programs.list().find(x => x.id === p.id).status.nextRun;
  notices.length = 0;
  // Le PC se réveille 5 minutes après l'heure prévue.
  programs._clearTimers(program);
  programs._setTimer(program, 0, Date.now() - 5 * 60 * 1000);
  await sleep(300);
  assert.strictEqual(plaf.snapshot().on, true, 'rien exécuté');
  assert.match(notices.join(' '), /Veille : heure dépassée de plus d'une minute/);
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.nextRun, next, 'prochaine exécution reprogrammée');
  // Un petit retard (boucle occupée, 5 s) : exécuté normalement.
  programs._clearTimers(program);
  programs._setTimer(program, 0, Date.now() - 5000);
  await sleep(400);
  assert.strictEqual(plaf.snapshot().on, false, 'exécuté');
  programs.remove(p.id);
});

await check('Programme « Répéter 50 fois { Inverser } » : la lampe ne dépasse pas 3 éclats par seconde', async () => {
  lampe.apply({on: false});
  await sleep(1200);
  const send = lampe._send.bind(lampe);
  const ons = []; // instants où la lampe reçoit « allumer » après « éteindre »
  let on = false;
  lampe._send = async data => {
    if (data[20] !== undefined && data[20] !== on) {
      on = data[20];
      if (on) ons.push(Date.now());
    }
    return send(data);
  };
  const before = notices.length;
  const p = programs.create({name: 'Stroboscope', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'repeat', times: 50, steps: [{type: 'power', on: 'toggle', targets: T(lampe.id)}]},
  ]}]});
  programs.launch(p.id);
  while (programs.list().find(x => x.id === p.id).status.running) await sleep(100);
  await sleep(1200);
  lampe._send = send;
  programs.remove(p.id);
  const worst = Math.max(0, ...ons.map(start => ons.filter(at => at >= start && at - start < 1000).length));
  assert.ok(ons.length >= 3, `${ons.length} allumages`);
  assert.ok(worst <= 3, `${worst} allumages dans la pire seconde`);
  assert.strictEqual(lampe.snapshot().on, on, 'la lampe finit dans l\'état voulu par le programme');
  assert.deepStrictEqual(notices.slice(before), [], 'le programme, lui, n\'est pas en erreur');
});

await check('Tester : les lampes touchées reviennent à leur état d\'avant 5 s après la fin', async () => {
  plaf.apply({on: true, brightness: 40, temperature: 20});
  lampe.apply({on: true, color: {h: 200, s: 100, v: 60}});
  await sleep(100);
  const p = programs.create({name: 'Essai', editor: 'blocks', scripts: [{trigger: {type: 'every', n: 1, unit: 'days', time: '07:00', days: []}, steps: [
    {type: 'colour', targets: T(plaf.id), h: 0, s: 100, v: 100},
    {type: 'wait', until: {type: 'duration', seconds: 1}},
  ]}]});
  programs.launch(p.id, {test: true});
  await sleep(300);
  assert.strictEqual(plaf.snapshot().mode, 'colour');
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.test, true);
  lampe.apply({color: {h: 30, s: 100, v: 60}}); // changé à la main pendant l'essai : pas touché par l'essai
  await sleep(1200);
  const restoreAt = programs.list().find(x => x.id === p.id).status.test;
  assert.ok(typeof restoreAt === 'number' && restoreAt > Date.now(), 'retour prévu');
  assert.strictEqual(plaf.snapshot().mode, 'colour', 'pas encore revenue');
  await sleep(5300);
  assert.strictEqual(plaf.snapshot().mode, 'white');
  assert.strictEqual(plaf.snapshot().brightness, 40);
  assert.strictEqual(lampe.snapshot().color.h, 30, 'lampe non touchée par l\'essai : laissée telle quelle');
  assert.strictEqual(programs.list().find(x => x.id === p.id).status.test, false);
  programs.remove(p.id);
});

await check('Lancer (sans essai) : pas de retour', async () => {
  plaf.apply({on: true, brightness: 40, temperature: 20});
  await sleep(100);
  const p = programs.create({name: 'Vrai', editor: 'blocks', scripts: [{trigger: {type: 'manual'}, steps: [
    {type: 'colour', targets: T(plaf.id), h: 0, s: 100, v: 100},
  ]}]});
  programs.launch(p.id);
  await sleep(5600);
  assert.strictEqual(plaf.snapshot().mode, 'colour');
  programs.remove(p.id);
});

await test('Nettoyage', () => {
  music.stop();
  programs.stopAll();
  fs.rmSync(dir, {recursive: true, force: true});
});
