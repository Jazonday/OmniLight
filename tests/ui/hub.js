import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

/*
 * Outils des tests de l'interface : un hub de démo sur un dossier de données vide,
 * et Playwright (facultatif, pas dans les dépendances de l'app).
 */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    console.error('Playwright n\'est pas installé. Pour lancer les tests de l\'interface :\n'
      + '  npm install --no-save playwright\n  npx playwright install chromium');
    process.exit(1);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Lance « node server.js --demo » sur un port libre et un dossier de données neuf.
export async function startHub() {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-ui-'));
  const child = spawn(process.execPath, ['server.js', '--demo'], {
    cwd: ROOT,
    env: {...process.env, PORT: String(port), HOST: '127.0.0.1', ML_DATA_DIR: dataDir},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', chunk => {
    log += chunk;
  });
  child.stderr.on('data', chunk => {
    log += chunk;
  });

  const base = `http://localhost:${port}`;
  const api = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`Le hub de démo s'est arrêté :\n${log}`);
    try {
      const response = await fetch(`${api}/api/lights`);
      const lights = await response.json();
      if (lights.some(light => light.online)) break;
    } catch {
      // pas encore prêt
    }
    if (i > 100) throw new Error(`Le hub de démo ne répond pas :\n${log}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  return {
    base,
    api,
    dataDir,
    log: () => log,
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise(resolve => child.once('exit', resolve));
        child.kill('SIGTERM');
        await exited;
      }
      fs.rmSync(dataDir, {recursive: true, force: true});
    },
  };
}
