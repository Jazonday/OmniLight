import {HttpError} from '../../errors.js';
import {sendJson, notAllowed, readJsonBody, isInt, isTenth, requireObject} from '../respond.js';
import {COLOLIGHT_EFFECT_IDS} from '../../../shared/cololight.js';
import {DRAWING_BODY_LIMIT, appliedDrawing, validateDrawing} from '../../../shared/cololight-drawing.js';

// GET /api/lights, PATCH /api/lights/:id, POST /api/lights/:id/reconnect

function validatePatch(body, light) {
  requireObject(body);
  // La Cololight accepte en plus un effet intégré et un dessin (image LED par LED).
  const cololight = light.type === 'cololight';
  const allowed = ['on', 'mode', 'brightness', 'temperature', 'color', ...(cololight ? ['effect', 'drawing'] : [])];
  const unknown = Object.keys(body).filter(key => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new HttpError(400, `Champ inconnu : ${unknown.join(', ')}.`);
  }

  const modes = cololight ? ['white', 'colour', 'effect', 'drawing'] : ['white', 'colour'];
  const patch = {};
  if (body.on !== undefined) {
    if (typeof body.on !== 'boolean') throw new HttpError(400, '"on" doit valoir true ou false.');
    patch.on = body.on;
  }
  if (body.mode !== undefined) {
    if (!modes.includes(body.mode)) throw new HttpError(400, `"mode" doit valoir ${modes.map(m => `"${m}"`).join(' ou ')}.`);
    patch.mode = body.mode;
  }
  if (body.effect !== undefined) {
    if (!COLOLIGHT_EFFECT_IDS.includes(body.effect)) throw new HttpError(400, '"effect" doit être un effet connu.');
    patch.effect = body.effect;
  }
  if (body.drawing !== undefined) {
    const problem = validateDrawing(body.drawing, light.beads);
    if (problem) throw new HttpError(400, problem);
    patch.drawing = appliedDrawing(body.drawing); // { id?, leds, frames?, interval? }
  }
  if (body.brightness !== undefined) {
    if (!isInt(body.brightness, 1, 100)) throw new HttpError(400, '"brightness" doit être un entier de 1 à 100.');
    patch.brightness = body.brightness;
  }
  if (body.temperature !== undefined) {
    if (!isTenth(body.temperature, 0, 100)) throw new HttpError(400, '"temperature" doit être un nombre de 0 à 100, au dixième près.');
    patch.temperature = body.temperature;
  }
  if (body.color !== undefined) {
    const color = body.color;
    if (!color || typeof color !== 'object' || Array.isArray(color)) throw new HttpError(400, '"color" doit être un objet { h, s, v }.');
    const cleaned = {};
    if (color.h !== undefined) {
      if (!isInt(color.h, 0, 360)) throw new HttpError(400, '"color.h" doit être un entier de 0 à 360.');
      cleaned.h = color.h;
    }
    if (color.s !== undefined) {
      if (!isInt(color.s, 0, 100)) throw new HttpError(400, '"color.s" doit être un entier de 0 à 100.');
      cleaned.s = color.s;
    }
    if (color.v !== undefined) {
      if (!isInt(color.v, 1, 100)) throw new HttpError(400, '"color.v" doit être un entier de 1 à 100.');
      cleaned.v = color.v;
    }
    patch.color = cleaned;
  }

  if (Object.keys(patch).length === 0) {
    throw new HttpError(400, 'Aucune modification demandée.');
  }
  return patch;
}

export async function lightsRoutes(req, res, pathname, {lights, lightsById, music}) {
  if (pathname === '/api/lights' && req.method === 'GET') {
    sendJson(res, 200, lights.map(light => light.wire()));
    return true;
  }

  // Relancer les essais de reconnexion d'une lampe injoignable (bouton ↻).
  const retry = pathname.match(/^\/api\/lights\/([^/]+)\/reconnect$/);
  if (retry) {
    if (req.method !== 'POST') {
      notAllowed(res);
      return true;
    }
    const light = lightsById.get(decodeURIComponent(retry[1]));
    if (!light) {
      sendJson(res, 404, {error: 'Lampe inconnue.'});
      return true;
    }
    light.retry();
    sendJson(res, 202, light.wire());
    return true;
  }

  const match = pathname.match(/^\/api\/lights\/([^/]+)$/);
  if (!match) return false;
  if (req.method !== 'PATCH') {
    notAllowed(res);
    return true;
  }
  const light = lightsById.get(decodeURIComponent(match[1]));
  if (!light) {
    sendJson(res, 404, {error: 'Lampe inconnue.'});
    return true;
  }
  const patch = validatePatch(await readJsonBody(req, light.type === 'cololight' ? DRAWING_BODY_LIMIT : undefined), light);
  music.beforePatch(light, patch); // un réglage fait quitter le mode Musique
  light.apply(patch);
  sendJson(res, 202, light.wire());
  return true;
}
