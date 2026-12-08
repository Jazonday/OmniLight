import {HttpError} from '../errors.js';
import {METHOD_IDS, RATES} from '../../shared/music.js';
import {restOf, restPatch} from './rest.js';

/*
 * Essai de vitesse : la lampe parcourt l'arc-en-ciel en douceur (intensité constante :
 * aucun clignotement) à des vitesses croissantes, de 2 à 10 changements par seconde. En DP 24, l'ampoule confirme chaque
 * commande : on mesure. En DP 27 / 28, elle ne répond pas : c'est l'œil qui juge.
 *
 * Méthodes ajoutées à la classe Music (engine.js). Événement : "test".
 */

const TEST_STEP_MS = 3000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export const speedTest = {
  startTest(light, method) {
    if (!METHOD_IDS.includes(method)) throw new HttpError(400, `"method" doit valoir ${METHOD_IDS.join(', ')}.`);
    if (this.test) throw new HttpError(409, 'Un essai est déjà en cours.');
    if (!light.online) throw new HttpError(503, `${light.name} ne répond pas : vérifie qu'elle est sous tension.`);
    const test = {lampId: light.id, lamp: light.name, method, startedAt: Date.now(), steps: [], current: null, aborted: false};
    this.test = test;
    this._runTest(light, test).catch(error => {
      test.error = error.message;
    }).finally(() => {
      const entry = this.lamps.get(light.id);
      if (entry) entry.atRest = false;
      this.test = null;
      const result = {lampId: test.lampId, lamp: test.lamp, method, at: Date.now(), steps: test.steps, aborted: test.aborted, error: test.error || null};
      if (test.steps.length > 0) this.tests.set(`${test.lampId}:${method}`, result);
      this.emit('test', {running: false, result});
    });
    this.emit('test', this.testProgress());
    return this.testProgress();
  },

  abortTest() {
    if (this.test) this.test.aborted = true;
  },

  testProgress() {
    const test = this.test;
    if (!test) return {running: false};
    return {running: true, lampId: test.lampId, lamp: test.lamp, method: test.method, steps: test.steps, current: test.current, total: RATES.length};
  },

  testResults() {
    return [...this.tests.values()];
  },

  async _runTest(light, test) {
    const rest = restOf(light.snapshot());
    const wasOn = light.snapshot().on;
    const method = test.method;
    const confirm = method === 'colour';
    const prepared = light.codec.livePrepare(method);
    await light.sendRaw(prepared, {wait: true}).catch(() => {});

    let hue = 0;
    for (const rate of RATES) {
      if (test.aborted || !light.online) break;
      test.current = rate;
      this.emit('test', this.testProgress());
      const step = {rate, sent: 0, confirmed: 0, skipped: 0, errors: 0, latencies: []};
      const start = Date.now();
      let next = start;
      while (Date.now() - start < TEST_STEP_MS && !test.aborted) {
        const wait = next - Date.now();
        if (wait > 0) await sleep(wait);
        if (Date.now() - start >= TEST_STEP_MS || test.aborted) break;
        next += 1000 / rate;
        if (light.sending) {
          step.skipped += 1; // l'ampoule n'a pas encore confirmé la précédente
          continue;
        }
        hue = (hue + 12) % 360;
        step.sent += 1;
        // Envoi comme pendant la musique (en DP 27 / 28 : changement progressif fait par l'ampoule).
        const dps = light.codec.live(method, {h: hue, s: 100, v: 100}, {smooth: true, current: prepared});
        light.sendRaw(dps, {wait: confirm}).then(ms => {
          if (confirm) {
            step.confirmed += 1;
            step.latencies.push(ms);
          }
        }).catch(() => {
          step.errors += 1;
        });
      }
      for (let i = 0; i < 40 && light.sending; i++) await sleep(50);
      const latencies = step.latencies;
      test.steps.push({
        rate,
        sentPerSecond: Math.round((step.sent / (TEST_STEP_MS / 1000)) * 10) / 10,
        confirmedPerSecond: confirm ? Math.round((step.confirmed / (TEST_STEP_MS / 1000)) * 10) / 10 : null,
        averageLatency: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
        maxLatency: latencies.length ? Math.max(...latencies) : null,
        skipped: step.skipped,
        errors: step.errors,
      });
      this.emit('test', this.testProgress());
    }

    // Retour à la lumière d'avant l'essai.
    if (light.online) {
      light.apply(restPatch(rest));
      if (!wasOn && !this.lamps.has(light.id)) light.apply({on: false});
    }
  },
};
