// Couleurs affichées à l'écran pour une lampe ou un réglage.

// Conversions communes au hub : shared/colour.js — hsvToRgb(h, s, v) avec s et v de 0 à 100.
export {NEUTRAL, hsvToRgb, rgbToHsv, temperatureRgb} from '/shared/colour.js';
import {temperatureRgb} from '/shared/colour.js';

// Opacité de la lueur selon l'intensité (une lampe à 1 % reste visible).
export function intensityAlpha(intensity) {
  return (0.35 + 0.65 * (intensity / 100)).toFixed(2);
}

// Fond du curseur de température : du blanc chaud au blanc froid.
export function temperatureTrack() {
  const stops = [0, 50, 100].map(t => `rgb(${temperatureRgb(t).join(' ')})`).join(', ');
  return `linear-gradient(to right, ${stops})`;
}
