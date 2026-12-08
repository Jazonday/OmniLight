import {intensityAlpha, temperatureTrack} from '../core/colors.js';
import {$, clamp} from '../core/dom.js';
import {formatNumber} from '../core/format.js';
import {appearance, displayed, fromKelvin, paintRetry, queueSend, retryLight, statusText, toKelvin} from '../core/lights.js';
import {onRender, registerView, render} from '../core/router.js';
import {state} from '../core/state.js';
import {renderMusic, syncAmbiances} from '../music/panel.js';
import {coloursDirty} from '../music/colours.js';
import {renderCololightFigure} from './cololight-figure.js';
import {openShapeEditor} from './shape-editor.js';
import {openDrawingEditor} from './drawing-editor.js';
import {renderEffectsPanel} from './cololight-effects.js';
import {bindFavorites, renderFavorites} from './lamp-favorites.js';
import {t} from '../core/i18n.js';

// Fiche d'une lampe : interrupteur, mode (Blanc / Coloré / Musique), réglages, favoris,
// passage d'une lampe à l'autre (flèches, clavier, balayage).

// ─── Réglages ────────────────────────────────────────────────────────────────

const FIXED = (min, max) => () => ({min, max, step: 1});

const controls = [
  {
    slider: 'white-brightness',
    range: FIXED(1, 100),
    read: l => l.brightness,
    patch: v => ({brightness: v}),
  },
  {
    slider: 'white-temperature',
    // En kelvins quand la plage de la lampe est connue (config.json), sinon de 0 à 100.
    range: l => (l.kelvin ? {min: l.kelvin.min, max: l.kelvin.max, step: 10} : {min: 0, max: 100, step: 1}),
    read: l => (l.kelvin ? toKelvin(l) : Math.round(l.temperature)),
    patch: (v, l) => ({temperature: l.kelvin ? fromKelvin(l, v) : v}),
  },
  {
    slider: 'colour-v',
    range: FIXED(1, 100),
    read: l => l.color.v,
    patch: v => ({color: {v}}),
  },
  {
    slider: 'colour-h',
    range: FIXED(0, 360),
    read: l => l.color.h,
    patch: v => ({color: {h: v}}),
  },
  {
    slider: 'colour-s',
    range: FIXED(0, 100),
    read: l => l.color.s,
    patch: v => ({color: {s: v}}),
  },
].map(control => ({
  ...control,
  sliderEl: $(control.slider),
  numberEl: $(`${control.slider}-number`),
}));

function setRange(element, {min, max, step}) {
  if (element.min !== String(min)) element.min = String(min);
  if (element.max !== String(max)) element.max = String(max);
  if (element.step !== String(step)) element.step = String(step);
}

/*
 * Onglets Blanc / Coloré / Effets / Musique : ils ne font que montrer un panneau, sans rien
 * envoyer à la lampe (on peut parcourir pendant que la musique joue). C'est en choisissant un
 * élément d'un panneau — suggestion, favori, curseur, effet, création, ambiance — que la lampe
 * change (et quitte la Musique s'il le faut).
 * viewedMode : onglet touché à la main sur la lampe affichée ; null = celui de ce que la
 * lampe fait (activeMode), par exemple en arrivant sur la fiche.
 */
let viewedMode = null;
let viewedFor = null;

// Ce que fait la lampe, en onglet : Musique si elle y est ; pour une Cololight, « Effets »
// couvre effet et dessin ; sinon son mode (blanc, couleur, ou un mode inconnu : scène…).
function activeMode(light) {
  if (light.music) return 'music';
  if (light.type === 'cololight' && (light.mode === 'effect' || light.mode === 'drawing')) return 'effect';
  return light.mode;
}

/*
 * Musique : la fiche suit ce que la lampe affiche en direct (évènement « lightframe » du
 * hub), comme elle suit un effet. Une Cololight montre la couleur de chaque hexagone ; une
 * ampoule, sa couleur. Une image de plus de 1,5 s (musique arrêtée, silence) est ignorée.
 */
const FRAME_FRESH_MS = 1500;

function paintMusicFrame(light) {
  const frame = state.musicFrames?.get(light.id);
  if (!frame || !light.music || !light.on || !light.online || Date.now() - frame.at > FRAME_FRESH_MS) return;
  if (Array.isArray(frame.hexes)) {
    const polygons = $('cololight-svg').querySelectorAll('.figure-hex');
    frame.hexes.forEach((rgb, index) => polygons[index]?.setAttribute('fill', `rgb(${rgb.join(' ')})`));
  }
  if (Array.isArray(frame.rgb)) {
    const view = $('view-detail');
    view.style.setProperty('--light', frame.rgb.join(' '));
    view.style.setProperty('--light-base', frame.rgb.join(' '));
    view.style.setProperty('--light-alpha', intensityAlpha(frame.v ?? 100));
  }
}

document.addEventListener('ml-lightframe', event => {
  if (state.view !== 'detail' || event.detail !== state.currentId) return;
  const light = displayed(state.currentId);
  if (light) paintMusicFrame(light);
});

function renderDetail() {
  const id = state.currentId;
  if (!id) {
    return;
  }
  const light = displayed(id);
  if (!light) {
    if (state.loaded) {
      location.replace('#/');
    }
    return;
  }

  const view = $('view-detail');
  const look = appearance(light);
  $('stage').dataset.state = look.status;
  view.style.setProperty('--light', look.rgb);
  view.style.setProperty('--light-alpha', look.status === 'on' ? look.alpha : '0');
  view.style.setProperty('--light-base', look.rgb);
  view.style.setProperty('--hue-color', `hsl(${light.color.h} 100% 50%)`);

  $('detail-name').textContent = light.name;
  $('detail-status').textContent = statusText(light, true);
  document.title = `${light.name} – OmniLight`;

  const single = state.order.length < 2;
  $('nav-prev').disabled = single;
  $('nav-next').disabled = single;

  // L'interrupteur : l'ampoule pour une lampe classique, les hexagones pour une Cololight.
  const cololight = light.type === 'cololight';
  const hasShape = Boolean(light.shape && light.shape.hexes && light.shape.hexes.length);
  $('detail-power').hidden = cololight || !light.online;
  const figure = $('cololight-figure');
  figure.hidden = !cololight || !light.online;
  paintRetry($('detail-retry'), light);
  $('shape-hint').hidden = !(cololight && !hasShape);
  $('shape-buttons').hidden = !cololight;
  const shapeEdit = $('shape-edit');
  shapeEdit.textContent = hasShape ? t('Modifier la forme') : t('Définir la forme');
  shapeEdit.disabled = !light.online;
  if (cololight) {
    renderCololightFigure($('cololight-svg'), light);
    figure.setAttribute('aria-checked', String(light.on && light.online));
    figure.setAttribute('aria-label', t('Interrupteur {name}', {name: light.name}));
    figure.title = light.on ? t('Toucher pour éteindre') : t('Toucher pour allumer');
    figure.disabled = !light.online;
  }

  // En Musique, l'aperçu suit ce que la lampe affiche en direct (après le rendu de l'état).
  paintMusicFrame(light);

  const power = $('detail-power');
  power.setAttribute('aria-checked', String(light.on && light.online));
  power.setAttribute('aria-label', t('Interrupteur {name}', {name: light.name}));
  power.title = light.on ? t('Toucher pour éteindre') : t('Toucher pour allumer');
  power.disabled = !light.online;

  const offline = !light.online;
  $('controls').setAttribute('aria-disabled', String(offline));

  // En changeant de lampe, on oublie l'onglet touché sur la précédente.
  if (viewedFor !== id) { viewedMode = null; viewedFor = id; }

  // La Cololight a en plus un mode « Effets » (effets intégrés + « Mon dessin »).
  $('seg-effects').hidden = !cololight;

  // Panneau montré : l'onglet touché, sinon celui de ce que fait la lampe.
  if (viewedMode === 'effect' && !cololight) viewedMode = null;
  const shownMode = viewedMode || activeMode(light);

  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.checked = radio.value === shownMode;
    radio.disabled = offline;
  }

  const known = ['white', 'colour', 'music'].includes(shownMode) || (cololight && shownMode === 'effect');
  $('panel-white').hidden = shownMode !== 'white';
  $('panel-colour').hidden = shownMode !== 'colour';
  $('panel-music').hidden = shownMode !== 'music';
  $('panel-effects').hidden = shownMode !== 'effect';
  // Tenu à jour même caché (rien n'est reconstruit si rien n'a changé) : la tuile enfoncée
  // suit toujours ce que fait la lampe.
  if (cololight) renderEffectsPanel(light, {apply: patch => queueSend(id, patch, true), openEditor: openDrawingEditor});
  $('mode-hint').hidden = known;
  if (!known) {
    const label = {scene: t('Une scène'), music: t('Le mode musique de Smart Life')}[light.mode] || t('Un autre mode');
    $('mode-hint').textContent = t('{label} est actif. Choisis Blanc, Coloré ou Musique pour reprendre la main.', {label});
  }
  if (shownMode === 'music') renderMusic(light);
  else syncAmbiances(light);

  // Température : kelvins si la plage est connue, sinon 0–100 avec Chaud / Froid.
  $('temperature-unit').textContent = light.kelvin ? 'K' : '';
  $('white-temperature-number').setAttribute('aria-label',
    light.kelvin ? t('Température, en kelvins') : t('Température, de 0 (chaud) à 100 (froid)'));
  $('scale-low').textContent = light.kelvin ? t('Chaud, {kelvin} K', {kelvin: formatNumber.format(light.kelvin.min)}) : t('Chaud');
  $('scale-high').textContent = light.kelvin ? t('Froid, {kelvin} K', {kelvin: formatNumber.format(light.kelvin.max)}) : t('Froid');

  for (const control of controls) {
    const range = control.range(light);
    setRange(control.sliderEl, range);
    setRange(control.numberEl, range);

    const value = String(control.read(light));
    control.sliderEl.disabled = offline;
    control.numberEl.disabled = offline;
    if (control.sliderEl.value !== value) {
      control.sliderEl.value = value;
    }
    if (document.activeElement !== control.numberEl && control.numberEl.value !== value) {
      control.numberEl.value = value;
    }
  }

  renderFavorites(light);
}

function bindControls() {
  for (const control of controls) {
    const {sliderEl, numberEl} = control;
    const current = () => displayed(state.currentId);

    sliderEl.addEventListener('input', () => {
      numberEl.value = sliderEl.value;
      queueSend(state.currentId, control.patch(Number(sliderEl.value), current()));
    });
    sliderEl.addEventListener('change', () => {
      queueSend(state.currentId, control.patch(Number(sliderEl.value), current()), true);
    });

    // Saisie : le curseur suit pendant la frappe, la lampe change à la validation.
    numberEl.addEventListener('input', () => {
      const value = Number(numberEl.value);
      if (numberEl.value !== '' && Number.isFinite(value) && value >= Number(numberEl.min) && value <= Number(numberEl.max)) {
        sliderEl.value = String(value);
      }
    });

    const commit = () => {
      const value = Number(numberEl.value);
      if (numberEl.value === '' || !Number.isFinite(value)) {
        render();
        return;
      }
      const step = Number(numberEl.step) || 1;
      const cleaned = clamp(Math.round(value / step) * step, Number(numberEl.min), Number(numberEl.max));
      numberEl.value = String(cleaned);
      sliderEl.value = String(cleaned);
      queueSend(state.currentId, control.patch(cleaned, current()), true);
    };
    numberEl.addEventListener('change', commit);
    numberEl.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      }
    });
  }

  $('controls').addEventListener('submit', event => event.preventDefault());

  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      // Un onglet n'envoie rien : il montre son panneau (voir viewedMode).
      viewedMode = radio.value;
      viewedFor = state.currentId;
      render();
    });
  }

  for (const id of ['detail-power', 'cololight-figure']) {
    $(id).addEventListener('click', () => {
      const light = displayed(state.currentId);
      if (light) queueSend(state.currentId, {on: !light.on}, true);
    });
  }

  $('detail-retry').addEventListener('click', () => retryLight(state.currentId));

  $('shape-edit').addEventListener('click', () => {
    const light = displayed(state.currentId);
    if (light && light.type === 'cololight') openShapeEditor(light.id, light);
  });

  $('view-detail').style.setProperty('--temperature-track', temperatureTrack());
}

// ─── Navigation entre les lampes ─────────────────────────────────────────────

let pendingEnter = null;

function step(direction) {
  const index = state.order.indexOf(state.currentId);
  if (index === -1 || state.order.length < 2) {
    return;
  }
  const next = state.order[(index + direction + state.order.length) % state.order.length];
  pendingEnter = direction > 0 ? 'next' : 'prev';
  location.replace(`#/lampe/${encodeURIComponent(next)}`);
}

function playEnter() {
  if (!pendingEnter) {
    return;
  }
  const stage = $('stage');
  delete stage.dataset.enter;
  void stage.offsetWidth; // relance l'animation même si la direction est la même
  stage.dataset.enter = pendingEnter;
  pendingEnter = null;
}

function bindNavigation() {
  $('stage').addEventListener('animationend', () => {
    delete $('stage').dataset.enter;
  });
  $('nav-prev').addEventListener('click', () => step(-1));
  $('nav-next').addEventListener('click', () => step(1));

  document.addEventListener('keydown', event => {
    if ($('view-detail').hidden || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    // Un éditeur (ou sa question) par-dessus garde Échap et les flèches pour lui.
    if (document.querySelector('.editor:not([hidden]), #unsaved-confirm')) return;
    const typing = event.target.closest('input, textarea, select');
    if (event.key === 'Escape') {
      location.hash = '#/';
    } else if (!typing && event.key === 'ArrowLeft') {
      step(-1);
    } else if (!typing && event.key === 'ArrowRight') {
      step(1);
    }
  });

  // Balayage gauche / droite sur mobile, sauf sur les curseurs, champs et favoris.
  const view = $('view-detail');
  let touch = null;
  view.addEventListener('touchstart', event => {
    if (event.touches.length !== 1 || event.target.closest('input, .favorites-list')) {
      touch = null;
      return;
    }
    const point = event.touches[0];
    touch = {x: point.clientX, y: point.clientY, time: Date.now()};
  }, {passive: true});
  view.addEventListener('touchend', event => {
    if (!touch) {
      return;
    }
    const point = event.changedTouches[0];
    const dx = point.clientX - touch.x;
    const dy = point.clientY - touch.y;
    const quick = Date.now() - touch.time < 700;
    touch = null;
    if (quick && Math.abs(dx) > 60 && Math.abs(dy) < Math.abs(dx) * 0.6) {
      step(dx < 0 ? 1 : -1);
    }
  }, {passive: true});
  view.addEventListener('touchcancel', () => {
    touch = null;
  });
}

// ─── Écran ───────────────────────────────────────────────────────────────────

$('detail-name').tabIndex = -1;
bindControls();
bindFavorites();
bindNavigation();

onRender(renderDetail);

registerView('detail', {
  element: 'view-detail',
  isDirty: () => coloursDirty(),
  leave() {
    pendingEnter = null;
    delete $('stage').dataset.enter;
  },
  shown(previous) {
    playEnter();
    if (previous !== 'detail') {
      window.scrollTo(0, 0);
      $('detail-name').focus({preventScroll: true});
    }
  },
});
