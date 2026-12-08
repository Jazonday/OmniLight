import {notAllowed, readJsonBody, sendEmpty, sendJson} from '../respond.js';
import {DRAWING_BODY_LIMIT, appliedDrawing, framesOf, safeInterval, validateDrawing} from '../../../shared/cololight-drawing.js';
import {HttpError} from '../../errors.js';

/*
 * Cololight : forme (disposition des hexagones + ordre de la chaîne) et créations (dessins
 * statiques ou animés, « Mes créations »).
 *   PUT    /api/cololight/:id/shape     enregistre la forme (corps : { hexes: [{q, r}, …] })
 *   DELETE /api/cololight/:id/shape     efface la forme (retour à un seul hexagone)
 *   POST   /api/cololight/:id/creations            nouvelle création, affichée tout de suite
 *                                                (corps : { name?, frames, interval?, mesh? })
 *   GET    /api/cololight/:id/creations/:cid       la création entière (pour l'éditeur)
 *   PUT    /api/cololight/:id/creations/:cid       la modifie et l'affiche
 *   DELETE /api/cololight/:id/creations/:cid       la supprime
 *   POST   /api/cololight/:id/creations/:cid/show  l'affiche sur la lampe
 *   PUT    /api/cololight/:id/preview   montre une image (ou joue une animation) sans changer
 *                                       l'état retenu (corps : { leds: image } ou
 *                                       { frames: [image, …], interval }) — éditeurs
 *   DELETE /api/cololight/:id/preview   fin de l'aperçu : la lampe reprend son état
 */
export async function cololightRoutes(req, res, pathname, {shapes, drawings, lightsById, music}) {
  const shapeMatch = pathname.match(/^\/api\/cololight\/([\w:-]+)\/shape$/);
  if (shapeMatch) return shapeRoute(req, res, shapeMatch[1], {shapes, lightsById});

  const creationsMatch = pathname.match(/^\/api\/cololight\/([\w:-]+)\/creations(?:\/([\w-]+))?(\/show)?$/);
  if (creationsMatch) {
    const [, id, creationId, show] = creationsMatch;
    return creationsRoute(req, res, {id, creationId, show: Boolean(show)}, {drawings, lightsById, music});
  }

  const previewMatch = pathname.match(/^\/api\/cololight\/([\w:-]+)\/preview$/);
  if (previewMatch) return previewRoute(req, res, previewMatch[1], {lightsById});

  return false;
}

async function previewRoute(req, res, id, {lightsById}) {
  const light = lightsById.get(id);
  if (!light || light.type !== 'cololight') throw new HttpError(404, 'Cette lampe n\'est pas une Cololight.');
  if (req.method === 'PUT') {
    const body = await readJsonBody(req, DRAWING_BODY_LIMIT);
    const frames = framesOf(body);
    const problem = validateDrawing({frames}, light.beads);
    if (problem) throw new HttpError(400, problem);
    if (!light.online) throw new HttpError(503, `${light.name} ne répond pas.`);
    // Vitesse ralentie s'il le faut : au plus 3 éclats par seconde (garde-fou).
    await light.preview(frames, safeInterval(frames, body?.interval));
    sendEmpty(res);
  } else if (req.method === 'DELETE') {
    light.endPreview();
    sendEmpty(res);
  } else {
    notAllowed(res);
  }
  return true;
}

function shapeRoute(req, res, id, {shapes, lightsById}) {
  if (req.method === 'PUT') {
    return readJsonBody(req).then(body => {
      const shape = shapes.set(id, body);
      sendJson(res, 200, {shape, light: lightsById.get(id)?.wire() || null});
      return true;
    });
  }
  if (req.method === 'DELETE') {
    shapes.clear(id);
    sendEmpty(res);
    return true;
  }
  notAllowed(res);
  return true;
}

async function creationsRoute(req, res, {id, creationId, show}, {drawings, lightsById, music}) {
  const light = lightsById.get(id);
  // Affichée tout de suite (une animation est jouée en boucle par le hub). Choisir une
  // création est un réglage comme un autre : la lampe quitte le mode Musique.
  const display = creation => {
    if (!light) return;
    const patch = {drawing: appliedDrawing(creation)};
    music?.beforePatch(light, patch);
    light.apply(patch);
  };
  if (show) {
    if (req.method !== 'POST') return notAllowed(res), true;
    const creation = drawings.get(id, creationId);
    display(creation);
    sendJson(res, 200, {light: light?.wire() || null});
  } else if (!creationId) {
    if (req.method !== 'POST') return notAllowed(res), true;
    const creation = drawings.create(id, await readJsonBody(req, DRAWING_BODY_LIMIT));
    display(creation);
    sendJson(res, 201, {creation, light: light?.wire() || null});
  } else if (req.method === 'GET') {
    sendJson(res, 200, drawings.get(id, creationId));
  } else if (req.method === 'PUT') {
    const creation = drawings.update(id, creationId, await readJsonBody(req, DRAWING_BODY_LIMIT));
    display(creation);
    sendJson(res, 200, {creation, light: light?.wire() || null});
  } else if (req.method === 'DELETE') {
    drawings.remove(id, creationId);
    sendEmpty(res);
  } else {
    notAllowed(res);
  }
  return true;
}
