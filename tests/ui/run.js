import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import appSuite from './app.suite.js';
import cololightSuite from './cololight.suite.js';
import {loadPlaywright, startHub} from './hub.js';
import lampPageSuite from './lamp-page.suite.js';

/*
 * Tests de l'interface dans un vrai navigateur (Chromium, via Playwright).
 * Chaque suite tourne sur un hub de démo neuf (port libre, dossier de données vide) :
 * tes lampes et tes données ne sont jamais touchées.
 *
 *   npm run test:ui                 captures dans un dossier temporaire
 *   npm run test:ui -- captures     captures dans ./captures
 */

const SUITES = [
  ['Fiche lampe', lampPageSuite],
  ['Application', appSuite],
  ['Cololight', cololightSuite],
];

const out = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'ml-captures-'));
fs.mkdirSync(out, {recursive: true});
const {chromium} = loadPlaywright();

let failed = 0;
let passed = 0;
for (const [name, suite] of SUITES) {
  console.log(`\n${name}`);
  const hub = await startHub();
  try {
    const {results, errors} = await suite({base: hub.base, out, chromium});
    for (const line of results) console.log(`  ${line}`);
    passed += results.filter(line => line.startsWith('OK')).length;
    failed += results.filter(line => line.startsWith('ÉCHEC')).length;
    if (errors.length > 0) {
      failed += 1;
      console.log(`  ÉCHEC messages d'erreur dans la page :\n    ${errors.join('\n    ')}`);
    }
  } catch (error) {
    failed += 1;
    console.log(`  ÉCHEC la suite s'est arrêtée : ${error.stack}`);
  } finally {
    await hub.stop();
  }
}

console.log(`\n${passed} vérification(s) réussie(s), ${failed} échec(s). Captures : ${out}`);
process.exitCode = failed > 0 ? 1 : 0;
