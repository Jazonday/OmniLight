import {request} from '../core/api.js';
import {$, element, toast} from '../core/dom.js';
import {render} from '../core/router.js';
import {hsvToRgb} from '../core/colors.js';
import {formatNumber} from '../core/format.js';
import {LEDS_PER_HEX, hexCorners, hexLedRange, hexPixel, hexesOf, layoutsOf, ledAt, ledLayout, shapeBounds} from '/shared/cololight-shape.js';
import {DEFAULT_INTERVAL, MAX_FRAMES, SPEEDS, cleanInterval, fpsOf, framesOf, hexColour, hexUniform, intervalOf, safeInterval} from '/shared/cololight-drawing.js';
import {openLedCalibration} from './led-calibration.js';
import {byKind, favoriteEntries, paletteButton, paletteRows, suggestedEntries} from '../components/palette.js';
import {askUnsaved, closeUnsaved} from '../components/unsaved.js';
import {valueControl} from '../components/value-control.js';
import {t, translatePage} from '../core/i18n.js';

let paintControls = null; // curseurs + saisie de la couleur de peinture : {hue, sat, val}

/*
 * Éditeur de dessin de la Cololight : on peint les hexagones (maille large) ou chaque LED
 * (maille fine), au choix par l'interrupteur « Maille ». En repassant de la maille fine à la
 * maille large, chaque hexagone ne garde que la couleur de sa LED centrale — d'où
 * l'avertissement si des LED d'un même hexagone diffèrent. « Appliquer » enregistre le dessin
 * (avec la maille utilisée, pour rouvrir l'éditeur dessus) et l'affiche sur la lampe.
 *
 * Sans forme enregistrée, on dessine sur un seul hexagone. Les LED de la lampe au-delà de la
 * forme (forme plus petite que la lampe) sont envoyées éteintes.
 *
 * Bande d'images (dessin animé) : ajouter, dupliquer, déplacer, supprimer une image ; avec
 * deux images ou plus, un curseur de vitesse (img/s) et « Aperçu » qui joue l'animation sur la
 * lampe (sans changer son état) et à l'écran. Le hub la rejoue en boucle une fois appliquée.
 */

const SIZE = 10;
const GAP = 0.9;
const LED_SPREAD = SIZE * 0.36; // écart des 19 LED dans un hexagone
const LED_R = SIZE * 0.12;

// Palette : couleurs et blancs suggérés, puis favoris (blancs et couleurs ensemble), comme pour
// les couleurs d'une ambiance (components/palette.js). La pastille barrée éteint la LED.
let paletteKeys = new Map(); // clé d'une pastille → { h, s, v }

/*
 * ctx : { lightId, light, hexes, beads, frames: [image…], current (image éditée), leds (= frames[current]),
 *   interval, playing (aperçu en cours), shown (image affichée pendant l'aperçu), fine, hue, sat, val,
 *   off, confirm }
 */
let ctx = null;
let playTimer = null;     // défilement à l'écran pendant l'aperçu
let previewTimer = null;  // renvoi (regroupé) de l'aperçu à la lampe
let keepAliveTimer = null; // l'aperçu s'arrête seul au bout de 2 min sans nouvel envoi

const rgbCss = rgb => `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`;
const round = value => Math.round(value * 100) / 100;

function paintColour() {
  return ctx.off ? [0, 0, 0] : hsvToRgb(ctx.hue, ctx.sat, ctx.val);
}

/*
 * Ouvre l'éditeur : sur une création existante ({creationId}, lue en entier au hub), ou sur
 * une nouvelle ({animated} : deux images vides pour commencer une animation, sinon une).
 */
export async function openDrawingEditor(light, {creationId = null, animated = false} = {}) {
  let creation = null;
  if (creationId) {
    try {
      creation = await request('GET', `/api/cololight/${encodeURIComponent(light.id)}/creations/${encodeURIComponent(creationId)}`);
    } catch (error) {
      toast(error.message);
      return;
    }
  }
  const hexes = hexesOf(light.shape);
  const beads = Math.max(light.features?.leds || 0, hexes.length * LEDS_PER_HEX);
  const frames = initialFrames(creation, beads, animated ? 2 : 1);
  const leds = frames[0];
  ctx = {
    lightId: light.id, light, hexes, beads, frames, current: 0, leds,
    creationId: creation?.id || null, confirmDelete: false,
    interval: cleanInterval(creation?.interval ?? DEFAULT_INTERVAL), playing: false, shown: 0,
    layouts: layoutsOf({...light.shape, hexes}), // position à l'écran → vraie LED (repérage ou ordre d'origine)
    calibrated: Boolean(light.shape?.leds),
    fine: initialFine(creation, hexes, leds),
    hue: 210, sat: 90, val: 100, off: false, confirm: false,
  };
  $('drawing-name').value = creation?.name || '';
  $('drawing-name').placeholder = animated ? t('Nom de l\'animation') : t('Nom de la création');
  $('drawing-editor').hidden = false;
  document.body.style.overflow = 'hidden';
  buildTools();
  renderAll();
  ctx.saved = snapshotOf();
}

function initialFrames(creation, beads, blank) {
  const saved = framesOf(creation);
  const frames = (saved.length ? saved : Array.from({length: blank}, () => null)).map(frame =>
    Array.from({length: beads}, (_, i) => (Array.isArray(frame?.[i]) ? [...frame[i]] : [0, 0, 0])));
  return frames.slice(0, MAX_FRAMES);
}

// On rouvre dans la maille utilisée la dernière fois (enregistrée avec le dessin) ; pour un
// ancien dessin sans cette information, en maille fine si ses hexagones ne sont pas unis.
function initialFine(drawing, hexes, leds) {
  if (drawing && (drawing.mesh === 'fine' || drawing.mesh === 'large')) return drawing.mesh === 'fine';
  return Boolean(drawing) && framesOf(drawing).some(frame => hexes.some((_, i) => !hexUniform(frame, i)));
}

// Vraie LED (indice global) à la position `position` (0–18) de l'hexagone n°i.
function ledOf(i, position) {
  return i * LEDS_PER_HEX + ledAt(ctx.layouts?.[i], position);
}

// Ce qu'enregistrerait « Enregistrer » : sert à savoir s'il reste des changements.
function snapshotOf() {
  return JSON.stringify({
    frames: ctx.frames,
    interval: ctx.frames.length > 1 ? ctx.interval : null,
    name: $('drawing-name').value.trim(),
    fine: ctx.fine,
  });
}

/*
 * Fermer sans enregistrer (Annuler, croix, fond, Échap) : s'il reste des changements, une
 * question comme dans les couleurs d'une ambiance — « Enregistrer » ou « Ne pas enregistrer » ;
 * toucher le fond de la question ou Échap ramène à l'éditeur.
 */
function requestClose() {
  if (!ctx) return;
  if (snapshotOf() === ctx.saved) {
    close();
    return;
  }
  const name = $('drawing-name').value.trim();
  askUnsaved({
    message: name
      ? t('Les modifications de « {name} » ne sont pas enregistrées. Les enregistrer ?', {name})
      : t(ctx.frames.length > 1 ? 'Les modifications de l\'animation ne sont pas enregistrées. Les enregistrer ?' : 'Les modifications de la création ne sont pas enregistrées. Les enregistrer ?'),
    answers: [
      {label: t('Enregistrer'), action: 'save', onClick: save},
      {label: t('Ne pas enregistrer'), action: 'discard', onClick: close},
    ],
  });
}

function close() {
  closeUnsaved();
  stopPlaying();
  ctx = null;
  $('drawing-editor').hidden = true;
  document.body.style.overflow = '';
}

// ─── Barre d'outils (palette + curseurs + maille) ────────────────────────────────────────

function buildTools() {
  $('drawing-tools').innerHTML = `
    <div class="paint-row">
      <span class="paint-preview" id="paint-preview" aria-hidden="true"></span>
      <div class="paint-swatches" id="paint-suggestions"></div>
    </div>
    <div class="paint-favorites" id="paint-favorites"></div>
    <div class="paint-sliders" id="paint-sliders"></div>
    <div class="mesh-switch">
      <span class="mesh-title" id="mesh-title">Maille</span>
      <button type="button" class="mesh-label" data-mesh="large">Large</button>
      <button type="button" class="rocker mesh-rocker" id="mesh-fine" role="switch" aria-checked="false" aria-labelledby="mesh-title" title="Large : un hexagone à la fois. Fine : LED par LED."></button>
      <button type="button" class="mesh-label" data-mesh="fine">Fine</button>
    </div>
    <div class="led-find-row" id="led-find-row" hidden>
      <span class="led-find-hint" id="led-find-hint"></span>
      <button type="button" class="button button-quiet" id="led-find">Repérer les LED</button>
    </div>`;
  translatePage($('drawing-tools'));

  // Teinte, saturation, intensité : curseur et valeur à saisir, comme l'onglet Coloré.
  const paintControl = (key, options) => {
    const update = value => {
      if (!ctx) return;
      ctx.off = false;
      ctx[key] = value;
      syncPaint();
    };
    return valueControl({...options, step: 1, onInput: update, onCommit: update});
  };
  paintControls = {
    hue: paintControl('hue', {label: t('Teinte'), unit: '°', min: 0, max: 360, sliderClass: 'slider-hue'}),
    sat: paintControl('sat', {label: t('Saturation'), unit: '%', min: 0, max: 100, sliderClass: 'slider-saturation'}),
    val: paintControl('val', {label: t('Intensité'), unit: '%', min: 1, max: 100, sliderClass: 'slider-brightness'}),
  };
  paintControls.hue.slider.id = 'paint-h';
  paintControls.sat.slider.id = 'paint-s';
  paintControls.val.slider.id = 'paint-v';
  for (const [key, control] of Object.entries(paintControls)) {
    control.root.querySelector('label').htmlFor = control.slider.id;
    control.number.id = `paint-${key[0]}-number`;
  }
  $('paint-sliders').append(paintControls.hue.root, paintControls.sat.root, paintControls.val.root);
  buildPalette();
  $('mesh-fine').addEventListener('click', () => toggleMesh(!ctx.fine));
  // Repérage des LED : seulement ici, en maille fine (c'est là qu'il sert).
  $('led-find').addEventListener('click', () => {
    if (!ctx) return;
    openLedCalibration({...ctx.light, shape: {...(ctx.light.shape || {}), hexes: ctx.hexes}}, {onSaved: layouts => {
      if (!ctx) return;
      ctx.layouts = layouts;
      ctx.calibrated = true;
      ctx.light = {...ctx.light, shape: {...(ctx.light.shape || {}), hexes: ctx.hexes, leds: layouts}};
      renderAll();
    }});
  });
  for (const label of $('drawing-tools').querySelectorAll('[data-mesh]')) {
    label.addEventListener('click', () => { if (!ctx.confirm) toggleMesh(label.dataset.mesh === 'fine'); });
  }
}

// Suggestions + « éteindre », puis favoris (refaits à chaque ouverture : les favoris changent).
function buildPalette() {
  paletteKeys = new Map();
  const pick = entry => {
    paletteKeys.set(entry.key, {h: entry.h, s: entry.s, v: entry.v});
    return paletteButton(entry, {label: t('Peindre : {name}', {name: entry.name.toLowerCase()}), pressed: false, onClick: () => {
      Object.assign(ctx, {hue: entry.h, sat: entry.s, val: Math.max(1, entry.v), off: false});
      syncSliders();
      syncPaint();
    }});
  };
  const off = element('button', 'palette-pick paint-off');
  off.type = 'button';
  off.dataset.off = '';
  off.setAttribute('aria-label', t('Éteindre la LED'));
  off.title = t('Éteindre la LED');
  off.append(element('span', 'palette-dot'), element('span', 'palette-plus', '+'));
  off.addEventListener('click', () => { ctx.off = true; syncPaint(); });
  // Une ligne chacun : couleurs (et « éteindre »), blancs ; puis les favoris, couleurs et blancs.
  const [colours, whites] = byKind(suggestedEntries(), pick);
  $('paint-suggestions').replaceChildren(paletteRows(t('Suggestions'), [[...colours, off], whites]));
  const favorites = paletteRows(t('Favoris'), byKind(favoriteEntries(), pick));
  $('paint-favorites').replaceChildren(...(favorites ? [element('span', 'paint-favorites-title', t('Favoris')), favorites] : []));
  $('paint-favorites').hidden = !favorites;
}

function syncSliders() {
  paintControls.hue.set(ctx.hue);
  paintControls.sat.set(ctx.sat);
  paintControls.val.set(ctx.val);
}

function syncPaint() {
  const rgb = paintColour();
  $('paint-preview').style.background = rgbCss(rgb);
  for (const button of $('drawing-tools').querySelectorAll('.palette-pick[data-key]')) {
    const s = paletteKeys.get(button.dataset.key);
    button.setAttribute('aria-pressed', String(Boolean(s) && !ctx.off && s.h === ctx.hue && s.s === ctx.sat && Math.max(1, s.v) === ctx.val));
  }
  $('drawing-tools').querySelector('[data-off]').setAttribute('aria-pressed', String(ctx.off));
}

// ─── Maille large ↔ fine ─────────────────────────────────────────────────────────────────

function toggleMesh(fine) {
  if (fine === ctx.fine) return;
  if (fine) { ctx.fine = true; renderAll(); return; }
  // Retour en maille large : on ne garde que la LED centrale de chaque hexagone (sur toutes les images).
  const mixed = ctx.frames.some(frame => ctx.hexes.some((_, i) => !hexUniform(frame, i)));
  if (mixed) { ctx.confirm = true; renderAll(); } // demande confirmation (perte de détail)
  else { ctx.fine = false; renderAll(); }
}

function collapseToHexagons() {
  for (const frame of ctx.frames) {
    ctx.hexes.forEach((_, i) => {
      const c = hexColour(frame, i, ctx.layouts?.[i]);
      for (const led of hexLedRange(i)) frame[led] = [...c];
    });
  }
}

// ─── Bande d'images ──────────────────────────────────────────────────────────────────────

function selectFrame(index) {
  ctx.current = Math.max(0, Math.min(ctx.frames.length - 1, index));
  ctx.leds = ctx.frames[ctx.current];
}

const FILM_ACTIONS = {
  add: () => { ctx.frames.splice(ctx.current + 1, 0, ctx.leds.map(() => [0, 0, 0])); selectFrame(ctx.current + 1); },
  duplicate: () => { ctx.frames.splice(ctx.current + 1, 0, ctx.leds.map(colour => [...colour])); selectFrame(ctx.current + 1); },
  left: () => move(-1),
  right: () => move(1),
  remove: () => { ctx.frames.splice(ctx.current, 1); selectFrame(Math.min(ctx.current, ctx.frames.length - 1)); },
};

function move(step) {
  const to = ctx.current + step;
  if (to < 0 || to >= ctx.frames.length) return;
  [ctx.frames[ctx.current], ctx.frames[to]] = [ctx.frames[to], ctx.frames[ctx.current]];
  selectFrame(to);
}

const speedIndex = interval => {
  const fps = fpsOf(interval);
  let best = 0;
  SPEEDS.forEach((speed, i) => { if (Math.abs(speed - fps) < Math.abs(SPEEDS[best] - fps)) best = i; });
  return best;
};
const speedLabel = interval => t('{rate} img/s', {rate: formatNumber.format(Math.round(fpsOf(interval) * 10) / 10)});

/*
 * Vitesse vraiment jouée : celle du curseur, ralentie si l'animation ferait clignoter la lampe
 * entière plus de 3 fois par seconde (garde-fou, shared/flash.js). Le hub applique la même
 * règle à l'aperçu et à l'enregistrement ; ici on l'annonce.
 */
const playInterval = () => safeInterval(paddedFrames(), ctx.interval);

function renderSpeed() {
  const value = $('film-speed-value');
  if (!value) return;
  const played = playInterval();
  value.textContent = speedLabel(played);
  const note = $('film-speed-note');
  note.hidden = played <= ctx.interval;
  note.textContent = note.hidden ? ''
    : t('Vitesse limitée à {speed} : cette animation fait clignoter toute la lampe, et OmniLight ne dépasse pas 3 éclats par seconde.', {speed: speedLabel(played)});
}

function renderFilm() {
  const film = $('drawing-film');
  const count = ctx.frames.length;
  const full = count >= MAX_FRAMES;
  const animated = count > 1;
  const thumbs = ctx.frames.map((frame, i) => {
    const active = ctx.playing ? i === ctx.shown : i === ctx.current;
    return `<button type="button" class="film-thumb" data-frame="${i}" aria-pressed="${active}" aria-label="Image ${i + 1}"${ctx.confirm ? ' disabled' : ''}>`
      + `${thumbSvg(frame)}<span class="film-num">${i + 1}</span></button>`;
  }).join('');
  const button = (action, label, icon, disabled) =>
    `<button type="button" class="button button-quiet film-button" data-film="${action}" aria-label="${label}" title="${label}"${disabled || ctx.playing || ctx.confirm ? ' disabled' : ''}>${icon}</button>`;
  film.innerHTML = `
    <div class="film-strip" id="film-strip">${thumbs}</div>
    <div class="film-buttons">
      ${button('add', t('Ajouter une image'), '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>Image</span>', full)}
      ${button('duplicate', t('Dupliquer l\'image'), '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/></svg>', full)}
      ${button('left', t('Déplacer vers la gauche'), '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6"/></svg>', ctx.current === 0)}
      ${button('right', t('Déplacer vers la droite'), '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6"/></svg>', ctx.current === count - 1)}
      ${button('remove', t('Supprimer l\'image'), '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>', count <= 1)}
    </div>
    <div class="film-speed"${animated ? '' : ' hidden'}>
      <label class="film-speed-text" for="film-speed">Vitesse <output id="film-speed-value" for="film-speed"></output></label>
      <button type="button" class="button button-quiet" id="film-play" aria-pressed="${ctx.playing}"${ctx.light.online && !ctx.confirm ? '' : ' disabled'}>${ctx.playing ? t('Arrêter') : t('Aperçu sur la lampe')}</button>
      <input class="slider" id="film-speed" type="range" min="0" max="${SPEEDS.length - 1}" step="1" value="${speedIndex(ctx.interval)}"${ctx.confirm ? ' disabled' : ''}>
      <p class="film-speed-note" id="film-speed-note" role="status" hidden></p>
    </div>`;
  translatePage(film);
  renderSpeed();
  film.querySelector('.film-thumb[aria-pressed="true"]')?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
}

// Vignette d'une image : ses hexagones, chacun de la couleur de sa LED centrale.
function thumbSvg(frame) {
  const bounds = shapeBounds(ctx.hexes, SIZE);
  const box = `${round(bounds.minX)} ${round(bounds.minY)} ${round(bounds.maxX - bounds.minX)} ${round(bounds.maxY - bounds.minY)}`;
  return `<svg viewBox="${box}" aria-hidden="true">${ctx.hexes.map((hex, i) => {
    const corners = hexCorners(hexPixel(hex, SIZE), SIZE * GAP).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
    return `<polygon points="${corners}" fill="${rgbCss(hexColour(frame, i, ctx.layouts?.[i]))}" />`;
  }).join('')}</svg>`;
}

// ─── Aperçu (à l'écran et sur la lampe) ─────────────────────────────────────────────────

function paddedFrames() {
  // LED au-delà de la forme (lampe plus grande que la forme) : éteintes.
  const used = ctx.hexes.length * LEDS_PER_HEX;
  return ctx.frames.map(frame => frame.map((colour, led) => (led < used ? colour : [0, 0, 0])));
}

function startPlaying() {
  if (ctx.frames.length < 2) return;
  ctx.playing = true;
  ctx.shown = ctx.current;
  restartScreenLoop();
  sendPreview();
  clearInterval(keepAliveTimer);
  keepAliveTimer = setInterval(sendPreview, 60000);
  renderAll();
}

function stopPlaying() {
  clearInterval(playTimer);
  clearTimeout(previewTimer);
  clearInterval(keepAliveTimer);
  playTimer = previewTimer = keepAliveTimer = null;
  if (ctx?.playing) {
    ctx.playing = false;
    request('DELETE', `/api/cololight/${encodeURIComponent(ctx.lightId)}/preview`).catch(() => {});
  }
}

// À l'écran, au plus 30 img/s : au-delà, l'œil ne suit plus et on use la batterie pour rien.
function restartScreenLoop() {
  clearInterval(playTimer);
  playTimer = setInterval(() => {
    if (!ctx?.playing) return;
    ctx.shown = (ctx.shown + 1) % ctx.frames.length;
    renderCanvas();
    for (const thumb of $('drawing-film').querySelectorAll('.film-thumb')) {
      thumb.setAttribute('aria-pressed', String(Number(thumb.dataset.frame) === ctx.shown));
    }
  }, Math.max(playInterval(), 1000 / 30));
}

function sendPreview() {
  if (!ctx?.playing) return;
  const id = ctx.lightId;
  request('PUT', `/api/cololight/${encodeURIComponent(id)}/preview`, {frames: paddedFrames(), interval: ctx.interval})
    .catch(error => {
      if (!ctx || ctx.lightId !== id) return;
      toast(error.message);
      stopPlaying();
      renderAll();
    });
}

function setSpeed(index) {
  ctx.interval = intervalOf(SPEEDS[index]);
  renderSpeed();
  if (!ctx.playing) return;
  restartScreenLoop();
  clearTimeout(previewTimer);
  previewTimer = setTimeout(sendPreview, 150); // la lampe suit le curseur, envois regroupés
}

// ─── Dessin du plan ──────────────────────────────────────────────────────────────────────

function renderCanvas() {
  const svg = $('drawing-svg');
  const bounds = shapeBounds(ctx.hexes, SIZE);
  svg.setAttribute('viewBox', `${round(bounds.minX)} ${round(bounds.minY)} ${round(bounds.maxX - bounds.minX)} ${round(bounds.maxY - bounds.minY)}`);
  svg.classList.toggle('mesh-fine', ctx.fine);
  const leds = ctx.playing ? ctx.frames[ctx.shown] : ctx.leds;

  svg.innerHTML = ctx.hexes.map((hex, i) => {
    const center = hexPixel(hex, SIZE);
    const corners = hexCorners(center, SIZE * GAP).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
    if (!ctx.fine) {
      return `<polygon class="draw-hex" data-hex="${i}" points="${corners}" fill="${rgbCss(hexColour(leds, i, ctx.layouts?.[i]))}" />`;
    }
    // Maille fine : contour discret de l'hexagone + ses 19 LED.
    const outline = `<polygon class="draw-hex-outline" points="${corners}" />`;
    const dots = ledLayout.map((pos, j) => {
      const cx = round(center.x + pos.x * LED_SPREAD);
      const cy = round(center.y + pos.y * LED_SPREAD);
      const led = ledOf(i, j);
      return `<circle class="draw-led" data-led="${led}" cx="${cx}" cy="${cy}" r="${round(LED_R)}" fill="${rgbCss(leds[led])}" />`;
    }).join('');
    return outline + dots;
  }).join('');
}

function renderActions() {
  const actions = $('drawing-actions');
  const warn = $('drawing-warn');
  actions.innerHTML = '';
  if (ctx.confirm) {
    warn.hidden = false;
    warn.textContent = t('Des LED d\'un même hexagone ont des couleurs différentes. Revenir en maille hexagone ne gardera que la couleur centrale de chaque hexagone.');
    buttons(actions, [
      {label: t('Garder la maille fine'), onClick: () => { ctx.confirm = false; renderAll(); }},
      {label: t('Continuer'), primary: true, onClick: () => { collapseToHexagons(); ctx.fine = false; ctx.confirm = false; renderAll(); }},
    ]);
    return;
  }
  warn.hidden = true;
  // Une ligne d'outil (éteindre), puis la ligne de fin : Supprimer à gauche, Annuler et
  // Enregistrer à droite.
  const tool = element('div', 'drawing-actions-row');
  buttons(tool, [
    {label: ctx.frames.length > 1 ? t('Éteindre l\'image') : t('Tout éteindre'), onClick: () => {
      stopPlaying();
      for (const colour of ctx.leds) colour.splice(0, 3, 0, 0, 0);
      renderAll();
    }},
  ]);
  const end = element('div', 'drawing-actions-row drawing-actions-end');
  buttons(end, [
    ...(ctx.creationId ? [{
      label: ctx.confirmDelete ? t('Confirmer la suppression') : t('Supprimer'),
      short: ctx.confirmDelete ? t('Confirmer') : null, // petit écran : la ligne reste d'un seul tenant
      danger: ctx.confirmDelete,
      extraClass: 'drawing-delete',
      onClick: () => (ctx.confirmDelete ? remove() : (ctx.confirmDelete = true, renderActions())),
    }] : []),
    {label: t('Annuler'), onClick: requestClose},
    {label: t('Enregistrer'), primary: true, onClick: save},
  ]);
  actions.append(tool, end);
}

function buttons(host, list) {
  for (const {label, short, onClick, primary, danger, extraClass} of list) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = primary ? 'button' : `button button-quiet${danger ? ' button-danger' : ''}`;
    if (extraClass) button.classList.add(extraClass);
    if (short) {
      button.setAttribute('aria-label', label);
      button.append(element('span', 'label-long', label), element('span', 'label-short', short));
    } else {
      button.textContent = label;
    }
    button.addEventListener('click', onClick);
    host.append(button);
  }
}

function renderAll() {
  $('mesh-fine').setAttribute('aria-checked', String(ctx.fine));
  $('mesh-fine').disabled = ctx.confirm;
  for (const label of $('drawing-tools').querySelectorAll('[data-mesh]')) {
    label.setAttribute('aria-pressed', String((label.dataset.mesh === 'fine') === ctx.fine));
    label.disabled = ctx.confirm;
  }
  $('drawing-svg').classList.toggle('busy', ctx.confirm || ctx.playing);
  $('led-find-row').hidden = !ctx.fine;
  $('led-find').disabled = !ctx.light.online || ctx.confirm;
  $('led-find').textContent = ctx.calibrated ? t('Repérer de nouveau') : t('Repérer les LED');
  $('led-find-hint').textContent = ctx.calibrated
    ? t('LED repérées sur ta lampe.')
    : t('Ordre d\'origine des Cololight. À repérer seulement si l\'écran ne suit pas ta lampe.');
  renderCanvas();
  renderFilm();
  renderActions();
  syncSliders();
  syncPaint();
}

// Enregistre la création (nouvelle ou modifiée) ; le hub l'affiche aussitôt sur la lampe.
async function save() {
  try {
    const frames = paddedFrames();
    const body = {frames, mesh: ctx.fine ? 'fine' : 'large'};
    const name = $('drawing-name').value.trim();
    if (name) body.name = name;
    if (frames.length > 1) body.interval = ctx.interval;
    clearInterval(playTimer);
    clearInterval(keepAliveTimer);
    ctx.playing = false; // l'envoi de la création remplace l'aperçu sur la lampe
    const base = `/api/cololight/${encodeURIComponent(ctx.lightId)}/creations`;
    const {creation} = ctx.creationId
      ? await request('PUT', `${base}/${encodeURIComponent(ctx.creationId)}`, body)
      : await request('POST', base, body);
    toast(t(frames.length > 1 ? '« {name} » enregistrée et affichée.' : '« {name} » enregistré et affiché.', {name: creation.name}));
    close();
    render();
  } catch (error) {
    toast(error.message);
  }
}

async function remove() {
  try {
    const name = $('drawing-name').value.trim() || t('La création');
    await request('DELETE', `/api/cololight/${encodeURIComponent(ctx.lightId)}/creations/${encodeURIComponent(ctx.creationId)}`);
    toast(t('« {name} » supprimé.', {name}));
    close();
    render();
  } catch (error) {
    toast(error.message);
  }
}

// ─── Événements ──────────────────────────────────────────────────────────────────────────

$('drawing-film').addEventListener('click', event => {
  if (!ctx || ctx.confirm) return;
  const thumb = event.target.closest('[data-frame]');
  const action = event.target.closest('[data-film]')?.dataset.film;
  if (event.target.closest('#film-play')) {
    if (ctx.playing) stopPlaying();
    else startPlaying();
    renderAll();
    return;
  }
  if (!thumb && !action) return;
  if (ctx.playing) stopPlaying();
  if (thumb) selectFrame(Number(thumb.dataset.frame));
  else FILM_ACTIONS[action]?.();
  renderAll();
});
$('drawing-film').addEventListener('input', event => {
  if (ctx && event.target.id === 'film-speed') setSpeed(Number(event.target.value));
});

$('drawing-svg').addEventListener('click', event => {
  if (!ctx || ctx.confirm || ctx.playing) return;
  const colour = paintColour();
  if (ctx.fine) {
    const dot = event.target.closest('[data-led]');
    if (dot) { ctx.leds[Number(dot.dataset.led)] = [...colour]; renderAll(); }
    return;
  }
  const hex = event.target.closest('[data-hex]');
  if (hex) {
    for (const led of hexLedRange(Number(hex.dataset.hex))) ctx.leds[led] = [...colour];
    renderAll();
  }
});

$('drawing-cancel').addEventListener('click', requestClose);
$('drawing-editor').addEventListener('click', event => {
  if (event.target === $('drawing-editor')) requestClose();
});
document.addEventListener('keydown', event => {
  // Échap ferme d'abord l'outil de repérage s'il est ouvert par-dessus.
  if (event.key === 'Escape' && ctx && $('led-editor').hidden) requestClose();
});
