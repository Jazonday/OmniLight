import {ambianceName} from '/shared/music.js';
import {intensityAlpha} from '../core/colors.js';
import {formatNumber} from '../core/format.js';
import {lampName} from '../core/lights.js';
import {state} from '../core/state.js';
import {effectName, kelvinRange, lookRgb, percentToKelvin} from '../components/look-editor.js';
import {t} from '../core/i18n.js';

// Listes des blocs (lampes, favoris) et pastilles de couleur dessinées pour Blockly.

export const NONE = '__none__';

export function lampOptions() {
  if (state.order.length === 0) return [[t('(aucune lampe)'), NONE]];
  return state.order.map(id => [lampName(id), id]);
}

// Favoris : une pastille de couleur et un libellé, dessinés en image pour la liste de Blockly.
// Calculée à chaque ouverture : les favoris ajoutés ensuite apparaissent.
export function favoriteOptions() {
  const range = kelvinRange();
  const options = [[state.favorites.white.length + state.favorites.colour.length > 0 ? t('(choisir un favori)') : t('(aucun favori)'), NONE]];
  for (const f of state.favorites.white) {
    const look = {mode: 'white', brightness: f.brightness, kelvin: percentToKelvin(range, f.temperature)};
    options.push([labelImage(look, t('Blanc {value} % · {kelvin} K', {value: f.brightness, kelvin: formatNumber.format(look.kelvin)})), `white:${f.id}`]);
  }
  for (const f of state.favorites.colour) {
    options.push([labelImage({mode: 'colour', h: f.h, s: f.s, v: f.v}, t('Couleur {h}° · {value} %', {h: f.h, value: f.v})), `colour:${f.id}`]);
  }
  return options;
}

export function lookText(look) {
  if (look.mode === 'music') return t('musique · {name}', {name: ambianceName(look.ambiance).toLowerCase()});
  if (look.mode === 'effect') return t('effet · {name}', {name: effectName(look.effect).toLowerCase()});
  if (look.mode === 'drawing') return t('dessin · {name}', {name: t(look.name)});
  return look.mode === 'colour'
    ? t('couleur {h}° · {value} %', {h: look.h, value: look.v})
    : t('blanc {value} % · {kelvin} K', {value: look.brightness, kelvin: formatNumber.format(look.kelvin)});
}

function circleSvg(look, x) {
  if (look.mode === 'music' || look.mode === 'effect' || look.mode === 'drawing') {
    // Musique, effet ou dessin : pastille arc-en-ciel.
    return `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff4d4d"/>`
      + `<stop offset="0.5" stop-color="#4dff88"/><stop offset="1" stop-color="#7a5cff"/></linearGradient></defs>`
      + `<circle cx="${x}" cy="11" r="8.5" fill="url(#g)" stroke="white" stroke-width="1.5"/>`;
  }
  const rgb = lookRgb(look, kelvinRange()).join(',');
  const alpha = intensityAlpha(look.mode === 'colour' ? look.v : look.brightness);
  return `<circle cx="${x}" cy="11" r="8.5" fill="rgb(${rgb})" fill-opacity="${alpha}" stroke="white" stroke-width="1.5"/>`;
}

export function lookSwatchUri(look) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22">${circleSvg(look, 11)}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function labelImage(look, text) {
  const width = Math.round(32 + text.length * 6.8);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="22">${circleSvg(look, 11)}`
    + `<text x="27" y="15.5" font-family="Barlow, system-ui, sans-serif" font-size="13" font-weight="500" fill="white">${text}</text></svg>`;
  return {src: `data:image/svg+xml,${encodeURIComponent(svg)}`, width, height: 22, alt: text};
}
