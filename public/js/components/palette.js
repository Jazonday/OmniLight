import {SUGGESTED_COLOURS, SUGGESTED_WHITES, hsvToRgb, rgbToHsv, temperatureRgb} from '/shared/colour.js';
import {element} from '../core/dom.js';
import {state} from '../core/state.js';
import {t} from '../core/i18n.js';

/*
 * Palette commune des éditeurs (éditeur d'effets, couleurs d'une ambiance musicale) :
 * couleurs et blancs suggérés, puis les favoris de l'app — blancs et couleurs ensemble.
 *
 *   - suggestion : un + paraît au survol ;
 *   - favori : une étoile discrète ; au survol, elle laisse place au + .
 *
 * Chaque entrée : { key, name, kind: 'colour' | 'white', favorite, h, s, v, rgb } — h, s, v
 * pour peindre (un blanc est converti en teinte / saturation), rgb pour la pastille.
 */

const colourEntry = ({name, h, s, v = 100}, favorite = false, key = `c:${h}:${s}:${v}`) =>
  ({key, name, kind: 'colour', favorite, h, s, v, rgb: hsvToRgb(h, s, 100)});

function whiteEntry({name, temperature, brightness = 100}, favorite = false, key = `w:${temperature}:${brightness}`) {
  const rgb = temperatureRgb(temperature);
  const {h, s} = rgbToHsv(rgb);
  return {key, name, kind: 'white', favorite, h, s, v: brightness, rgb, temperature};
}

export function suggestedEntries({whites = true} = {}) {
  return [
    ...SUGGESTED_COLOURS.map(colour => colourEntry(colour)),
    ...(whites ? SUGGESTED_WHITES.map(white => whiteEntry(white)) : []),
  ];
}

// Favoris de l'app, couleurs puis blancs (dans le même bloc « Favoris », une ligne chacun).
export function favoriteEntries() {
  const favorites = state.favorites || {white: [], colour: []};
  return [
    ...(favorites.colour || []).map(favorite => colourEntry({name: t('Favori couleur {value} %', {value: favorite.v}), h: favorite.h, s: favorite.s, v: favorite.v}, true, `fc:${favorite.id}`)),
    ...(favorites.white || []).map(favorite => whiteEntry({name: t('Favori blanc {value} %', {value: favorite.brightness}), temperature: favorite.temperature, brightness: favorite.brightness}, true, `fw:${favorite.id}`)),
  ];
}

/*
 * Une pastille de la palette. options : { label, disabled, pressed, onClick, dotClass }.
 * Le + (et l'étoile d'un favori) sont dessinés ici ; leur apparition au survol est en CSS
 * (components.css, .palette-pick).
 */
export function paletteButton(entry, {label, disabled = false, pressed = null, onClick, extraClass = ''}) {
  const button = element('button', `palette-pick${entry.favorite ? ' is-favorite' : ''}${extraClass ? ` ${extraClass}` : ''}`);
  button.type = 'button';
  button.dataset.key = entry.key;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.disabled = Boolean(disabled);
  if (pressed !== null) button.setAttribute('aria-pressed', String(pressed));
  const dot = element('span', 'palette-dot');
  if (entry.rgb === 'all') dot.classList.add('colour-dot-all');
  else dot.style.setProperty('--dot', `rgb(${entry.rgb.join(' ')})`);
  button.append(dot, element('span', 'palette-plus', '+'));
  if (entry.favorite) button.append(element('span', 'palette-star', '★'));
  button.addEventListener('click', onClick);
  return button;
}

/*
 * Un bloc titré de pastilles, une ligne par groupe (ex. « toutes les couleurs », couleurs,
 * blancs) ; les groupes vides sont sautés, rien si tout est vide.
 */
export function paletteRows(title, groups) {
  const rows = groups.filter(buttons => buttons.length > 0).map(buttons => {
    const row = element('div', 'palette-row');
    row.append(...buttons);
    return row;
  });
  if (rows.length === 0) return null;
  const block = element('div', 'palette-rows');
  block.setAttribute('role', 'group');
  block.setAttribute('aria-label', title);
  block.append(...rows);
  return block;
}

// Pastilles d'une liste d'entrées, rangées par sorte : couleurs, puis blancs.
export const byKind = (entries, make) => [
  entries.filter(entry => entry.kind === 'colour').map(make),
  entries.filter(entry => entry.kind === 'white').map(make),
];
