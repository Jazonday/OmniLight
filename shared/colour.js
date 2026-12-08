/*
 * Couleurs : conversions communes au hub et à l'interface (une seule version de chaque).
 *
 *   h : teinte 0–360 ; s, v : 0–100 ; rgb : [r, v, b] de 0 à 255.
 *   Température des blancs : 0 = blanc chaud, 100 = blanc froid (vérifié sur les AISIRER).
 */

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function hsvToRgb(h, s, v) {
  const hue = ((Number(h) % 360) + 360) % 360;
  const sat = clamp(Number(s) || 0, 0, 100) / 100;
  const val = clamp(Number(v) || 0, 0, 100) / 100;
  const f = n => {
    const k = (n + hue / 60) % 6;
    return val - val * sat * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)].map(x => Math.round(x * 255));
}

export function rgbToHsv([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  return {h, s: max ? Math.round((d / max) * 100) : 0, v: Math.round((max / 255) * 100)};
}

// Blancs : du chaud au froid en passant par un blanc neutre.
const WARM = [255, 169, 87];
export const NEUTRAL = [255, 244, 229];
const COLD = [201, 220, 255];

const mix = (a, b, t) => a.map((value, i) => Math.round(value + (b[i] - value) * t));

export function temperatureRgb(temperature, brightness = 100) {
  const coldness = clamp(Number(temperature) || 0, 0, 100) / 100;
  const rgb = coldness < 0.5 ? mix(WARM, NEUTRAL, coldness * 2) : mix(NEUTRAL, COLD, (coldness - 0.5) * 2);
  const scale = clamp(brightness, 0, 100) / 100;
  return scale === 1 ? rgb : rgb.map(channel => Math.round(channel * scale));
}

/*
 * Luminance : part de lumière émise, de 0 (noir) à 1 (blanc à fond), avec les poids habituels
 * des trois couleurs (le vert compte bien plus que le bleu). Sert au garde-fou contre les
 * clignotements (shared/flash.js).
 */
export const rgbLuminance = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

// Luminance moyenne d'une image LED par LED ([[r, v, b], …]).
export function imageLuminance(leds) {
  if (!Array.isArray(leds) || leds.length === 0) return 0;
  let sum = 0;
  for (const led of leds) sum += Array.isArray(led) ? rgbLuminance(led) : 0;
  return sum / leds.length;
}

// Luminance d'un état normalisé de lampe : 0 si éteinte ; blanc = son intensité ; couleur =
// celle de la couleur ; dessin = moyenne de l'image ; mode inconnu (effet intégré…) = 0,5.
export function stateLuminance(state) {
  if (!state || !state.on) return 0;
  if (state.mode === 'white') return clamp(Number(state.brightness) || 0, 0, 100) / 100;
  if (state.mode === 'colour' && state.color) return rgbLuminance(hsvToRgb(state.color.h, state.color.s, state.color.v));
  if (state.mode === 'drawing' && Array.isArray(state.drawing?.leds)) return imageLuminance(state.drawing.leds);
  return 0.5;
}

/*
 * Couleurs et blancs suggérés (partout où l'on choisit une couleur : fiche Coloré / Blanc,
 * éditeur d'effets, couleurs d'une ambiance, programmes). Les favoris viennent à côté.
 */
export const SUGGESTED_COLOURS = [
  {name: 'Rouge', h: 0, s: 100},
  {name: 'Bleu', h: 225, s: 100},
  {name: 'Vert', h: 120, s: 100},
  {name: 'Jaune', h: 52, s: 100},
  {name: 'Rose', h: 320, s: 75},
];

// Dégradé de blancs, du plus chaud au plus froid (température 0–100).
export const SUGGESTED_WHITES = [
  {name: 'Blanc chaud', temperature: 0},
  {name: 'Blanc doux', temperature: 25},
  {name: 'Blanc neutre', temperature: 50},
  {name: 'Blanc clair', temperature: 75},
  {name: 'Blanc froid', temperature: 100},
];

// Un blanc en teinte / saturation (pour les éditeurs qui ne travaillent qu'en couleurs).
export function whiteHs(temperature) {
  const {h, s} = rgbToHsv(temperatureRgb(temperature));
  return {h, s};
}
