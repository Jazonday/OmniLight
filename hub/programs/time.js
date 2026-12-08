/*
 * Calcul des prochaines exécutions, en heure locale du hub (changements d'heure compris).
 * Jours : 1 = lundi … 7 = dimanche.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const isoDay = date => ((date.getDay() + 6) % 7) + 1;

function parseTime(text) {
  const [h, m] = text.split(':').map(Number);
  return {h, m};
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function atTime(day, text) {
  const {h, m} = parseTime(text);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0);
}

// Nombre de jours calendaires entre deux dates (insensible aux changements d'heure).
function daysBetween(a, b) {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY);
}

function dayAllowed(days, date) {
  if (typeof days === 'function') return days(date);
  return !days || days.length === 0 || days.includes(isoDay(date));
}

// Cycle de semaines : quelle semaine du cycle (0 = semaine 1) tombe à cette date ?
function cycleWeek(cycle, date) {
  const [y, m, d] = cycle.anchor.split('-').map(Number);
  const weeks = Math.floor(daysBetween(new Date(y, m - 1, d), date) / 7);
  return ((weeks % cycle.weeks) + cycle.weeks) % cycle.weeks;
}

function cycleAllows(cycle, date) {
  return cycle.days[cycleWeek(cycle, date)].includes(isoDay(date));
}

// ─── Soleil ──────────────────────────────────────────────────────────────────
// Algorithme de l'Almanac for Computers (précision de l'ordre de la minute).

const rad = deg => (deg * Math.PI) / 180;
const deg = r => (r * 180) / Math.PI;
const wrap = (value, max) => ((value % max) + max) % max;

function sunTime(day, location, event) {
  const {latitude, longitude} = location;
  const rising = event === 'sunrise';
  const start = Date.UTC(day.getFullYear(), 0, 0);
  const n = Math.round((Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) - start) / DAY);

  const lngHour = longitude / 15;
  const t = n + ((rising ? 6 : 18) - lngHour) / 24;
  const meanAnomaly = 0.9856 * t - 3.289;
  const trueLong = wrap(meanAnomaly + 1.916 * Math.sin(rad(meanAnomaly)) + 0.020 * Math.sin(rad(2 * meanAnomaly)) + 282.634, 360);

  let rightAsc = wrap(deg(Math.atan(0.91764 * Math.tan(rad(trueLong)))), 360);
  rightAsc += Math.floor(trueLong / 90) * 90 - Math.floor(rightAsc / 90) * 90;
  rightAsc /= 15;

  const sinDec = 0.39782 * Math.sin(rad(trueLong));
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(rad(90.833)) - sinDec * Math.sin(rad(latitude))) / (cosDec * Math.cos(rad(latitude)));
  if (cosH > 1 || cosH < -1) {
    return null; // pas de lever ou de coucher ce jour-là (régions polaires)
  }

  const hourAngle = (rising ? 360 - deg(Math.acos(cosH)) : deg(Math.acos(cosH))) / 15;
  const localMean = hourAngle + rightAsc - 0.06571 * t - 6.622;
  const ut = wrap(localMean - lngHour, 24);
  return Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) + ut * HOUR;
}

function isDaylight(nowMs, location) {
  const today = startOfDay(new Date(nowMs));
  const rise = sunTime(today, location, 'sunrise');
  const set = sunTime(today, location, 'sunset');
  if (rise === null || set === null) {
    return false;
  }
  return nowMs >= rise && nowMs < set;
}

function nextSun(event, offsetMinutes, nowMs, location, days) {
  const today = startOfDay(new Date(nowMs));
  for (let i = 0; i < 400; i++) {
    const day = addDays(today, i);
    if (!dayAllowed(days, day)) continue;
    const base = sunTime(day, location, event);
    if (base === null) continue;
    const at = base + offsetMinutes * MINUTE;
    if (at > nowMs) return at;
  }
  return null;
}

function nextTimeOfDay(text, nowMs) {
  const now = new Date(nowMs);
  let at = atTime(now, text);
  if (at.getTime() <= nowMs) {
    at = atTime(addDays(now, 1), text);
  }
  return at.getTime();
}

// ─── Déclencheurs horaires ───────────────────────────────────────────────────

/*
 * Prochaine exécution d'un déclencheur après `nowMs`, ou null.
 * `anchorMs` : moment où le programme a été activé (point de départ des intervalles).
 */
function nextFire(trigger, nowMs, {anchorMs, location}) {
  switch (trigger.type) {
    case 'at': {
      const [y, mo, d] = trigger.date.split('-').map(Number);
      const {h, m} = parseTime(trigger.time);
      const at = new Date(y, mo - 1, d, h, m, 0, 0).getTime();
      return at > nowMs ? at : null;
    }

    case 'timer': {
      const at = anchorMs + trigger.seconds * 1000;
      return at > nowMs ? at : null;
    }

    case 'every':
      return nextEvery(trigger, nowMs, anchorMs);

    case 'sun': {
      if (!location) return null;
      if (trigger.date) {
        const [y, mo, d] = trigger.date.split('-').map(Number);
        const base = sunTime(new Date(y, mo - 1, d), location, trigger.event);
        if (base === null) return null;
        const at = base + trigger.offset * MINUTE;
        return at > nowMs ? at : null;
      }
      const days = trigger.cycle ? date => cycleAllows(trigger.cycle, date) : trigger.days;
      return nextSun(trigger.event, trigger.offset, nowMs, location, days);
    }

    case 'cycle': {
      const today = startOfDay(new Date(nowMs));
      for (let i = 0; i <= 7 * trigger.weeks + 7; i++) {
        const day = addDays(today, i);
        if (!cycleAllows(trigger, day)) continue;
        const at = atTime(day, trigger.time).getTime();
        if (at > nowMs) return at;
      }
      return null;
    }

    default:
      return null; // déclencheurs par événement
  }
}

function nextEvery(trigger, nowMs, anchorMs) {
  const {n, unit, days} = trigger;

  if (unit === 'minutes' || unit === 'hours') {
    const step = n * (unit === 'minutes' ? MINUTE : HOUR);
    let at = anchorMs + (Math.floor((nowMs - anchorMs) / step) + 1) * step;
    for (let i = 0; i < 100000; i++, at += step) {
      if (dayAllowed(days, new Date(at))) return at;
    }
    return null;
  }

  const anchor = new Date(anchorMs);
  const today = startOfDay(new Date(nowMs));

  if (unit === 'days') {
    for (let i = 0; i <= 366 * n + 7; i++) {
      const day = addDays(today, i);
      const since = daysBetween(anchor, day);
      if (since < 0 || since % n !== 0 || !dayAllowed(days, day)) continue;
      const at = atTime(day, trigger.time).getTime();
      if (at > nowMs) return at;
    }
    return null;
  }

  if (unit === 'weeks') {
    const weekStart = addDays(startOfDay(anchor), -(isoDay(anchor) - 1));
    const allowed = days && days.length > 0 ? days : [isoDay(anchor)];
    for (let i = 0; i <= 7 * n * 2 + 14; i++) {
      const day = addDays(today, i);
      const weeks = Math.floor(daysBetween(weekStart, day) / 7);
      if (weeks < 0 || weeks % n !== 0 || !allowed.includes(isoDay(day))) continue;
      const at = atTime(day, trigger.time).getTime();
      if (at > nowMs) return at;
    }
    return null;
  }

  return null;
}

function inTimeRange(nowMs, from, to) {
  const now = new Date(nowMs);
  const minutes = now.getHours() * 60 + now.getMinutes();
  const a = parseTime(from);
  const b = parseTime(to);
  const start = a.h * 60 + a.m;
  const end = b.h * 60 + b.m;
  // Une plage qui passe minuit (22:00 → 06:00) est gérée.
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

export {isoDay, nextFire, nextSun, nextTimeOfDay, isDaylight, inTimeRange, sunTime, cycleWeek};
