import {request} from '../core/api.js';
import {$, toast} from '../core/dom.js';
import {render} from '../core/router.js';
import {
  CENTER_LED, LEDS_PER_HEX, LED_ROTATIONS, hexCorners, hexPixel, hexesOf, isLedLayout, ledLayout,
  rotateLayout, shapeBounds,
} from '/shared/cololight-shape.js';
import {t} from '../core/i18n.js';

/*
 * Repérage des LED de la Cololight. L'ordre réel des 19 LED d'un hexagone ne suit pas nos
 * rangées à l'écran : on le relève sur la vraie lampe, comme l'ordre du câblage.
 *
 *   1. Premier hexagone de la chaîne : la lampe allume ses LED une par une (aperçu, sans
 *      changer son état) ; on touche à l'écran l'endroit où on la voit. 19 touches.
 *   2. Hexagones suivants : ils sont identiques au premier, seulement tournés. Une LED touchée
 *      suffit à trouver la rotation, une deuxième la confirme. Si elles ne collent à aucune
 *      rotation, on repère cet hexagone LED par LED.
 *
 * À la fin, le repérage est enregistré avec la forme (shape.leds) et sert à l'éditeur de
 * dessin, à la fiche et aux effets.
 */

const SIZE = 10;
const GAP = 0.9;
const LED_SPREAD = SIZE * 0.36;
const LED_R = SIZE * 0.13;
const CHECKS = 2;                 // LED touchées pour un hexagone tourné (1 trouve, 1 confirme)
const LIT = [255, 255, 255];      // la LED à trouver
const FOUND = [60, 38, 8];        // celles déjà placées (ambre tamisé)

/*
 * ctx : { lightId, beads, hexes, layouts: [ [19 positions] | null ], index (hexagone en
 *   cours), mode: 'full' | 'turn', placed: [positions] (mode full, placed[k] = position de la
 *   LED k), rotations: [r…] encore possibles et taps: [{k, position}] (mode turn), preview }
 */
let ctx = null;

// onSaved(layouts) : appelé après l'enregistrement (l'éditeur de dessin s'en sert pour
// suivre tout de suite le nouveau repérage).
let onSavedCallback = null;

export function openLedCalibration(light, {onSaved} = {}) {
  onSavedCallback = onSaved || null;
  const hexes = hexesOf(light.shape);
  ctx = {
    lightId: light.id,
    beads: Math.max(light.features?.leds || 0, hexes.length * LEDS_PER_HEX),
    hexes,
    layouts: hexes.map(() => null),
    index: 0, mode: 'full', placed: [], rotations: [], taps: [],
    preview: light.online ? 'on' : 'off',
  };
  $('led-editor').hidden = false;
  document.body.style.overflow = 'hidden';
  renderCalibration();
}

function close() {
  if (ctx) request('DELETE', `/api/cololight/${encodeURIComponent(ctx.lightId)}/preview`).catch(() => {});
  ctx = null;
  onSavedCallback = null;
  $('led-editor').hidden = true;
  // L'éditeur de dessin reste ouvert dessous : on ne rend le défilement que s'il est fermé.
  if ($('drawing-editor').hidden) document.body.style.overflow = '';
}

// ─── Déroulé ───────────────────────────────────────────────────────────────────────────

// LED (dans l'hexagone en cours) que la lampe doit allumer maintenant.
function currentLed() {
  if (ctx.mode === 'full') return ctx.placed.length;
  const base = ctx.layouts[0];
  const asked = new Set(ctx.taps.map(tap => tap.k));
  // Une LED hors du centre (le centre ne tourne pas), de préférence loin des précédentes.
  const order = [0, 18, 9, 4, 14, ...Array.from({length: LEDS_PER_HEX}, (_, k) => k)];
  return order.find(k => !asked.has(k) && base[k] !== CENTER_LED);
}

function startHexagon(index) {
  ctx.index = index;
  ctx.placed = [];
  ctx.taps = [];
  ctx.rotations = [0, 1, 2, 3, 4, 5];
  ctx.mode = index === 0 || !ctx.layouts[0] ? 'full' : 'turn';
}

function tap(position) {
  if (ctx.mode === 'full') {
    if (ctx.placed.includes(position)) return;
    ctx.placed.push(position);
    if (ctx.placed.length === LEDS_PER_HEX) finishHexagon(ctx.placed);
  } else {
    const k = currentLed();
    const base = ctx.layouts[0];
    ctx.taps.push({k, position});
    ctx.rotations = ctx.rotations.filter(r => LED_ROTATIONS[r][base[k]] === position);
    if (ctx.rotations.length === 0) {
      toast(t('Hexagone n°{n} : ces LED ne collent à aucune rotation du premier. On le repère LED par LED.', {n: ctx.index + 1}));
      ctx.mode = 'full';
      ctx.placed = [];
      ctx.taps = [];
    } else if (ctx.taps.length >= CHECKS && ctx.rotations.length === 1) {
      finishHexagon(rotateLayout(base, ctx.rotations[0]));
    }
  }
  renderCalibration();
}

function finishHexagon(layout) {
  ctx.layouts[ctx.index] = [...layout];
  if (ctx.index + 1 < ctx.hexes.length) startHexagon(ctx.index + 1);
  else save();
}

function undo() {
  if (ctx.mode === 'full' && ctx.placed.length) ctx.placed.pop();
  else if (ctx.mode === 'turn' && ctx.taps.length) startHexagon(ctx.index);
  else if (ctx.index > 0) {
    ctx.layouts[ctx.index - 1] = null;
    startHexagon(ctx.index - 1); // revenir à l'hexagone d'avant
  }
  renderCalibration();
}

async function save() {
  const layouts = ctx.layouts;
  if (!layouts.every(isLedLayout)) return;
  const id = ctx.lightId;
  try {
    await request('PUT', `/api/cololight/${encodeURIComponent(id)}/shape`, {hexes: ctx.hexes, leds: layouts});
    toast(t('LED repérées : l\'écran suit maintenant ta lampe.'));
    const callback = onSavedCallback;
    close();
    callback?.(layouts);
    render();
  } catch (error) {
    toast(error.message);
  }
}

// ─── Aperçu sur la lampe ───────────────────────────────────────────────────────────────

function showPreview() {
  if (ctx.preview === 'off' || ctx.done) return;
  const k = currentLed();
  if (k === undefined) return;
  const leds = Array.from({length: ctx.beads}, () => [0, 0, 0]);
  const start = ctx.index * LEDS_PER_HEX;
  if (ctx.mode === 'full') ctx.placed.forEach((_, done) => { leds[start + done] = FOUND; });
  else ctx.taps.forEach(tapped => { leds[start + tapped.k] = FOUND; });
  leds[start + k] = LIT;
  const id = ctx.lightId;
  request('PUT', `/api/cololight/${encodeURIComponent(id)}/preview`, {leds})
    .catch(() => {
      if (!ctx || ctx.lightId !== id || ctx.preview === 'off') return;
      ctx.preview = 'off';
      renderCalibration();
    });
}

// ─── Affichage ─────────────────────────────────────────────────────────────────────────

const round = value => Math.round(value * 100) / 100;

function renderCalibration() {
  if (!ctx) return;
  const step = $('led-step-text');
  const n = ctx.index + 1;
  if (ctx.preview === 'off') {
    step.textContent = t('Lampe injoignable : le repérage a besoin de voir les LED s\'allumer. Vérifie qu\'elle est sous tension, puis recommence.');
  } else if (ctx.mode === 'full') {
    step.textContent = t('Hexagone n°{n} : une LED est allumée en blanc sur ta lampe (les précédentes en ambre). Touche-la ici, en regardant la lampe directement. ({step}/19)', {n, step: ctx.placed.length + 1});
  } else {
    step.textContent = t('Hexagone n°{n} : touche la LED allumée en blanc. Les hexagones sont identiques, seulement tournés : deux LED suffisent. ({step}/{total})', {n, step: ctx.taps.length + 1, total: CHECKS});
  }

  const svg = $('led-svg');
  const bounds = shapeBounds(ctx.hexes, SIZE);
  svg.setAttribute('viewBox', `${round(bounds.minX)} ${round(bounds.minY)} ${round(bounds.maxX - bounds.minX)} ${round(bounds.maxY - bounds.minY)}`);
  // LED déjà touchées dans l'hexagone en cours (les deux modes), colorées à l'écran.
  const used = new Set(ctx.mode === 'full' ? ctx.placed : ctx.taps.map(tapped => tapped.position));
  svg.innerHTML = ctx.hexes.map((hex, i) => {
    const center = hexPixel(hex, SIZE);
    const corners = hexCorners(center, SIZE * GAP).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
    const state = i === ctx.index ? 'current' : ctx.layouts[i] ? 'done' : 'todo';
    const outline = `<polygon class="led-hex led-hex-${state}" points="${corners}" />`;
    if (i !== ctx.index || ctx.preview === 'off') return outline;
    return outline + ledLayout.map((pos, position) => {
      const cx = round(center.x + pos.x * LED_SPREAD);
      const cy = round(center.y + pos.y * LED_SPREAD);
      return `<circle class="led-dot${used.has(position) ? ' led-dot-found' : ''}" data-position="${position}" cx="${cx}" cy="${cy}" r="${round(LED_R)}" />`;
    }).join('');
  }).join('');

  const actions = $('led-actions');
  actions.innerHTML = '';
  const canUndo = (ctx.mode === 'full' && ctx.placed.length) || (ctx.mode === 'turn' && ctx.taps.length) || ctx.index > 0;
  for (const {label, onClick, disabled} of [
    {label: t('Annuler la dernière'), onClick: undo, disabled: !canUndo || ctx.preview === 'off'},
    {label: t('Fermer'), onClick: close},
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-quiet';
    button.textContent = label;
    button.disabled = Boolean(disabled);
    button.addEventListener('click', onClick);
    actions.append(button);
  }
  showPreview();
}

// ─── Événements ────────────────────────────────────────────────────────────────────────

$('led-svg').addEventListener('click', event => {
  if (!ctx || ctx.preview === 'off') return;
  const dot = event.target.closest('[data-position]');
  if (dot && !dot.classList.contains('led-dot-found')) tap(Number(dot.dataset.position));
});
$('led-cancel').addEventListener('click', close);
$('led-editor').addEventListener('click', event => {
  if (event.target === $('led-editor')) close();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && ctx) {
    close();
    event.stopImmediatePropagation(); // l'éditeur de dessin, dessous, reste ouvert
  }
});
