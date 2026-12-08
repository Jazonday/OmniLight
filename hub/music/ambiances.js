/*
 * Ambiances de la synchro musicale. Chaque lampe en mode Musique a la sienne.
 *
 * Elles reçoivent les mesures envoyées par la page qui capte le son (environ 47 par seconde),
 * déjà normalisées entre 0 et 1 par un contrôle automatique du niveau :
 *   l   niveau global          ba / mi / tr   basses, médiums, aigus (chacun par rapport à son maximum récent)
 *   bt  coup de grosse caisse  bs   force du coup (0,5 = un coup habituel, 1 = bien plus fort)
 *
 * output() donne la couleur à envoyer : { h: 0–360, s: 0–100, v: 1–100 }.
 * Le hub limite ensuite les éclats et les passages au rouge saturé (engine.js, _guard).
 *
 * Chaque ambiance reçoit ses couleurs (réglables par lampe, voir shared/music.js) ;
 * setColours() les change en cours de route.
 */

import {ALL_COLOURS, DEFAULT_COLOURS, blendColours} from '../../shared/music.js';
import {clamp} from '../../shared/colour.js';

const GOLDEN_ANGLE = 137.5; // teinte suivante bien distincte, sans jamais revenir à la même

// Couleur à la position p (0 → 1) le long de la liste, en passant d'une couleur à la suivante.
function along(colours, p) {
  if (colours.length === 1) return colours[0];
  const at = clamp(p, 0, 1) * (colours.length - 1);
  const i = Math.min(colours.length - 2, Math.floor(at));
  return blendColours(colours[i], colours[i + 1], at - i);
}

const FLASH_GAP_MS = 334; // au plus 3 éclats par seconde

const approach = (current, target, dt, tau) => current + (target - current) * (1 - Math.exp(-dt / tau));

/*
 * Plage habituelle d'une valeur sur les dernières secondes du morceau (moyenne et écart-type
 * glissants, sur ≈ memory secondes). position() place une valeur dans cette plage, entre 0 et 1 :
 * 0,5 = valeur habituelle, 0 et 1 = nettement en dessous ou au-dessus.
 */
class RecentRange {
  constructor(memory, minimumDeviation) {
    this.memory = memory;
    this.minimumDeviation = minimumDeviation;
    this.mean = null;
    this.variance = 0;
  }

  update(value, dt) {
    if (this.mean === null) this.mean = value;
    this.mean = approach(this.mean, value, dt, this.memory);
    this.variance = approach(this.variance, (value - this.mean) ** 2, dt, this.memory);
  }

  position(value) {
    return clamp(0.5 + this.score(value) / 2.5, 0, 1);
  }

  // Écart à la valeur habituelle, en écarts-types.
  score(value) {
    return (value - this.mean) / Math.max(this.minimumDeviation, Math.sqrt(this.variance));
  }
}

/*
 * Pulsation sur les basses : un éclat à chaque coup de grosse caisse. La couleur passe à la
 * suivante de la liste sur un coup fort (au moins 2 coups après le changement précédent), ou
 * au plus tard tous les 8 coups.
 */
const STRONG_BEAT = 0.7;       // force d'un coup fort (≈ 40 % de plus qu'un coup habituel)
const MIN_BEATS_PER_COLOUR = 2;
const MAX_BEATS_PER_COLOUR = 8;

class Pulse {
  constructor(seed, colours = DEFAULT_COLOURS.pulse) {
    this.colours = colours;
    this.index = colours === ALL_COLOURS ? seed : seed % colours.length;
    this.v = 8;
    this.lastFlash = 0;
    this.beats = 0; // coups depuis le dernier changement de couleur
  }

  setColours(colours) {
    this.colours = colours;
    if (colours !== ALL_COLOURS) this.index %= colours.length;
  }

  step(frame, dt, now) {
    this.v = 8 + (this.v - 8) * Math.exp(-dt / 0.28);
    if (frame.bt && now - this.lastFlash >= FLASH_GAP_MS) {
      this.lastFlash = now;
      this.beats += 1;
      const strong = frame.bs >= STRONG_BEAT && this.beats >= MIN_BEATS_PER_COLOUR;
      if (strong || this.beats >= MAX_BEATS_PER_COLOUR) {
        this.index = this.colours === ALL_COLOURS ? this.index + 1 : (this.index + 1) % this.colours.length;
        this.beats = 0;
      }
      this.v = Math.max(this.v, 45 + 55 * clamp(frame.bs, 0, 1));
    }
  }

  output() {
    // Toutes les couleurs : la n-ième couleur est à n × l'angle d'or sur le cercle.
    const {h, s} = this.colours === ALL_COLOURS ? {h: (this.index * GOLDEN_ANGLE) % 360, s: 100} : this.colours[this.index];
    return {h: Math.round(h) % 360, s: Math.round(s), v: clamp(Math.round(this.v), 1, 100)};
  }
}

/*
 * Couleurs qui suivent le spectre : la couleur vient de l'équilibre basses / médiums / aigus
 * (une couleur chacun, rouge / vert / bleu-violet à l'origine), étalé sur la plage récente du
 * morceau pour parcourir toutes les nuances, même avec une musique calme. Entre deux, les
 * couleurs se mélangent. L'intensité suit le volume.
 */
class Spectrum {
  constructor(seed, colours = DEFAULT_COLOURS.spectrum) {
    this.colours = colours;
    this.p = 0.5;  // 0 = basses, 0,5 = médiums, 1 = aigus
    this.v = 10;
    this.bands = {ba: 0, mi: 0, tr: 0};
    this.balance = 130;
    this.range = new RecentRange(6, 12); // sur ≈ 6 s ; écart minimal 12°
  }

  step(frame, dt) {
    for (const key of ['ba', 'mi', 'tr']) {
      this.bands[key] = approach(this.bands[key], clamp(frame[key], 0, 1), dt, 0.3);
    }
    const {ba, mi, tr} = this.bands;
    const total = ba + mi + tr;
    if (total > 0.05) this.balance = (120 * mi + 260 * tr) / total;
    this.range.update(this.balance, dt);
    this.p = approach(this.p, this.range.position(this.balance), dt, 0.25);
    const target = 10 + 90 * clamp(frame.l, 0, 1);
    this.v = approach(this.v, target, dt, target > this.v ? 0.06 : 0.35);
  }

  setColours(colours) {
    this.colours = colours;
  }

  output() {
    const {h, s} = along(this.colours, this.p);
    return {h: Math.round(h) % 360, s: Math.round(s), v: clamp(Math.round(this.v), 1, 100)};
  }
}

/*
 * Ambiance lente : la couleur glisse doucement d'une couleur de la liste à la suivante (en
 * boucle, ≈ 4 à 20 s par passage selon l'énergie) ; l'intensité « respire » avec la musique
 * (≈ un tiers de seconde), du presque éteint au plein éclat, par rapport aux passages calmes et
 * forts des dernières secondes. L'écart est passé dans une tangente hyperbolique (contraste fort
 * autour de l'habituel, sans rester collé aux bords), puis dans une courbe (puissance 1,7) qui
 * creuse le bas : l'œil distingue mal deux intensités fortes, bien mieux vers le sombre.
 */
const SLOW_MIN_V = 3;
const SLOW_SPREAD = 0.9;   // écarts-types pour aller presque au bord (plus petit = plus contrasté)
const SLOW_CURVE = 1.7;

// Toutes les couleurs : comme une liste de 6 teintes réparties (60° par « couleur »), mais en
// continu autour du cercle, sans paliers.
const SLOW_ALL_STEPS = 6;
const SLOW_ALL_SATURATION = 85;

class Slow {
  constructor(seed, colours = DEFAULT_COLOURS.slow) {
    this.colours = colours;
    this.position = seed % this.count(); // position dans la liste (avec la partie décimale)
    this.v = 30;
    this.energy = 0;
    this.range = new RecentRange(5, 0.03); // sur ≈ 5 s
  }

  step(frame, dt) {
    this.energy = approach(this.energy, clamp(frame.l, 0, 1), dt, 0.35);
    this.range.update(this.energy, dt);
    // Même allure qu'avant : 3 à 15° de teinte par seconde, une couleur de la liste = 60°.
    this.position = (this.position + (dt * (3 + 12 * this.energy)) / 60) % this.count();
    const position = 0.5 + 0.5 * Math.tanh(this.range.score(this.energy) / SLOW_SPREAD);
    this.v = approach(this.v, SLOW_MIN_V + (100 - SLOW_MIN_V) * position ** SLOW_CURVE, dt, 0.2);
  }

  count() {
    return this.colours === ALL_COLOURS ? SLOW_ALL_STEPS : this.colours.length;
  }

  setColours(colours) {
    this.colours = colours;
    this.position %= this.count();
  }

  output() {
    if (this.colours === ALL_COLOURS) {
      return {h: Math.round(this.position * 60) % 360, s: SLOW_ALL_SATURATION, v: clamp(Math.round(this.v), 1, 100)};
    }
    const i = Math.floor(this.position);
    const {h, s} = blendColours(this.colours[i], this.colours[(i + 1) % this.colours.length], this.position - i);
    return {h: Math.round(h) % 360, s: Math.round(s), v: clamp(Math.round(this.v), 1, 100)};
  }
}

// Une classe par ambiance ; les noms, descriptions et couleurs d'origine sont dans shared/music.js.
const AMBIANCES = {pulse: Pulse, spectrum: Spectrum, slow: Slow};

export function createAmbiance(id, seed = 0, colours = undefined) {
  const Ambiance = AMBIANCES[id] || Pulse;
  return new Ambiance(seed, colours || DEFAULT_COLOURS[AMBIANCES[id] ? id : 'pulse']);
}

export {FLASH_GAP_MS};
