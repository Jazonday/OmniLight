import * as time from './time.js';
import {appliedDrawing} from '../../shared/cololight-drawing.js';
import {clamp} from '../../shared/colour.js';

/*
 * Actions des programmes sur les lampes : allumer, régler, fondus, musique, mémoriser /
 * restaurer, conditions. Ces méthodes sont ajoutées à la classe Programs (engine.js).
 */

const FALLBACK_KELVIN = {min: 2700, max: 6500}; // lampe sans plage déclarée dans config.json


function intensityOf(snapshot, mode) {
  return mode === 'colour' ? snapshot.color.v : snapshot.brightness;
}

function intensityPatch(mode, value) {
  return mode === 'colour' ? {color: {v: value}} : {brightness: value};
}

function kelvinToPercent(light, kelvin) {
  const {min, max} = light.kelvin || FALLBACK_KELVIN;
  return Math.round(clamp(((kelvin - min) / (max - min)) * 100, 0, 100) * 10) / 10;
}

// Interpolation de teinte par le chemin le plus court sur le cercle.
function lerpHue(from, to, p) {
  let delta = ((to - from + 540) % 360) - 180;
  return Math.round((from + delta * p + 360) % 360);
}

export const actions = {
  resolve(run, targets) {
    if (targets.includes('*')) return this.lights;
    const result = [];
    for (const id of targets) {
      const light = this.lightsById.get(id);
      if (light) {
        result.push(light);
      } else {
        run.warnOnce(`missing:${id}`, `lampe « ${id} » introuvable.`);
      }
    }
    return result;
  },

  apply(run, light, patch) {
    if (!light.online) {
      run.warnOnce(`offline:${light.id}`, `${light.name} est hors ligne, action ignorée.`);
      return false;
    }
    // Essai en cours : cette lampe reviendra à son état d'avant à la fin.
    if (run.program) this.trials?.get(run.program.id)?.touched.add(light.id);
    try {
      this.music?.beforePatch(light, patch);
      light.apply(patch);
      return true;
    } catch (error) {
      run.warnOnce(`error:${light.id}`, error.message);
      return false;
    }
  },

  async ramp(run, items, seconds) {
    const steps = clamp(Math.round(seconds / 0.5), 1, 200);
    const interval = (seconds * 1000) / steps;
    for (let k = 1; k <= steps; k++) {
      await run.sleep(interval);
      const p = k / steps;
      for (const item of items) {
        this.apply(run, item.light, item.at(p));
      }
    }
  },

  async power(run, s) {
    const items = [];
    const after = [];

    for (const light of this.resolve(run, s.targets)) {
      const snap = light.snapshot();
      if (!snap.online) {
        this.apply(run, light, {});
        continue;
      }
      const wantOn = s.on === 'toggle' ? !snap.on : s.on;
      if (wantOn === snap.on) continue;

      // Lampe en mode Musique : allumer / éteindre sans fondu, elle reste en Musique.
      if (!s.fade || snap.music) {
        this.apply(run, light, {on: wantOn});
        continue;
      }

      const mode = snap.mode === 'colour' ? 'colour' : 'white';
      const level = intensityOf(snap, mode);
      if (wantOn) {
        this.apply(run, light, {on: true, ...intensityPatch(mode, 1)});
        items.push({light, at: p => intensityPatch(mode, Math.max(1, Math.round(1 + (level - 1) * p)))});
      } else {
        items.push({light, at: p => intensityPatch(mode, Math.max(1, Math.round(level + (1 - level) * p)))});
        // Une fois éteinte, la lampe retrouve son intensité d'avant pour le prochain allumage.
        after.push(() => this.apply(run, light, {on: false, ...intensityPatch(mode, level)}));
      }
    }

    if (items.length > 0) await this.ramp(run, items, s.fade);
    for (const finish of after) finish();
  },

  async look(run, s) {
    let target;
    if (s.type === 'white') {
      target = {mode: 'white', brightness: s.brightness, kelvin: s.kelvin};
    } else if (s.type === 'colour') {
      target = {mode: 'colour', h: s.h, s: s.s, v: s.v};
    } else {
      const favorite = this.favorites.list()[s.mode].find(entry => entry.id === s.id);
      if (!favorite) {
        run.warnOnce(`favorite:${s.id}`, 'favori introuvable (supprimé ?), action ignorée.');
        return;
      }
      target = s.mode === 'white'
        ? {mode: 'white', brightness: favorite.brightness, temperature: favorite.temperature}
        : {mode: 'colour', h: favorite.h, s: favorite.s, v: favorite.v};
    }

    const items = [];
    for (const light of this.resolve(run, s.targets)) {
      const snap = light.snapshot();
      const end = target.mode === 'white'
        ? {brightness: target.brightness, temperature: target.temperature ?? kelvinToPercent(light, target.kelvin)}
        : {h: target.h, s: target.s, v: target.v};
      const endPatch = target.mode === 'white'
        ? {brightness: end.brightness, temperature: end.temperature}
        : {color: {h: end.h, s: end.s, v: end.v}};

      if (!s.fade) {
        this.apply(run, light, snap.on ? endPatch : {on: true, ...endPatch});
        continue;
      }

      // Même mode et allumée : on part des réglages actuels ; sinon on part de l'intensité minimale.
      const continuous = snap.on && snap.online && snap.mode === target.mode;
      if (target.mode === 'white') {
        const from = continuous ? {brightness: snap.brightness, temperature: snap.temperature} : {brightness: 1, temperature: end.temperature};
        if (!continuous && !this.apply(run, light, {on: true, brightness: 1, temperature: end.temperature})) continue;
        items.push({
          light,
          at: p => ({
            brightness: Math.round(from.brightness + (end.brightness - from.brightness) * p),
            temperature: Math.round((from.temperature + (end.temperature - from.temperature) * p) * 10) / 10,
          }),
        });
      } else {
        const from = continuous ? {...snap.color} : {h: end.h, s: end.s, v: 1};
        if (!continuous && !this.apply(run, light, {on: true, color: from})) continue;
        items.push({
          light,
          at: p => ({
            color: {
              h: lerpHue(from.h, end.h, p),
              s: Math.round(from.s + (end.s - from.s) * p),
              v: Math.max(1, Math.round(from.v + (end.v - from.v) * p)),
            },
          }),
        });
      }
    }

    if (items.length > 0) await this.ramp(run, items, s.fade);
  },

  musicStep(run, s) {
    if (!this.music) return;
    for (const light of this.resolve(run, s.targets)) {
      if (!light.online) {
        run.warnOnce(`offline:${light.id}`, `${light.name} est hors ligne, action ignorée.`);
        continue;
      }
      try {
        this.music.enter(light, {ambiance: s.ambiance});
      } catch (error) {
        run.warnOnce(`error:${light.id}`, error.message);
      }
    }
  },

  // Cololight : effet intégré. Les autres lampes n'en ont pas : ignorées, avec un message.
  effectStep(run, s) {
    for (const light of this.resolve(run, s.targets)) {
      if (light.type !== 'cololight') {
        run.warnOnce(`not-cololight:${light.id}`, `${light.name} n'est pas une Cololight : effet ignoré.`);
        continue;
      }
      this.apply(run, light, {on: true, effect: s.effect});
    }
  },

  // Cololight : une création (« Mes créations ») ou un dessin natif d'OmniLight, par son id.
  drawingStep(run, s) {
    for (const light of this.resolve(run, s.targets)) {
      if (light.type !== 'cololight') {
        run.warnOnce(`not-cololight:${light.id}`, `${light.name} n'est pas une Cololight : dessin ignoré.`);
        continue;
      }
      let creation;
      try {
        creation = this.drawings?.get(light.id, s.id);
      } catch {
        creation = null;
      }
      if (!creation) {
        run.warnOnce(`drawing:${light.id}:${s.id}`, `dessin introuvable sur ${light.name} (supprimé ?), action ignorée.`);
        continue;
      }
      this.apply(run, light, {on: true, drawing: appliedDrawing(creation)});
    }
  },

  restore(run) {
    for (const [id, snap] of run.memory) {
      const light = this.lightsById.get(id);
      if (!light) continue;
      if (snap.music && this.music && light.online) {
        // Elle était en Musique : elle y retourne, avec ses réglages.
        try {
          const {ambiance, method, rate} = snap.music;
          this.music.enter(light, {ambiance, method, rate});
          if (!snap.on || snap.music.userOff) this.apply(run, light, {on: false});
        } catch (error) {
          run.warnOnce(`error:${light.id}`, error.message);
        }
        continue;
      }
      if (light.music && this.music) this.music.leave(light, {restore: false});
      if (!snap.on) {
        this.apply(run, light, {on: false});
      } else if (snap.mode === 'white') {
        this.apply(run, light, {on: true, brightness: snap.brightness, temperature: snap.temperature});
      } else if (snap.mode === 'colour') {
        this.apply(run, light, {on: true, color: {...snap.color}});
      } else if (snap.mode === 'effect' && snap.effect) {
        this.apply(run, light, {on: true, effect: snap.effect}); // Cololight : son effet intégré
      } else if (snap.mode === 'drawing' && snap.drawing) {
        this.apply(run, light, {on: true, drawing: snap.drawing}); // Cololight : son dessin
      } else {
        this.apply(run, light, {on: true});
      }
    }
  },

  // ─── Conditions ────────────────────────────────────────────────────────────

  evaluate(run, cond, since) {
    switch (cond.type) {
      case 'lamp': {
        const light = this.lightsById.get(cond.lamp);
        if (!light) {
          run.warnOnce(`missing:${cond.lamp}`, `lampe « ${cond.lamp} » introuvable.`);
          return false;
        }
        if (cond.state === 'offline') return !light.online;
        const snap = light.snapshot();
        return snap.online && (cond.state === 'on' ? snap.on : !snap.on);
      }
      case 'daylight':
        if (!this.location) {
          run.warnOnce('location', 'position non configurée, « il fait jour / nuit » vaut toujours faux.');
          return false;
        }
        return time.isDaylight(Date.now(), this.location) === (cond.value === 'day');
      case 'between':
        return time.inTimeRange(Date.now(), cond.from, cond.to);
      case 'weekday':
        return cond.days.includes(time.isoDay(new Date()));
      case 'signal':
        return this.events.some(event => event.type === 'signal' && event.name === cond.name && event.at >= since);
      case 'lampChange':
        return this.events.some(event => event.type === 'lampChange' && event.lamp === cond.lamp && event.at >= since);
      case 'and':
        return this.evaluate(run, cond.a, since) && this.evaluate(run, cond.b, since);
      case 'or':
        return this.evaluate(run, cond.a, since) || this.evaluate(run, cond.b, since);
      case 'not':
        return !this.evaluate(run, cond.a, since);
      default:
        return false;
    }
  },
};
