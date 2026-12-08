/*
 * Synchro musicale, côté hub.
 *
 * - La page ouverte sur le PC (http://localhost:3000) capte le son, l'analyse et envoie
 *   ses mesures par WebSocket (/api/music/stream). Une seule capture à la fois.
 * - Chaque lampe peut être mise en mode « Musique » avec sa propre ambiance ; seules
 *   celles-ci réagissent. Leur lumière d'avant est gardée (« repos ») : sans son, la
 *   lampe la retrouve, puis réagit de nouveau dès que le son revient.
 * - Allumer / éteindre une lampe en Musique la laisse en Musique ; tout autre réglage
 *   (Blanc, Coloré, favori, programme) la fait quitter ce mode.
 * - Garde-fou : au plus 3 éclats (voir shared/flash.js) et 3 passages au rouge saturé par seconde.
 *
 * Événements : "status" (capture, niveau), "test" (essai de vitesse en cours / terminé).
 */

import EventEmitter from 'node:events';
import {HttpError} from '../errors.js';
import {loadVersioned, writeJson} from '../storage.js';
import {
  ALL_COLOURS, AMBIANCE_IDS, COLOLIGHT_AMBIANCE_IDS, IMAGE_RATE, MAX_RATE, METHODS as METHOD_LIST, METHOD_IDS, RATES, ambianceColours,
  isImageAmbiance, validateColours,
} from '../../shared/music.js';
import {createImageEffect} from './cololight-effects.js';

// Ambiances universelles + effets de la Cololight (images entières, lampes qui en affichent).
const ALL_AMBIANCE_IDS = [...AMBIANCE_IDS, ...COLOLIGHT_AMBIANCE_IDS];
const showsImages = light => Boolean(light.features?.drawing);
import {createAmbiance} from './ambiances.js';
import {speedTest} from './speed-test.js';
import {restOf, restPatch} from './rest.js';
import {clamp, hsvToRgb, imageLuminance, rgbLuminance} from '../../shared/colour.js';
import {hexesOf, hexLedRange} from '../../shared/cololight-shape.js';

const PREVIEW_MS = 100; // aperçu envoyé aux écrans : au plus 10 fois par seconde et par lampe

const METHODS = METHOD_IDS;  // colour (DP 24), music (DP 27), realtime (DP 28)
const DEFAULT_RATE = Object.fromEntries(METHOD_LIST.map(method => [method.id, method.defaultRate]));
const TICK_MS = 10;          // boucle fine : l'écart entre deux envois reste proche de la cadence réglée
const NO_FRAME_MS = 1500;   // plus de mesures depuis 1,5 s : la capture s'est arrêtée
const SILENCE_MS = 5000;    // silence depuis 5 s : la lampe retrouve sa lumière d'avant
const HISTORY_SECONDS = 900;

// Versions de data/music.json : 0 = { lamps } sans numéro (avant la v0.6) ;
// 1 → 2 (v0.6.1) : vitesses plafonnées à 10 par seconde ;
// 2 → 3 (v0.7) : couleurs des ambiances choisies par lampe ({ colours: { lampe: { ambiance: [...] } } }).
const MIGRATIONS = [
  data => ({lamps: data.lamps || {}}),
  data => ({
    lamps: Object.fromEntries(Object.entries(data.lamps || {}).map(([id, lamp]) => [
      id, typeof lamp?.rate === 'number' && lamp.rate > MAX_RATE ? {...lamp, rate: MAX_RATE} : lamp,
    ])),
  }),
  data => ({lamps: data.lamps || {}, colours: data.colours && typeof data.colours === 'object' ? data.colours : {}}),
];

/*
 * Est-ce l'heure du prochain envoi ? Les échéances se suivent de période en période
 * (échéance + période, pas « maintenant + période ») : la cadence moyenne est exactement celle
 * réglée, même si la boucle passe un peu après l'heure. Après un trou (silence, lampe
 * occupée), on repart de maintenant au lieu de rattraper les envois manqués.
 */
// Couleur moyenne des LED d'indices `indices` d'une image (LED absentes : éteintes).
function averageColour(leds, indices) {
  const sum = [0, 0, 0];
  for (const index of indices) {
    const rgb = leds[index] || [0, 0, 0];
    sum[0] += rgb[0];
    sum[1] += rgb[1];
    sum[2] += rgb[2];
  }
  return sum.map(total => Math.round(total / Math.max(1, indices.length)));
}

function due(entry, now, period) {
  const next = entry.nextPush || 0;
  if (now < next) return false;
  entry.nextPush = (now - next > period ? now : next) + period;
  return true;
}

// Rouge saturé au sens des WCAG : la part du rouge dépasse 80 % (R / (R + V + B) ≥ 0,8).
export function isSaturatedRed({h, s}) {
  const sat = clamp(s, 0, 100) / 100;
  const channel = n => {
    const k = (n + h / 60) % 6;
    return 1 - sat * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const [r, g, b] = [channel(5), channel(3), channel(1)];
  return r + g + b > 0 && r / (r + g + b) >= 0.8;
}

function number01(value) {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

export class Music extends EventEmitter {
  constructor({lights, filePath}) {
    super();
    this.lights = lights;
    this.lightsById = new Map(lights.map(light => [light.id, light]));
    this.filePath = filePath;
    this.lamps = new Map();
    this.colours = {}; // couleurs choisies, par lampe puis par ambiance (celles d'origine sinon)
    this.capture = null;
    this.history = [];
    this.second = null;
    this.tests = new Map();
    this.test = null;
    this.timers = [];
    this._load();

    for (const light of lights) {
      // Lampe revenue en ligne : on lui renvoie l'état voulu.
      light.on('change', snapshot => {
        const entry = this.lamps.get(light.id);
        if (entry && !snapshot.online) entry.atRest = false;
      });
    }
  }

  start() {
    this.timers.push(setInterval(() => this._tick(), TICK_MS));
    this.timers.push(setInterval(() => {
      if (this.capture) this._emitStatus();
    }, 125));
    for (const timer of this.timers) timer.unref?.();
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer);
    if (this.test) this.test.aborted = true;
    try {
      this.capture?.ws.close(1001, 'Hub arrêté.');
    } catch {}
  }

  // ─── Mode Musique des lampes ───────────────────────────────────────────────

  get(id) {
    const light = this.lightsById.get(id);
    if (!light) throw new HttpError(404, 'Lampe inconnue.');
    return light;
  }

  validateOptions(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Corps de requête attendu : un objet JSON.');
    const options = {};
    if (body.ambiance !== undefined) {
      if (!ALL_AMBIANCE_IDS.includes(body.ambiance)) throw new HttpError(400, `"ambiance" doit valoir ${ALL_AMBIANCE_IDS.join(', ')}.`);
      options.ambiance = body.ambiance;
    }
    if (body.method !== undefined) {
      if (!METHODS.includes(body.method)) throw new HttpError(400, `"method" doit valoir ${METHODS.join(', ')}.`);
      options.method = body.method;
    }
    if (body.rate !== undefined) {
      if (!RATES.includes(body.rate)) throw new HttpError(400, `"rate" doit valoir ${RATES.join(', ')}.`);
      options.rate = body.rate;
    }
    if (body.keepOff !== undefined) {
      if (typeof body.keepOff !== 'boolean') throw new HttpError(400, '"keepOff" doit valoir true ou false.');
      options.keepOff = body.keepOff;
    }
    return options;
  }

  /*
   * Met la lampe en mode Musique (ou change ses réglages si elle y est déjà).
   * keepOff : une lampe éteinte passe en Musique sans s'allumer (choix du mode sur sa fiche) ;
   * elle suivra la musique quand on la rallumera.
   */
  enter(light, {keepOff = false, ...options} = {}) {
    if (!light.online) throw new HttpError(503, `${light.name} ne répond pas : vérifie qu'elle est sous tension.`);
    if (isImageAmbiance(options.ambiance) && !showsImages(light)) {
      throw new HttpError(400, `Cet effet est réservé à la Cololight : ${light.name} n'affiche pas d'images.`);
    }
    let entry = this.lamps.get(light.id);
    if (!entry) {
      entry = {ambiance: 'pulse', method: 'colour', rate: DEFAULT_RATE.colour, rest: restOf(light.snapshot()), userOff: false};
      this.lamps.set(light.id, entry);
    }
    if (options.method && options.method !== entry.method && options.rate === undefined) {
      entry.rate = DEFAULT_RATE[options.method];
    }
    Object.assign(entry, options);
    if (!entry.effect || entry.effectId !== entry.ambiance) {
      entry.effect = this._effectFor(light, entry.ambiance);
      entry.effectId = entry.ambiance;
    }
    entry.atRest = false;
    if (keepOff && !light.snapshot().on) {
      entry.userOff = true;
    } else {
      entry.userOff = false;
      if (!light.snapshot().on) light.apply({on: true});
    }
    this._publish(light, entry);
    this._save();
    return light.wire();
  }

  _effectFor(light, ambiance) {
    const seed = this.lights.indexOf(light);
    // La vague sur les coups prend les couleurs de la pulsation sur les basses de la lampe.
    if (isImageAmbiance(ambiance)) return createImageEffect(ambiance, light, seed, ambianceColours(this.colours[light.id], 'pulse'));
    return createAmbiance(ambiance, seed, ambianceColours(this.colours[light.id], ambiance));
  }

  leave(light, {restore = true} = {}) {
    const entry = this.lamps.get(light.id);
    if (!entry) return light.wire();
    this.lamps.delete(light.id);
    light.music = null;
    if (restore && light.online) {
      light.apply(restPatch(entry.rest));
    } else {
      light._emitChange();
    }
    this._save();
    return light.wire();
  }

  // Appelé avant toute commande venue de l'interface ou d'un programme.
  beforePatch(light, patch) {
    const entry = this.lamps.get(light.id);
    if (!entry) return;
    const keys = Object.keys(patch);
    if (keys.length === 1 && keys[0] === 'on') {
      entry.userOff = !patch.on;
      entry.atRest = false;
      this._publish(light, entry);
      this._save();
      return;
    }
    if (keys.length === 0) return;
    // Blanc, Coloré, favori… : la lampe quitte le mode Musique et prend ce réglage.
    this.lamps.delete(light.id);
    light.music = null;
    this._save();
  }

  _publish(light, entry) {
    light.music = {ambiance: entry.ambiance, method: entry.method, rate: entry.rate, userOff: entry.userOff, playing: Boolean(entry.playing)};
    light._emitChange();
  }

  // ─── Capture ───────────────────────────────────────────────────────────────

  attach(ws, {agent = ''} = {}) {
    if (this.capture) {
      try {
        this.capture.ws.close(4000, 'Capture reprise par un autre appareil.');
      } catch {}
    }
    const capture = {ws, agent: String(agent).slice(0, 300), source: '', sampleRate: 0, since: Date.now(), frames: 0, lastFrameAt: 0, lastSoundAt: 0, level: 0, bands: [], frameRate: 0};
    this.capture = capture;

    ws.on('message', (data, isBinary) => {
      if (isBinary || data.length > 4096) return;
      let message;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (message.t === 'hello') {
        capture.source = String(message.source || '').slice(0, 120);
        capture.sampleRate = Number.isInteger(message.sampleRate) ? message.sampleRate : 0;
        this._emitStatus();
      } else if (message.t === 'f' && this.capture === capture) {
        this._onFrame(capture, message);
      }
    });
    ws.on('close', () => {
      if (this.capture === capture) {
        this.capture = null;
        this._emitStatus();
      }
    });
    ws.on('error', () => {});
    this._emitStatus();
  }

  _onFrame(capture, message) {
    const now = Date.now();
    const frame = {
      l: number01(message.l), ba: number01(message.ba), mi: number01(message.mi), tr: number01(message.tr),
      bt: message.bt === 1 || message.bt === true, bs: number01(message.bs), q: message.q === true,
      b: Array.isArray(message.b) ? message.b.slice(0, 32).map(number01) : null, // 16 bandes, basses → aigus
    };
    const gap = capture.lastFrameAt ? now - capture.lastFrameAt : 0;
    const dt = clamp(gap / 1000, 0, 0.2);
    capture.lastFrameAt = now;
    capture.frames += 1;
    if (!frame.q) capture.lastSoundAt = now;
    capture.level = frame.l;
    if (Array.isArray(message.b)) capture.bands = message.b.slice(0, 32).map(number01);

    // Statistiques par seconde (essai en arrière-plan).
    const t = Math.floor(now / 1000);
    if (!this.second || this.second.t !== t) {
      if (this.second) {
        capture.frameRate = this.second.count;
        this.history.push(this.second);
        if (this.history.length > HISTORY_SECONDS) this.history.shift();
      }
      this.second = {t, count: 0, maxGap: 0};
    }
    this.second.count += 1;
    this.second.maxGap = Math.max(this.second.maxGap, gap);

    for (const entry of this.lamps.values()) {
      entry.effect?.step(frame, dt, now);
    }
  }

  _hasSound(now) {
    const capture = this.capture;
    return Boolean(capture && now - capture.lastFrameAt < NO_FRAME_MS && now - capture.lastSoundAt < SILENCE_MS);
  }

  status() {
    const capture = this.capture;
    const now = Date.now();
    if (!capture) return {capturing: false, sound: false};
    return {
      capturing: true,
      source: capture.source,
      sampleRate: capture.sampleRate,
      since: capture.since,
      sound: this._hasSound(now),
      receiving: now - capture.lastFrameAt < NO_FRAME_MS,
      frameRate: capture.frameRate,
      level: Math.round(capture.level * 100) / 100,
      bands: capture.bands.map(value => Math.round(value * 100) / 100),
    };
  }

  _emitStatus() {
    this.emit('status', this.status());
  }

  // Images reçues par seconde depuis `sinceMs` (essai avec Firefox en arrière-plan).
  stats(sinceMs) {
    const seconds = this.history.filter(entry => entry.t * 1000 >= sinceMs);
    if (seconds.length === 0) return {seconds: 0};
    const counts = seconds.map(entry => entry.count);
    return {
      seconds: seconds.length,
      average: Math.round((counts.reduce((a, b) => a + b, 0) / counts.length) * 10) / 10,
      minimum: Math.min(...counts),
      longestGap: Math.max(...seconds.map(entry => entry.maxGap)),
      slowSeconds: counts.filter(count => count < 20).length,
    };
  }

  // ─── Boucle : envoi aux lampes ─────────────────────────────────────────────

  _tick() {
    const now = Date.now();
    const sound = this._hasSound(now);
    for (const [id, entry] of this.lamps) {
      const light = this.lightsById.get(id);
      if (!light || !light.online || this.test?.lampId === id) continue;

      const playing = sound && !entry.userOff;
      if (Boolean(entry.playing) !== playing) {
        entry.playing = playing;
        this._publish(light, entry);
      }
      if (entry.userOff) continue;

      if (!sound) {
        if (!entry.atRest) {
          entry.atRest = true;
          this._send(light, () => light.apply(restPatch(entry.rest)));
        }
        continue;
      }
      entry.atRest = false;
      // Une commande est encore en route (lampe lente, entrée dans le mode image) : on
      // attend le prochain tour au lieu d'empiler des envois qui partiraient en rafale.
      if (light.sending) continue;
      if (isImageAmbiance(entry.ambiance)) {
        // Effet de la Cololight : une image entière, 20 fois par seconde (flux direct).
        if (!due(entry, now, 1000 / IMAGE_RATE)) continue;
        entry.effect.setShape(light.shape);
        this._pushImage(light, entry, entry.effect.image(), now);
        continue;
      }
      if (!due(entry, now, 1000 / entry.rate)) continue;
      this._push(light, entry, this._guard(light, entry, entry.effect.output(), now));
    }
  }

  /*
   * Garde-fou pour les personnes sensibles aux lumières clignotantes (repère : WCAG 2.3.1,
   * pas plus de 3 flashs par seconde, avec un seuil à part pour le rouge saturé) :
   * - au plus 3 éclats par seconde : c'est le garde-fou commun de la lampe (shared/flash.js,
   *   en luminance). Plutôt que de voir son envoi retardé, la musique assombrit sa couleur
   *   juste assez pour ne pas faire un éclat de trop ;
   * - au plus 3 passages par seconde vers un rouge saturé (au-delà, la couleur est désaturée).
   */
  _guard(light, entry, out, now) {
    let color = {...out};
    const red = isSaturatedRed(color);
    if (red && entry.lastRed !== true) {
      entry.redFlashes = (entry.redFlashes || []).filter(at => now - at < 1000);
      if (entry.redFlashes.length >= 3) {
        color = {...color, s: Math.min(color.s, 60)};
      } else {
        entry.redFlashes.push(now);
      }
    }
    entry.lastRed = isSaturatedRed(color);

    const ceiling = light.flashCeiling(now);
    const luminance = rgbLuminance(hsvToRgb(color.h, color.s, color.v));
    if (luminance > ceiling) color.v = Math.max(1, Math.floor((color.v * ceiling) / luminance));
    return color;
  }

  _push(light, entry, color) {
    if (entry.method === 'colour') {
      this._send(light, () => light.apply(light.snapshot().on ? {color} : {on: true, color}));
      return;
    }
    const dps = light.codec.live(entry.method, color, {smooth: true, current: light.dps});
    const prepare = light.codec.livePrepare(entry.method);
    const changesMode = Object.keys(prepare).some(key => key in dps);
    light.sendRaw(dps, {wait: false}).catch(() => {});
    if (changesMode) light._mergeDps(prepare);
    // Envoyé en direct, sans changer l'état de la lampe : l'aperçu des écrans suit à part.
    this._preview(light, entry, {rgb: hsvToRgb(color.h, color.s, 100), v: color.v});
  }

  /*
   * Aperçu pour les écrans : ce que la musique envoie en direct à la lampe (couleur par les
   * méthodes Musique / Temps réel, images des effets de la Cololight) ne passe pas par son
   * état. Pour que la fiche suive la lampe comme pour un effet, on envoie aux écrans, au plus
   * 10 fois par seconde, la couleur affichée — ou celle de chaque hexagone (moyenne de ses 19
   * LED : les effets allument souvent un hexagone en partie, depuis son centre).
   * Évènement « frame » de la lampe, relayé en « lightframe » (hub/http/events.js).
   */
  _preview(light, entry, frame) {
    const now = Date.now();
    if (now - (entry.lastPreview || 0) < PREVIEW_MS) return;
    entry.lastPreview = now;
    light.emit('frame', {id: light.id, ...frame});
  }

  // Même garde-fou que les ambiances, sur la luminance moyenne de l'image : une montée qui
  // ferait un éclat de trop est écrêtée (toute l'image est assombrie d'autant).
  _pushImage(light, entry, {leds}, now) {
    const ceiling = light.flashCeiling(now);
    const luminance = imageLuminance(leds);
    const scale = luminance > ceiling ? ceiling / luminance : 1;
    const image = scale < 1 ? leds.map(colour => colour.map(channel => Math.floor(channel * scale))) : leds;
    if (!light.snapshot().on) light.apply({on: true});
    light.sendRaw({musicImage: image}, {wait: false}).catch(() => {});
    this._preview(light, entry, {hexes: hexesOf(light.shape).map((_, i) => averageColour(image, hexLedRange(i)))});
  }

  _send(light, action) {
    try {
      action();
    } catch {
      // lampe passée hors ligne entre-temps : la boucle réessaiera
    }
  }

  // ─── Sauvegarde ────────────────────────────────────────────────────────────

  _load() {
    if (!this.filePath) return;
    const saved = loadVersioned(this.filePath, MIGRATIONS, {lamps: {}, colours: {}});
    for (const [id, byAmbiance] of Object.entries(saved.colours || {})) {
      const light = this.lightsById.get(id);
      if (!light || !byAmbiance || typeof byAmbiance !== 'object') continue;
      const kept = Object.fromEntries(Object.entries(byAmbiance)
        .filter(([ambiance, colours]) => !validateColours(ambiance, colours))
        .map(([ambiance, colours]) => [ambiance, cleanColours(colours)]));
      if (Object.keys(kept).length) {
        this.colours[id] = kept;
        light.musicColours = kept;
      }
    }
    for (const [id, value] of Object.entries(saved.lamps || {})) {
      const light = this.lightsById.get(id);
      if (!light || !value || !value.rest) continue;
      const entry = {
        ambiance: AMBIANCE_IDS.includes(value.ambiance) || (isImageAmbiance(value.ambiance) && showsImages(light)) ? value.ambiance : 'pulse',
        method: METHODS.includes(value.method) ? value.method : 'colour',
        rate: RATES.includes(value.rate) ? value.rate : DEFAULT_RATE[METHODS.includes(value.method) ? value.method : 'colour'],
        rest: value.rest,
        userOff: value.userOff === true,
      };
      entry.effect = this._effectFor(light, entry.ambiance);
      entry.effectId = entry.ambiance;
      this.lamps.set(id, entry);
      light.music = {ambiance: entry.ambiance, method: entry.method, rate: entry.rate, userOff: entry.userOff, playing: false};
    }
  }

  _save() {
    if (!this.filePath) return;
    const lamps = {};
    for (const [id, entry] of this.lamps) {
      lamps[id] = {ambiance: entry.ambiance, method: entry.method, rate: entry.rate, rest: entry.rest, userOff: entry.userOff};
    }
    writeJson(this.filePath, {version: MIGRATIONS.length, lamps, colours: this.colours});
  }

  /*
   * Couleurs d'une ambiance pour une lampe : colours = liste { h, s }, ou null pour revenir à
   * celles d'origine. Une lampe qui joue déjà cette ambiance change de couleurs tout de suite.
   */
  setColours(light, ambiance, colours) {
    if (!AMBIANCE_IDS.includes(ambiance)) throw new HttpError(400, `"ambiance" doit valoir ${AMBIANCE_IDS.join(', ')}.`);
    if (colours !== null) {
      const problem = validateColours(ambiance, colours);
      if (problem) throw new HttpError(400, problem);
    }
    const mine = {...(this.colours[light.id] || {})};
    if (colours === null) delete mine[ambiance];
    else mine[ambiance] = cleanColours(colours);
    if (Object.keys(mine).length) this.colours[light.id] = mine;
    else delete this.colours[light.id];
    light.musicColours = this.colours[light.id] || null;

    const entry = this.lamps.get(light.id);
    if (entry && entry.effect && entry.effectId === ambiance) entry.effect.setColours(ambianceColours(mine, ambiance));
    if (entry && entry.effect && entry.effectId === 'cl-wave' && ambiance === 'pulse') entry.effect.setColours(ambianceColours(mine, 'pulse'));
    light._emitChange();
    this._save();
    return light.wire();
  }
}

// Couleurs gardées : teinte et saturation arrondies au dixième.
function cleanColours(colours) {
  if (colours === ALL_COLOURS) return ALL_COLOURS;
  return colours.map(({h, s}) => ({h: Math.round(h * 10) / 10, s: Math.round(s * 10) / 10}));
}

Object.assign(Music.prototype, speedTest);
