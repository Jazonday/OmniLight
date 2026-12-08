import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import {HttpError} from '../errors.js';
import {loadVersioned, writeJson} from '../storage.js';
import {validateProgram, validateTrigger} from './schema.js';
import {migrateProgram, PROGRAM_MIGRATIONS} from './migrations.js';
import {Run} from './run.js';
import {actions} from './actions.js';
import * as time from './time.js';

/*
 * Programmes : enregistrement, déclenchement (horaires, événements, signaux) et suivi.
 * Les étapes s'exécutent dans run.js ; les actions sur les lampes sont dans actions.js.
 */

const MAX_TIMER_MS = 60 * 60 * 1000;          // on recalcule au moins toutes les heures
const EVENT_MEMORY_MS = 60 * 60 * 1000;       // signaux et changements gardés une heure
const LATE_LIMIT_MS = 60 * 1000;               // au-delà, une exécution en retard est ignorée
const BURST_LIMIT = 10;                        // démarrages maximum d'un script en 10 s
export const TEST_RESTORE_MS = 5000;           // fin d'un essai → lampes remises comme avant

export class Programs extends EventEmitter {
  constructor({filePath, lights, favorites, location, music, drawings}) {
    super();
    this.music = music || null;
    this.drawings = drawings || null; // créations et dessins natifs des Cololight
    this.filePath = filePath;
    this.lights = lights;
    this.lightsById = new Map(lights.map(light => [light.id, light]));
    this.favorites = favorites;
    this.location = location || null;
    this.programs = [];
    this.runtime = new Map();
    this.events = [];
    this.previous = new Map();
    // Essais en cours (« Tester ») : état des lampes avant l'essai, lampes touchées, retour prévu.
    this.trials = new Map();
    this._load();

    for (const light of lights) {
      light.on('change', snapshot => this._onLight(snapshot));
    }
  }

  // ─── Lecture ───────────────────────────────────────────────────────────────

  list() {
    return this.programs.map(program => ({...program, status: this._status(program)}));
  }

  get(id) {
    const program = this.programs.find(entry => entry.id === id);
    if (!program) {
      throw new HttpError(404, 'Programme introuvable.');
    }
    return program;
  }

  // ─── Modification ──────────────────────────────────────────────────────────

  start() {
    for (const program of this.programs) {
      this._schedule(program);
    }
  }

  create(body) {
    const definition = validateProgram(migrateProgram(body, this._context()));
    const now = Date.now();
    const program = {id: crypto.randomUUID().slice(0, 8), ...definition, createdAt: now, updatedAt: now, armedAt: now};
    this.programs.push(program);
    this._save();
    this._schedule(program);
    this._changed();
    return {...program, status: this._status(program)};
  }

  update(id, body) {
    const program = this.get(id);
    const definition = validateProgram(migrateProgram({...body, armedAt: program.armedAt}, this._context()));
    this._stopRuns(program);
    Object.assign(program, definition, {updatedAt: Date.now(), armedAt: Date.now()});
    delete program.simple;
    delete program.workspace;
    if (definition.simple) program.simple = definition.simple;
    if (definition.workspace) program.workspace = definition.workspace;
    this._save();
    this._schedule(program);
    this._changed();
    return {...program, status: this._status(program)};
  }

  remove(id) {
    const program = this.get(id);
    this._stopRuns(program);
    this._clearTimers(program);
    this.programs = this.programs.filter(entry => entry !== program);
    this.runtime.delete(id);
    this._save();
    this._changed();
  }

  setEnabled(id, enabled) {
    const program = this.get(id);
    program.enabled = enabled;
    if (enabled) {
      program.armedAt = Date.now(); // un minuteur repart de zéro, comme sur un téléphone
    } else {
      this._stopRuns(program);
    }
    this._save();
    this._schedule(program);
    this._changed();
  }

  /*
   * « Lancer » : exécute tout de suite les scripts qui ne tournent pas déjà.
   * {test: true} (« Tester ») : à la fin de l'essai, les lampes qu'il a touchées reviennent
   * 5 s plus tard à leur état d'avant l'essai.
   */
  launch(id, {test = false} = {}) {
    const program = this.get(id);
    if (test) this._beginTrial(program);
    program.scripts.forEach((_, index) => this._trigger(program, index));
    this._changed();
  }

  stop(id) {
    this._stopRuns(this.get(id));
    this._changed();
  }

  /*
   * « Tester » (éditeur à blocs) : lance tout de suite chaque script d'un programme qui n'est
   * pas enregistré, sans attendre son déclencheur. Un seul essai à la fois ; il n'apparaît pas
   * dans la liste et n'est jamais écrit dans programs.json.
   */
  test(body) {
    const definition = validateProgram(migrateProgram(body, this._context()));
    this.stopTest();
    const program = {id: '__test', ...definition, name: `Essai « ${definition.name} »`, enabled: true};
    this.testProgram = program;
    this._beginTrial(program);
    program.scripts.forEach((_, index) => this._trigger(program, index));
    return this.testStatus();
  }

  stopTest() {
    if (this.testProgram) this._stopRuns(this.testProgram);
  }

  testStatus() {
    return {running: Boolean(this.testProgram) && this._rt(this.testProgram).runs.size > 0};
  }

  restart(id) {
    const program = this.get(id);
    if (this.trials.has(program.id)) this._beginTrial(program); // un essai reste un essai
    const runs = this._rt(program).runs;
    const indexes = runs.size > 0 ? [...runs.keys()] : program.scripts.map((_, index) => index);
    for (const index of indexes) {
      const run = runs.get(index);
      if (run) {
        run.restartRequested = true;
        run.abort();
      } else {
        this._trigger(program, index);
      }
    }
    this._changed();
  }

  // Aperçu pour l'interface : quand ce déclencheur s'exécuterait-il s'il était enregistré maintenant ?
  preview(body) {
    const trigger = validateTrigger(body);
    if (trigger.type === 'sun' && !this.location) {
      return {nextRun: null, error: 'Position non configurée : ajoute "location" dans config.json.'};
    }
    const now = Date.now();
    const nextRun = time.nextFire(trigger, now, {anchorMs: now, location: this.location});
    // Soleil : heure du lever ou du coucher lui-même, avant le décalage.
    if (trigger.type === 'sun') return {nextRun, base: nextRun === null ? null : nextRun - trigger.offset * 60 * 1000};
    return {nextRun};
  }

  signal(name) {
    this._remember({type: 'signal', name});
    for (const program of this.programs) {
      if (!program.enabled) continue;
      program.scripts.forEach((script, index) => {
        if (script.trigger.type === 'signal' && script.trigger.name === name) this._trigger(program, index);
      });
    }
  }

  stopAll() {
    this.stopTest();
    for (const trial of this.trials.values()) clearTimeout(trial.timer);
    this.trials.clear();
    for (const program of this.programs) {
      this._stopRuns(program);
      this._clearTimers(program);
    }
  }

  notice(message) {
    this.emit('notice', {level: 'error', message});
  }

  // ─── Interne ───────────────────────────────────────────────────────────────

  _rt(program) {
    if (!this.runtime.has(program.id)) {
      this.runtime.set(program.id, {runs: new Map(), timers: new Map(), starts: new Map(), lastRun: null, lastError: null});
    }
    return this.runtime.get(program.id);
  }

  _status(program) {
    const rt = this._rt(program);
    const times = [...rt.timers.values()].map(timer => timer.at);
    const starts = [...rt.runs.values()].map(run => run.startedAt);
    return {
      running: rt.runs.size > 0,
      runningSince: starts.length > 0 ? Math.min(...starts) : null,
      // Essai : true pendant l'essai ; ensuite, l'heure du retour des lampes à leur état d'avant.
      test: this.trials.has(program.id) ? (this.trials.get(program.id).restoreAt || true) : false,
      nextRun: times.length > 0 ? Math.min(...times) : null,
      lastRun: rt.lastRun,
      lastError: rt.lastError,
    };
  }

  _changed() {
    this.emit('change', this.list());
  }

  _remember(event) {
    const now = Date.now();
    this.events.push({...event, at: now});
    this.events = this.events.filter(entry => now - entry.at < EVENT_MEMORY_MS).slice(-500);
  }

  _onLight(snapshot) {
    const previous = this.previous.get(snapshot.id);
    this.previous.set(snapshot.id, snapshot);
    if (!previous) return;

    let event = null;
    if (previous.online && !snapshot.online) event = 'offline';
    else if (!previous.online && snapshot.online) event = 'online';
    else if (snapshot.online && previous.on !== snapshot.on) event = snapshot.on ? 'on' : 'off';
    if (!event) return;

    this._remember({type: 'lampChange', lamp: snapshot.id});
    for (const program of this.programs) {
      if (!program.enabled) continue;
      program.scripts.forEach((script, index) => {
        const t = script.trigger;
        if (t.type === 'lamp' && t.lamp === snapshot.id && t.event === event) this._trigger(program, index);
      });
    }
  }

  _trigger(program, index) {
    const rt = this._rt(program);
    if (rt.runs.has(index)) return; // déjà en cours : on ignore

    const now = Date.now();
    const recent = (rt.starts.get(index) || []).filter(at => now - at < 10000);
    if (recent.length >= BURST_LIMIT) {
      this.notice(`${program.name} : trop de démarrages en 10 s, déclenchement ignoré.`);
      return;
    }
    recent.push(now);
    rt.starts.set(index, recent);

    const run = new Run(this, program, index);
    rt.runs.set(index, run);
    rt.lastRun = now;
    this._changed();

    run.execute()
      .catch(error => {
        rt.lastError = error.message;
        this.notice(`${program.name} : erreur (${error.message}).`);
      })
      .finally(() => {
        if (rt.runs.get(index) === run) rt.runs.delete(index);
        if (rt.runs.size === 0 && !run.restartRequested) this._endTrial(program);
        const stillExists = this.programs.includes(program) && program.enabled;
        if (run.restartRequested && stillExists) {
          rt.starts.set(index, []);
          this._trigger(program, index);
        } else {
          this._changed();
        }
      });
  }

  // ─── Essais ────────────────────────────────────────────────────────────────

  _beginTrial(program) {
    const trial = this.trials.get(program.id);
    if (trial) {
      // Relancé avant le retour : on garde l'état d'avant le premier essai.
      clearTimeout(trial.timer);
      trial.timer = null;
      trial.restoreAt = null;
      return;
    }
    this.trials.set(program.id, {
      before: new Map(this.lights.map(light => [light.id, light.snapshot()])),
      touched: new Set(),
      timer: null,
      restoreAt: null,
    });
  }

  _endTrial(program) {
    const trial = this.trials.get(program.id);
    if (!trial || trial.timer) return;
    trial.restoreAt = Date.now() + TEST_RESTORE_MS;
    trial.timer = setTimeout(() => {
      this.trials.delete(program.id);
      const memory = new Map([...trial.before].filter(([id]) => trial.touched.has(id)));
      this.restore({program, memory, warnOnce: (key, message) => this.notice(`${program.name} : ${message}`)});
      this._changed();
    }, TEST_RESTORE_MS);
    trial.timer.unref?.();
  }

  _stopRuns(program) {
    for (const run of this._rt(program).runs.values()) {
      run.restartRequested = false;
      run.abort();
    }
  }

  _clearTimers(program) {
    const rt = this._rt(program);
    for (const timer of rt.timers.values()) clearTimeout(timer.handle);
    rt.timers.clear();
  }

  _schedule(program) {
    this._clearTimers(program);
    if (!program.enabled) return;
    program.scripts.forEach((_, index) => this._scheduleScript(program, index, Date.now()));
  }

  _scheduleScript(program, index, fromMs) {
    const rt = this._rt(program);
    const trigger = program.scripts[index].trigger;
    if (trigger.type === 'sun' && !this.location) {
      rt.lastError = 'Position non configurée : ajoute "location" dans config.json pour le lever et le coucher du soleil.';
      return;
    }
    const at = time.nextFire(trigger, fromMs, {anchorMs: program.armedAt, location: this.location});
    if (at === null) return;
    this._setTimer(program, index, at);
  }

  _setTimer(program, index, at) {
    const rt = this._rt(program);
    const handle = setTimeout(() => {
      if (Date.now() - at > LATE_LIMIT_MS) {
        // PC sorti de veille (ou hub bloqué) longtemps après l'heure : pas de rattrapage,
        // comme quand le hub était éteint. On passe à la prochaine exécution.
        rt.timers.delete(index);
        this.notice(`${program.name} : heure dépassée de plus d'une minute (veille du PC ?), exécution ignorée.`);
        if (this.programs.includes(program) && program.enabled) this._scheduleScript(program, index, Date.now());
        this._changed();
      } else if (Date.now() + 20 >= at) {
        this._fire(program, index);
      } else {
        this._setTimer(program, index, at);
      }
    }, Math.max(0, Math.min(at - Date.now(), MAX_TIMER_MS)));
    rt.timers.set(index, {handle, at});
  }

  _fire(program, index) {
    const rt = this._rt(program);
    clearTimeout(rt.timers.get(index)?.handle); // déjà écoulée en temps normal ; sûr si appelée à la main
    rt.timers.delete(index);
    if (!this.programs.includes(program) || !program.enabled) return;

    const trigger = program.scripts[index].trigger;
    this._trigger(program, index);

    // Minuteur, alarme et soleil « une fois » du mode simplifié : désactivés après exécution.
    const oneShot = trigger.type === 'at' || trigger.type === 'timer' || (trigger.type === 'sun' && (trigger.date || trigger.once));
    if (oneShot && program.editor === 'simple') {
      program.enabled = false;
      this._save();
    } else {
      this._scheduleScript(program, index, Date.now() + 1000);
    }
    this._changed();
  }

  // Lampes et favoris, pour mettre à niveau les anciens programmes.
  _context() {
    return {
      lights: this.lights.map(light => ({id: light.id, kelvin: light.kelvin})),
      favorites: this.favorites?.list() || {white: [], colour: []},
    };
  }

  _load() {
    const context = this._context();
    const migrations = PROGRAM_MIGRATIONS.map(migrate => saved => migrate(saved, context));
    const data = loadVersioned(this.filePath, migrations, {programs: []});
    this.programs = (Array.isArray(data.programs) ? data.programs : [])
      .filter(program => program && typeof program.id === 'string' && Array.isArray(program.scripts));
  }

  _save() {
    writeJson(this.filePath, {version: PROGRAM_MIGRATIONS.length, programs: this.programs});
  }
}

Object.assign(Programs.prototype, actions);
