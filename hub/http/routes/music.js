import {WebSocketServer} from 'ws';
import {sendJson, sendEmpty, notAllowed, readJsonBody} from '../respond.js';

// /api/music : état de la capture, lampes en mode Musique, essais ; WebSocket de capture.

export async function musicRoutes(req, res, pathname, {music}) {
  if (pathname === '/api/music' && req.method === 'GET') {
    sendJson(res, 200, {status: music.status(), test: music.testProgress(), results: music.testResults()});
    return true;
  }

  if (pathname === '/api/music/stats' && req.method === 'GET') {
    const since = Number(new URL(req.url, 'http://localhost').searchParams.get('since')) || 0;
    sendJson(res, 200, music.stats(since));
    return true;
  }

  if (pathname === '/api/music/test') {
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 202, music.startTest(music.get(String(body.lamp || '')), body.method));
    } else if (req.method === 'DELETE') {
      music.abortTest();
      sendEmpty(res);
    } else {
      notAllowed(res);
    }
    return true;
  }

  // Couleurs des ambiances (corps : { ambiance, colours: [{h, s}, …] | null pour celles d'origine) :
  //   PUT /api/music/colours/:id   pour une lampe
  //   PUT /api/music/colours       pour toutes les lampes (« Appliquer à toutes les lampes »)
  const colours = pathname.match(/^\/api\/music\/colours(?:\/([^/]+))?$/);
  if (colours) {
    if (req.method !== 'PUT') {
      notAllowed(res);
      return true;
    }
    const body = await readJsonBody(req);
    const value = body?.colours === null ? null : body?.colours;
    if (colours[1]) {
      sendJson(res, 200, music.setColours(music.get(decodeURIComponent(colours[1])), body?.ambiance, value));
    } else {
      sendJson(res, 200, {lights: music.lights.map(light => music.setColours(light, body?.ambiance, value))});
    }
    return true;
  }

  const match = pathname.match(/^\/api\/music\/lamps\/([^/]+)$/);
  if (!match) return false;
  const light = music.get(decodeURIComponent(match[1]));
  if (req.method === 'PUT') sendJson(res, 200, music.enter(light, music.validateOptions(await readJsonBody(req))));
  else if (req.method === 'DELETE') sendJson(res, 200, music.leave(light, {restore: true}));
  else notAllowed(res);
  return true;
}

// Capture du son : la page envoie ses mesures par WebSocket. Seule une page servie par
// ce hub peut s'y connecter (en-tête Origin vérifié).
export function attachMusicSocket(server, music, guard) {
  const sockets = new WebSocketServer({noServer: true, maxPayload: 4096});
  server.on('upgrade', (req, socket, head) => {
    const {pathname} = new URL(req.url, 'http://localhost');
    const host = req.headers.host;
    const origin = req.headers.origin;
    if (pathname !== '/api/music/stream' || !guard.hostAllowed(host) || !origin || !guard.sameOrigin(origin, host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => music.attach(ws, {agent: req.headers['user-agent']}));
  });
  return sockets;
}
