import * as time from './time.js';

/*
 * Une exécution d'un script (voir engine.js pour le déclenchement, actions.js pour les lampes).
 */

const MAX_TIMER_MS = 60 * 60 * 1000; // on recalcule au moins toutes les heures

export class Stop extends Error {}
export class Restart extends Error {}
export class Aborted extends Error {}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Aborted());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Aborted());
    };
    signal.addEventListener('abort', onAbort, {once: true});
  });
}

/*
 * Une exécution d'un script. S'arrête proprement sur « Arrêter », « Redémarrer »
 * ou quand le programme est modifié, désactivé ou supprimé.
 */
export class Run {
  constructor(engine, program, index) {
    this.engine = engine;
    this.program = program;
    this.index = index;
    this.controller = new AbortController();
    this.startedAt = Date.now();
    this.memory = new Map();
    this.warned = new Set();
    this.restartRequested = false;
  }

  get signal() {
    return this.controller.signal;
  }

  abort() {
    this.controller.abort();
  }

  warnOnce(key, message) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.engine.notice(`${this.program.name} : ${message}`);
  }

  async sleep(ms) {
    await sleep(ms, this.signal);
  }

  async sleepUntil(target) {
    for (let remaining = target - Date.now(); remaining > 0; remaining = target - Date.now()) {
      await this.sleep(Math.min(remaining, MAX_TIMER_MS));
    }
  }

  async execute() {
    const script = this.program.scripts[this.index];
    try {
      await this.steps(script.steps);
    } catch (error) {
      if (error instanceof Restart) {
        this.restartRequested = true;
      } else if (!(error instanceof Stop) && !(error instanceof Aborted)) {
        throw error;
      }
    }
  }

  async steps(steps) {
    for (const step of steps) {
      if (this.signal.aborted) throw new Aborted();
      await this.step(step);
    }
  }

  async step(s) {
    const engine = this.engine;
    switch (s.type) {
      case 'power':
        return engine.power(this, s);
      case 'white':
      case 'colour':
      case 'favorite':
        return engine.look(this, s);
      case 'music':
        return engine.musicStep(this, s);
      case 'effect':
        return engine.effectStep(this, s);
      case 'drawing':
        return engine.drawingStep(this, s);
      case 'save':
        for (const light of engine.resolve(this, s.targets)) {
          this.memory.set(light.id, light.snapshot());
        }
        return undefined;
      case 'restore':
        return engine.restore(this);
      case 'signal':
        engine.signal(s.name);
        return undefined;
      case 'wait':
        return this.wait(s);
      case 'if':
        return this.steps(engine.evaluate(this, s.cond, this.startedAt) ? s.then : s.else);
      case 'repeat':
        return this.repeat(s);
      case 'stop':
        throw new Stop();
      case 'restart':
        throw new Restart();
      default:
        return undefined;
    }
  }

  async repeat(s) {
    // Garde-fou : une boucle sans attente ne doit pas saturer les ampoules.
    const minimum = s.times === null ? 1000 : 100;
    for (let i = 0; s.times === null || i < s.times; i++) {
      const started = Date.now();
      await this.steps(s.steps);
      const elapsed = Date.now() - started;
      if (elapsed < minimum) await this.sleep(minimum - elapsed);
    }
  }

  async wait(s) {
    const start = Date.now();
    const deadline = s.timeout ? start + s.timeout * 1000 : Infinity;
    const until = s.until;
    const location = this.engine.location;

    if (until.type === 'cond') {
      while (!this.engine.evaluate(this, until.cond, start)) {
        if (Date.now() >= deadline) return;
        await this.sleep(Math.min(500, deadline - Date.now()));
      }
      return;
    }

    let target;
    if (until.type === 'duration') {
      target = start + until.seconds * 1000;
    } else if (until.type === 'time') {
      target = time.nextTimeOfDay(until.time, start);
    } else if (until.type === 'sun') {
      if (!location) {
        this.warnOnce('location', 'position non configurée, attente du soleil ignorée.');
        return;
      }
      target = time.nextSun(until.event, until.offset, start, location);
      if (target === null) return;
    }
    await this.sleepUntil(Math.min(target, deadline));
  }
}
