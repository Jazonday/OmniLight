import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {HttpError} from '../errors.js';
import {PATHS} from '../config.js';
import {SECURITY_HEADERS, pageHeaders, sendJson, notAllowed} from './respond.js';
import {createEvents} from './events.js';
import {createGuard} from './guard.js';
import {lightsRoutes} from './routes/lights.js';
import {favoritesRoutes} from './routes/favorites.js';
import {programsRoutes} from './routes/programs.js';
import {musicRoutes, attachMusicSocket} from './routes/music.js';
import {cololightRoutes} from './routes/cololight.js';

/*
 * Serveur HTTP du hub : API (routes/), flux temps réel (events.js), WebSocket de la
 * musique, fichiers de l'interface (public/) et catalogue commun (shared/).
 */

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.cur': 'image/x-icon',
  '.mp3': 'audio/mpeg',
};

const ROUTES = [lightsRoutes, favoritesRoutes, programsRoutes, musicRoutes, cololightRoutes];

function serveStatic(req, res, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    return sendJson(res, 400, {error: 'Adresse invalide.'});
  }

  // /shared/… vient du dossier shared/ (commun au hub et à l'interface), le reste de public/.
  const shared = relative.startsWith('/shared/');
  const root = shared ? PATHS.shared : PATHS.public;
  const filePath = path.normalize(path.join(root, shared ? relative.slice('/shared'.length) : relative));
  if (!filePath.startsWith(root + path.sep)) {
    return sendJson(res, 404, {error: 'Introuvable.'});
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      return sendJson(res, 404, {error: 'Introuvable.'});
    }
    const type = CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream';
    const cache = filePath.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers = type.startsWith('text/html') ? pageHeaders(req) : SECURITY_HEADERS;
    res.writeHead(200, {...headers, 'Content-Type': type, 'Cache-Control': cache});
    res.end(req.method === 'HEAD' ? undefined : content);
  });
}

export function createHubServer({lights, favorites, programs, music, shapes, drawings, hosts}) {
  const guard = createGuard({hosts});
  const context = {lights, lightsById: new Map(lights.map(light => [light.id, light])), favorites, programs, music, shapes, drawings};
  const events = createEvents(context);

  async function handle(req, res) {
    // Hôte inconnu ou requête venue d'un autre site : refusée avant tout (voir guard.js).
    const refusal = guard.refusal(req);
    if (refusal) return sendJson(res, 403, {error: refusal});
    const {pathname} = new URL(req.url, 'http://localhost');
    if (pathname === '/api/events' && req.method === 'GET') {
      return events.open(req, res);
    }
    for (const route of ROUTES) {
      if (await route(req, res, pathname, context)) return undefined;
    }
    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, {error: 'Introuvable.'});
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return notAllowed(res);
    }
    return serveStatic(req, res, pathname);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) {
        console.error(error);
      }
      sendJson(res, status, {error: status === 500 ? 'Erreur interne du hub.' : error.message});
    });
  });
  attachMusicSocket(server, music, guard);

  return {server, close: () => events.close()};
}
