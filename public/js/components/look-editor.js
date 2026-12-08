import {AMBIANCES, AMBIANCE_IDS, COLOLIGHT_AMBIANCES, COLOLIGHT_AMBIANCE_IDS, ambianceName} from '/shared/music.js';
import {COLOLIGHT_EFFECTS, COLOLIGHT_EFFECT_IDS} from '/shared/cololight.js';
import {SUGGESTED_COLOURS, SUGGESTED_WHITES} from '/shared/colour.js';
import {hsvToRgb, intensityAlpha, temperatureRgb, temperatureTrack} from '../core/colors.js';
import {clamp, element} from '../core/dom.js';
import {formatNumber, percent} from '../core/format.js';
import {state} from '../core/state.js';
import {valueControl} from './value-control.js';
import {t} from '../core/i18n.js';

/*
 * Éditeur de réglages réutilisable : Blanc / Coloré / Effets / Musique, favoris du mode,
 * curseurs et saisies synchronisés (comme sur la fiche d'une lampe). Utilisé par le mode
 * simplifié et par le bloc « Mettre … en ». On y CHOISIT un effet ou une ambiance ; les
 * créer ou régler leurs couleurs se fait sur la fiche de la lampe.
 *
 * Réglage (« look ») :
 *   { mode: "white", brightness: 1–100, kelvin }
 *   { mode: "colour", h: 0–360, s: 0–100, v: 1–100 }
 *   { mode: "music", ambiance }        ambiance universelle ou effet musical de la Cololight
 *   { mode: "effect", effect }         effet intégré de la Cololight
 *   { mode: "drawing", id, name }      création ou dessin natif d'une Cololight
 * Effets, dessins et effets musicaux de la Cololight n'apparaissent que s'il y a une Cololight.
 */

// Première Cololight de l'app (ses créations et dessins natifs servent au choix), ou null.
function cololight() {
  for (const id of state.order) {
    const light = state.lights.get(id);
    if (light?.type === 'cololight') return light;
  }
  return null;
}

export const DEFAULT_KELVIN = {min: 2700, max: 6500};
let counter = 0;

export function percentToKelvin(range, temperature) {
  return Math.round((range.min + (temperature / 100) * (range.max - range.min)) / 10) * 10;
}

function kelvinToPercent(range, kelvin) {
  return clamp(((kelvin - range.min) / (range.max - range.min)) * 100, 0, 100);
}

const MUSIC_RGB = [190, 120, 255];
const EFFECT_RGB = [255, 150, 60];

export function lookRgb(look, range) {
  if (look.mode === 'music') return MUSIC_RGB;
  if (look.mode === 'effect' || look.mode === 'drawing') return EFFECT_RGB;
  return look.mode === 'colour'
    ? hsvToRgb(look.h, look.s, 100)
    : temperatureRgb(kelvinToPercent(range, look.kelvin));
}

function defaultLook(mode, range = DEFAULT_KELVIN) {
  if (mode === 'music') return {mode: 'music', ambiance: 'pulse'};
  if (mode === 'effect') return {mode: 'effect', effect: COLOLIGHT_EFFECT_IDS[0]};
  return mode === 'colour'
    ? {mode: 'colour', h: 275, s: 100, v: 100}
    : {mode: 'white', brightness: 70, kelvin: clamp(3000, range.min, range.max)};
}

export function normalizeLook(look, range = DEFAULT_KELVIN) {
  if (look?.mode === 'music') {
    const known = AMBIANCE_IDS.includes(look.ambiance) || COLOLIGHT_AMBIANCE_IDS.includes(look.ambiance);
    return {mode: 'music', ambiance: known ? look.ambiance : 'pulse'};
  }
  if (look?.mode === 'effect') {
    return {mode: 'effect', effect: COLOLIGHT_EFFECT_IDS.includes(look.effect) ? look.effect : COLOLIGHT_EFFECT_IDS[0]};
  }
  if (look?.mode === 'drawing' && typeof look.id === 'string' && look.id) {
    return {mode: 'drawing', id: look.id, name: typeof look.name === 'string' ? look.name : look.id};
  }
  if (!look || (look.mode !== 'white' && look.mode !== 'colour')) return defaultLook('white', range);
  const base = defaultLook(look.mode, range);
  const result = {...base, ...look};
  if (result.mode === 'white') {
    return {mode: 'white', brightness: clamp(Math.round(result.brightness), 1, 100), kelvin: clamp(Math.round(result.kelvin / 10) * 10, 1000, 10000)};
  }
  return {mode: 'colour', h: clamp(Math.round(result.h), 0, 360), s: clamp(Math.round(result.s), 0, 100), v: clamp(Math.round(result.v), 1, 100)};
}

export const effectName = id => COLOLIGHT_EFFECTS.find(effect => effect.id === id)?.name || id;

export function describeLook(look) {
  if (look.mode === 'music') return t('Musique, {name}', {name: ambianceName(look.ambiance).toLowerCase()});
  if (look.mode === 'effect') return t('Effet « {name} »', {name: effectName(look.effect)});
  if (look.mode === 'drawing') return t('Dessin « {name} »', {name: t(look.name)});
  return look.mode === 'colour'
    ? t('teinte {h}°, {value} %', {h: look.h, value: look.v})
    : `${look.brightness} %, ${formatNumber.format(look.kelvin)} K`;
}

// Plage de kelvins commune aux lampes choisies (ou toutes les lampes).
export function kelvinRange(ids) {
  const lights = (ids && !ids.includes('*') ? ids : state.order).map(id => state.lights.get(id)).filter(light => light?.kelvin);
  if (lights.length === 0) return DEFAULT_KELVIN;
  return {min: Math.min(...lights.map(l => l.kelvin.min)), max: Math.max(...lights.map(l => l.kelvin.max))};
}

/*
 * options : { look, kelvin, modeSwitch (true par défaut), music (false par défaut), onChange(look) }
 * Retourne { element, getLook(), setLook(look), setKelvin(range), refresh() }.
 */
export function createLookEditor({look, kelvin = DEFAULT_KELVIN, modeSwitch = true, music = false, onChange = () => {}}) {
  let range = kelvin;
  let current = normalizeLook(look, range);
  const root = element('div', 'look-editor');

  // Blanc / Coloré / Musique
  const radios = [];
  if (modeSwitch) {
    const name = `look-mode-${++counter}`;
    const group = element('div', 'segmented look-mode');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', t('Mode'));
    const modes = [['white', t('Blanc')], ['colour', t('Coloré')]];
    if (music && cololight()) modes.push(['effect', t('Effets')]);
    if (music) modes.push(['music', t('Musique')]);
    for (const [value, text] of modes) {
      const label = element('label', 'segment');
      const input = element('input');
      input.type = 'radio';
      input.name = name;
      input.value = value;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        current = defaultLook(value, range);
        render();
        onChange({...current});
      });
      label.append(input, element('span', '', text));
      group.append(label);
      radios.push(input);
    }
    root.append(group);
  }

  // Suggestions et favoris du mode affiché (comme sur la fiche d'une lampe).
  const favoritesBox = element('div', 'look-favorites');
  const favoritesTitle = element('span', 'look-label', t('Suggestions et favoris'));
  const favoritesList = element('div', 'look-favorites-list');
  favoritesBox.append(favoritesTitle, favoritesList);
  root.append(favoritesBox);

  const update = (patch, commit) => {
    current = normalizeLook({...current, ...patch}, range);
    paint();
    if (commit) onChange({...current});
  };

  // Réglages Blanc
  const whitePanel = element('div', 'look-panel');
  const brightness = valueControl({label: t('Intensité'), unit: '%', min: 1, max: 100, step: 1, sliderClass: 'slider-brightness',
    onInput: v => update({brightness: v}, true), onCommit: v => update({brightness: v}, true)});
  const temperature = valueControl({label: t('Température'), unit: 'K', min: range.min, max: range.max, step: 10, sliderClass: 'slider-temperature',
    onInput: v => update({kelvin: v}, true), onCommit: v => update({kelvin: v}, true)});
  const scale = element('span', 'scale');
  scale.setAttribute('aria-hidden', 'true');
  const scaleLow = element('span');
  const scaleHigh = element('span');
  scale.append(scaleLow, scaleHigh);
  temperature.root.append(scale);
  whitePanel.append(brightness.root, temperature.root);

  // Réglages Coloré
  const colourPanel = element('div', 'look-panel');
  const intensity = valueControl({label: t('Intensité'), unit: '%', min: 1, max: 100, step: 1, sliderClass: 'slider-brightness',
    onInput: v => update({v}, true), onCommit: v => update({v}, true)});
  const hue = valueControl({label: t('Teinte'), unit: '°', min: 0, max: 360, step: 1, sliderClass: 'slider-hue',
    onInput: v => update({h: v}, true), onCommit: v => update({h: v}, true)});
  const saturation = valueControl({label: t('Saturation'), unit: '%', min: 0, max: 100, step: 1, sliderClass: 'slider-saturation',
    onInput: v => update({s: v}, true), onCommit: v => update({s: v}, true)});
  colourPanel.append(intensity.root, hue.root, saturation.root);

  // Réglages Musique : l'ambiance.
  const musicPanel = element('div', 'look-panel look-ambiances');
  musicPanel.setAttribute('role', 'radiogroup');
  musicPanel.setAttribute('aria-label', t('Ambiance'));
  const ambianceGroup = `look-ambiance-${++counter}`;
  const ambianceList = [...AMBIANCES, ...(cololight() ? COLOLIGHT_AMBIANCES : [])];
  const ambianceInputs = ambianceList.map((ambiance, index) => {
    if (index === AMBIANCES.length) musicPanel.append(element('span', 'look-label', t('Effets de la Cololight')));
    const label = element('label', 'ambiance ambiance-compact');
    const input = element('input');
    input.type = 'radio';
    input.name = ambianceGroup;
    input.value = ambiance.id;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      current = {mode: 'music', ambiance: ambiance.id};
      onChange({...current});
    });
    label.append(input, element('span', 'ambiance-name', ambiance.name), element('span', 'ambiance-description', ambiance.description));
    musicPanel.append(label);
    return input;
  });
  // Réglages Effets (Cololight) : effets intégrés, dessins natifs et créations, au choix.
  const effectPanel = element('div', 'look-panel look-ambiances look-effects');
  effectPanel.setAttribute('role', 'radiogroup');
  effectPanel.setAttribute('aria-label', t('Effet'));
  const effectGroup = `look-effect-${++counter}`;
  let effectInputs = [];

  function effectChoices() {
    const light = cololight();
    const drawings = light ? [...(light.nativeDrawings || []), ...(light.creations || [])] : [];
    const asDrawing = item => ({look: {mode: 'drawing', id: item.id, name: item.name}, name: item.name});
    return [
      [t('Statiques'), drawings.filter(item => item.frameCount <= 1).map(asDrawing)],
      [t('Animés'), [
        ...COLOLIGHT_EFFECTS.map(effect => ({look: {mode: 'effect', effect: effect.id}, name: effect.name})),
        ...drawings.filter(item => item.frameCount > 1).map(asDrawing),
      ]],
    ];
  }

  function renderEffects() {
    effectInputs = [];
    effectPanel.replaceChildren();
    for (const [title, items] of effectChoices()) {
      if (items.length === 0) continue;
      effectPanel.append(element('span', 'look-label', title));
      for (const item of items) {
        const label = element('label', 'ambiance ambiance-compact');
        const input = element('input');
        input.type = 'radio';
        input.name = effectGroup;
        input.value = item.look.mode === 'effect' ? `effect:${item.look.effect}` : `drawing:${item.look.id}`;
        input.addEventListener('change', () => {
          if (!input.checked) return;
          current = {...item.look};
          onChange({...current});
        });
        label.append(input, element('span', 'ambiance-name', item.name));
        effectPanel.append(label);
        effectInputs.push(input);
      }
    }
  }

  root.append(whitePanel, colourPanel, effectPanel, musicPanel);

  function favoritesOfMode() {
    if (current.mode !== 'white' && current.mode !== 'colour') return [];
    // Suggestions : la teinte (ou la température) à l'intensité actuelle du réglage.
    const suggestions = current.mode === 'white'
      ? SUGGESTED_WHITES.map((white, i) => ({favorite: {id: `sug-${i}`, name: white.name}, suggestion: true,
        look: {mode: 'white', brightness: current.brightness, kelvin: percentToKelvin(range, white.temperature)}}))
      : SUGGESTED_COLOURS.map((colour, i) => ({favorite: {id: `sug-${i}`, name: colour.name}, suggestion: true,
        look: {mode: 'colour', h: colour.h, s: colour.s, v: current.v}}));
    const favorites = state.favorites[current.mode] || [];
    return [...suggestions, ...favorites.map(favorite => ({
      favorite,
      look: current.mode === 'white'
        ? {mode: 'white', brightness: favorite.brightness, kelvin: percentToKelvin(range, favorite.temperature)}
        : {mode: 'colour', h: favorite.h, s: favorite.s, v: favorite.v},
    }))];
  }

  function renderFavorites() {
    const entries = favoritesOfMode();
    favoritesBox.hidden = entries.length === 0;
    favoritesList.replaceChildren(...entries.map(({favorite, look: favLook, suggestion}) => {
      const button = element('button', `favorite${suggestion ? ' is-suggestion' : ''}`);
      button.type = 'button';
      const swatch = element('span', 'favorite-swatch');
      const intensityValue = suggestion ? 100 : favLook.mode === 'white' ? favLook.brightness : favLook.v;
      swatch.style.setProperty('--swatch', lookRgb(favLook, range).join(' '));
      swatch.style.setProperty('--swatch-alpha', intensityAlpha(intensityValue));
      if (!suggestion) swatch.append(element('span', 'favorite-star', '★'));
      const caption = element('span', 'favorite-caption', suggestion ? (favorite.short || favorite.name) : percent(intensityValue));
      button.append(swatch, caption);
      button.dataset.id = favorite.id;
      button.setAttribute('aria-label', suggestion ? t('Appliquer la suggestion : {name}', {name: favorite.name.toLowerCase()}) : t('Appliquer le favori : {name}', {name: describeLook(favLook)}));
      button.title = describeLook(favLook);
      button.addEventListener('click', () => {
        // Même mode : on ne reconstruit pas la liste, le bouton touché garde le focus
        // (dans l'éditeur à blocs, perdre le focus fermerait la bulle).
        // Relu au moment du clic : une suggestion prend l'intensité du moment.
        const fresh = favoritesOfMode().find(item => item.favorite.id === favorite.id);
        current = normalizeLook(fresh ? fresh.look : favLook, range);
        paint();
        onChange({...current});
      });
      return button;
    }));
  }

  function paint() {
    const rgb = lookRgb(current, range).join(' ');
    root.style.setProperty('--light-base', rgb);
    root.style.setProperty('--hue-color', `hsl(${current.mode === 'colour' ? current.h : 0} 100% 50%)`);
    root.style.setProperty('--temperature-track', temperatureTrack());

    if (current.mode === 'music') {
      for (const input of ambianceInputs) input.checked = input.value === current.ambiance;
    } else if (current.mode === 'effect' || current.mode === 'drawing') {
      const value = current.mode === 'effect' ? `effect:${current.effect}` : `drawing:${current.id}`;
      for (const input of effectInputs) input.checked = input.value === value;
    } else if (current.mode === 'white') {
      brightness.set(current.brightness);
      temperature.set(current.kelvin);
    } else {
      intensity.set(current.v);
      hue.set(current.h);
      saturation.set(current.s);
    }
    for (const button of favoritesList.children) {
      const entry = favoritesOfMode().find(item => item.favorite.id === button.dataset.id);
      const same = entry && JSON.stringify(normalizeLook(entry.look, range)) === JSON.stringify(current);
      if (same) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function render() {
    const tab = current.mode === 'drawing' ? 'effect' : current.mode;
    for (const radio of radios) radio.checked = radio.value === tab;
    whitePanel.hidden = current.mode !== 'white';
    colourPanel.hidden = current.mode !== 'colour';
    effectPanel.hidden = tab !== 'effect';
    musicPanel.hidden = current.mode !== 'music';
    if (tab === 'effect') renderEffects();
    temperature.setRange(range.min, range.max, 10);
    scaleLow.textContent = t('Chaud, {kelvin} K', {kelvin: formatNumber.format(range.min)});
    scaleHigh.textContent = t('Froid, {kelvin} K', {kelvin: formatNumber.format(range.max)});
    renderFavorites();
    paint();
  }

  render();

  return {
    element: root,
    getLook: () => ({...current}),
    setLook(next) {
      current = normalizeLook(next, range);
      render();
    },
    setKelvin(next) {
      range = next;
      current = normalizeLook(current, range);
      render();
    },
    refresh: render,
  };
}
