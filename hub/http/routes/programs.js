import {HttpError} from '../../errors.js';
import {sendJson, sendEmpty, notAllowed, readJsonBody} from '../respond.js';

// /api/programs : liste, création, aperçu, essai, modification, lancement.
//   POST   /api/programs/test   essaie un programme sans l'enregistrer (corps : le programme)
//   GET    /api/programs/test   { running } — l'essai tourne-t-il encore ?
//   DELETE /api/programs/test   arrête l'essai

const PROGRAM_LIMIT = 512 * 1024; // un programme à blocs embarque son espace de travail

export async function programsRoutes(req, res, pathname, {programs}) {
  if (pathname === '/api/programs') {
    if (req.method === 'GET') sendJson(res, 200, programs.list());
    else if (req.method === 'POST') sendJson(res, 201, programs.create(await readJsonBody(req, PROGRAM_LIMIT)));
    else notAllowed(res);
    return true;
  }

  if (pathname === '/api/programs/preview') {
    if (req.method !== 'POST') notAllowed(res);
    else sendJson(res, 200, programs.preview(await readJsonBody(req)));
    return true;
  }

  if (pathname === '/api/programs/test') {
    if (req.method === 'POST') sendJson(res, 200, programs.test(await readJsonBody(req, PROGRAM_LIMIT)));
    else if (req.method === 'GET') sendJson(res, 200, programs.testStatus());
    else if (req.method === 'DELETE') {
      programs.stopTest();
      sendEmpty(res);
    } else notAllowed(res);
    return true;
  }

  const match = pathname.match(/^\/api\/programs\/([\w-]+)(?:\/(start|test|stop|restart))?$/);
  if (!match) return false;
  const [, id, command] = match;

  if (command) {
    if (req.method !== 'POST') {
      notAllowed(res);
      return true;
    }
    if (command === 'start') programs.launch(id);
    if (command === 'test') programs.launch(id, {test: true});
    if (command === 'stop') programs.stop(id);
    if (command === 'restart') programs.restart(id);
    sendEmpty(res);
    return true;
  }

  if (req.method === 'PUT') {
    sendJson(res, 200, programs.update(id, await readJsonBody(req, PROGRAM_LIMIT)));
  } else if (req.method === 'PATCH') {
    const body = await readJsonBody(req);
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, '"enabled" doit valoir true ou false.');
    programs.setEnabled(id, body.enabled);
    sendEmpty(res);
  } else if (req.method === 'DELETE') {
    programs.remove(id);
    sendEmpty(res);
  } else {
    notAllowed(res);
  }
  return true;
}
