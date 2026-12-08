import {AMBIANCES, COLOLIGHT_AMBIANCES, RATES, isImageAmbiance} from '/shared/music.js';
import {request} from '../core/api.js';
import {$, storage, toast} from '../core/dom.js';
import {onHubEvent} from '../core/events.js';
import {displayed} from '../core/lights.js';
import {render} from '../core/router.js';
import {state} from '../core/state.js';
import {canCapture, capture, setCaptureListener} from './capture.js';
import {ambianceCard, connectColours, renderAmbianceColours} from './colours.js';
import {music} from './state.js';
import {bindTests, renderTests, trackTest} from './tests.js';
import {t} from '../core/i18n.js';

/*
 * Panneau Musique de la fiche lampe : ambiance, état de la capture, spectre, envoi, essais.
 * Les autres appareils voient l'état de la capture grâce au flux temps réel du hub.
 */

const BANDS = 16;

// Une carte par ambiance (choix, pastilles de ses couleurs, crayon pour les modifier).
function buildAmbiances() {
  connectColours({currentLight: () => displayed(state.currentId), ambiances: AMBIANCES});
  $('ambiances').replaceChildren(...AMBIANCES.map(ambiance => ambianceCard(ambiance, id => setOptions({ambiance: id}))));
  // Effets de la Cololight : rangés à part, même choix (un seul bouton radio coché en tout).
  $('cololight-ambiances').replaceChildren(...COLOLIGHT_AMBIANCES.map(ambiance =>
    ambianceCard(ambiance, id => setOptions({ambiance: id}), {editable: false})));
}

function buildSpectrum() {
  const bars = [];
  for (let i = 0; i < BANDS; i++) {
    const bar = document.createElement('span');
    bar.className = 'spectrum-bar';
    bars.push(bar);
  }
  $('music-spectrum').replaceChildren(...bars);
}

function buildSelects() {
  $('music-rate').replaceChildren(...RATES.map(rate => {
    const option = document.createElement('option');
    option.value = String(rate);
    option.textContent = t('{rate} par seconde max.', {rate});
    return option;
  }));
}

// Choisir une ambiance (ou une méthode, une vitesse) est un réglage : la lampe passe en
// Musique si elle n'y est pas, avec l'ambiance retenue sur cet appareil.
async function setOptions(options) {
  const id = state.currentId;
  if (!id) return;
  if (options.ambiance) storage('ml-music-ambiance', options.ambiance);
  const light = displayed(id);
  if (!options.ambiance && light && !light.music) {
    let remembered = storage('ml-music-ambiance');
    if (remembered && isImageAmbiance(remembered) && !light.features?.drawing) remembered = null;
    if (remembered) options = {ambiance: remembered, ...options};
  }
  try {
    await request('PUT', `/api/music/lamps/${encodeURIComponent(id)}`, options);
  } catch (error) {
    toast(error.message);
    render();
  }
}

function statusText(light) {
  const status = music.status;
  const local = capture.active;
  if (light.music?.userOff || !light.on) return t('Lampe éteinte : rallume-la pour qu\'elle suive la musique.');
  if (!status.capturing) {
    return local
      ? t('Connexion au hub…')
      : t('Aucun son capté : la lampe garde sa lumière d\'avant.');
  }
  const where = local ? t('depuis ce PC') : t('depuis un autre appareil');
  const source = status.source ? ` (${status.source})` : '';
  if (!status.receiving) return t('Capture {where} interrompue : la lampe garde sa lumière d\'avant.', {where});
  if (!status.sound) return t('Capture {where}{source}, mais silence : la lampe garde sa lumière d\'avant.', {where, source});
  return t('Son capté {where}{source}.', {where, source});
}

// Ambiance cochée : seulement celle que joue la lampe (aucune hors Musique). Tenu à jour même
// panneau caché : une seule sélection dans toute la fiche.
export function syncAmbiances(light) {
  const playing = light.music?.ambiance;
  for (const input of document.querySelectorAll('#ambiances input[name="ambiance"], #cololight-ambiances input[name="ambiance"]')) {
    input.checked = input.value === playing;
    input.disabled = !light.online;
  }
}

export function renderMusic(light) {
  if (!$('ambiances').children.length) {
    buildAmbiances();
    buildSpectrum();
    buildSelects();
  }
  const settings = light.music || {};
  const images = Boolean(light.features?.drawing);
  $('cololight-ambiances-block').hidden = !images;
  syncAmbiances(light);
  renderAmbianceColours(light, AMBIANCES);
  $('music-status').textContent = statusText(light);

  // Capture : possible seulement ici, sur le PC, à l'adresse localhost (ou en HTTPS).
  const possible = canCapture();
  $('music-capture').hidden = !possible;
  $('capture-toggle').textContent = capture.starting ? t('Démarrage…') : capture.active ? t('Arrêter la capture') : t('Capter le son de ce PC');
  $('capture-toggle').disabled = capture.starting;
  $('capture-source-field').hidden = !capture.active || $('capture-source').options.length === 0;
  const hint = $('capture-hint');
  if (!possible) {
    hint.hidden = false;
    hint.textContent = music.status.capturing
      ? t('La capture est lancée sur un autre appareil.')
      : t('Pour capter le son, ouvre l\'app sur le PC qui joue la musique, à l\'adresse http://localhost:3000 ou en HTTPS : le navigateur n\'autorise la capture qu\'ainsi.');
  } else {
    hint.hidden = capture.active;
    hint.textContent = t('Le navigateur va demander une entrée audio : choisis celle qui capte le son du bureau (sous Linux, par exemple « Monitor of Easy Effects Sink » d\'Easy Effects).');
  }

  $('music-method').value = settings.method || 'colour';
  $('music-rate').value = String(settings.rate || 10);
  renderTests(light);
  drawSpectrum();
}

// Panneau Musique à l'écran : redessiné quand la capture démarre ou s'arrête — que la lampe
// soit en Musique ou non (on peut regarder ce panneau sans y être ; sinon le bouton restait
// sur « Arrêter la capture » une fois la capture arrêtée).
function renderCurrent() {
  const light = state.currentId ? displayed(state.currentId) : null;
  if (light && state.view === 'detail' && !$('panel-music').hidden) renderMusic(light);
}

// Spectre : images locales sur le PC qui capte, sinon celles relayées par le hub.
let spectrumFrame = 0;
function scheduleSpectrum() {
  if (spectrumFrame || document.hidden || state.view !== 'detail' || $('panel-music').hidden) return;
  spectrumFrame = requestAnimationFrame(() => {
    spectrumFrame = 0;
    drawSpectrum();
  });
}

function drawSpectrum() {
  const bands = capture.active && capture.last ? capture.last.b : (music.status.capturing ? music.status.bands : null);
  const bars = $('music-spectrum').children;
  for (let i = 0; i < bars.length; i++) {
    const value = bands && bands[i] !== undefined ? bands[i] : 0;
    bars[i].style.setProperty('--level', String(Math.max(0.03, value)));
  }
  $('music-spectrum').dataset.active = String(Boolean(bands));
}

// ─── Réglages et flux du hub ─────────────────────────────────────────────────

setCaptureListener({change: renderCurrent, frame: scheduleSpectrum});
bindTests(renderCurrent);

$('music-method').addEventListener('change', () => setOptions({method: $('music-method').value}));
$('music-rate').addEventListener('change', () => setOptions({rate: Number($('music-rate').value)}));

onHubEvent('music', status => {
  const changed = status.capturing !== music.status.capturing || status.sound !== music.status.sound ||
    status.receiving !== music.status.receiving || status.source !== music.status.source;
  music.status = status;
  if (changed) renderCurrent();
  else scheduleSpectrum();
  if (changed && state.view !== 'detail') render();
});

onHubEvent('musictest', progress => {
  trackTest(progress);
  music.test = progress.running ? progress : {running: false};
  if (!progress.running && progress.result) {
    music.results = music.results.filter(result => !(result.lampId === progress.result.lampId && result.method === progress.result.method));
    if (progress.result.steps.length > 0) music.results.push(progress.result);
  }
  renderCurrent();
});

request('GET', '/api/music').then(data => {
  music.status = data.status;
  music.test = data.test;
  music.results = data.results || [];
  renderCurrent();
}).catch(() => {});
