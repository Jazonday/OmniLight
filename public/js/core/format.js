import {lang, locale, t} from './i18n.js';
// Textes : nombres, pourcentages, jours de la semaine (lundi = 1).

export const formatNumber = new Intl.NumberFormat(locale);

export function percent(value) {
  return `${value} %`;
}

export const DAY_SHORT = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'].map(day => t(day));
export const DAY_LETTER = lang === 'fr' ? ['L', 'M', 'M', 'J', 'V', 'S', 'D'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
export const DAY_NAME = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map(day => t(day));

export function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return t('{list} et {last}', {list: names.slice(0, -1).join(', '), last: names[names.length - 1]});
}

export function formatDuration(seconds) {
  if (seconds < 60) return `${seconds} s`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}
