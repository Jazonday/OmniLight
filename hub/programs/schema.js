import {HttpError} from '../errors.js';
import {AMBIANCE_IDS, COLOLIGHT_AMBIANCE_IDS} from '../../shared/music.js';
import {COLOLIGHT_EFFECT_IDS} from '../../shared/cololight.js';

/*
 * Format d'un programme (commun au mode simplifié et au mode à blocs) :
 *
 * {
 *   name, enabled, editor: "simple" | "blocks",
 *   simple?:    réglages du formulaire simplifié (pour le rouvrir),
 *   workspace?: espace de travail Blockly (pour le rouvrir),
 *   scripts: [ { trigger, steps: [étape…] } ]
 * }
 *
 * Le hub n'exécute que `scripts` ; `simple` et `workspace` ne servent qu'à l'interface.
 */

const LIMITS = {name: 60, signal: 40, scripts: 20, nodes: 500, depth: 12, opaque: 200 * 1024};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

class Checker {
  constructor() {
    this.nodes = 0;
  }

  fail(path, message) {
    throw new HttpError(400, `${path} : ${message}`);
  }

  count(path) {
    this.nodes += 1;
    if (this.nodes > LIMITS.nodes) {
      this.fail(path, `programme trop grand (${LIMITS.nodes} éléments maximum)`);
    }
  }

  object(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) this.fail(path, 'objet attendu');
    return value;
  }

  int(value, min, max, path) {
    if (!Number.isInteger(value) || value < min || value > max) this.fail(path, `entier de ${min} à ${max} attendu`);
    return value;
  }

  oneOf(value, options, path) {
    if (!options.includes(value)) this.fail(path, `valeur attendue parmi ${options.join(', ')}`);
    return value;
  }

  text(value, max, path) {
    if (typeof value !== 'string' || value.trim() === '' || value.length > max) this.fail(path, `texte de 1 à ${max} caractères attendu`);
    return value.trim();
  }

  time(value, path) {
    if (typeof value !== 'string' || !TIME.test(value)) this.fail(path, 'heure attendue au format HH:MM');
    return value;
  }

  date(value, path) {
    if (typeof value !== 'string' || !DATE.test(value)) this.fail(path, 'date attendue au format AAAA-MM-JJ');
    return value;
  }

  days(value, path) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 7) this.fail(path, 'liste de jours attendue');
    const days = [...new Set(value.map((day, i) => this.int(day, 1, 7, `${path}[${i}]`)))];
    return days.sort();
  }

  // Cycle de 1 à 4 semaines : une liste de jours par semaine, et la date d'un lundi
  // de la semaine 1 (ancre). La semaine 1 revient toutes les `weeks` semaines.
  cycle(value, path) {
    const c = this.object(value, path);
    const weeks = this.int(c.weeks, 1, 4, `${path}.weeks`);
    if (!Array.isArray(c.days) || c.days.length !== weeks) this.fail(`${path}.days`, `${weeks} liste(s) de jours attendue(s)`);
    const days = c.days.map((list, i) => this.days(list, `${path}.days[${i}]`));
    if (days.every(list => list.length === 0)) this.fail(`${path}.days`, 'au moins un jour attendu');
    const anchor = this.date(c.anchor, `${path}.anchor`);
    const [y, m, d] = anchor.split('-').map(Number);
    if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 1) this.fail(`${path}.anchor`, 'un lundi attendu');
    return {weeks, days, anchor};
  }

  targets(value, path) {
    if (!Array.isArray(value) || value.length === 0 || value.length > 50) this.fail(path, 'au moins une lampe attendue');
    return [...new Set(value.map((id, i) => this.text(id, 100, `${path}[${i}]`)))];
  }

  fade(value, path) {
    return value === undefined ? 0 : this.int(value, 0, 6 * 3600, path);
  }

  trigger(value, path) {
    const t = this.object(value, path);
    this.count(path);
    switch (t.type) {
      case 'at':
        return {type: 'at', date: this.date(t.date, `${path}.date`), time: this.time(t.time, `${path}.time`)};
      case 'every': {
        const unit = this.oneOf(t.unit, ['minutes', 'hours', 'days', 'weeks'], `${path}.unit`);
        const trigger = {type: 'every', n: this.int(t.n, 1, 365, `${path}.n`), unit, days: this.days(t.days, `${path}.days`)};
        if (unit === 'days' || unit === 'weeks') trigger.time = this.time(t.time, `${path}.time`);
        return trigger;
      }
      case 'timer':
        return {type: 'timer', seconds: this.int(t.seconds, 1, 7 * 24 * 3600, `${path}.seconds`)};
      case 'sun': {
        const trigger = {
          type: 'sun',
          event: this.oneOf(t.event, ['sunrise', 'sunset'], `${path}.event`),
          offset: t.offset === undefined ? 0 : this.int(t.offset, -180, 180, `${path}.offset`),
          days: this.days(t.days, `${path}.days`),
        };
        // Une seule fois : à une date précise, ou à la prochaine occurrence.
        if (t.date !== undefined) trigger.date = this.date(t.date, `${path}.date`);
        if (t.once === true) trigger.once = true;
        if (t.cycle !== undefined) trigger.cycle = this.cycle(t.cycle, `${path}.cycle`);
        return trigger;
      }
      case 'cycle':
        return {type: 'cycle', time: this.time(t.time, `${path}.time`), ...this.cycle(t, path)};
      case 'lamp':
        return {
          type: 'lamp',
          lamp: this.text(t.lamp, 100, `${path}.lamp`),
          event: this.oneOf(t.event, ['on', 'off', 'offline', 'online'], `${path}.event`),
        };
      case 'signal':
        return {type: 'signal', name: this.text(t.name, LIMITS.signal, `${path}.name`)};
      case 'manual':
        return {type: 'manual'};
      default:
        return this.fail(`${path}.type`, 'déclencheur inconnu');
    }
  }

  wait(value, path) {
    const w = this.object(value, path);
    this.count(path);
    switch (w.type) {
      case 'duration':
        return {type: 'duration', seconds: this.int(w.seconds, 1, 30 * 24 * 3600, `${path}.seconds`)};
      case 'time':
        return {type: 'time', time: this.time(w.time, `${path}.time`)};
      case 'sun':
        return {
          type: 'sun',
          event: this.oneOf(w.event, ['sunrise', 'sunset'], `${path}.event`),
          offset: w.offset === undefined ? 0 : this.int(w.offset, -180, 180, `${path}.offset`),
        };
      case 'cond':
        return {type: 'cond', cond: this.cond(w.cond, `${path}.cond`, 0)};
      default:
        return this.fail(`${path}.type`, 'attente inconnue');
    }
  }

  cond(value, path, depth) {
    const c = this.object(value, path);
    this.count(path);
    if (depth > LIMITS.depth) this.fail(path, 'conditions trop imbriquées');
    switch (c.type) {
      case 'lamp':
        return {type: 'lamp', lamp: this.text(c.lamp, 100, `${path}.lamp`), state: this.oneOf(c.state, ['on', 'off', 'offline'], `${path}.state`)};
      case 'daylight':
        return {type: 'daylight', value: this.oneOf(c.value, ['day', 'night'], `${path}.value`)};
      case 'between':
        return {type: 'between', from: this.time(c.from, `${path}.from`), to: this.time(c.to, `${path}.to`)};
      case 'weekday':
        return {type: 'weekday', days: this.days(c.days, `${path}.days`)};
      case 'signal':
        return {type: 'signal', name: this.text(c.name, LIMITS.signal, `${path}.name`)};
      case 'lampChange':
        return {type: 'lampChange', lamp: this.text(c.lamp, 100, `${path}.lamp`)};
      case 'and':
      case 'or':
        return {type: c.type, a: this.cond(c.a, `${path}.a`, depth + 1), b: this.cond(c.b, `${path}.b`, depth + 1)};
      case 'not':
        return {type: 'not', a: this.cond(c.a, `${path}.a`, depth + 1)};
      default:
        return this.fail(`${path}.type`, 'condition inconnue');
    }
  }

  steps(value, path, depth) {
    if (!Array.isArray(value)) this.fail(path, 'liste d\'étapes attendue');
    if (depth > LIMITS.depth) this.fail(path, 'blocs trop imbriqués');
    return value.map((step, i) => this.step(step, `${path}[${i}]`, depth));
  }

  step(value, path, depth) {
    const s = this.object(value, path);
    this.count(path);
    switch (s.type) {
      case 'power': {
        if (s.on !== true && s.on !== false && s.on !== 'toggle') this.fail(`${path}.on`, 'true, false ou "toggle" attendu');
        return {type: 'power', on: s.on, targets: this.targets(s.targets, `${path}.targets`), fade: this.fade(s.fade, `${path}.fade`)};
      }
      case 'white':
        return {
          type: 'white',
          targets: this.targets(s.targets, `${path}.targets`),
          brightness: this.int(s.brightness, 1, 100, `${path}.brightness`),
          kelvin: this.int(s.kelvin, 1000, 10000, `${path}.kelvin`),
          fade: this.fade(s.fade, `${path}.fade`),
        };
      case 'colour':
        return {
          type: 'colour',
          targets: this.targets(s.targets, `${path}.targets`),
          h: this.int(s.h, 0, 360, `${path}.h`),
          s: this.int(s.s, 0, 100, `${path}.s`),
          v: this.int(s.v, 1, 100, `${path}.v`),
          fade: this.fade(s.fade, `${path}.fade`),
        };
      case 'favorite':
        return {
          type: 'favorite',
          targets: this.targets(s.targets, `${path}.targets`),
          mode: this.oneOf(s.mode, ['white', 'colour'], `${path}.mode`),
          id: this.text(s.id, 40, `${path}.id`),
          fade: this.fade(s.fade, `${path}.fade`),
        };
      case 'music':
        return {
          type: 'music',
          targets: this.targets(s.targets, `${path}.targets`),
          // Ambiances universelles, et effets musicaux de la Cololight (ignorés par les ampoules).
          ambiance: this.oneOf(s.ambiance, [...AMBIANCE_IDS, ...COLOLIGHT_AMBIANCE_IDS], `${path}.ambiance`),
        };
      // Cololight : un effet intégré, ou un dessin (création ou dessin natif d'OmniLight).
      case 'effect':
        return {
          type: 'effect',
          targets: this.targets(s.targets, `${path}.targets`),
          effect: this.oneOf(s.effect, COLOLIGHT_EFFECT_IDS, `${path}.effect`),
        };
      case 'drawing':
        return {
          type: 'drawing',
          targets: this.targets(s.targets, `${path}.targets`),
          id: this.text(s.id, 64, `${path}.id`),
        };
      case 'save':
        return {type: 'save', targets: this.targets(s.targets, `${path}.targets`)};
      case 'restore':
        return {type: 'restore'};
      case 'signal':
        return {type: 'signal', name: this.text(s.name, LIMITS.signal, `${path}.name`)};
      case 'wait': {
        const step = {type: 'wait', until: this.wait(s.until, `${path}.until`)};
        if (s.timeout !== undefined) step.timeout = this.int(s.timeout, 1, 30 * 24 * 3600, `${path}.timeout`);
        return step;
      }
      case 'if':
        return {
          type: 'if',
          cond: this.cond(s.cond, `${path}.cond`, 0),
          then: this.steps(s.then || [], `${path}.then`, depth + 1),
          else: this.steps(s.else || [], `${path}.else`, depth + 1),
        };
      case 'repeat':
        return {
          type: 'repeat',
          times: s.times === null ? null : this.int(s.times, 1, 10000, `${path}.times`),
          steps: this.steps(s.steps || [], `${path}.steps`, depth + 1),
        };
      case 'stop':
        return {type: 'stop'};
      case 'restart':
        return {type: 'restart'};
      default:
        return this.fail(`${path}.type`, 'étape inconnue');
    }
  }
}

function opaque(value, path) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${path} : objet attendu`);
  if (JSON.stringify(value).length > LIMITS.opaque) throw new HttpError(400, `${path} : trop volumineux`);
  return value;
}

export function validateProgram(body) {
  const c = new Checker();
  const p = c.object(body, 'programme');
  const program = {
    name: c.text(p.name, LIMITS.name, 'name'),
    enabled: p.enabled === undefined ? true : p.enabled === true,
    editor: c.oneOf(p.editor, ['simple', 'blocks'], 'editor'),
    simple: opaque(p.simple, 'simple'),
    workspace: opaque(p.workspace, 'workspace'),
  };
  if (!Array.isArray(p.scripts) || p.scripts.length > LIMITS.scripts) {
    c.fail('scripts', `liste de 0 à ${LIMITS.scripts} scripts attendue`);
  }
  program.scripts = p.scripts.map((script, i) => {
    const s = c.object(script, `scripts[${i}]`);
    return {trigger: c.trigger(s.trigger, `scripts[${i}].trigger`), steps: c.steps(s.steps || [], `scripts[${i}].steps`, 0)};
  });
  return program;
}

export function validateTrigger(body) {
  return new Checker().trigger(body, 'trigger');
}

