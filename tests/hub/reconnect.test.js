/*
 * Lampe injoignable : 5 essais de connexion (le premier tout de suite au démarrage, 2 s après
 * une coupure, puis toutes les 30 s), puis le hub arrête ; retry() relance une série.
 * Les délais sont raccourcis ici pour que le test reste rapide.
 * Lancer : npm test
 */

import assert from 'node:assert';
import {test} from 'node:test';
import {Light, RECONNECT} from '../../hub/devices/light.js';
import {tuyaCodec} from '../../hub/devices/tuya/format.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class FakeLight extends Light {
  constructor() {
    super({id: 'fausse', name: 'Fausse', codec: tuyaCodec});
    this.reconnectTiming = {tries: 5, firstMs: 40, everyMs: 60};
    this.answers = false; // la lampe répond-elle ?
    this.calls = [];
  }

  async _attempt() {
    this.calls.push(Date.now());
    if (this.answers) this._setOnline(true);
    return this.answers;
  }
}

test('Réglages des vraies lampes : 5 essais, 2 s puis 30 s', () => {
  assert.deepStrictEqual(RECONNECT, {tries: 5, firstMs: 2000, everyMs: 30000});
});

test('5 essais sans réponse, puis abandon ; le snapshot le dit', async () => {
  const light = new FakeLight();
  const seen = [];
  light.on('change', snapshot => seen.push(snapshot.reconnect && {...snapshot.reconnect}));
  light._startReconnecting(0);
  await sleep(30);
  assert.strictEqual(light.snapshot().reconnect.attempt, 1, 'premier essai tout de suite');
  await sleep(400);
  assert.strictEqual(light.calls.length, 5);
  const gaps = light.calls.slice(1).map((time, index) => time - light.calls[index]);
  assert.ok(gaps.every(gap => gap >= 55), `essais espacés : ${gaps}`);
  assert.deepStrictEqual(light.snapshot().reconnect, {attempt: 5, gaveUp: true, tries: 5});
  assert.ok(seen.some(entry => entry && entry.attempt === 3 && !entry.gaveUp), 'chaque essai est annoncé');
  await sleep(200);
  assert.strictEqual(light.calls.length, 5, 'plus aucun essai après l\'abandon');
  light._stopReconnecting();
});

test('retry() relance une série ; ignoré pendant une série en cours', async () => {
  const light = new FakeLight();
  light._startReconnecting(0);
  await sleep(30);
  light.retry(); // série en cours : rien de plus
  await sleep(10);
  assert.strictEqual(light.calls.length, 1);
  await sleep(400);
  assert.strictEqual(light.snapshot().reconnect.gaveUp, true);
  light.retry();
  await sleep(20);
  assert.strictEqual(light.calls.length, 6, 'premier essai de la nouvelle série tout de suite');
  assert.deepStrictEqual(light.snapshot().reconnect, {attempt: 1, gaveUp: false, tries: 5});
  light._stopReconnecting();
});

test('La lampe répond : en ligne, plus d\'essais ; coupure → nouvelle série après le premier délai', async () => {
  const light = new FakeLight();
  light._startReconnecting(0);
  await sleep(100);
  light.answers = true;
  await sleep(100);
  assert.strictEqual(light.online, true);
  assert.strictEqual(light.snapshot().reconnect, null);
  const calls = light.calls.length;
  await sleep(150);
  assert.strictEqual(light.calls.length, calls, 'en ligne : pas d\'essai');
  light.answers = false;
  light._setOnline(false); // coupure
  assert.deepStrictEqual(light.snapshot().reconnect, {attempt: 0, gaveUp: false, tries: 5});
  await sleep(20);
  assert.strictEqual(light.calls.length, calls, 'premier essai après firstMs, pas avant');
  await sleep(40);
  assert.strictEqual(light.calls.length, calls + 1);
  light._stopReconnecting();
});
