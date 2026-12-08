import {HttpError} from '../../errors.js';
import {sendJson, sendEmpty, notAllowed, readJsonBody, isInt, isTenth, requireObject} from '../respond.js';

// GET /api/favorites, POST /api/favorites/(white|colour), DELETE /api/favorites/:mode/:id

function validateFavorite(mode, body) {
  requireObject(body);
  if (mode === 'white') {
    if (!isInt(body.brightness, 1, 100)) throw new HttpError(400, '"brightness" doit être un entier de 1 à 100.');
    if (!isTenth(body.temperature, 0, 100)) throw new HttpError(400, '"temperature" doit être un nombre de 0 à 100, au dixième près.');
    return {brightness: body.brightness, temperature: body.temperature};
  }
  if (!isInt(body.h, 0, 360)) throw new HttpError(400, '"h" doit être un entier de 0 à 360.');
  if (!isInt(body.s, 0, 100)) throw new HttpError(400, '"s" doit être un entier de 0 à 100.');
  if (!isInt(body.v, 1, 100)) throw new HttpError(400, '"v" doit être un entier de 1 à 100.');
  return {h: body.h, s: body.s, v: body.v};
}

export async function favoritesRoutes(req, res, pathname, {favorites}) {
  if (pathname === '/api/favorites') {
    if (req.method !== 'GET') notAllowed(res);
    else sendJson(res, 200, favorites.list());
    return true;
  }

  const match = pathname.match(/^\/api\/favorites\/(white|colour)(?:\/([\w-]+))?$/);
  if (!match) return false;
  const [, mode, id] = match;
  if (!id && req.method === 'POST') {
    const values = validateFavorite(mode, await readJsonBody(req));
    sendJson(res, 201, favorites.add(mode, values));
  } else if (id && req.method === 'DELETE') {
    favorites.remove(mode, id);
    sendEmpty(res);
  } else {
    notAllowed(res);
  }
  return true;
}
