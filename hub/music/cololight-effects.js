/*
 * Effets musicaux propres à la Cololight (v0.7.1) : au lieu d'une seule couleur, une image
 * entière (une couleur par LED), envoyée ≈ 20 fois par seconde par le moteur (engine.js).
 * Spectre réparti, Vague sur les coups, VU-mètre (l'égaliseur a été retiré, peu lisible).
 *
 * Chaque effet reçoit les mesures de la page qui capte le son (comme les ambiances, voir
 * ambiances.js) plus les 16 bandes de fréquences (frame.b, des basses aux aigus), et la forme
 * de la lampe : la position à l'écran de chaque LED (repérage ou ordre d'origine), pour
 * dessiner en colonnes, en hauteur ou en cercles comme on voit la lampe.
 *
 * image() donne { leds: [[r, g, b] × LED], v } ; v (0–100) = intensité d'ensemble, que le
 * moteur limite comme pour les ambiances (au plus 3 montées fortes par seconde).
 */

import {LEDS_PER_HEX, hexPixel, hexesOf, layoutsOf, ledAt, ledLayout} from '../../shared/cololight-shape.js';
import {createAmbiance} from './ambiances.js';
import {clamp, hsvToRgb} from '../../shared/colour.js';

const approach = (current, target, dt, tau) => current + (target - current) * (1 - Math.exp(-dt / tau));
const rgb = hsvToRgb; // (h, s, v) 0–100, v = 0 → éteint

/*
 * Carte des LED d'une forme : pour chaque LED physique (indice dans l'image), sa position
 * à l'écran ramenée entre 0 et 1 (x : gauche → droite, y : bas → haut), sa distance au centre
 * de la forme (0 = la LED la plus proche du centre, 1 = la plus loin ; une forme en anneau a
 * un trou au milieu, la vague part donc de son bord intérieur), son hexagone (ordre du câble) et son anneau dans l'hexagone (0 centre,
 * 1 intérieur, 2 extérieur).
 */
export function ledMap(shape, beads) {
  const hexes = hexesOf(shape);
  const layouts = layoutsOf(shape);
  const points = [];
  hexes.forEach((hex, i) => {
    const centre = hexPixel(hex, 1);
    ledLayout.forEach((pos, position) => {
      const distance = Math.hypot(pos.x, pos.y);
      points.push({
        index: i * LEDS_PER_HEX + ledAt(layouts[i], position),
        x: centre.x + pos.x * 0.36,
        y: -(centre.y + pos.y * 0.36), // l'écran descend, la lampe monte
        hex: i,
        ring: distance < 0.1 ? 0 : distance < 1.5 ? 1 : 2,
      });
    });
  });
  const span = (key) => {
    const values = points.map(point => point[key]);
    const min = Math.min(...values), max = Math.max(...values);
    return {min, size: Math.max(1e-6, max - min)};
  };
  const X = span('x'), Y = span('y');
  const cx = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const cy = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  const distances = points.map(point => Math.hypot(point.x - cx, point.y - cy));
  const near = Math.min(...distances);
  const far = Math.max(near + 1e-6, ...distances);
  return {
    size: Math.max(beads || 0, hexes.length * LEDS_PER_HEX),
    hexCount: hexes.length,
    leds: points.filter(point => point.index < Math.max(beads || 0, hexes.length * LEDS_PER_HEX)).map(point => ({
      index: point.index, hex: point.hex, ring: point.ring,
      x: (point.x - X.min) / X.size,
      y: (point.y - Y.min) / Y.size,
      d: (Math.hypot(point.x - cx, point.y - cy) - near) / (far - near),
    })),
  };
}

/*
 * Bandes de fréquences, chacune ramenée à son propre maximum récent (la page qui capte les
 * ramène au maximum de toutes : les aigus resteraient sinon presque à zéro). Montée rapide,
 * descente plus douce, comme un égaliseur de chaîne hi-fi.
 */
class Bands {
  constructor(count = 16) {
    this.levels = new Array(count).fill(0);
    this.peaks = new Array(count).fill(0.05);
  }

  update(values, dt) {
    if (!Array.isArray(values) || values.length === 0) {
      this.levels = this.levels.map(level => approach(level, 0, dt, 0.25));
      return;
    }
    if (values.length !== this.levels.length) {
      this.levels = new Array(values.length).fill(0);
      this.peaks = new Array(values.length).fill(0.05);
    }
    values.forEach((raw, k) => {
      const value = clamp(Number(raw) || 0, 0, 1);
      this.peaks[k] = Math.max(value, this.peaks[k] * Math.exp(-dt / 5), 0.05);
      const target = clamp(value / this.peaks[k], 0, 1);
      this.levels[k] = approach(this.levels[k], target, dt, target > this.levels[k] ? 0.03 : 0.22);
    });
  }

  /*
   * Niveau de la plage [from, to) du spectre (0 = basses, 1 = aigus) : moyenne des bandes au
   * prorata de la part de chacune dans la plage. Les plages de deux hexagones voisins ne se
   * chevauchent pas : avec peu d'hexagones, chacun couvre une large plage ; avec beaucoup,
   * une plage étroite (une fraction de bande).
   */
  between(from, to) {
    const count = this.levels.length;
    const start = clamp(from, 0, 1) * count;
    const end = Math.max(start + 1e-9, clamp(to, 0, 1) * count);
    let sum = 0;
    for (let k = Math.floor(start); k < Math.min(count, Math.ceil(end)); k++) {
      const share = Math.min(end, k + 1) - Math.max(start, k);
      if (share > 0) sum += this.levels[k] * share;
    }
    return sum / (end - start);
  }
}

/*
 * VU-mètre : vert sur le tiers du bas, jaune sur le tiers du milieu, rouge sur le tiers du haut,
 * avec un court fondu entre deux zones (sinon le vert prenait presque toute la hauteur).
 */
const GREEN = 120, YELLOW = 52, RED = 0;
function meterHue(y) {
  const blend = (from, to, t) => from + (to - from) * clamp(t, 0, 1);
  if (y < 0.3) return GREEN;
  if (y < 0.37) return blend(GREEN, YELLOW, (y - 0.3) / 0.07);
  if (y < 0.63) return YELLOW;
  if (y < 0.7) return blend(YELLOW, RED, (y - 0.63) / 0.07);
  return RED;
}

function finish(map, colours) {
  const leds = Array.from({length: map.size}, () => [0, 0, 0]);
  let total = 0;
  for (const [index, colour] of colours) {
    leds[index] = colour;
    total += Math.max(...colour) / 255;
  }
  return {leds, v: clamp(Math.round((100 * total) / Math.max(1, colours.length)) + 1, 1, 100)};
}

/* VU-mètre : la lampe se remplit de bas en haut avec le volume ; la crête reste un instant. */
class VuMeter {
  constructor(map) {
    this.map = map;
    this.level = 0;
    this.peak = 0;
    this.peakHold = 0;
  }

  step(frame, dt) {
    const target = clamp(frame.l, 0, 1);
    this.level = approach(this.level, target, dt, target > this.level ? 0.04 : 0.3);
    if (this.level >= this.peak) {
      this.peak = this.level;
      this.peakHold = 0.6;
    } else if (this.peakHold > 0) {
      this.peakHold -= dt;
    } else {
      this.peak = Math.max(this.level, this.peak - dt * 0.6);
    }
  }

  // Une LED est allumée (de la couleur de sa zone) ou éteinte, sans demi-teinte ni blanc :
  // la crête est aussi de la couleur de sa zone.
  image() {
    return finish(this.map, this.map.leds.map(led => {
      const peak = this.peak > 0.05 && Math.abs(led.y - this.peak) < 0.07;
      const lit = (this.level > 0.02 && led.y <= this.level * 1.06) || peak;
      return [led.index, lit ? rgb(meterHue(led.y), 100, 100) : [0, 0, 0]];
    }));
  }
}

/*
 * Vague sur les coups : la « Pulsation sur les basses » en onde de choc. Mêmes règles (même
 * classe, ambiances.js) : un éclat sur chaque coup de grosse caisse (au plus 3 par seconde),
 * d'autant plus fort que le coup est fort, qui retombe en ≈ 0,3 s ; couleur suivante sur un
 * coup fort ou au plus tard tous les 8 coups ; mêmes couleurs que la pulsation de la lampe.
 * Ici l'éclat part du centre (bord intérieur pour un anneau) et file jusqu'aux bords.
 *
 * Contre l'impression de retard (retour de Jazonday, 29 novembre) : au moment du coup, toute la
 * lampe s'éclaire déjà (WAVE_GLOW de la force du coup, qui retombe en ≈ WAVE_GLOW_FADE), et
 * l'onde, plus rapide (WAVE_SECONDS), file par-dessus. Avant : onde seule en 0,35 s, si bien
 * que le gros des LED, loin du centre, s'allumait 0,2 à 0,35 s après le coup.
 * Les trois réglages se changent ici, sans rien d'autre à toucher.
 */
export const WAVE_SECONDS = 0.15;    // temps pour atteindre le bord (avant : 0,35)
export const WAVE_GLOW = 0.6;        // éclat de toute la lampe au coup, part de la force du coup (0 = sans)
export const WAVE_GLOW_FADE = 0.12;  // retombée de cet éclat, en secondes
const SHOCK_SECONDS = WAVE_SECONDS;
const SHOCK_WIDTH = 0.22;
const SHOCK_FADE = 0.28;     // même retombée que l'éclat de la pulsation
const PULSE_FLOOR = 8;       // intensité entre deux coups (comme la pulsation)

class Wave {
  constructor(map, seed = 0, colours = undefined) {
    this.map = map;
    this.pulse = createAmbiance('pulse', seed, colours);
    this.waves = [];
    this.now = 0;
  }

  setColours(colours) {
    this.pulse.setColours(colours);
  }

  step(frame, dt, now) {
    this.now = now;
    const before = this.pulse.lastFlash;
    this.pulse.step(frame, dt, now);
    if (this.pulse.lastFlash !== before) {
      // Un éclat de la pulsation = une vague, de sa couleur et de sa force.
      const {h, s, v} = this.pulse.output();
      this.waves.push({born: now, h, s, v});
    }
    this.waves = this.waves.filter(wave => (now - wave.born) / 1000 < SHOCK_SECONDS + 4 * SHOCK_FADE);
  }

  image() {
    const {h, s} = this.pulse.output();
    return finish(this.map, this.map.leds.map(led => {
      let best = null;
      for (const wave of this.waves) {
        const age = (this.now - wave.born) / 1000;
        const radius = age / SHOCK_SECONDS;
        // Devant l'onde : seulement l'éclat de toute la lampe ; derrière : la traîne retombe
        // comme l'éclat de la pulsation.
        const behind = radius - led.d;
        const front = behind < -SHOCK_WIDTH ? 0 : behind < 0 ? Math.exp(-((behind / SHOCK_WIDTH) ** 2)) : 1;
        const trail = Math.exp(-Math.max(0, behind) * SHOCK_SECONDS / SHOCK_FADE);
        const glow = wave.v * WAVE_GLOW * Math.exp(-age / WAVE_GLOW_FADE);
        const v = Math.max(wave.v * front * trail, glow);
        if (!best || v > best.v) best = {h: wave.h, s: wave.s, v};
      }
      if (!best || best.v < PULSE_FLOOR) return [led.index, rgb(h, s, PULSE_FLOOR)];
      return [led.index, rgb(best.h, best.s, best.v)];
    }));
  }
}

/*
 * Couleur du spectre réparti, de 0 (basses) à 1 (aigus) : l'arc-en-ciel rouge → violet, avec
 * les couleurs nommées à intervalles réguliers. 6 hexagones : rouge, orange, jaune, vert, bleu,
 * violet ; 3 : rouge, jaune, violet ; au-delà, des couleurs intermédiaires. (Une teinte
 * répartie à l'égal sur le cercle donnait surtout du vert et du cyan, et peu de jaune.)
 */
const SPECTRUM = [[0, 0], [0.2, 30], [0.4, 52], [0.5, 60], [0.6, 120], [0.8, 225], [1, 275]];
export function spectrumHue(t) {
  const x = clamp(t, 0, 1);
  for (let i = 1; i < SPECTRUM.length; i++) {
    const [t1, h1] = SPECTRUM[i];
    if (x <= t1) {
      const [t0, h0] = SPECTRUM[i - 1];
      return h0 + ((h1 - h0) * (x - t0)) / (t1 - t0);
    }
  }
  return SPECTRUM.at(-1)[1];
}

/*
 * Spectre réparti : chaque hexagone (ordre du câble) suit sa part du spectre, des basses aux
 * aigus. Le spectre est partagé à parts égales entre les hexagones.
 */
class Spread {
  constructor(map) {
    this.map = map;
    this.bands = new Bands();
  }

  step(frame, dt) {
    this.bands.update(frame.b, dt);
  }

  image() {
    const count = Math.max(1, this.map.hexCount);
    return finish(this.map, this.map.leds.map(led => {
      const level = this.bands.between(led.hex / count, (led.hex + 1) / count);
      const hue = count === 1 ? 0 : spectrumHue(led.hex / (count - 1)); // rouge → violet
      // Le centre s'allume d'abord, puis l'anneau intérieur, puis l'extérieur.
      const lit = clamp((level - led.ring * 0.3) / 0.35, 0, 1);
      return [led.index, rgb(hue, 100, 100 * lit)];
    }));
  }
}

const EFFECTS = {'cl-spread': Spread, 'cl-wave': Wave, 'cl-vu': VuMeter};

/*
 * Effet pour une lampe. La forme peut changer pendant que la musique joue : l'effet refait sa
 * carte des LED quand on lui donne une autre forme (setShape).
 */
export function createImageEffect(id, light, seed = 0, colours = undefined) {
  const Effect = EFFECTS[id] || Spread;
  const effect = new Effect(ledMap(light.shape, light.beads), seed, colours);
  effect.shape = light.shape;
  effect.setShape = shape => {
    if (shape === effect.shape) return;
    effect.shape = shape;
    effect.map = ledMap(shape, light.beads);
  };
  if (!effect.setColours) effect.setColours = () => {}; // couleurs fixes (sauf la vague)
  return effect;
}
