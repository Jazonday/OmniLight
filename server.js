/*
 * OmniLight — hub local
 *
 *   node server.js          pilote les ampoules déclarées dans config.json
 *   node server.js --demo   lampes simulées, pour travailler sur l'interface
 *
 * Ce fichier assemble les morceaux (voir hub/) et démarre le serveur.
 */

import os from 'node:os';
import {DEMO, HOST, PATHS, PORT, VERSION, fail, loadConfig} from './hub/config.js';
import {Favorites} from './hub/favorites.js';
import {Programs} from './hub/programs/engine.js';
import {Music} from './hub/music/engine.js';
import {CololightShapes} from './hub/cololight-shapes.js';
import {CololightDrawings} from './hub/cololight-drawings.js';
import {createHubServer} from './hub/http/server.js';

const {lights, location, hosts} = loadConfig();
const favorites = new Favorites(PATHS.favorites);
const music = new Music({lights, filePath: PATHS.music});
const shapes = new CololightShapes({filePath: PATHS.shapes, lights});
const drawings = new CololightDrawings({filePath: PATHS.drawings, lights});
const programs = new Programs({filePath: PATHS.programs, lights, favorites, location, music, drawings});
const hub = createHubServer({lights, favorites, programs, music, shapes, drawings, hosts});

hub.server.listen(PORT, HOST, () => {
  console.log(`OmniLight ${VERSION}${DEMO ? ' (demo)' : ''}: http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses || []) {
        if (address.family === 'IPv4' && !address.internal) {
          console.log(`On the local network: http://${address.address}:${PORT}`);
        }
      }
    }
  }
  for (const light of lights) {
    light.start();
  }
  programs.start();
  music.start();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = new Date().toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
  console.log(`Hub time zone: ${zone} (it is ${clock}). Programs follow this time.`);
  if (!location) {
    console.log('No location configured: sun-based programs are inactive (see README).');
  }
});

hub.server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    fail(`Port ${PORT} is already in use. Start on another port: PORT=3001 node server.js`);
  }
  fail(error.message);
});

function shutdown() {
  programs.stopAll();
  music.stop();
  for (const light of lights) {
    light.stop();
  }
  hub.close();
  hub.server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
