/*
 * Catalogue de la synchro musicale, commun au hub et à l'interface
 * (le hub l'importe, l'interface le charge depuis /shared/music.js).
 */

/*
 * description : texte de l'ambiance. Sur la fiche lampe, ses couleurs s'affichent en
 * pastilles SOUS la description — sauf si l'ambiance a un template, où {0}, {1}… (une
 * couleur chacune, avec un rôle) deviennent des pastilles dans le texte.
 * fullSpectrum : avec ses couleurs d'origine, l'ambiance parcourt presque tout le cercle des
 * couleurs ; la fiche montre alors une seule pastille arc-en-ciel, « Toutes les couleurs ».
 */
export const AMBIANCES = [
  {
    id: 'pulse', name: 'Pulsation sur les basses',
    description: 'Un éclat à chaque coup de grosse caisse. La couleur passe à la suivante sur les coups forts, au plus tard tous les 8 coups.',
    fullSpectrum: true,
  },
  {
    id: 'spectrum', name: 'Couleurs qui suivent le spectre',
    description: 'Une couleur pour les basses, une pour les médiums, une pour les aigus. L\'intensité suit le volume.',
    template: '{0} quand les basses dominent, {1} pour les médiums, {2} pour les aigus. L\'intensité suit le volume.',
  },
  {
    id: 'slow', name: 'Ambiance lente',
    description: 'La couleur glisse doucement d\'une teinte à l\'autre, l\'intensité respire avec la musique, du presque éteint au plein éclat.',
    fullSpectrum: true,
  },
];

export const AMBIANCE_IDS = AMBIANCES.map(ambiance => ambiance.id);

/*
 * Effets musicaux propres à la Cololight (v0.7.1) : une image entière (une couleur par LED)
 * envoyée environ 20 fois par seconde, au lieu d'une seule couleur. Rangés à part des
 * ambiances universelles ; seulement pour les lampes qui affichent des images (Cololight).
 */
export const COLOLIGHT_AMBIANCES = [
  {id: 'cl-spread', name: 'Spectre réparti', description: 'Chaque hexagone suit sa part du spectre, des basses (rouge, premier hexagone du câble) aux aigus (violet, dernier hexagone), en arc-en-ciel.'},
  {id: 'cl-wave', name: 'Vague sur les coups', description: 'La pulsation sur les basses en onde de choc : chaque coup de grosse caisse lance une vague du centre vers les bords. Mêmes couleurs que « Pulsation sur les basses ».'},
  {id: 'cl-vu', name: 'VU-mètre', description: 'La lampe se remplit de bas en haut avec le volume : vert en bas, jaune au milieu, rouge en haut. La crête reste un instant en haut.'},
];

export const COLOLIGHT_AMBIANCE_IDS = COLOLIGHT_AMBIANCES.map(ambiance => ambiance.id);
export const IMAGE_RATE = 20; // images par seconde pour les effets de la Cololight
export const isImageAmbiance = id => COLOLIGHT_AMBIANCE_IDS.includes(id);

/*
 * Couleurs des ambiances, réglables par lampe : une liste { h: teinte 0–360, s: saturation
 * 0–100 } (l'intensité, c'est l'ambiance qui la décide), ou ALL_COLOURS = « toutes les
 * couleurs » : tout le cercle des couleurs, sans liste (pulsation : teinte suivante à l'« angle
 * d'or », bien distincte ; ambiance lente : glisse en continu tout autour du cercle).
 * D'origine : toutes les couleurs pour la pulsation et l'ambiance lente, rouge / vert /
 * bleu-violet pour le spectre.
 */
export const ALL_COLOURS = 'all';
export const DEFAULT_COLOURS = {
  pulse: ALL_COLOURS,
  spectrum: [{h: 0, s: 100}, {h: 120, s: 100}, {h: 265, s: 100}],
  slow: ALL_COLOURS,
};


// Nombre de couleurs permis ; roles = nom de chaque couleur quand elles ont un rôle fixe ;
// all = « toutes les couleurs » permis.
export const COLOUR_RULES = {
  pulse: {min: 1, max: 8, all: true},
  spectrum: {min: 3, max: 3, roles: ['Basses', 'Médiums', 'Aigus']},
  slow: {min: 1, max: 8, all: true},
};

// Couleurs utilisées par une lampe pour une ambiance (les siennes, sinon celles d'origine).
export function ambianceColours(custom, id) {
  return (custom && custom[id]) || DEFAULT_COLOURS[id] || DEFAULT_COLOURS.pulse;
}

// Les couleurs sont-elles celles d'origine de l'ambiance ?
export function isDefaultColours(id, colours) {
  const defaults = DEFAULT_COLOURS[id];
  if (defaults === ALL_COLOURS || colours === ALL_COLOURS) return defaults === colours;
  return Boolean(defaults) && Array.isArray(colours) && colours.length === defaults.length
    && colours.every((colour, i) => colour.h === defaults[i].h && colour.s === defaults[i].s);
}

// Deux réglages de couleurs identiques ? (« toutes les couleurs » ou mêmes listes)
export function sameColours(a, b) {
  if (a === ALL_COLOURS || b === ALL_COLOURS) return a === b;
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((colour, i) => colour.h === b[i].h && colour.s === b[i].s);
}

// Message d'erreur, ou null si la liste convient à l'ambiance.
export function validateColours(id, colours) {
  const rule = COLOUR_RULES[id];
  if (!rule) return `"ambiance" doit valoir ${AMBIANCE_IDS.join(', ')}.`;
  if (colours === ALL_COLOURS) return rule.all ? null : 'Cette ambiance a une couleur par rôle : « toutes les couleurs » n\'a pas de sens ici.';
  if (!Array.isArray(colours)) return '"colours" doit être une liste de couleurs { h, s } ou "all".';
  if (colours.length < rule.min || colours.length > rule.max) {
    return rule.min === rule.max ? `Il faut ${rule.min} couleurs.` : `Il faut de ${rule.min} à ${rule.max} couleurs.`;
  }
  for (const colour of colours) {
    const h = colour?.h, s = colour?.s;
    if (typeof h !== 'number' || !Number.isFinite(h) || h < 0 || h > 360) return 'Teinte attendue entre 0 et 360.';
    if (typeof s !== 'number' || !Number.isFinite(s) || s < 0 || s > 100) return 'Saturation attendue entre 0 et 100.';
  }
  return null;
}

// Mélange de deux couleurs (t de 0 à 1), la teinte par le plus court chemin sur le cercle.
export function blendColours(a, b, t) {
  const delta = ((((b.h - a.h) % 360) + 540) % 360) - 180;
  return {h: (((a.h + delta * t) % 360) + 360) % 360, s: a.s + (b.s - a.s) * t};
}

// Façons d'envoyer les couleurs aux ampoules Tuya pendant la musique.
// Vitesses par défaut d'après les essais du 5 novembre 2026 sur les AISIRER :
// DP 24 fluide jusqu'à 10/s (l'ampoule plafonne vers 13), DP 27 vers 6–8, DP 28 vers 8–10.
export const METHODS = [
  {id: 'colour', label: 'Couleur · DP 24', name: 'Couleur (DP 24)', defaultRate: 10},
  {id: 'music', label: 'Musique · DP 27', name: 'Musique (DP 27)', defaultRate: 6},
  {id: 'realtime', label: 'Temps réel · DP 28', name: 'Temps réel (DP 28)', defaultRate: 8},
];

export const METHOD_IDS = METHODS.map(method => method.id);

// Vitesses proposées (changements par seconde), pour l'essai et le réglage des lampes.
// Plafond à 10 : de la marge sous la limite des ampoules, et prudence pour les personnes
// sensibles aux lumières clignotantes.
export const RATES = [2, 4, 6, 8, 10];
export const MAX_RATE = RATES[RATES.length - 1];

export function ambianceName(id) {
  return [...AMBIANCES, ...COLOLIGHT_AMBIANCES].find(ambiance => ambiance.id === id)?.name || id;
}
