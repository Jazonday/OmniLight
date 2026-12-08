import {request} from '../core/api.js';
import {$, toast} from '../core/dom.js';
import {render} from '../core/router.js';
import {LEDS_PER_HEX, NEIGHBOURS, WIRE_FACE, areAdjacent, hexCorners, hexPixel, hexesOf, neighboursOf} from '/shared/cololight-shape.js';
import {t, tn} from '../core/i18n.js';

/*
 * Éditeur de forme de la Cololight, en deux étapes :
 *   1. Placer les hexagones : on part de celui au fil, on ajoute des voisins (bouton +),
 *      on en retire en les touchant. Rien sur la face du fil du premier.
 *   2. L'ordre de la chaîne : à partir du n°1 (au fil), des flèches mènent aux voisins encore
 *      libres ; on les suit jusqu'à numéroter tous les hexagones. Cet ordre fixe la
 *      numérotation des LED. Pour ne pas le deviner, la vraie lampe allume en blanc l'hexagone
 *      suivant de la chaîne (aperçu, sans changer son état) : on touche la flèche vers lui.
 *
 * Une forme peut compter autant d'hexagones qu'on veut (dès 1). La gomme (étape 1) efface
 * tout et repart de l'hexagone du fil.
 */

const ERASER_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 19.5h11M4.6 14.6l8.5-8.5a2 2 0 0 1 2.8 0l2.5 2.5a2 2 0 0 1 0 2.8l-7.6 7.6a2 2 0 0 1-1.4.6H8.3a2 2 0 0 1-1.4-.6l-2.3-2.3a1.5 1.5 0 0 1 0-2.1zM9 10.2l5.3 5.3"/></svg>';


// Couleurs de l'aperçu sur la lampe : hexagones déjà numérotés, puis le suivant à trouver.
const PREVIEW_DONE = [60, 38, 8];
const PREVIEW_NEXT = [255, 255, 255];

const SIZE = 10;
const GAP = 0.9;
const WIRE = {q: NEIGHBOURS[WIRE_FACE].q, r: NEIGHBOURS[WIRE_FACE].r};

let ctx = null; // { lightId, beads, placed: [{q,r}], chain: [{q,r}], step, preview }

const key = hex => `${hex.q},${hex.r}`;
const isOrigin = hex => hex.q === 0 && hex.r === 0;
const same = (a, b) => a.q === b.q && a.r === b.r;
const has = (list, hex) => list.some(h => same(h, hex));

export function openShapeEditor(lightId, light) {
  const beads = light.features?.leds || null;
  ctx = {
    lightId, beads,
    placed: hexesOf(light.shape).map(h => ({q: h.q, r: h.r})), chain: [], step: 1,
    preview: light.online ? 'on' : 'off', // 'on' | 'off' (lampe injoignable) | 'sent'
  };
  $('shape-editor').hidden = false;
  document.body.style.overflow = 'hidden';
  renderEditor();
}

function close() {
  if (ctx) endPreview(ctx.lightId);
  ctx = null;
  $('shape-editor').hidden = true;
  document.body.style.overflow = '';
}

// La forme reste-t-elle connexe si on enlève l'hexagone d'indice `drop` ?
function connectedWithout(placed, drop) {
  const rest = placed.filter((_, i) => i !== drop);
  if (rest.length === 0) return false;
  const seen = new Set([key(rest[0])]);
  const stack = [rest[0]];
  while (stack.length) {
    const hex = stack.pop();
    for (const n of neighboursOf(hex)) {
      if (has(rest, n) && !seen.has(key(n))) {
        seen.add(key(n));
        stack.push(n);
      }
    }
  }
  return seen.size === rest.length;
}

// Emplacements libres où ajouter un hexagone (voisins non occupés, sauf la face du fil).
function addSlots(placed) {
  const taken = new Set(placed.map(key));
  const slots = new Map();
  for (const hex of placed) {
    for (const n of neighboursOf(hex)) {
      if (taken.has(key(n)) || same(n, WIRE)) continue;
      slots.set(key(n), n);
    }
  }
  return [...slots.values()];
}

// ─── Dessin ────────────────────────────────────────────────────────────────────────────

function hexPolygon(hex, {cls, attrs = '', inner = ''}) {
  const center = hexPixel(hex, SIZE);
  const points = hexCorners(center, SIZE * GAP).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
  return `<polygon class="${cls}" points="${points}" ${attrs} />${inner}`;
}

function wireStub() {
  const c = hexPixel({q: 0, r: 0}, SIZE);
  const end = hexPixel(WIRE, SIZE);
  const x = round((c.x + end.x) / 2);
  const y = round((c.y + end.y) / 2);
  return `<line class="shape-wire" x1="${round(c.x)}" y1="${round(c.y)}" x2="${x}" y2="${y}" />`;
}

function viewBox(hexes) {
  const centers = [...hexes, ...addSlots(hexes), WIRE].map(h => hexPixel(h, SIZE));
  const xs = centers.map(p => p.x), ys = centers.map(p => p.y);
  const pad = SIZE * 1.3;
  const minX = Math.min(...xs) - pad, minY = Math.min(...ys) - pad;
  return `${round(minX)} ${round(minY)} ${round(Math.max(...xs) + pad - minX)} ${round(Math.max(...ys) + pad - minY)}`;
}

function renderStep1() {
  const {placed} = ctx;
  const count = tn('{n} hexagone', '{n} hexagones', placed.length);
  $('shape-step-text').textContent = t('Touche un + pour ajouter un hexagone, un hexagone pour l\'enlever. Celui du fil est le départ. ({count})', {count});
  const svg = $('shape-svg');
  svg.setAttribute('viewBox', viewBox(placed));

  const hexes = placed.map((hex, i) => {
    const removable = !isOrigin(hex) && connectedWithout(placed, i);
    return hexPolygon(hex, {
      cls: `shape-hex${isOrigin(hex) ? ' shape-hex-origin' : ''}${removable ? ' shape-removable' : ''}`,
      attrs: removable ? `data-remove="${i}"` : '',
    });
  }).join('');

  const slots = addSlots(placed).map(slot => {
    const center = hexPixel(slot, SIZE);
    const points = hexCorners(center, SIZE * GAP).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
    return `<g class="shape-slot" data-add="${slot.q},${slot.r}"><polygon points="${points}" />`
      + `<text x="${round(center.x)}" y="${round(center.y)}">+</text></g>`;
  }).join('');

  svg.innerHTML = wireStub() + hexes + slots;
  tools([{icon: ERASER_ICON, label: t('Tout effacer'), id: 'shape-erase', disabled: placed.length <= 1,
    onClick: () => { ctx.placed = [{q: 0, r: 0}]; renderEditor(); }}]);
  actions([
    {label: t('Annuler'), onClick: close},
    {label: t('Suivant'), primary: true, onClick: () => { ctx.step = 2; ctx.chain = [{q: 0, r: 0}]; renderEditor(); }},
  ]);
}

function renderStep2() {
  const {placed, chain} = ctx;
  const done = chain.length === placed.length;
  const lamp = ctx.preview === 'off'
    ? t('Lampe injoignable, pas d\'aperçu : suis le câblage de mémoire.')
    : t('Sur ta lampe, le n°{n} est allumé en blanc : touche la flèche qui mène à lui. Un seul s\'allume, même si plusieurs flèches sont possibles : c\'est le suivant sur le câble.', {n: chain.length + 1});
  $('shape-step-text').textContent = done
    ? t('Tous les hexagones sont numérotés. Tu peux terminer.')
    : lamp;
  showPreview();
  const svg = $('shape-svg');
  svg.setAttribute('viewBox', viewBox(placed));

  const chainIndex = new Map(chain.map((hex, i) => [key(hex), i]));
  const end = chain[chain.length - 1];
  const nextHexes = done ? [] : placed.filter(hex => areAdjacent(end, hex) && !chainIndex.has(key(hex)));
  if (!done && nextHexes.length === 0) {
    $('shape-step-text').textContent = t('Plus de voisin libre à partir d\'ici : touche « Annuler le dernier » pour revenir en arrière, ou retourne à l\'étape 1.');
  }

  const hexes = placed.map(hex => {
    const chained = chainIndex.has(key(hex));
    return hexPolygon(hex, {cls: `shape-hex${chained ? ' shape-hex-chained' : ' shape-hex-dim'}${isOrigin(hex) ? ' shape-hex-origin' : ''}`});
  }).join('');

  const arrows = nextHexes.map(hex => {
    const a = hexPixel(end, SIZE), b = hexPixel(hex, SIZE);
    const points = hexCorners(b, SIZE * GAP).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
    return `<g class="shape-arrow" data-next="${hex.q},${hex.r}">`
      + `<polygon class="shape-arrow-target" points="${points}" />${arrowMark(a, b)}</g>`;
  }).join('');

  // Les numéros, par-dessus tout, pour rester lisibles sous les flèches.
  const numbers = chain.map((hex, i) => {
    const center = hexPixel(hex, SIZE);
    return `<text class="shape-num" x="${round(center.x)}" y="${round(center.y)}">${i + 1}</text>`;
  }).join('');

  svg.innerHTML = wireStub() + hexes + arrows + numbers;
  tools([]);
  actions([
    {label: t('Retour'), onClick: () => { ctx.step = 1; endPreview(ctx.lightId); renderEditor(); }},
    {label: t('Annuler le dernier'), disabled: chain.length <= 1, onClick: () => { ctx.chain.pop(); renderEditor(); }},
    {label: t('Terminer'), primary: true, disabled: !done, onClick: save},
  ]);
}

// Un chevron (« > ») centré sur l'hexagone cible b, dans le sens a → b. Choisi par Jazonday
// parmi 4 modèles : l'ancien triangle presque équilatéral, tourné de 30°, ressemblait à ▲ ou ▼
// et faisait croire que les diagonales montaient ou descendaient tout droit.
function arrowMark(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;   // sens de la flèche
  const px = -uy, py = ux;              // perpendiculaire
  const at = (along, across) => `${round(b.x + ux * along * SIZE + px * across * SIZE)},${round(b.y + uy * along * SIZE + py * across * SIZE)}`;
  return `<polyline class="shape-arrow-head" points="${at(-0.12, -0.32)} ${at(0.2, 0)} ${at(-0.12, 0.32)}" />`;
}

// ─── Aperçu sur la vraie lampe (étape 2) ───────────────────────────────────────────────

// Les LED de la chaîne physique : n°1 … n°k déjà numérotés (ambre tamisé), n°k+1 en blanc.
function previewLeds() {
  const total = Math.max(ctx.beads || 0, ctx.placed.length * LEDS_PER_HEX);
  const next = ctx.chain.length < ctx.placed.length ? ctx.chain.length : -1;
  return Array.from({length: total}, (_, led) => {
    const hex = Math.floor(led / LEDS_PER_HEX);
    if (hex === next) return PREVIEW_NEXT;
    return hex < ctx.chain.length ? PREVIEW_DONE : [0, 0, 0];
  });
}

function showPreview() {
  if (ctx.preview === 'off') return;
  const id = ctx.lightId;
  request('PUT', `/api/cololight/${encodeURIComponent(id)}/preview`, {leds: previewLeds()})
    .then(() => { if (ctx && ctx.lightId === id) ctx.preview = 'sent'; })
    .catch(() => {
      if (!ctx || ctx.lightId !== id || ctx.preview === 'off') return;
      ctx.preview = 'off';
      if (ctx.step === 2) renderEditor(); // affiche « lampe injoignable »
    });
}

function endPreview(id) {
  request('DELETE', `/api/cololight/${encodeURIComponent(id)}/preview`).catch(() => {});
}

function actions(buttons) {
  $('shape-actions').innerHTML = '';
  for (const {label, onClick, primary, disabled} of buttons) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = primary ? 'button' : 'button button-quiet';
    button.textContent = label;
    button.disabled = Boolean(disabled);
    button.addEventListener('click', onClick);
    $('shape-actions').append(button);
  }
}

// Outils sous le plan (gomme à l'étape 1).
function tools(list) {
  const host = $('shape-tools');
  host.innerHTML = '';
  for (const {icon, label, id, onClick, disabled} of list) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = 'button button-quiet tool-button';
    button.innerHTML = `${icon}<span>${label}</span>`;
    button.disabled = Boolean(disabled);
    button.addEventListener('click', onClick);
    host.append(button);
  }
}

function renderEditor() {
  $('shape-editor-title').textContent = ctx.step === 1 ? t('Forme : place les hexagones') : t('Forme : ordre du câblage');
  if (ctx.step === 1) renderStep1();
  else renderStep2();
}

async function save() {
  try {
    await request('PUT', `/api/cololight/${encodeURIComponent(ctx.lightId)}/shape`, {hexes: ctx.chain});
    toast(t('Forme enregistrée.'));
    close();
    render();
  } catch (error) {
    toast(error.message);
  }
}

// ─── Événements ──────────────────────────────────────────────────────────────────────

$('shape-svg').addEventListener('click', event => {
  if (!ctx) return;
  const add = event.target.closest('[data-add]');
  if (add && ctx.step === 1) {
    const [q, r] = add.dataset.add.split(',').map(Number);
    ctx.placed.push({q, r});
    renderEditor();
    return;
  }
  const remove = event.target.closest('[data-remove]');
  if (remove && ctx.step === 1) {
    ctx.placed.splice(Number(remove.dataset.remove), 1);
    renderEditor();
    return;
  }
  const next = event.target.closest('[data-next]');
  if (next && ctx.step === 2) {
    const [q, r] = next.dataset.next.split(',').map(Number);
    ctx.chain.push({q, r});
    renderEditor();
  }
});

$('shape-cancel').addEventListener('click', close);
$('shape-editor').addEventListener('click', event => {
  if (event.target === $('shape-editor')) close();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && ctx) close();
});

const round = value => Math.round(value * 100) / 100;
