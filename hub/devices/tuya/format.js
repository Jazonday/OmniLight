import {clamp, hsvToRgb, rgbLuminance, stateLuminance} from '../../../shared/colour.js';
/*
 * Traduction entre les réglages Tuya (DPs) et l'état « normalisé » utilisé
 * par l'API et l'interface. Chaque marque aura plus tard son propre fichier
 * de ce type : l'interface ne connaît que l'état normalisé.
 *
 * Ampoules Tuya « type B » (vérifié sur les AISIRER) :
 *   DP 20  allumage          true / false
 *   DP 21  mode              "white" | "colour" | "scene" | "music"
 *   DP 22  luminosité blanc  10 à 1000
 *   DP 23  température       0 à 1000
 *   DP 24  couleur           "HHHHSSSSVVVV" en hexadécimal
 *                            (teinte 0–360, saturation 0–1000, valeur 0–1000)
 *
 * État normalisé (valeurs entières) :
 *   on           booléen
 *   mode         "white" | "colour" | "scene" | "music" | null
 *   brightness   1 à 100   (intensité en mode blanc)
 *   temperature  0 à 100, au dixième près (0 = blanc chaud, vérifié sur les AISIRER)
 *   color        { h: 0–360, s: 0–100, v: 1–100 }   (v = intensité en mode couleur)
 */

const DP = {
  power: '20',
  mode: '21',
  brightness: '22',
  temperature: '23',
  color: '24',
};


function decodeColor(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{12}$/i.test(hex)) {
    return {h: 0, s: 0, v: 100};
  }
  const h = parseInt(hex.slice(0, 4), 16);
  const s = parseInt(hex.slice(4, 8), 16);
  const v = parseInt(hex.slice(8, 12), 16);
  return {
    h: clamp(h, 0, 360),
    s: clamp(Math.round(s / 10), 0, 100),
    v: clamp(Math.round(v / 10), 1, 100),
  };
}

function encodeColor({h, s, v}) {
  const hex = n => Math.round(n).toString(16).padStart(4, '0');
  return hex(clamp(h, 0, 360)) + hex(clamp(s * 10, 0, 1000)) + hex(clamp(v * 10, 10, 1000));
}

function dpsToState(dps) {
  const mode = typeof dps[DP.mode] === 'string' ? dps[DP.mode] : null;
  return {
    on: dps[DP.power] === true,
    mode,
    brightness: clamp(Math.round((Number(dps[DP.brightness]) || 10) / 10), 1, 100),
    temperature: clamp(Math.round(Number(dps[DP.temperature]) || 0) / 10, 0, 100),
    color: decodeColor(dps[DP.color]),
  };
}

/*
 * Transforme une modification normalisée en DPs à envoyer.
 * - Régler l'intensité ou la température passe l'ampoule en mode blanc.
 * - Régler la couleur passe l'ampoule en mode couleur.
 * - Une couleur partielle (ex. { h: 120 }) est complétée avec la couleur actuelle.
 */
function patchToDps(patch, currentDps) {
  const dps = {};

  if (patch.brightness !== undefined || patch.temperature !== undefined) {
    dps[DP.mode] = 'white';
  }
  if (patch.color !== undefined) {
    dps[DP.mode] = 'colour';
  }
  if (patch.mode !== undefined) {
    dps[DP.mode] = patch.mode;
  }
  if (patch.on !== undefined) {
    dps[DP.power] = patch.on;
  }
  if (patch.brightness !== undefined) {
    dps[DP.brightness] = clamp(Math.round(patch.brightness * 10), 10, 1000);
  }
  if (patch.temperature !== undefined) {
    dps[DP.temperature] = clamp(Math.round(patch.temperature * 10), 0, 1000);
  }
  if (patch.color !== undefined) {
    const current = decodeColor(currentDps[DP.color]);
    dps[DP.color] = encodeColor({...current, ...patch.color});
  }

  return dps;
}

/*
 * DPs 27 (music_data) et 28 (control_data), en envoi seul :
 * 1 chiffre de transition (0 = saut, 1 = fondu fait par l'ampoule), puis en hexadécimal sur
 * 4 caractères : teinte 0–360, saturation 0–1000, valeur 0–1000, luminosité blanc, température.
 * En couleur, luminosité et température valent 0.
 */
function encodeLive({h, s, v}, smooth = true) {
  const hex = n => Math.round(n).toString(16).padStart(4, '0');
  return `${smooth ? 1 : 0}${hex(clamp(h, 0, 360))}${hex(clamp(s * 10, 0, 1000))}${hex(clamp(v * 10, 10, 1000))}00000000`;
}

// Réglages bruts pour la synchro musicale et l'essai de vitesse.
//   method : "colour" (DP 24), "music" (DP 27, avec DP 21 = music) ou "realtime" (DP 28)
// Ajoute l'allumage et le mode quand l'ampoule n'y est pas encore (d'après `current`).
function live(method, color, {smooth = true, current = {}} = {}) {
  const dps = method === 'colour'
    ? {[DP.color]: encodeColor(color)}
    : {[method === 'music' ? '27' : '28']: encodeLive(color, smooth)};
  const mode = liveMode(method);
  if (current[DP.mode] !== mode) dps[DP.mode] = mode;
  if (current[DP.power] !== true) dps[DP.power] = true;
  return dps;
}

const liveMode = method => (method === 'music' ? 'music' : 'colour');

// Allumage + mode à envoyer avant une série de réglages bruts.
function livePrepare(method) {
  return {[DP.power]: true, [DP.mode]: liveMode(method)};
}

// Luminance (0 à 1) de réglages bruts envoyés tels quels (synchro musicale, essais), pour le
// garde-fou contre les clignotements : la couleur des DPs 27 / 28, sinon l'état qui en résulte.
function rawLuminance(dps, current = {}) {
  for (const key of ['27', '28']) {
    const text = dps?.[key];
    if (typeof text === 'string' && text.length >= 13) {
      const {h, s, v} = decodeColor(text.slice(1, 13));
      return rgbLuminance(hsvToRgb(h, s, v));
    }
  }
  return stateLuminance(dpsToState({...current, ...dps}));
}

export const tuyaCodec = {toState: dpsToState, toDps: patchToDps, live, livePrepare, rawLuminance};

export {DP, decodeColor, encodeColor, encodeLive, dpsToState, patchToDps};
