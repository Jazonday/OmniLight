/*
 * Mise à niveau des programmes enregistrés par les versions précédentes.
 * Appliquée une fois au chargement de data/programs.json, et à chaque programme reçu
 * (une page restée ouverte sur une ancienne version peut encore en envoyer).
 * Chaque transformation ne touche que l'ancien format : l'appliquer deux fois ne change rien.
 *
 * Formulaire du mode simplifié :
 *   v0.3  « favori à appliquer »          → réglage copié du favori (action « look »)
 *   v0.3  soleil sans jour ni date        → tous les jours
 *   v0.4  jours d'alarme / de soleil      → « Répéter » sur un cycle de 1 semaine
 * Espace de travail des blocs :
 *   v0.3  « en blanc » / « en couleur »   → « Mettre … en »
 *   v0.4  « Tous les N semaines »         → « Cycle de N semaine(s) », même semaine de départ
 */

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const DEFAULT_KELVIN = {min: 2700, max: 6500};

// Version du fichier data/programs.json : 0 = simple liste (avant la v0.6).
export const PROGRAM_MIGRATIONS = [
  (saved, context) => ({programs: (Array.isArray(saved) ? saved : []).map(program => migrateProgram(program, context))}),
];

export function migrateProgram(program, context = {}) {
  if (!program || typeof program !== 'object' || Array.isArray(program)) return program;
  const result = {...program};
  if (result.simple && typeof result.simple === 'object') {
    result.simple = migrateSimple(structuredClone(result.simple), context);
  }
  if (result.workspace && typeof result.workspace === 'object') {
    result.workspace = migrateWorkspace(structuredClone(result.workspace), result.armedAt);
  }
  return result;
}

// ─── Mode simplifié ──────────────────────────────────────────────────────────

function migrateSimple(simple, {lights = [], favorites = {white: [], colour: []}}) {
  if (simple.alarm && typeof simple.alarm === 'object' && !simple.alarm.repeat) {
    simple.alarm.repeat = {weeks: 1, days: [Array.isArray(simple.alarm.days) ? simple.alarm.days : []]};
    delete simple.alarm.days;
  }
  if (simple.sun && typeof simple.sun === 'object' && !simple.sun.repeat) {
    let days = Array.isArray(simple.sun.days) ? simple.sun.days : [];
    // v0.3 : pas de date pour le soleil, et « aucun jour » voulait dire « tous les jours ».
    if (!('date' in simple.sun) && days.length === 0) days = ALL_DAYS;
    simple.sun.repeat = {weeks: 1, days: [days]};
    simple.sun.date = simple.sun.date || '';
    delete simple.sun.days;
  }
  if (simple.action === 'favorite') {
    simple.action = 'look';
    simple.look = lookFromFavorite(simple.favorite, simple.lamps, lights, favorites);
    delete simple.favorite;
  }
  return simple;
}

function kelvinRange(ids, lights) {
  const chosen = (Array.isArray(ids) && !ids.includes('*') ? lights.filter(light => ids.includes(light.id)) : lights).filter(light => light.kelvin);
  if (chosen.length === 0) return DEFAULT_KELVIN;
  return {min: Math.min(...chosen.map(light => light.kelvin.min)), max: Math.max(...chosen.map(light => light.kelvin.max))};
}

function lookFromFavorite(reference, lamps, lights, favorites) {
  const [mode, id] = String(reference || '').split(':');
  const favorite = favorites[mode]?.find(entry => entry.id === id);
  if (!favorite) return null;
  if (mode === 'white') {
    const range = kelvinRange(lamps, lights);
    const kelvin = Math.round((range.min + (favorite.temperature / 100) * (range.max - range.min)) / 10) * 10;
    return {mode: 'white', brightness: favorite.brightness, kelvin};
  }
  return {mode: 'colour', h: favorite.h, s: favorite.s, v: favorite.v};
}

// ─── Blocs ───────────────────────────────────────────────────────────────────

const pad = value => String(value).padStart(2, '0');

// Lundi de la semaine d'une date, en heure locale du hub, au format AAAA-MM-JJ.
function mondayOf(ms) {
  const date = new Date(ms);
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - ((date.getDay() + 6) % 7));
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
}

function migrateWorkspace(node, armedAt) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    node.forEach(item => migrateWorkspace(item, armedAt));
    return node;
  }
  if ((node.type === 'ml_white' || node.type === 'ml_colour') && node.fields !== undefined) {
    const f = node.fields || {};
    const look = node.type === 'ml_white'
      ? {mode: 'white', brightness: f.BRIGHTNESS ?? 70, kelvin: f.KELVIN ?? 3000}
      : {mode: 'colour', h: f.H ?? 275, s: f.S ?? 100, v: f.V ?? 100};
    node.type = 'ml_look';
    node.fields = {LOOK: look, FADE: f.FADE ?? 0, FADE_UNIT: f.FADE_UNIT ?? '1'};
  }
  if (node.type === 'ml_when_schedule' && node.fields) {
    const f = node.fields;
    if (f.UNIT === 'weeks') {
      const weeks = Math.min(4, Math.max(1, Math.round(Number(f.N) || 1)));
      const fields = {WEEKS: String(weeks), TIME: f.TIME ?? '07:00'};
      for (let w = 1; w <= weeks; w++) {
        for (let d = 1; d <= 7; d++) fields[`W${w}D${d}`] = w === 1 ? (f[`D${d}`] ?? true) : false;
      }
      node.type = 'ml_when_cycle';
      node.extraState = {weeks, anchor: mondayOf(armedAt || Date.now())};
      node.fields = fields;
    } else {
      delete f.UNIT;
    }
  }
  for (const value of Object.values(node)) migrateWorkspace(value, armedAt);
  return node;
}
