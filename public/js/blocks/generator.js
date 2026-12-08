import {NONE} from './options.js';
import {t} from '../core/i18n.js';

/*
 * Conversion de l'espace de travail en « scripts » que le hub exécute
 * (voir hub/programs/schema.js). Un bloc mal rempli lève BlockError, montré à l'écran.
 */

const TRIGGERS = new Set(['ml_when_manual', 'ml_when_at', 'ml_when_interval', 'ml_when_schedule', 'ml_when_cycle', 'ml_when_sun', 'ml_when_lamp', 'ml_when_signal']);

export class BlockError extends Error {
  constructor(block, message) {
    super(message);
    this.block = block;
  }
}

const num = (block, field) => Number(block.getFieldValue(field));
const toIsoDate = text => {
  const [d, m, y] = text.split('/');
  return `${y}-${m}-${d}`;
};
const checkedDays = block => [1, 2, 3, 4, 5, 6, 7].filter(day => block.getFieldValue(`D${day}`) === 'TRUE');

function lampValue(block) {
  const id = block.getFieldValue('LAMP');
  if (!id || id === NONE) throw new BlockError(block, t('Choisis une lampe.'));
  return id;
}

export function targets(block, input) {
  const target = block.getInputTargetBlock(input);
  if (!target) throw new BlockError(block, t('Branche une lampe dans ce bloc (catégorie Appareils).'));
  if (target.type === 'ml_all') return ['*'];
  if (target.type === 'ml_lamp') return [lampValue(target)];
  if (target.type === 'ml_devices_and') {
    return [...new Set([...targets(target, 'A'), ...targets(target, 'B')])];
  }
  throw new BlockError(target, t('Bloc d\'appareil inconnu.'));
}

function fade(block) {
  return Math.min(6 * 3600, Math.round(num(block, 'FADE') * Number(block.getFieldValue('FADE_UNIT'))));
}

function seconds(block) {
  const value = Math.round(num(block, 'N') * Number(block.getFieldValue('UNIT')));
  if (value < 1) throw new BlockError(block, t('La durée doit être d\'au moins une seconde.'));
  return value;
}

function trigger(block) {
  switch (block.type) {
    case 'ml_when_manual':
      return {type: 'manual'};
    case 'ml_when_at': {
      const date = toIsoDate(block.getFieldValue('DATE'));
      const time = block.getFieldValue('TIME');
      const [y, m, d] = date.split('-').map(Number);
      const [h, min] = time.split(':').map(Number);
      if (new Date(y, m - 1, d, h, min) <= new Date()) throw new BlockError(block, t('Cette date et cette heure sont déjà passées.'));
      return {type: 'at', date, time};
    }
    case 'ml_when_interval':
      return {type: 'every', n: num(block, 'N'), unit: block.getFieldValue('UNIT'), days: []};
    case 'ml_when_schedule': {
      const days = checkedDays(block);
      if (days.length === 0) throw new BlockError(block, t('Coche au moins un jour.'));
      return {type: 'every', n: num(block, 'N'), unit: 'days', time: block.getFieldValue('TIME'), days: days.length === 7 ? [] : days};
    }
    case 'ml_when_cycle': {
      const weeks = block.weeks;
      const days = Array.from({length: weeks}, (_, i) => [1, 2, 3, 4, 5, 6, 7].filter(d => block.getFieldValue(`W${i + 1}D${d}`) === 'TRUE'));
      if (days.every(list => list.length === 0)) throw new BlockError(block, t('Coche au moins un jour dans le cycle.'));
      return {type: 'cycle', time: block.getFieldValue('TIME'), weeks, days, anchor: block.anchor};
    }
    case 'ml_when_sun':
      return {type: 'sun', event: block.getFieldValue('EVENT'), offset: num(block, 'OFFSET'), days: []};
    case 'ml_when_lamp':
      return {type: 'lamp', lamp: lampValue(block), event: block.getFieldValue('EVENT')};
    case 'ml_when_signal':
      return {type: 'signal', name: signalName(block)};
    default:
      throw new BlockError(block, t('Déclencheur inconnu.'));
  }
}

function signalName(block) {
  const name = String(block.getFieldValue('NAME')).trim();
  if (!name) throw new BlockError(block, t('Donne un nom au signal.'));
  return name.slice(0, 40);
}

function until(block, input) {
  const target = block.getInputTargetBlock(input);
  if (!target) throw new BlockError(block, t('Branche une durée, une heure ou une condition dans « Attendre ».'));
  switch (target.type) {
    case 'ml_duration':
      return {type: 'duration', seconds: seconds(target)};
    case 'ml_until_time':
      return {type: 'time', time: target.getFieldValue('TIME')};
    case 'ml_until_sun':
      return {type: 'sun', event: target.getFieldValue('EVENT'), offset: num(target, 'OFFSET')};
    default:
      return {type: 'cond', cond: cond(target)};
  }
}

function condInput(block, input) {
  const target = block.getInputTargetBlock(input);
  if (!target) throw new BlockError(block, t('Branche une condition (catégorie Conditions).'));
  return cond(target);
}

function cond(block) {
  switch (block.type) {
    case 'ml_lamp_is':
      return {type: 'lamp', lamp: lampValue(block), state: block.getFieldValue('STATE')};
    case 'ml_lamp_changes':
      return {type: 'lampChange', lamp: lampValue(block)};
    case 'ml_signal_received':
      return {type: 'signal', name: signalName(block)};
    case 'ml_daylight':
      return {type: 'daylight', value: block.getFieldValue('VALUE')};
    case 'ml_between':
      return {type: 'between', from: block.getFieldValue('FROM'), to: block.getFieldValue('TO')};
    case 'ml_weekday': {
      const days = checkedDays(block);
      if (days.length === 0) throw new BlockError(block, t('Coche au moins un jour.'));
      return {type: 'weekday', days};
    }
    case 'ml_and':
    case 'ml_or':
      return {type: block.type === 'ml_and' ? 'and' : 'or', a: condInput(block, 'A'), b: condInput(block, 'B')};
    case 'ml_not':
      return {type: 'not', a: condInput(block, 'A')};
    default:
      throw new BlockError(block, t('Ce bloc n\'est pas une condition.'));
  }
}

function chain(block) {
  const steps = [];
  for (let current = block; current; current = current.getNextBlock()) {
    if (current.isEnabled()) steps.push(step(current));
  }
  return steps;
}

function step(block) {
  switch (block.type) {
    case 'ml_power': {
      const action = block.getFieldValue('ACTION');
      return {type: 'power', on: action === 'toggle' ? 'toggle' : action === 'on', targets: targets(block, 'TARGETS'), fade: fade(block)};
    }
    case 'ml_look': {
      const look = block.getFieldValue('LOOK');
      if (look.mode === 'music') return {type: 'music', targets: targets(block, 'TARGETS'), ambiance: look.ambiance};
      // Cololight : effet intégré ou dessin (sans fondu).
      if (look.mode === 'effect') return {type: 'effect', targets: targets(block, 'TARGETS'), effect: look.effect};
      if (look.mode === 'drawing') return {type: 'drawing', targets: targets(block, 'TARGETS'), id: look.id};
      const common = {targets: targets(block, 'TARGETS'), fade: fade(block)};
      return look.mode === 'white'
        ? {type: 'white', ...common, brightness: look.brightness, kelvin: look.kelvin}
        : {type: 'colour', ...common, h: look.h, s: look.s, v: look.v};
    }
    case 'ml_favorite': {
      const value = block.getFieldValue('FAV');
      if (!value || value === NONE) throw new BlockError(block, t('Choisis un favori (enregistre-en un depuis la fiche d\'une lampe).'));
      const [mode, id] = value.split(':');
      return {type: 'favorite', targets: targets(block, 'TARGETS'), mode, id, fade: fade(block)};
    }
    case 'ml_save':
      return {type: 'save', targets: targets(block, 'TARGETS')};
    case 'ml_restore':
      return {type: 'restore'};
    case 'ml_send_signal':
      return {type: 'signal', name: signalName(block)};
    case 'ml_wait':
      return {type: 'wait', until: until(block, 'UNTIL')};
    case 'ml_wait_max': {
      const max = block.getInputTargetBlock('MAX');
      if (!max) throw new BlockError(block, t('Branche une durée maximale.'));
      return {type: 'wait', until: until(block, 'UNTIL'), timeout: seconds(max)};
    }
    case 'ml_if':
      return {type: 'if', cond: condInput(block, 'COND'), then: chain(block.getInputTargetBlock('DO')), else: chain(block.getInputTargetBlock('ELSE'))};
    case 'ml_repeat':
      return {type: 'repeat', times: num(block, 'N'), steps: chain(block.getInputTargetBlock('DO'))};
    case 'ml_forever':
      return {type: 'repeat', times: null, steps: chain(block.getInputTargetBlock('DO'))};
    case 'ml_stop':
      return {type: 'stop'};
    case 'ml_restart':
      return {type: 'restart'};
    default:
      throw new BlockError(block, t('Ce bloc ne peut pas être placé ici.'));
  }
}

// Un script par déclencheur ; les groupes de blocs sans déclencheur sont comptés (orphans).
export function generate(workspace) {
  const scripts = [];
  let orphans = 0;
  for (const top of workspace.getTopBlocks(true)) {
    if (!top.isEnabled()) continue;
    if (TRIGGERS.has(top.type)) {
      scripts.push({trigger: trigger(top), steps: chain(top.getNextBlock())});
    } else {
      orphans += 1;
    }
  }
  return {scripts, orphans};
}
