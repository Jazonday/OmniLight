import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createDemoLights} from './devices/demo.js';
import {TuyaLight} from './devices/tuya/light.js';
import {CololightLight} from './devices/cololight/light.js';

/*
 * Configuration du hub : config.json, variables d'environnement, emplacements des fichiers.
 *
 *   node server.js          pilote les ampoules déclarées dans config.json
 *   node server.js --demo   lampes simulées, pour travailler sur l'interface
 *
 * Variables d'environnement : PORT (3000 par défaut), HOST (0.0.0.0 par défaut,
 * mettre 127.0.0.1 pour n'autoriser que ce PC).
 */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO = process.argv.includes('--demo');
// Numéro de version de l'app (package.json), affiché dans l'interface.
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
export const PORT = Number(process.env.PORT) || 3000;
export const HOST = process.env.HOST || '0.0.0.0';

// ML_DATA_DIR : autre dossier de données (les tests de l'interface tournent sur un dossier vide).
const DATA_DIR = process.env.ML_DATA_DIR ? path.resolve(process.env.ML_DATA_DIR) : path.join(ROOT, 'data');
const suffix = DEMO ? '-demo' : '';

export const PATHS = {
  public: path.join(ROOT, 'public'),
  shared: path.join(ROOT, 'shared'),
  config: path.join(ROOT, 'config.json'),
  favorites: path.join(DATA_DIR, `favorites${suffix}.json`),
  programs: path.join(DATA_DIR, `programs${suffix}.json`),
  music: path.join(DATA_DIR, `music${suffix}.json`),
  shapes: path.join(DATA_DIR, `shapes${suffix}.json`),
  drawings: path.join(DATA_DIR, `drawings${suffix}.json`),
};

export function fail(message) {
  console.error(message);
  process.exit(1);
}

// Fuseau horaire du hub : les programmes (« à 07:00 ») sont calculés dans ce fuseau.
// Important sous Docker, où le fuseau par défaut est UTC.
function applyTimezone(timezone) {
  try {
    new Intl.DateTimeFormat('fr-FR', {timeZone: timezone});
  } catch {
    fail(`config.json: unknown time zone "${timezone}" (example: "Europe/Paris").`);
  }
  process.env.TZ = timezone;
}

// config.json : soit la liste des ampoules, soit { "devices": [...], "location": {...}, "timezone": "…" }.
export function loadConfig() {
  if (DEMO) {
    applyTimezone(process.env.TZ || 'Europe/Paris');
    return {lights: createDemoLights(), location: {latitude: 43.1203, longitude: 5.9325}, hosts: []};
  }

  if (!fs.existsSync(PATHS.config)) {
    fail('config.json not found. Copy config.example.json to config.json and fill it in,\nor run "node server.js --demo" to try the interface without any light.');
  }

  let config;
  try {
    config = JSON.parse(fs.readFileSync(PATHS.config, 'utf8'));
  } catch (error) {
    fail(`config.json is not valid JSON: ${error.message}`);
  }

  const devices = Array.isArray(config) ? config : (config && Array.isArray(config.devices) ? config.devices : []);
  if (devices.length === 0) {
    fail('config.json contains no light.');
  }

  const lights = devices.map((device, index) => {
    const label = `Appareil n°${index + 1} de config.json`;
    if (device && device.kelvin !== undefined) {
      const {min, max} = device.kelvin || {};
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1000 || max > 10000 || min >= max) {
        fail(`${label}: "kelvin" must look like { "min": 2700, "max": 6500 }.`);
      }
    }
    // Cololight : pilotage local en UDP, seulement l'IP (ni "id" ni "key").
    if (device && device.type === 'cololight') {
      if (!device.ip) fail(`${label} (Cololight): "ip" is missing.`);
      return new CololightLight(device);
    }
    // Ampoule Tuya (par défaut).
    const missing = ['id', 'key', 'ip'].filter(field => !device || !device[field]);
    if (missing.length > 0) {
      fail(`${label}: missing ${missing.join(', ')}.`);
    }
    return new TuyaLight(device);
  });

  if (!Array.isArray(config) && config.timezone !== undefined) {
    applyTimezone(String(config.timezone));
  }

  let location = null;
  if (!Array.isArray(config) && config.location !== undefined) {
    const {latitude, longitude} = config.location || {};
    if (typeof latitude !== 'number' || typeof longitude !== 'number' || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      fail('config.json: "location" must look like { "latitude": 43.1203, "longitude": 5.9325 }.');
    }
    location = {latitude, longitude};
  }

  // Noms sous lesquels le hub est joignable, en plus des adresses IP, de localhost et du nom
  // de la machine (voir hub/http/guard.js) : par exemple ["omnilight.maison"].
  let hosts = [];
  if (!Array.isArray(config) && config.hosts !== undefined) {
    if (!Array.isArray(config.hosts) || config.hosts.some(name => typeof name !== 'string' || !name.trim())) {
      fail('config.json: "hosts" must look like ["omnilight.example.com"].');
    }
    hosts = config.hosts;
  }

  return {lights, location, hosts};
}
