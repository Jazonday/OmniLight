/*
 * Serveur HTTP du hub : API, fichiers, sécurité, WebSocket de la musique.
 * Lancer : npm test
 */

import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test, after} from 'node:test';
import WebSocket from 'ws';
import {createDemoLights} from '../../hub/devices/demo.js';
import {Favorites} from '../../hub/favorites.js';
import {Programs} from '../../hub/programs/engine.js';
import {Music} from '../../hub/music/engine.js';
import {CololightShapes} from '../../hub/cololight-shapes.js';
import {CololightDrawings} from '../../hub/cololight-drawings.js';
import {createHubServer} from '../../hub/http/server.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-http-'));
const lights = createDemoLights();
lights.forEach(light => light.start());
const favorites = new Favorites(path.join(dir, 'fav.json'));
const music = new Music({lights, filePath: path.join(dir, 'music.json')});
const shapes = new CololightShapes({filePath: path.join(dir, 'shapes.json'), lights});
const drawings = new CololightDrawings({filePath: path.join(dir, 'drawings.json'), lights});
const programs = new Programs({filePath: path.join(dir, 'prog.json'), lights, favorites, location: null, music});
const hub = createHubServer({lights, favorites, programs, music, shapes, drawings});
await new Promise(resolve => hub.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${hub.server.address().port}`;

after(() => {
  hub.close();
  hub.server.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('GET /api/lights : les lampes de démo', async () => {
  const response = await fetch(`${base}/api/lights`);
  assert.strictEqual(response.status, 200);
  assert.deepStrictEqual((await response.json()).map(light => light.id), ['demo-plafonnier', 'demo-lampe', 'demo-hors-ligne', 'demo-cololight']);
});

test('PATCH invalide : message clair, code 400', async () => {
  const response = await fetch(`${base}/api/lights/demo-lampe`, {method: 'PATCH', body: JSON.stringify({brightness: 500})});
  assert.strictEqual(response.status, 400);
  assert.match((await response.json()).error, /brightness/);
});

test('Cololight : effet accepté, effet inconnu refusé, effet refusé sur une ampoule', async () => {
  const ok = await fetch(`${base}/api/lights/demo-cololight`, {method: 'PATCH', body: JSON.stringify({effect: 'rainbow'})});
  assert.strictEqual(ok.status, 202);
  const snap = await ok.json();
  assert.deepStrictEqual([snap.mode, snap.effect], ['effect', 'rainbow']);

  const bad = await fetch(`${base}/api/lights/demo-cololight`, {method: 'PATCH', body: JSON.stringify({effect: 'inconnu'})});
  assert.strictEqual(bad.status, 400);

  // Une ampoule classique n'a pas d'effets : champ inconnu.
  const bulb = await fetch(`${base}/api/lights/demo-lampe`, {method: 'PATCH', body: JSON.stringify({effect: 'rainbow'})});
  assert.strictEqual(bulb.status, 400);
  assert.match((await bulb.json()).error, /inconnu/);
});

test('Cololight : créations — ajout (affichée), lecture, modification, affichage, suppression', async () => {
  const base2 = `${base}/api/cololight/demo-cololight/creations`;
  const frame = Array.from({length: 114}, (_, i) => [i % 256, 0, 255 - (i % 256)]);
  const response = await fetch(base2, {method: 'POST', body: JSON.stringify({name: 'Test', frames: [frame, frame], interval: 100})});
  assert.strictEqual(response.status, 201);
  const {creation, light} = await response.json();
  assert.strictEqual(creation.name, 'Test');
  assert.strictEqual(light.mode, 'drawing');
  assert.strictEqual(light.drawing.id, creation.id);
  assert.strictEqual(light.drawing.frameCount, 2, 'animation jouée');
  assert.strictEqual(light.drawing.frames, undefined, 'sans toutes ses images');
  assert.ok(light.creations.some(item => item.id === creation.id && item.frameCount === 2));

  const full = await (await fetch(`${base2}/${creation.id}`)).json();
  assert.deepStrictEqual(full.frames[0][1], [1, 0, 254]);

  const updated = await fetch(`${base2}/${creation.id}`, {method: 'PUT', body: JSON.stringify({frames: [frame]})});
  assert.strictEqual((await updated.json()).creation.frames.length, 1);

  await fetch(`${base}/api/lights/demo-cololight`, {method: 'PATCH', body: JSON.stringify({effect: 'rainbow'})});
  const shown = await fetch(`${base2}/${creation.id}/show`, {method: 'POST'});
  assert.strictEqual((await shown.json()).light.drawing.id, creation.id);

  // Mauvais nombre de LED : 400 ; inconnue : 404.
  assert.strictEqual((await fetch(base2, {method: 'POST', body: JSON.stringify({frames: [[[1, 2, 3]]]})})).status, 400);
  assert.strictEqual((await fetch(`${base2}/inconnue`)).status, 404);

  assert.strictEqual((await fetch(`${base2}/${creation.id}`, {method: 'DELETE'})).status, 204);
  assert.strictEqual((await fetch(`${base2}/${creation.id}`)).status, 404);
});

test('Lampe en Musique : un réglage Blanc la fait quitter le mode', async () => {
  await fetch(`${base}/api/music/lamps/demo-plafonnier`, {method: 'PUT', body: '{}'});
  assert.ok(lights[0].snapshot().music);
  await fetch(`${base}/api/lights/demo-plafonnier`, {method: 'PATCH', body: JSON.stringify({mode: 'white'})});
  assert.strictEqual(lights[0].snapshot().music, null);
});

test('Fichiers : interface et catalogue commun servis, rien en dehors', async () => {
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self' ws:\/\/127\.0\.0\.1:\d+/);
  const shared = await fetch(`${base}/shared/music.js`);
  assert.strictEqual(shared.status, 200);
  assert.match(shared.headers.get('content-type'), /javascript/);
  for (const url of ['/shared/../server.js', '/../config.json', '/%2e%2e/server.js']) {
    assert.strictEqual((await fetch(base + url)).status, 404, url);
  }
});

test('WebSocket de capture : refusé depuis un autre site, accepté depuis le hub', async () => {
  const refused = await new Promise(resolve => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/api/music/stream`, {headers: {origin: 'http://evil.example'}});
    socket.on('error', () => resolve(true));
    socket.on('open', () => resolve(false));
  });
  assert.ok(refused);
  const host = base.replace('http://', '');
  const socket = new WebSocket(`ws://${host}/api/music/stream`, {headers: {origin: `http://${host}`}});
  await new Promise(resolve => socket.on('open', resolve));
  socket.send(JSON.stringify({t: 'hello', source: 'Test', sampleRate: 48000}));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepStrictEqual([music.status().capturing, music.status().source], [true, 'Test']);
  socket.close();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.strictEqual(music.status().capturing, false);
});

test('Cololight : forme plus petite que la lampe acceptée, aperçu sans changer l\'état', async () => {
  const one = await fetch(`${base}/api/cololight/demo-cololight/shape`, {method: 'PUT', body: JSON.stringify({hexes: [{q: 0, r: 0}]})});
  assert.strictEqual(one.status, 200);
  assert.strictEqual((await one.json()).shape.hexes.length, 1);

  const cololight = lights.find(light => light.id === 'demo-cololight');
  const before = JSON.stringify(cololight.snapshot());
  const frame = Array.from({length: 114}, () => [10, 20, 30]);
  assert.strictEqual((await fetch(`${base}/api/cololight/demo-cololight/preview`, {method: 'PUT', body: JSON.stringify({leds: frame})})).status, 204);
  assert.deepStrictEqual(cololight.previewLeds[0], [10, 20, 30]);
  assert.strictEqual(JSON.stringify(cololight.snapshot()), before, 'état retenu inchangé');
  assert.strictEqual((await fetch(`${base}/api/cololight/demo-cololight/preview`, {method: 'DELETE'})).status, 204);
  assert.strictEqual(cololight.previewLeds, null);

  // Mauvais nombre de LED, ou lampe qui n'est pas une Cololight : refusé.
  assert.strictEqual((await fetch(`${base}/api/cololight/demo-cololight/preview`, {method: 'PUT', body: JSON.stringify({leds: [[1, 2, 3]]})})).status, 400);
  assert.strictEqual((await fetch(`${base}/api/cololight/demo-lampe/preview`, {method: 'PUT', body: JSON.stringify({leds: frame})})).status, 404);
});

test('Musique : choisir le mode sur une lampe éteinte ne l\'allume pas (keepOff)', async () => {
  await fetch(`${base}/api/lights/demo-plafonnier`, {method: 'PATCH', body: JSON.stringify({on: false})});
  const response = await fetch(`${base}/api/music/lamps/demo-plafonnier`, {method: 'PUT', body: JSON.stringify({keepOff: true})});
  assert.strictEqual(response.status, 200);
  const snap = await response.json();
  assert.strictEqual(snap.on, false, 'toujours éteinte');
  assert.deepStrictEqual([snap.music?.ambiance !== undefined, snap.music?.userOff], [true, true]);

  // La rallumer la fait suivre la musique.
  const lit = await (await fetch(`${base}/api/lights/demo-plafonnier`, {method: 'PATCH', body: JSON.stringify({on: true})})).json();
  assert.deepStrictEqual([lit.on, lit.music?.userOff], [true, false]);
  await fetch(`${base}/api/music/lamps/demo-plafonnier`, {method: 'DELETE'});
});

test('Musique : couleurs d\'une ambiance pour une lampe, pour toutes, puis par défaut', async () => {
  const colours = [{h: 10, s: 100}, {h: 200, s: 60}];
  const one = await fetch(`${base}/api/music/colours/demo-lampe`, {method: 'PUT', body: JSON.stringify({ambiance: 'pulse', colours})});
  assert.strictEqual(one.status, 200);
  assert.deepStrictEqual((await one.json()).musicColours.pulse, colours);
  assert.strictEqual((await (await fetch(`${base}/api/lights`)).json()).find(l => l.id === 'demo-plafonnier').musicColours, null, 'les autres lampes ne changent pas');

  const all = await fetch(`${base}/api/music/colours`, {method: 'PUT', body: JSON.stringify({ambiance: 'pulse', colours})});
  assert.strictEqual(all.status, 200);
  assert.ok((await all.json()).lights.every(light => light.musicColours?.pulse?.length === 2), 'toutes les lampes');

  const bad = await fetch(`${base}/api/music/colours/demo-lampe`, {method: 'PUT', body: JSON.stringify({ambiance: 'spectrum', colours})});
  assert.strictEqual(bad.status, 400);

  const reset = await fetch(`${base}/api/music/colours`, {method: 'PUT', body: JSON.stringify({ambiance: 'pulse', colours: null})});
  assert.ok((await reset.json()).lights.every(light => light.musicColours === null), 'remises par défaut');
});

// Requête brute : fetch ne laisse pas choisir l'en-tête Host.
function raw({method = 'GET', path: url = '/api/lights', headers = {}, body = null}) {
  return new Promise((resolve, reject) => {
    const {port} = hub.server.address();
    const request = http.request({host: '127.0.0.1', port, method, path: url, headers}, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({status: response.statusCode, text}));
    });
    request.on('error', reject);
    request.end(body);
  });
}

test('Sécurité : une requête venue d\'un autre site est refusée, celle de l\'interface passe', async () => {
  const {port} = hub.server.address();
  const host = `127.0.0.1:${port}`;
  const body = JSON.stringify({on: true});
  const before = lights.find(light => light.id === 'demo-lampe').snapshot().on;

  // Formulaire ou fetch d'un autre site (Content-Type simple, donc sans pré-vérification CORS).
  const foreign = await raw({method: 'PATCH', path: '/api/lights/demo-lampe', headers: {host, origin: 'https://site-quelconque.example', 'content-type': 'text/plain'}, body: JSON.stringify({on: !before})});
  assert.strictEqual(foreign.status, 403);
  assert.match(foreign.text, /Origine refusée/);
  assert.strictEqual(lights.find(light => light.id === 'demo-lampe').snapshot().on, before, 'rien n\'a changé');
  for (const origin of ['null', 'http://127.0.0.1:1', `http://localhost:${port}`, 'n\'importe quoi']) {
    assert.strictEqual((await raw({method: 'POST', path: '/api/programs/test', headers: {host, origin}, body: '{}'})).status, 403, origin);
  }
  assert.strictEqual((await raw({method: 'POST', path: '/api/programs/test', headers: {host, 'sec-fetch-site': 'cross-site'}, body: '{}'})).status, 403, 'sans Origin mais marquée inter-sites');

  // L'interface (même origine, http ou https derrière un relais), et un outil sans Origin.
  for (const origin of [`http://${host}`, `https://${host}`, undefined]) {
    const headers = origin ? {host, origin} : {host};
    assert.strictEqual((await raw({method: 'PATCH', path: '/api/lights/demo-lampe', headers, body})).status, 202, String(origin));
  }
  // Lire reste permis (le navigateur empêche déjà un autre site de lire la réponse).
  assert.strictEqual((await raw({headers: {host, origin: 'https://site-quelconque.example'}})).status, 200);
});

test('Sécurité : le hub ne répond qu\'à ses propres noms (parade au « DNS rebinding »)', async () => {
  const {port} = hub.server.address();
  for (const host of [`rebind.example:${port}`, 'rebind.example', `127.0.0.1.rebind.example:${port}`]) {
    const refused = await raw({headers: {host}});
    assert.strictEqual(refused.status, 403, host);
    assert.match(refused.text, /Host refused/);
    assert.strictEqual((await raw({path: '/', headers: {host}})).status, 403, `page : ${host}`);
  }
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `192.168.0.42:${port}`, `[::1]:${port}`, `${os.hostname()}:${port}`, `${os.hostname().toUpperCase()}.local:${port}`]) {
    assert.strictEqual((await raw({headers: {host}})).status, 200, host);
  }
  // WebSocket de capture : même règle, même avec une origine « assortie » au faux nom.
  const refused = await new Promise(resolve => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/music/stream`, {headers: {host: `rebind.example:${port}`, origin: `http://rebind.example:${port}`}});
    socket.on('error', () => resolve(true));
    socket.on('open', () => { socket.close(); resolve(false); });
  });
  assert.ok(refused, 'WebSocket refusé sous un nom inconnu');
});

test('Sécurité : noms supplémentaires déclarés (config.json "hosts", ALLOWED_HOSTS)', async () => {
  const {createGuard} = await import('../../hub/http/guard.js');
  process.env.ALLOWED_HOSTS = 'hub.maison, Autre.Local:3000';
  const guard = createGuard({hosts: ['OmniLight.maison']});
  delete process.env.ALLOWED_HOSTS;
  for (const host of ['omnilight.maison:3000', 'OMNILIGHT.MAISON', 'hub.maison:8443', 'autre.local']) assert.ok(guard.hostAllowed(host), host);
  for (const host of ['maison', 'x.omnilight.maison', 'omnilight.maison.example', undefined]) assert.ok(!guard.hostAllowed(host), String(host));
});

test('Flux temps réel : un écran qui ne lit plus est coupé au lieu de remplir la mémoire', async () => {
  const {createEvents} = await import('../../hub/http/events.js');
  const quiet = {on() {}, list: () => [], status: () => ({}), testProgress: () => null};
  const events = createEvents({lights, favorites: quiet, programs: quiet, music: quiet});
  const stream = backlog => ({
    written: 0, destroyed: false, writableLength: backlog,
    writeHead() {}, write() { this.written += 1; }, destroy() { this.destroyed = true; }, end() {},
  });
  const reading = stream(0);
  const stuck = stream(0);
  const request = {on() {}};
  events.open(request, reading);
  events.open(request, stuck);
  const [atOpen] = [reading.written];
  stuck.writableLength = 1_500_000; // plus de 1 Mo en attente : il ne lit plus
  lights[0]._emitChange();
  assert.strictEqual(reading.written, atOpen + 1, 'l\'écran qui lit reçoit le changement');
  assert.deepStrictEqual([stuck.destroyed, stuck.written], [true, atOpen], 'l\'écran bloqué est coupé');
  lights[0]._emitChange();
  assert.strictEqual(reading.written, atOpen + 2);
  assert.strictEqual(stuck.written, atOpen, 'et ne reçoit plus rien');
  events.close();
});

// ── Évènement « light » allégé (audit v0.7.2, constat 8) ──

// Lit le flux temps réel jusqu'à ce que `until(évènements)` soit vrai (ou 3 s).
async function readEvents(until) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {signal: controller.signal});
  const events = [];
  const decoder = new TextDecoder();
  let buffer = '';
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, {stream: true});
      let cut;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const name = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (name) events.push({name, data: JSON.parse(data), bytes: block.length});
      }
      if (until(events)) break;
    }
  } catch { /* délai dépassé : on rend ce qu'on a */ }
  clearTimeout(timer);
  controller.abort();
  return events;
}

test('Évènement « light » : état allégé, sans les créations ni les images d\'une animation', async () => {
  const colo = lights.find(light => light.id === 'demo-cololight');
  const urlCreations = `${base}/api/cololight/demo-cololight/creations`;
  // 20 animations de 60 images : ce que « light » transportait à chaque changement.
  const frame = n => Array.from({length: 114}, (_, i) => [(i + n) % 256, 0, 80]);
  const frames = Array.from({length: 60}, (_, n) => frame(n));
  const made = [];
  for (let i = 0; i < 20; i++) {
    made.push((await (await fetch(urlCreations, {method: 'POST', body: JSON.stringify({name: `Lourd ${i}`, frames, interval: 100})})).json()).creation.id);
  }
  await sleep(400);

  let started = false;
  const reading = readEvents(events => events.filter(event => event.name === 'light' && event.data.id === colo.id).length >= 3
    && events.some(event => event.name === 'lightdetails'));
  await sleep(200); // le flux est ouvert : l'état complet est arrivé
  started = true;
  // Trois changements d'état, puis une création renommée.
  await fetch(`${base}/api/lights/demo-cololight`, {method: 'PATCH', body: JSON.stringify({brightness: 40})});
  await sleep(250);
  await fetch(`${urlCreations}/${made[0]}/show`, {method: 'POST'});
  await sleep(250);
  await fetch(`${urlCreations}/${made[0]}`, {method: 'PUT', body: JSON.stringify({name: 'Renommée', frames, interval: 100})});
  const events = await reading;
  assert.ok(started);

  // À la connexion : tout, une fois.
  const first = events.find(event => event.name === 'snapshot').data.find(light => light.id === colo.id);
  assert.strictEqual(first.creations.length >= 20, true, 'créations à la connexion');
  assert.ok(first.shape && first.nativeDrawings.length > 0, 'forme et dessins natifs à la connexion');

  // Ensuite : « light » ne porte que l'état.
  const changes = events.filter(event => event.name === 'light' && event.data.id === colo.id);
  assert.ok(changes.length >= 3, `${changes.length} évènements « light »`);
  for (const {data, bytes} of changes) {
    assert.deepStrictEqual([data.creations, data.nativeDrawings, data.shape], [undefined, undefined, undefined]);
    assert.ok(bytes < 4000, `évènement de ${bytes} octets (241 000 avant, avec 50 créations)`);
  }
  const showing = changes.find(event => event.data.mode === 'drawing');
  assert.deepStrictEqual(Object.keys(showing.data.drawing).sort(), ['frameCount', 'id', 'interval', 'leds'], 'du dessin : id, première image, nombre d\'images, cadence');
  assert.deepStrictEqual([showing.data.drawing.id, showing.data.drawing.frameCount, showing.data.drawing.leds.length], [made[0], 60, 114]);
  assert.strictEqual(changes.find(event => event.data.mode === 'white').data.drawing, null, 'hors mode dessin : pas d\'image');

  // Les créations partent à part, quand elles changent.
  const details = events.filter(event => event.name === 'lightdetails' && event.data.id === colo.id);
  assert.ok(details.length >= 1);
  assert.ok(details.at(-1).data.creations.some(item => item.id === made[0] && item.name === 'Renommée'));
  assert.ok(details.at(-1).data.shape && details.at(-1).data.nativeDrawings.length > 0);

  // Le hub, lui, garde tout pour remettre la lampe comme elle était (programmes, musique).
  assert.strictEqual(colo.snapshot().drawing.frames.length, 60);
  for (const id of made) await fetch(`${urlCreations}/${id}`, {method: 'DELETE'});
});

test('Évènement « light » : forme changée → « lightdetails », et les ampoules n\'en envoient pas', async () => {
  const reading = readEvents(events => events.some(event => event.name === 'lightdetails'));
  await sleep(200);
  const shape = lights.find(light => light.id === 'demo-cololight').shape;
  await fetch(`${base}/api/lights/demo-lampe`, {method: 'PATCH', body: JSON.stringify({on: true})});
  await fetch(`${base}/api/cololight/demo-cololight/shape`, {method: 'PUT', body: JSON.stringify(shape)});
  const events = await reading;
  const details = events.filter(event => event.name === 'lightdetails');
  assert.deepStrictEqual(details.map(event => event.data.id), ['demo-cololight']);
  assert.deepStrictEqual(details[0].data.shape.hexes, shape.hexes);
  const bulb = events.find(event => event.name === 'snapshot').data.find(light => light.id === 'demo-lampe');
  assert.deepStrictEqual([bulb.creations, bulb.shape], [undefined, undefined], 'une ampoule n\'a ni forme ni créations');
});

test('Musique : afficher une création fait quitter la Musique (comme tout autre réglage)', async () => {
  const id = 'demo-cololight';
  const entered = await (await fetch(`${base}/api/music/lamps/${id}`, {method: 'PUT', body: JSON.stringify({ambiance: 'cl-spread'})})).json();
  assert.strictEqual(entered.music.ambiance, 'cl-spread');
  const native = lights.find(light => light.id === id).nativeDrawings[0].id;
  const shown = await (await fetch(`${base}/api/cololight/${id}/creations/${native}/show`, {method: 'POST'})).json();
  assert.deepStrictEqual([shown.light.music, shown.light.mode, shown.light.drawing.id], [null, 'drawing', native]);
  // Et la musique ne reprend pas la main ensuite.
  await new Promise(resolve => setTimeout(resolve, 300));
  const later = (await (await fetch(`${base}/api/lights`)).json()).find(light => light.id === id);
  assert.deepStrictEqual([later.music, later.mode, later.drawing.id], [null, 'drawing', native], 'la création reste affichée');
});
