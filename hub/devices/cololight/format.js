/*
 * Traduction entre l'état normalisé (comme les ampoules Tuya) et ce qu'on envoie à la
 * Cololight. La Cololight n'a pas de « DPs » : on garde l'état complet dans this.dps et le
 * pilote (light.js) le transforme en commandes UDP. En plus des modes blanc / coloré, elle a
 * deux modes à elle : « effect » (un effet intégré) et « drawing » (une image LED par LED).
 *
 * État normalisé :
 *   on           booléen
 *   mode         "white" | "colour" | "effect" | "drawing" | null
 *   brightness   1 à 100     (intensité du mode blanc)
 *   temperature  0 à 100     (0 = blanc chaud)
 *   color        { h: 0–360, s: 0–100, v: 1–100 }
 *   effect       id d'un effet de shared/cololight.js (mode effect)
 *   drawing      { id, leds: [[r,g,b] × nombre de LED], frames?, interval? } (mode drawing ;
 *                frames et interval pour un dessin animé, joué en boucle par le pilote)
 */

import {COLOLIGHT_EFFECT_IDS} from '../../../shared/cololight.js';
import {clamp, hsvToRgb, imageLuminance, rgbLuminance, temperatureRgb} from '../../../shared/colour.js';

const DEFAULT = {on: false, mode: null, brightness: 100, temperature: 50, color: {h: 0, s: 100, v: 100}, effect: null, drawing: null};

function toState(dps) {
  const color = dps.color || DEFAULT.color;
  return {
    on: dps.on === true,
    mode: dps.mode ?? null,
    brightness: clamp(Math.round(dps.brightness ?? DEFAULT.brightness), 1, 100),
    temperature: clamp(Math.round(dps.temperature ?? DEFAULT.temperature), 0, 100),
    color: {h: clamp(Math.round(color.h), 0, 360), s: clamp(Math.round(color.s), 0, 100), v: clamp(Math.round(color.v), 1, 100)},
    effect: COLOLIGHT_EFFECT_IDS.includes(dps.effect) ? dps.effect : null,
    drawing: dps.drawing || null,
  };
}

// Modification normalisée → état complet fusionné (le pilote envoie l'état en entier).
function toDps(patch, current) {
  const next = {...DEFAULT, ...current, color: {...DEFAULT.color, ...current.color}};
  if (patch.brightness !== undefined || patch.temperature !== undefined) next.mode = 'white';
  if (patch.color !== undefined) next.mode = 'colour';
  if (patch.effect !== undefined) next.mode = 'effect';
  if (patch.drawing !== undefined) next.mode = 'drawing';
  if (patch.mode !== undefined) next.mode = patch.mode;
  if (patch.on !== undefined) next.on = patch.on;
  if (patch.brightness !== undefined) next.brightness = clamp(Math.round(patch.brightness), 1, 100);
  if (patch.temperature !== undefined) next.temperature = clamp(Math.round(patch.temperature), 0, 100);
  if (patch.color !== undefined) next.color = {...next.color, ...patch.color};
  if (patch.effect !== undefined) next.effect = patch.effect;
  if (patch.drawing !== undefined) next.drawing = patch.drawing;
  return next;
}

// Synchro musicale : la Cololight ne fait que la couleur unique (le mode colour passe par
// light.apply, pas par live). live/livePrepare sont là pour l'interface générique.
function live(method, color) {
  return {colour: colourRgb(color)};
}

function livePrepare() {
  return {};
}

// Luminance (0 à 1) d'un envoi direct (couleur musicale, image musicale, aperçu), pour le
// garde-fou contre les clignotements ; null si l'envoi ne change pas la lumière.
function rawLuminance(dps) {
  if (Array.isArray(dps?.colour)) return rgbLuminance(dps.colour);
  if (Array.isArray(dps?.musicImage)) return imageLuminance(dps.musicImage);
  if (Array.isArray(dps?.preview)) return imageLuminance(Array.isArray(dps.preview[0]?.[0]) ? dps.preview[0] : dps.preview);
  return null;
}

export const cololightCodec = {toState, toDps, live, livePrepare, rawLuminance};

// ─── Couleurs → RGB pour la lampe (conversions communes : shared/colour.js) ───────────

export const colourRgb = ({h, s, v}) => hsvToRgb(h, s, Math.max(1, v));
// Blanc chaud (0) → froid (100), mis à l'intensité voulue (le même qu'à l'écran).
export const whiteRgb = (temperature, brightness = 100) => temperatureRgb(temperature, Math.max(1, brightness));
