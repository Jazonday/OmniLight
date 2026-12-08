import EventEmitter from 'node:events';
import {HttpError} from './errors.js';
import {loadVersioned, writeJson} from './storage.js';
import {hexCount, isLedLayout, validateShape} from '../shared/cololight-shape.js';

/*
 * Formes des Cololight : la disposition réelle des hexagones et l'ordre de leur chaîne, par
 * lampe (voir shared/cololight-shape.js). Enregistrées dans data/shapes.json pour être
 * partagées entre le PC et le téléphone. Une forme peut avoir moins d'hexagones que la lampe
 * n'a de LED (une Cololight marche dès un hexagone) ; sans forme, la lampe compte pour un seul
 * hexagone et tout reste utilisable (dessin, effets).
 *
 * Événement émis : "change" après chaque enregistrement ou effacement.
 */
const MIGRATIONS = [
  data => ({shapes: data.shapes && typeof data.shapes === 'object' ? data.shapes : {}}),
];

export class CololightShapes extends EventEmitter {
  constructor({filePath, lights}) {
    super();
    this.filePath = filePath;
    this.lights = new Map(lights.filter(light => light.type === 'cololight').map(light => [light.id, light]));
    this.shapes = {};
    this._load();
  }

  get(id) {
    return this.shapes[id] || null;
  }

  set(id, shape) {
    const light = this.lights.get(id);
    if (!light) throw new HttpError(404, 'Cette lampe n\'est pas une Cololight.');
    const clean = cleanShape(shape);
    const problem = validateShape(clean);
    if (problem) throw new HttpError(400, problem);
    if (shape && shape.leds !== undefined) {
      if (!Array.isArray(shape.leds) || shape.leds.length !== hexCount(clean) || !shape.leds.every(isLedLayout)) {
        throw new HttpError(400, 'Repérage des LED attendu : pour chaque hexagone, les 19 positions (0 à 18), toutes différentes.');
      }
      clean.leds = shape.leds.map(layout => [...layout]);
    } else if (light.shape?.leds && sameHexes(light.shape, clean)) {
      clean.leds = light.shape.leds; // même forme : le repérage des LED reste valable
    }
    this.shapes[id] = clean;
    light.shape = clean;
    light._emitDetails();
    this._save();
    return clean;
  }

  clear(id) {
    const light = this.lights.get(id);
    if (!light) throw new HttpError(404, 'Cette lampe n\'est pas une Cololight.');
    delete this.shapes[id];
    light.shape = null;
    light._emitDetails();
    this._save();
  }

  _load() {
    const saved = loadVersioned(this.filePath, MIGRATIONS, {shapes: {}});
    for (const [id, shape] of Object.entries(saved.shapes || {})) {
      const light = this.lights.get(id);
      const clean = cleanShape(shape);
      if (Array.isArray(shape?.leds) && shape.leds.length === hexCount(clean) && shape.leds.every(isLedLayout)) clean.leds = shape.leds;
      if (light && !validateShape(clean)) {
        this.shapes[id] = clean;
        light.shape = clean;
      }
    }
  }

  _save() {
    writeJson(this.filePath, {version: MIGRATIONS.length, shapes: this.shapes});
    this.emit('change', this.shapes);
  }
}

// Ne garde que { hexes: [{q, r}] } (coordonnées entières) ; leds (repérage) est vérifié à part.
function cleanShape(shape) {
  if (!shape || !Array.isArray(shape.hexes)) return {hexes: []};
  return {hexes: shape.hexes.map(hex => ({q: Math.trunc(Number(hex?.q)), r: Math.trunc(Number(hex?.r))}))};
}

function sameHexes(a, b) {
  return a.hexes.length === b.hexes.length && a.hexes.every((hex, i) => hex.q === b.hexes[i].q && hex.r === b.hexes[i].r);
}
