import {pad} from './dom.js';
import {state} from './state.js';
import {locale, t} from './i18n.js';

/*
 * Heures et dates « du hub » : les programmes se déclenchent dans le fuseau du hub,
 * quel que soit l'appareil qui affiche. Toujours sur 24 h.
 */

export function hubParts(ms) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: state.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = type => Number(parts.find(part => part.type === type).value);
  return {y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute')};
}

const isoOf = date => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

// « Maintenant » chez le hub, au format AAAA-MM-JJ HH:MM (comparable comme du texte).
export function hubNow() {
  const p = hubParts(Date.now());
  return {date: `${p.y}-${pad(p.m)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.min)}`, parts: p};
}

// Lundi de la semaine en cours chez le hub, décalé de `weeks` semaines.
export function hubMonday(weeks = 0) {
  const p = hubParts(Date.now());
  const today = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const weekday = (today.getUTCDay() + 6) % 7; // 0 = lundi
  return isoOf(new Date(Date.UTC(p.y, p.m - 1, p.d - weekday + 7 * weeks)));
}

// Cycle de semaines : ancre = lundi de la semaine 1.
// « Cette semaine est la semaine X » ↔ ancre.
export function cycleAnchor(current) {
  return hubMonday(-(current - 1));
}

export function cycleCurrent(anchor, weeks) {
  if (!anchor) return 1;
  const [y, m, d] = anchor.split('-').map(Number);
  const [ty, tm, td] = hubMonday().split('-').map(Number);
  const diff = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(y, m - 1, d)) / (7 * 86400000));
  return ((diff % weeks) + weeks) % weeks + 1;
}

// ─── Textes ──────────────────────────────────────────────────────────────────

export function formatClock(ms) {
  return new Date(ms).toLocaleTimeString(locale, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: state.timezone});
}

function dayDiff(aMs, bMs) {
  const day = ms => {
    const p = hubParts(ms);
    return Date.UTC(p.y, p.m - 1, p.d);
  };
  return Math.round((day(bMs) - day(aMs)) / 86400000);
}

// « dans 12 min », « demain à 07:00 », « sam. 8 nov. à 07:00 »
export function formatWhen(ms) {
  const now = Date.now();
  const diff = ms - now;
  if (diff < 60 * 60 * 1000) {
    return t('dans {n} min', {n: Math.max(1, Math.round(diff / 60000))});
  }
  const days = dayDiff(now, ms);
  if (days === 0) return t('aujourd\'hui à {time}', {time: formatClock(ms)});
  if (days === 1) return t('demain à {time}', {time: formatClock(ms)});
  const date = new Date(ms).toLocaleDateString(locale, {weekday: 'short', day: 'numeric', month: 'short', timeZone: state.timezone});
  return t('{date} à {time}', {date, time: formatClock(ms)});
}
