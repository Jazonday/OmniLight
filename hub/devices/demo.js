import {Light} from './light.js';
import {tuyaCodec} from './tuya/format.js';
import {cololightCodec} from './cololight/format.js';
import {cololightDetails, cololightPublic} from './cololight/light.js';
import {rgbToHsv} from '../../shared/colour.js';

// Couleur musicale (RGB) → { h, s, v } pour l'afficher dans la démo (v au moins 1).
const musicColour = rgb => {
  const hsv = rgbToHsv(rgb);
  return {...hsv, v: hsv.v || 1};
};

/*
 * Démo : une lampe « hors ligne » ne répond jamais. Ses essais de reconnexion vont plus vite
 * que sur les vraies lampes (1 s puis toutes les 3 s), pour voir l'abandon et le bouton ↻ sans
 * attendre deux minutes.
 */
export const DEMO_RECONNECT = {tries: 5, firstMs: 1000, everyMs: 3000};

function startDemo(light) {
  light.reconnectTiming = DEMO_RECONNECT;
  if (light.startOnline) light._setOnline(true);
  else light._startReconnecting(0);
}

/*
 * Lampe simulée pour travailler sur l'interface sans les ampoules
 * (node server.js --demo). Elle répond comme une ampoule Tuya, avec un peu de latence.
 */
class DemoLight extends Light {
  constructor({id, name, dps, kelvin, online = true}) {
    super({id, name, kelvin, codec: tuyaCodec});
    this.dps = {...dps};
    this.startOnline = online;
  }

  start() {
    startDemo(this);
  }

  stop() {
    this._stopReconnecting();
  }

  async _send() {
    await new Promise(resolve => setTimeout(resolve, 120));
  }

  // Comme une vraie ampoule : la couleur des DPs musique (27) et temps réel (28) s'affiche.
  async _sendRaw(dps, wait) {
    await new Promise(resolve => setTimeout(resolve, wait ? 60 : 4));
    const shown = {};
    for (const key of ['27', '28']) {
      const text = dps[key];
      if (typeof text === 'string' && text.length >= 13) {
        shown[21] = 'colour';
        shown[24] = text.slice(1, 13);
      }
    }
    for (const key of ['20', '21', '22', '23', '24']) {
      if (dps[key] !== undefined) shown[key] = dps[key];
    }
    this._mergeDps(shown);
  }
}

/*
 * Cololight simulée (6 hexagones de 19 LED), pour travailler sur l'interface. Elle garde
 * son état complet dans this.dps (comme la vraie) et répond avec un peu de latence.
 */
class DemoCololight extends Light {
  publicSnapshot() {
    return cololightPublic(this.snapshot());
  }

  details() {
    return cololightDetails(this);
  }

  constructor({id, name, dps = {}, shape = DEMO_SHAPE, online = true}) {
    super({id, name, codec: cololightCodec});
    this.type = 'cololight';
    this.beads = 114;
    this.features = {effects: true, drawing: true, musicMethods: ['colour'], leds: 114};
    this.shape = shape;
    this.demoCreations = DEMO_CREATIONS; // « Mes créations » de démonstration (jamais écrites sur disque)
    this.dps = {on: true, mode: 'colour', brightness: 100, temperature: 50, color: {h: 200, s: 100, v: 90}, effect: null, drawing: null, ...dps};
    this.startOnline = online;
  }

  start() {
    startDemo(this);
  }

  stop() {
    this._stopReconnecting();
  }

  async _send() {
    await new Promise(resolve => setTimeout(resolve, 60));
  }

  async _sendRaw(dps) {
    await new Promise(resolve => setTimeout(resolve, 4));
    if (dps && dps.colour) this._mergeDps({mode: 'colour', color: musicColour(dps.colour)});
    // Effet musical de la Cololight : la démo garde la dernière image et compte les envois.
    if (dps && dps.musicImage) {
      this.musicImage = dps.musicImage;
      this.musicImages = (this.musicImages || 0) + 1;
    }
  }

  // Aperçu des éditeurs : la démo retient la première image montrée (previewLeds) et, pour
  // une animation, toutes les images et leur cadence.
  async preview(frames, interval) {
    const list = Array.isArray(frames?.[0]?.[0]) ? frames : [frames];
    this.previewLeds = list[0];
    this.previewFrames = list.length > 1 ? list : null;
    this.previewInterval = list.length > 1 ? interval : null;
  }

  endPreview() {
    this.previewLeds = null;
    this.previewFrames = null;
    this.previewInterval = null;
  }
}

// Forme d'exemple pour la démo : 6 hexagones en arc autour de l'origine (l'hexagone au fil).
const DEMO_SHAPE = {hexes: [{q: 0, r: 0}, {q: 1, r: 0}, {q: 1, r: -1}, {q: 0, r: -1}, {q: -1, r: 0}, {q: -1, r: 1}]};

// « Mes créations » de la démo : un dessin et une animation (les dessins natifs sont à part).
const demoSolid = colours => colours.flatMap(rgb => Array.from({length: 19}, () => rgb));
const DEMO_CREATIONS = [
  {id: 'demo-dessin', name: 'My drawing', mesh: 'large', frames: [demoSolid([[255, 0, 80], [255, 120, 0], [255, 220, 0], [0, 200, 120], [0, 120, 255], [140, 0, 255]])]},
  {id: 'demo-anim', name: 'My animation', mesh: 'large', interval: 250,
    frames: [0, 1].map(step => demoSolid(Array.from({length: 6}, (_, hex) => ((hex + step) % 2 ? [0, 80, 255] : [255, 40, 0]))))},
];

// Plage en kelvins d'exemple, uniquement pour la démo.
const DEMO_KELVIN = {min: 2700, max: 6500};

export function createDemoLights() {
  return [
    new DemoLight({
      id: 'demo-plafonnier',
      name: 'Ceiling light',
      kelvin: DEMO_KELVIN,
      dps: {20: true, 21: 'white', 22: 510, 23: 307, 24: '000003e803e8'},
    }),
    new DemoLight({
      id: 'demo-lampe',
      name: 'Lamp',
      kelvin: DEMO_KELVIN,
      dps: {20: true, 21: 'colour', 22: 107, 23: 203, 24: '011203e803e8'},
    }),
    new DemoLight({
      id: 'demo-hors-ligne',
      name: 'Offline example',
      dps: {20: false, 21: 'white', 22: 500, 23: 500, 24: '000003e803e8'},
      online: false,
    }),
    new DemoCololight({
      id: 'demo-cololight',
      name: 'Cololight',
    }),
  ];
}

