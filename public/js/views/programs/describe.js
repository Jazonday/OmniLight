import {ambianceName} from '/shared/music.js';
import {DAY_SHORT, formatDuration, formatNumber, joinNames} from '../../core/format.js';
import {formatClock, formatWhen} from '../../core/hub-time.js';
import {lampName} from '../../core/lights.js';
import {state} from '../../core/state.js';
import {effectName} from '../../components/look-editor.js';
import {t as tr, tHub, tn} from '../../core/i18n.js';

// Nom d'un dessin de Cololight (création ou dessin natif) d'après son id.
function drawingName(id) {
  for (const light of state.lights.values()) {
    const found = [...(light.nativeDrawings || []), ...(light.creations || [])].find(item => item.id === id);
    if (found) return found.name;
  }
  return tr('introuvable');
}

// Programmes décrits en mots (français ou anglais, i18n) : déclencheur, action, état.

function describeDays(days) {
  if (!days || days.length === 0 || days.length === 7) return tr('tous les jours');
  if (days.join() === '1,2,3,4,5') return tr('en semaine');
  if (days.join() === '6,7') return tr('le week-end');
  return joinNames(days.map(day => DAY_SHORT[day - 1]));
}

// time : l'heure, placée avant la parenthèse (« cycle de 2 semaines à 21:45 (S1 : …) »).
function describeCycle(cycle, time) {
  const weeks = cycle.days.map((days, i) => tr('S{n} : {days}', {n: i + 1, days: days.length ? describeDays(days) : tr('repos')})).join(tr(' ; '));
  return time
    ? tr('cycle de {n} semaines à {time} ({weeks})', {n: cycle.weeks, time, weeks})
    : tr('cycle de {n} semaines ({weeks})', {n: cycle.weeks, weeks});
}

function describeTargets(targets) {
  if (targets.includes('*')) return tr('toutes les lampes');
  return joinNames(targets.map(lampName));
}

export function describeTrigger(t) {
  switch (t.type) {
    case 'at': {
      const [y, m, d] = t.date.split('-');
      return tr('Le {date} à {time}', {date: `${d}/${m}/${y}`, time: t.time});
    }
    case 'timer':
      return tr('Minuteur de {duration}', {duration: formatDuration(t.seconds)});
    case 'every': {
      if (t.unit === 'minutes') return t.n === 1 ? tr('Toutes les minutes') : tr('Toutes les {n} minutes', {n: t.n});
      if (t.unit === 'hours') return t.n === 1 ? tr('Toutes les heures') : tr('Toutes les {n} heures', {n: t.n});
      if (t.unit === 'days') return t.n === 1 ? tr('Tous les jours à {time}', {time: t.time}) : tr('Tous les {n} jours à {time}', {n: t.n, time: t.time});
      const days = describeDays(t.days);
      const when = tr('{days} à {time}', {days: `${days.charAt(0).toUpperCase()}${days.slice(1)}`, time: t.time});
      return t.n === 1 ? when : tr('Toutes les {n} semaines, {days} à {time}', {n: t.n, days, time: t.time});
    }
    case 'sun': {
      const event = tr(t.once
        ? (t.event === 'sunrise' ? 'prochain lever du soleil' : 'prochain coucher du soleil')
        : (t.event === 'sunrise' ? 'lever du soleil' : 'coucher du soleil'));
      const text = t.offset === 0
        ? tr('au {event}', {event})
        : tr(t.offset < 0 ? '{n} min avant le {event}' : '{n} min après le {event}', {n: Math.abs(t.offset), event});
      if (t.date) {
        const [y, m, d] = t.date.split('-');
        return tr('Le {date}, {text}', {date: `${d}/${m}/${y}`, text});
      }
      let days = !t.once && t.days && t.days.length > 0 && t.days.length < 7 ? `, ${describeDays(t.days)}` : '';
      if (t.cycle) days = `, ${describeCycle(t.cycle)}`;
      return `${text.charAt(0).toUpperCase()}${text.slice(1)}${days}`;
    }
    case 'cycle': {
      const text = describeCycle(t, t.time);
      return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
    }
    case 'lamp': {
      const events = {on: 'Quand {lamp} s\'allume', off: 'Quand {lamp} s\'éteint', offline: 'Quand {lamp} passe hors ligne', online: 'Quand {lamp} revient en ligne'};
      return tr(events[t.event], {lamp: lampName(t.lamp)});
    }
    case 'signal':
      return tr('Quand le signal « {name} » est reçu', {name: t.name});
    case 'manual':
      return tr('Lancement manuel');
    default:
      return '';
  }
}

function describeStep(step) {
  const fade = step.fade ? tr(', fondu de {duration}', {duration: formatDuration(step.fade)}) : '';
  const targets = step.targets ? describeTargets(step.targets) : '';
  switch (step.type) {
    case 'power':
      return tr(step.on === true ? 'allumer {targets}' : step.on === false ? 'éteindre {targets}' : 'inverser {targets}', {targets}) + fade;
    case 'favorite':
      return tr('favori sur {targets}', {targets}) + fade;
    case 'white':
      return tr('blanc {value} %, {kelvin} K sur {targets}', {value: step.brightness, kelvin: formatNumber.format(step.kelvin), targets}) + fade;
    case 'colour':
      return tr('couleur (teinte {h}°, {value} %) sur {targets}', {h: step.h, value: step.v, targets}) + fade;
    case 'music':
      return tr('musique ({name}) sur {targets}', {name: tr(ambianceName(step.ambiance)).toLowerCase(), targets});
    case 'effect':
      return tr('effet « {name} » sur {targets}', {name: effectName(step.effect), targets});
    case 'drawing':
      return tr('dessin « {name} » sur {targets}', {name: drawingName(step.id), targets});
    default:
      return '';
  }
}

export function describeProgram(program) {
  if (program.scripts.length === 0) return tr('Aucun déclencheur');
  const [first] = program.scripts;
  if (program.editor === 'simple') {
    return tr('{trigger} : {step}', {trigger: describeTrigger(first.trigger), step: describeStep(first.steps[0] || {})});
  }
  const others = program.scripts.length - 1;
  return describeTrigger(first.trigger) + (others > 0 ? tn(', et {n} autre déclencheur', ', et {n} autres déclencheurs', others) : '');
}

export function describeStatus(program) {
  const status = program.status;
  if (status.running) return tr(status.test ? 'Essai en cours depuis {time}' : 'En cours depuis {time}', {time: formatClock(status.runningSince)});
  if (typeof status.test === 'number') return tr('Essai terminé : les lampes reviennent à leur état d\'avant dans 5 s');
  if (status.lastError) return tHub(status.lastError);
  if (!program.enabled) return tr('Désactivé');
  if (status.nextRun) return tr('Prochain : {when}', {when: formatWhen(status.nextRun)});
  const triggers = program.scripts.map(script => script.trigger.type);
  if (triggers.length > 0 && triggers.every(type => type === 'manual')) return tr('Se lance à la demande');
  return tr('En attente d\'un événement');
}

// Résumé affiché sur la liste des lampes.
export function describePrograms() {
  const programs = state.programs;
  if (programs.length === 0) return tr('Aucun programme');
  const running = programs.filter(program => program.status.running).length;
  if (running > 0) return tr('{n} en cours', {n: running});
  const next = programs.map(program => program.status.nextRun).filter(Boolean).sort((a, b) => a - b)[0];
  if (next) return tr('Prochain : {when}', {when: formatWhen(next)});
  return tn('{n} programme', '{n} programmes', programs.length);
}
