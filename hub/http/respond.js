import {HttpError} from '../errors.js';

// En-têtes et outils communs aux réponses HTTP du hub.

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // Les styles en ligne sont autorisés pour l'éditeur à blocs (Blockly) ; les scripts restent limités au hub.
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

// La page doit pouvoir ouvrir le WebSocket de la synchro musicale vers le hub lui-même.
export function pageHeaders(req) {
  const host = req.headers.host;
  if (!host || !/^[\w.-]+(:\d+)?$|^\[[\da-f:]+\](:\d+)?$/i.test(host)) return SECURITY_HEADERS;
  return {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': `${SECURITY_HEADERS['Content-Security-Policy']}; connect-src 'self' ws://${host} wss://${host}`,
  };
}

export function sendJson(res, status, data) {
  res.writeHead(status, {...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(data));
}

export function sendEmpty(res) {
  res.writeHead(204, SECURITY_HEADERS);
  res.end();
}

export function notAllowed(res) {
  sendJson(res, 405, {error: 'Méthode non autorisée.'});
}

export function readJsonBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'Requête trop volumineuse.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new HttpError(400, 'JSON invalide.'));
      }
    });
    req.on('error', reject);
  });
}

// Petites vérifications partagées par les routes.
export function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

// Nombre au dixième près (la température en kelvins a besoin de cette précision).
export function isTenth(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max &&
    Math.abs(value * 10 - Math.round(value * 10)) < 1e-9;
}

export function requireObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Corps de requête attendu : un objet JSON.');
  }
  return body;
}
