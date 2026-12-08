import {ambianceName} from '/shared/music.js';
import {request} from './api.js';
import {NEUTRAL, hsvToRgb, intensityAlpha, temperatureRgb} from './colors.js';
import {clamp, toast} from './dom.js';
import {formatNumber, percent} from './format.js';
import {render} from './router.js';
import {state} from './state.js';
import {t} from './i18n.js';

/*
 * Lampes : état affiché, envoi des réglages, textes.
 *
 * Pendant qu'un curseur bouge, les réglages partent au plus toutes les 150 ms, et l'écran
 * montre ce que tu règles (pas ce que le hub renvoie) pendant 1,5 s.
 */

const SEND_INTERVAL_MS = 150;     // rythme maximal d'envoi pendant qu'un curseur bouge
const LOCAL_EDIT_HOLD_MS = 1500;  // durée pendant laquelle tes réglages priment sur le hub

const overlays = new Map(); // réglages locaux pas encore confirmés par le hub
const outgoing = new Map(); // réglages en attente d'envoi

// ─── Kelvins ─────────────────────────────────────────────────────────────────

// Conversion linéaire entre l'échelle Tuya (0–100) et la plage en kelvins de la lampe.
export function toKelvin(light, temperature = light.temperature) {
  const {min, max} = light.kelvin;
  return Math.round((min + (temperature / 100) * (max - min)) / 10) * 10;
}

export function fromKelvin(light, kelvin) {
  const {min, max} = light.kelvin;
  return Math.round(clamp(((kelvin - min) / (max - min)) * 100, 0, 100) * 10) / 10;
}

export function kelvinText(light, temperature) {
  return `${formatNumber.format(toKelvin(light, temperature))} K`;
}

// ─── Apparence et textes ─────────────────────────────────────────────────────

export function appearance(light) {
  let rgb = NEUTRAL;
  let intensity = 80;

  if (light.mode === 'white') {
    rgb = temperatureRgb(light.temperature);
    intensity = light.brightness;
  } else if (light.mode === 'colour') {
    rgb = hsvToRgb(light.color.h, light.color.s, 100);
    intensity = light.color.v;
  }

  let status = 'on';
  if (!light.online) {
    status = 'offline';
  } else if (!light.on) {
    status = 'off';
  }

  return {status, rgb: rgb.join(' '), alpha: intensityAlpha(intensity)};
}

/*
 * Lampe injoignable : le bouton ↻ (liste et fiche) remplace l'ampoule. Pendant les essais du
 * hub, il tourne et ne fait rien ; après le 5e, il relance une série d'essais.
 */
export function paintRetry(button, light) {
  const offline = !light.online;
  button.hidden = !offline;
  if (!offline) return;
  const gaveUp = Boolean(light.reconnect?.gaveUp);
  button.disabled = !gaveUp;
  button.classList.toggle('trying', !gaveUp);
  button.title = gaveUp ? t('Réessayer de se connecter') : t('Reconnexion en cours…');
  button.setAttribute('aria-label', gaveUp ? t('Réessayer de joindre {name}', {name: light.name}) : t('Reconnexion à {name} en cours', {name: light.name}));
}

export async function retryLight(id) {
  try {
    await request('POST', `/api/lights/${encodeURIComponent(id)}/reconnect`);
  } catch (error) {
    toast(error.message);
  }
}

export function statusText(light, long = false) {
  if (!light.online) {
    const retry = light.reconnect;
    if (retry?.gaveUp) {
      return long
        ? t('Injoignable après {n} essais. Vérifie qu\'elle est sous tension, puis touche ↻ pour réessayer.', {n: retry.tries})
        : t('Injoignable · toucher pour réessayer');
    }
    const progress = retry?.attempt ? t('Reconnexion… essai {n} sur {tries}', {n: retry.attempt, tries: retry.tries}) : t('Reconnexion…');
    return long ? t('Hors ligne. {progress}', {progress}) : progress;
  }
  if (light.music) {
    if (!light.on) return t('Éteinte, en mode Musique');
    const name = t(ambianceName(light.music.ambiance)).toLowerCase();
    return light.music.playing ? t('Musique, {name}', {name}) : t('Musique, {name}, en attente du son', {name});
  }
  if (!light.on) {
    return t('Éteinte');
  }
  switch (light.mode) {
    case 'white':
      return light.kelvin
        ? t('Blanc, {value}, {kelvin}', {value: percent(light.brightness), kelvin: kelvinText(light)})
        : t('Blanc, {value}', {value: percent(light.brightness)});
    case 'colour': return t('Couleur, {value}', {value: percent(light.color.v)});
    case 'scene': return t('Scène');
    case 'music': return t('Musique');
    default: return t('Allumée');
  }
}

// ─── État affiché = état du hub + réglages locaux récents ────────────────────

function mergePatch(base, next) {
  const merged = {...base, ...next};
  if (base.color || next.color) {
    merged.color = {...base.color, ...next.color};
  }
  // Le dernier réglage décide du mode.
  if (next.mode === undefined) {
    if (next.color !== undefined) {
      merged.mode = 'colour';
    } else if (next.brightness !== undefined || next.temperature !== undefined) {
      merged.mode = 'white';
    } else if (next.effect !== undefined) {
      merged.mode = 'effect';
    } else if (next.drawing !== undefined) {
      merged.mode = 'drawing';
    }
  }
  return merged;
}

function applyPatch(light, patch) {
  const result = {...light, color: {...light.color}};
  if (patch.brightness !== undefined || patch.temperature !== undefined) result.mode = 'white';
  if (patch.color !== undefined) result.mode = 'colour';
  if (patch.mode !== undefined) result.mode = patch.mode;
  if (patch.on !== undefined) result.on = patch.on;
  if (patch.brightness !== undefined) result.brightness = patch.brightness;
  if (patch.temperature !== undefined) result.temperature = patch.temperature;
  if (patch.color !== undefined) Object.assign(result.color, patch.color);
  return result;
}

export function displayed(id) {
  const light = state.lights.get(id);
  if (!light) {
    return null;
  }
  const overlay = overlays.get(id);
  if (overlay && overlay.until > Date.now() && light.online) {
    return applyPatch(light, overlay.patch);
  }
  return light;
}

// Oublie les réglages locaux récents d'une lampe (ex. un effet touché juste avant) : un
// changement fait autrement (afficher une création) doit se voir tout de suite.
export function dropLocalEdits(id) {
  const overlay = overlays.get(id);
  if (!overlay) return;
  clearTimeout(overlay.timer);
  overlays.delete(id);
}

// ─── Envoi des réglages ──────────────────────────────────────────────────────

export function queueSend(id, patch, immediate = false) {
  const light = displayed(id);
  if (!light || !light.online) {
    return;
  }

  // Régler une lampe éteinte l'allume.
  if (patch.on === undefined && !light.on) {
    patch = {...patch, on: true};
  }

  const overlay = overlays.get(id) || {patch: {}, until: 0, timer: null};
  overlay.patch = mergePatch(overlay.patch, patch);
  overlay.until = Date.now() + LOCAL_EDIT_HOLD_MS;
  clearTimeout(overlay.timer);
  overlay.timer = setTimeout(() => {
    overlays.delete(id);
    render();
  }, LOCAL_EDIT_HOLD_MS + 20);
  overlays.set(id, overlay);

  const out = outgoing.get(id) || {patch: {}, timer: null, last: 0};
  out.patch = mergePatch(out.patch, patch);
  outgoing.set(id, out);

  if (immediate) {
    flush(id);
  } else if (!out.timer) {
    const wait = Math.max(0, SEND_INTERVAL_MS - (Date.now() - out.last));
    out.timer = setTimeout(() => flush(id), wait);
  }

  render();
}

async function flush(id) {
  const out = outgoing.get(id);
  if (!out) {
    return;
  }
  clearTimeout(out.timer);
  out.timer = null;
  if (Object.keys(out.patch).length === 0) {
    return;
  }

  const patch = out.patch;
  out.patch = {};
  out.last = Date.now();

  try {
    await request('PATCH', `/api/lights/${encodeURIComponent(id)}`, patch);
  } catch (error) {
    const name = state.lights.get(id)?.name || t('La lampe');
    toast(error.message.startsWith(name) ? error.message : t('{name} : {message}', {name, message: error.message}));
    const overlay = overlays.get(id);
    if (overlay) {
      clearTimeout(overlay.timer);
      overlays.delete(id);
    }
    render();
  }
}

export function lampName(id) {
  return state.lights.get(id)?.name || id;
}
