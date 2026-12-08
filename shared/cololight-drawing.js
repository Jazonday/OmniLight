/*
 * Dessin d'une Cololight : une ou plusieurs images (frames) de couleurs LED par LED, communes
 * au hub et à l'interface.
 *
 * Un dessin est { id?, frames: [ image, … ], interval?, mesh? } où une image est un tableau de
 * [r, v, b] (une couleur par LED, dans l'ordre de la chaîne). Statique = une seule image ;
 * animé = plusieurs, jouées l'une après l'autre toutes les `interval` ms. On accepte aussi
 * l'ancienne forme { leds: image } (une seule image) à l'entrée.
 *
 * Deux mailles d'édition :
 *   - maille hexagone : on peint un hexagone entier (ses 19 LED prennent la même couleur) ;
 *   - maille LED : on peint chaque LED. Pour repasser en maille hexagone, on prend la couleur
 *     de la LED centrale de chaque hexagone (hexColour) — d'où l'avertissement si des LED d'un
 *     même hexagone diffèrent (hexUniform est faux).
 */

import {CENTER_LED, LEDS_PER_HEX, hexLedRange, ledAt} from './cololight-shape.js';
import {imageLuminance} from './colour.js';
import {MAX_FLASHES, loopFlashes} from './flash.js';

const clampByte = value => Math.max(0, Math.min(255, Math.round(Number(value) || 0)));

export function cleanColour(colour) {
  return Array.isArray(colour) ? [clampByte(colour[0]), clampByte(colour[1]), clampByte(colour[2])] : [0, 0, 0];
}

export function sameColour(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

// Les images d'un dessin, quelle que soit sa forme ({frames} ou {leds}).
export function framesOf(drawing) {
  if (!drawing) return [];
  if (Array.isArray(drawing.frames)) return drawing.frames;
  if (Array.isArray(drawing.leds)) return [drawing.leds];
  return [];
}

/*
 * Animation : `interval` = ms entre deux images. Vitesses proposées dans l'éditeur, en
 * images par seconde (img/s), de 0,5 à 100 : la limite réelle de la lampe n'est pas encore
 * connue, le curseur sert aussi à la trouver.
 */
export const MAX_FRAMES = 60;
export const MIN_INTERVAL = 10;   // 100 img/s
export const MAX_INTERVAL = 2000; // 0,5 img/s
export const DEFAULT_INTERVAL = 200; // 5 img/s
// Taille de requête permise pour un dessin (60 images × des centaines de LED en JSON).
export const DRAWING_BODY_LIMIT = 4 * 1024 * 1024;
export const SPEEDS = [0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100];

export function cleanInterval(interval) {
  const value = Number(interval);
  if (!Number.isFinite(value)) return DEFAULT_INTERVAL;
  return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, Math.round(value)));
}

/*
 * Garde-fou contre les clignotements (shared/flash.js) : une animation dont la lumière
 * d'ensemble monte et descend ne doit pas faire plus de 3 éclats par seconde. On compte les
 * éclats d'un tour de boucle (sur la luminance moyenne de chaque image) et on en tire la
 * vitesse la plus rapide permise. Une animation qui ne clignote pas (les couleurs tournent,
 * la lumière d'ensemble reste égale) garde toute la plage de vitesses.
 */
export const flashesPerLoop = frames => loopFlashes(frames.map(imageLuminance));

// Plus petit intervalle (ms) permis entre deux images de cette animation.
export function minSafeInterval(frames) {
  if (!Array.isArray(frames) || frames.length < 2) return MIN_INTERVAL;
  const flashes = flashesPerLoop(frames);
  if (flashes === 0) return MIN_INTERVAL;
  // flashes par tour × tours par seconde ≤ 3  ⇒  intervalle ≥ 1000 × flashes / (3 × images)
  return Math.max(MIN_INTERVAL, Math.ceil((1000 * flashes) / (MAX_FLASHES * frames.length)));
}

// L'intervalle demandé, ralenti s'il le faut pour rester sous 3 éclats par seconde.
export const safeInterval = (frames, interval) => Math.max(cleanInterval(interval), minSafeInterval(frames));

export const fpsOf = interval => 1000 / cleanInterval(interval);
export const intervalOf = fps => cleanInterval(1000 / fps);

// Ce qu'on envoie à la lampe pour afficher un dessin (état « drawing ») : la première image
// dans `leds` (fiche, vignettes), et pour un dessin animé toutes les images + leur cadence.
export function appliedDrawing(drawing) {
  const frames = framesOf(drawing);
  const applied = {leds: frames[0]};
  if (drawing?.id) applied.id = drawing.id;
  if (frames.length > 1) {
    applied.frames = frames;
    applied.interval = safeInterval(frames, drawing.interval);
  }
  return applied;
}

/*
 * Un dessin est valide s'il a au moins une image et que chaque image a exactement `beads`
 * couleurs. Si on ne connaît pas encore le nombre de LED, on se cale sur la première image.
 */
// Garde-fou contre un envoi absurde (≈ 100 hexagones), pas une limite de la lampe.
export const MAX_DRAWING_LEDS = 19 * 100;

export function validateDrawing(drawing, beads) {
  const frames = framesOf(drawing);
  if (frames.length === 0) return 'Dessin vide.';
  if (frames.length > MAX_FRAMES) return `Un dessin animé a ${MAX_FRAMES} images au plus.`;
  // Au moins les LED que la lampe annonce ; plus si la forme a plus d'hexagones (pas de plafond
  // à 6 : les LED en trop sont envoyées telles quelles). Toutes les images ont la même taille.
  const size = Array.isArray(frames[0]) ? frames[0].length : 0;
  if (beads && size < beads) return `Chaque image doit avoir au moins ${beads} LED.`;
  if (!size || size > MAX_DRAWING_LEDS) return `Chaque image doit avoir entre 1 et ${MAX_DRAWING_LEDS} LED.`;
  for (const frame of frames) {
    if (!Array.isArray(frame) || frame.length !== size) return 'Toutes les images doivent avoir le même nombre de LED.';
  }
  return null;
}

// Couleur « large » d'un hexagone (sa LED centrale) : sert à repasser en maille hexagone.
// layout : repérage des LED de cet hexagone (shape.leds[i]), pour trouver la vraie LED centrale.
export function hexColour(frame, chainIndex, layout) {
  return frame[chainIndex * LEDS_PER_HEX + ledAt(layout, CENTER_LED)] || [0, 0, 0];
}

// Les 19 LED d'un hexagone ont-elles toutes la même couleur ?
export function hexUniform(frame, chainIndex) {
  const range = hexLedRange(chainIndex);
  const first = frame[range[0]];
  return range.every(index => sameColour(frame[index], first));
}
