import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import {HttpError} from './errors.js';
import {loadVersioned, writeJson} from './storage.js';
import {cleanColour, cleanInterval, framesOf, hexColour, safeInterval, validateDrawing} from '../shared/cololight-drawing.js';
import {hexesOf, layoutsOf} from '../shared/cololight-shape.js';
import {exampleCreations} from './cololight-examples.js';

/*
 * Créations des Cololight (« Mes créations ») : dessins LED par LED, statiques (une image) ou
 * animés (plusieurs images et leur cadence), par lampe. Enregistrées dans data/drawings.json,
 * partagées entre le PC et le téléphone et retrouvées au redémarrage.
 *
 * Une création : { id, name, frames: [image…], interval?, mesh? }.
 * light.creations en garde un résumé léger pour l'interface (voir summary) ; l'éditeur lit
 * la création entière avec get().
 *
 * Les dessins natifs d'OmniLight (cololight-examples.js : Arc-en-ciel, Soleil couchant…) ne
 * sont pas des créations : rangés avec les effets natifs, ils s'affichent comme une création
 * (get, show) mais ne se modifient ni ne se suppriment. light.nativeDrawings en donne le
 * résumé.
 *
 * Événement émis : "change" après chaque enregistrement ou suppression.
 */
export const MAX_CREATIONS = 50;
const NAME_MAX = 40;

const MIGRATIONS = [
  data => ({drawings: data.drawings && typeof data.drawings === 'object' ? data.drawings : {}}),
  // v2 : une liste de créations par lampe (avant : un seul dessin, devenu « Mon dessin »).
  data => ({
    drawings: Object.fromEntries(Object.entries(data.drawings || {}).map(([lightId, drawing]) =>
      [lightId, drawing && typeof drawing === 'object' ? [{...drawing, id: 'mon-dessin', name: 'Mon dessin'}] : []])),
  }),
  // v3 : les exemples (« exemple-… ») ajoutés un temps à « Mes créations » deviennent des
  // dessins natifs : on les retire des créations.
  data => ({
    drawings: Object.fromEntries(Object.entries(data.drawings || {}).map(([lightId, list]) =>
      [lightId, Array.isArray(list) ? list.filter(item => !String(item?.id || '').startsWith('exemple-')) : []])),
  }),
];

export const isNativeDrawing = id => String(id).startsWith('exemple-');

export class CololightDrawings extends EventEmitter {
  constructor({filePath, lights}) {
    super();
    this.filePath = filePath;
    this.lights = new Map(lights.filter(light => light.type === 'cololight').map(light => [light.id, light]));
    this.creations = {}; // lightId → [création]
    this._load();
  }

  list(lightId) {
    return this.creations[lightId] || [];
  }

  get(lightId, creationId) {
    const light = this._light(lightId);
    const creation = this.list(lightId).find(item => item.id === creationId)
      || exampleCreations(light.beads, light.shape ? hexesOf(light.shape).length : null).find(item => item.id === creationId);
    if (!creation) throw new HttpError(404, 'Création introuvable.');
    return creation;
  }

  create(lightId, body) {
    const light = this._light(lightId);
    const list = this.list(lightId);
    if (list.length >= MAX_CREATIONS) throw new HttpError(400, `${MAX_CREATIONS} créations au plus par lampe.`);
    const creation = this._clean(light, body, {id: newId(), name: defaultName(list, body)});
    this.creations[lightId] = [...list, creation];
    this._changed(light);
    return creation;
  }

  update(lightId, creationId, body) {
    const light = this._light(lightId);
    if (isNativeDrawing(creationId)) throw new HttpError(400, 'Dessin natif : il ne se modifie pas.');
    const previous = this.get(lightId, creationId);
    const creation = this._clean(light, body, {id: previous.id, name: previous.name});
    this.creations[lightId] = this.list(lightId).map(item => (item.id === creationId ? creation : item));
    this._changed(light);
    return creation;
  }

  remove(lightId, creationId) {
    const light = this._light(lightId);
    if (isNativeDrawing(creationId)) throw new HttpError(400, 'Dessin natif : il ne se supprime pas.');
    this.get(lightId, creationId);
    this.creations[lightId] = this.list(lightId).filter(item => item.id !== creationId);
    this._changed(light);
  }

  _light(lightId) {
    const light = this.lights.get(lightId);
    if (!light) throw new HttpError(404, 'Cette lampe n\'est pas une Cololight.');
    return light;
  }

  _clean(light, body, {id, name}) {
    const clean = cleanDrawing(body);
    const problem = validateDrawing(clean, light.beads);
    if (problem) throw new HttpError(400, problem);
    const given = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) : '';
    return {id, name: given || name, ...clean};
  }

  _changed(light) {
    this._publish(light);
    light._emitDetails();
    this._write();
    this.emit('change', this.creations);
  }

  _write() {
    // Sans indentation : avec des animations, ce fichier pèse vite plusieurs Mo.
    writeJson(this.filePath, {version: MIGRATIONS.length, drawings: this._persisted()}, {compact: true});
  }

  // Les créations de démonstration (lampes simulées) ne sont jamais écrites dans le fichier.
  _persisted() {
    return Object.fromEntries(Object.entries(this.creations).filter(([lightId]) => !this.lights.get(lightId)?.demoCreations));
  }

  _publish(light) {
    const list = this.list(light.id);
    Object.defineProperty(light, 'creations', {
      configurable: true, enumerable: true,
      get: () => list.map(creation => summary(creation, light.shape)),
    });
    Object.defineProperty(light, 'nativeDrawings', {
      configurable: true, enumerable: true,
      get: () => exampleCreations(light.beads, light.shape ? hexesOf(light.shape).length : null).map(creation => summary(creation, light.shape)),
    });
  }

  _load() {
    const saved = loadVersioned(this.filePath, MIGRATIONS, {drawings: {}});
    for (const light of this.lights.values()) {
      const stored = Array.isArray(saved.drawings?.[light.id]) ? saved.drawings[light.id] : null;
      const source = stored || light.demoCreations || [];
      this.creations[light.id] = source.slice(0, MAX_CREATIONS).flatMap(item => {
        const clean = cleanDrawing(item);
        if (validateDrawing(clean, light.beads)) return [];
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, NAME_MAX) : 'Sans nom';
        return [{id: typeof item.id === 'string' && item.id ? item.id.slice(0, 64) : newId(), name, ...clean}];
      });
      this._publish(light);
    }
  }
}

/*
 * Résumé d'une création pour l'interface : nom, nombre d'images, cadence, et pour chaque
 * image la couleur de chaque hexagone (sa LED centrale) — de quoi dessiner et animer les
 * vignettes sans envoyer toutes les LED à chaque mise à jour.
 */
export function summary(creation, shape) {
  const frames = framesOf(creation);
  const hexes = hexesOf(shape);
  const layouts = layoutsOf(shape);
  const result = {
    id: creation.id, name: creation.name, frameCount: frames.length,
    hexColours: frames.map(frame => hexes.map((_, i) => hexColour(frame, i, layouts[i]))),
  };
  if (frames.length > 1) result.interval = cleanInterval(creation.interval);
  if (creation.mesh) result.mesh = creation.mesh;
  return result;
}

const newId = () => `c${crypto.randomBytes(5).toString('hex')}`;

function defaultName(list, body) {
  const animated = framesOf(body).length > 1;
  const base = animated ? 'Animation' : 'Dessin';
  const taken = new Set(list.map(item => item.name));
  for (let n = 1; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

// Ne garde que { frames: [[ [r,v,b] ] ], interval?, mesh? }, couleurs bornées à 0–255.
// mesh : maille utilisée dans l'éditeur ("large" ou "fine"), pour le rouvrir dessus.
function cleanDrawing(drawing) {
  const frames = framesOf(drawing).map(frame => (Array.isArray(frame) ? frame.map(cleanColour) : []));
  const clean = {frames};
  if (drawing && (drawing.mesh === 'large' || drawing.mesh === 'fine')) clean.mesh = drawing.mesh;
  // Vitesse ralentie s'il le faut : au plus 3 éclats par seconde (garde-fou).
  if (frames.length > 1) clean.interval = safeInterval(frames, drawing?.interval);
  return clean;
}
