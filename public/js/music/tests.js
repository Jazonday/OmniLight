import {MAX_RATE, METHODS, RATES, ambianceName} from '/shared/music.js';
import {request} from '../core/api.js';
import {$, storage, toast} from '../core/dom.js';
import {formatNumber} from '../core/format.js';
import {state} from '../core/state.js';
import {capture} from './capture.js';
import {music} from './state.js';
import {t} from '../core/i18n.js';

/*
 * Essais du mode Musique : vitesse que suit l'ampoule (avec « Ça saccade »), analyse en
 * arrière-plan, résumé à copier.
 */

const methodName = id => METHODS.find(method => method.id === id)?.name;

// ─── Essai de vitesse ────────────────────────────────────────────────────────
// Pendant l'essai : la vitesse en cours en gros, et « Ça saccade » à toucher dès que la lampe
// ne suit plus. La vitesse retenue est celle du palier d'avant ; sans « Ça saccade », la lampe
// a suivi jusqu'au bout.

const REACTION_MS = 600; // touché juste après un changement de palier : la saccade venait du palier d'avant

let stepRate = null;
let stepStartedAt = 0;

function selectedMethod() {
  return document.querySelector('input[name="test-method"]:checked')?.value || 'colour';
}

function resultFor(lampId, method) {
  return music.results.find(result => result.lampId === lampId && result.method === method);
}

function saveObservation(lampId, method, value) {
  music.observations[`${lampId}:${method}`] = value;
  storage('ml-music-observations', JSON.stringify(music.observations));
}

// Appelé à chaque nouvelle du hub sur l'essai en cours (évènement « musictest »).
export function trackTest(progress) {
  if (progress.running) {
    if (progress.current !== stepRate) {
      stepRate = progress.current;
      stepStartedAt = Date.now();
    }
    return;
  }
  stepRate = null;
  const result = progress.result;
  if (result && !result.aborted && !result.error && result.steps.length === RATES.length) {
    saveObservation(result.lampId, result.method, String(MAX_RATE));
  }
}

function outcomeText(seen, result) {
  if (seen === undefined || seen === '') return result?.aborted ? t('Essai arrêté avant la fin.') : '';
  if (seen === '0') return t('Résultat : la lampe ne suivait pas, même à 2 changements par seconde.');
  if (Number(seen) >= MAX_RATE) return t('Résultat : fluide jusqu\'au bout ({n} changements par seconde).', {n: MAX_RATE});
  return t('Résultat : fluide jusqu\'à {n} changements par seconde.', {n: seen});
}

function renderTest(light) {
  const method = selectedMethod();
  const test = music.test;
  const mine = test.running && test.lampId === light.id;
  $('test-start').hidden = mine;
  $('test-start').disabled = test.running || !light.online;
  $('test-live').hidden = !mine;
  for (const input of document.querySelectorAll('input[name="test-method"]')) input.disabled = test.running;

  if (mine) {
    const index = RATES.indexOf(test.current);
    $('test-speed').textContent = test.current ? String(test.current) : '…';
    $('test-step').textContent = index >= 0 ? t('· palier {n} sur {total}', {n: index + 1, total: RATES.length}) : '';
  }
  $('test-note').textContent = test.running && !mine ? t('Un essai est en cours sur {name}.', {name: test.lamp}) : '';
  $('test-outcome').textContent = mine ? '' : outcomeText(music.observations[`${light.id}:${method}`], resultFor(light.id, method));
}

// ─── Essai en arrière-plan ───────────────────────────────────────────────────

function renderBackground() {
  const button = $('background-start');
  const bg = music.background;
  button.disabled = !capture.active;
  button.textContent = bg?.waiting ? t('En attente : passe sur ton jeu…') : t('Commencer');
  const result = $('background-result');
  if (!capture.active && !bg?.result) {
    result.textContent = t('À faire sur le PC qui capte le son.');
  } else if (bg?.result) {
    result.textContent = bg.result;
  } else if (bg?.waiting) {
    result.textContent = t('Passe sur ton jeu (ou une autre fenêtre) au moins une minute, puis reviens ici.');
  } else {
    result.textContent = '';
  }
}

// ─── Résumé ──────────────────────────────────────────────────────────────────

function renderSummary(light) {
  const firefox = navigator.userAgent.match(/Firefox\/([\d.]+)/);
  const lines = [t('OmniLight v{version} — essais musique', {version: state.version || '?'})];
  lines.push(t('Navigateur : {browser}', {browser: firefox ? `Firefox ${firefox[1]}` : navigator.userAgent}));
  const status = music.status;
  lines.push(status.capturing
    ? t('Capture : {source}, {rate} Hz, {frames} mesures/s', {source: status.source || t('source inconnue'), rate: status.sampleRate || '?', frames: status.frameRate || '?'})
    : t('Capture : aucune en ce moment'));
  lines.push(t('Lampe : {name} — ambiance « {ambiance} », envoi {method}, {rate}/s max.', {
    name: light.name, ambiance: ambianceName(light.music?.ambiance), method: methodName(light.music?.method) || '?', rate: light.music?.rate || '?',
  }));
  for (const method of ['colour', 'music', 'realtime']) {
    const result = resultFor(light.id, method);
    if (!result) continue;
    const steps = result.steps.map(step => {
      const confirmed = step.confirmedPerSecond === null ? ''
        : t(', confirmé {n}/s, {latency} ms', {n: step.confirmedPerSecond, latency: step.averageLatency ?? '?'});
      return t('{rate}/s (envoyé {sent}/s{confirmed})', {rate: step.rate, sent: step.sentPerSecond, confirmed});
    }).join(t(' ; '));
    const seen = music.observations[`${light.id}:${method}`];
    const observation = seen === undefined || seen === '' ? t('non renseignée')
      : seen === '0' ? t('saccade dès 2/s') : t('fluide jusqu\'à {n}/s', {n: seen});
    lines.push(t(result.aborted ? 'Essai {method} (arrêté) : {steps}. Observation : {observation}.' : 'Essai {method} : {steps}. Observation : {observation}.',
      {method: methodName(method), steps, observation}));
  }
  if (music.background?.stats) {
    const stats = music.background.stats;
    lines.push(t('Arrière-plan : {n} s, {average} mesures/s en moyenne, minimum {minimum}/s, plus longue coupure {gap} ms.', {
      n: stats.hiddenSeconds, average: stats.average ?? 0, minimum: stats.minimum ?? 0, gap: stats.longestGap ?? '?',
    }));
  }
  const summary = $('music-summary');
  summary.value = lines.join('\n');
  fitSummary();
}

// Le résumé s'agrandit pour tout montrer, sans barre de défilement (mesurable seulement « Essais » ouvert).
function fitSummary() {
  const summary = $('music-summary');
  if (!summary.offsetParent) return;
  summary.style.height = 'auto';
  summary.style.height = `${summary.scrollHeight + 2}px`;
}

export function renderTests(light) {
  renderTest(light);
  renderBackground();
  renderSummary(light);
}

// refresh() redessine le panneau Musique de la lampe affichée.
export function bindTests(refresh) {
  for (const input of document.querySelectorAll('input[name="test-method"]')) {
    input.addEventListener('change', refresh);
  }

  $('test-start').addEventListener('click', async () => {
    try {
      await request('POST', '/api/music/test', {lamp: state.currentId, method: selectedMethod()});
    } catch (error) {
      toast(error.message);
    }
  });

  $('test-stop').addEventListener('click', () => request('DELETE', '/api/music/test').catch(error => toast(error.message)));

  $('test-stutter').addEventListener('click', () => {
    const test = music.test;
    if (!test.running) return;
    let index = RATES.indexOf(test.current);
    if (index > 0 && Date.now() - stepStartedAt < REACTION_MS) index -= 1;
    saveObservation(test.lampId, test.method, index > 0 ? String(RATES[index - 1]) : '0');
    request('DELETE', '/api/music/test').catch(error => toast(error.message));
    refresh();
  });

  $('background-start').addEventListener('click', () => {
    music.background = {waiting: true, startedAt: Date.now(), hiddenAt: null, hiddenMs: 0, result: null};
    refresh();
  });

  document.addEventListener('visibilitychange', async () => {
    const bg = music.background;
    if (!bg?.waiting) return;
    if (document.hidden) {
      bg.hiddenAt = Date.now();
      return;
    }
    if (!bg.hiddenAt) return;
    const hiddenMs = Date.now() - bg.hiddenAt;
    if (hiddenMs < 10000) {
      bg.result = t('Seulement {n} s en arrière-plan : reste au moins une minute sur ton jeu.', {n: Math.round(hiddenMs / 1000)});
      bg.hiddenAt = null;
      refresh();
      return;
    }
    bg.waiting = false;
    try {
      const stats = await request('GET', `/api/music/stats?since=${bg.hiddenAt}`);
      bg.stats = {...stats, hiddenSeconds: Math.round(hiddenMs / 1000)};
      const ok = stats.seconds > 0 && stats.minimum >= 20 && stats.longestGap < 500;
      bg.result = stats.seconds === 0
        ? t('Aucune mesure reçue par le hub pendant {n} s en arrière-plan : la capture s\'est arrêtée.', {n: bg.stats.hiddenSeconds})
        : t('{n} s en arrière-plan : {average} mesures/s en moyenne, au plus bas {minimum}/s, plus longue coupure {gap} ms. ', {n: bg.stats.hiddenSeconds, average: formatNumber.format(stats.average), minimum: stats.minimum, gap: stats.longestGap})
          + (ok ? t('L\'analyse a continué normalement.') : t('Il y a eu des ralentissements.'));
    } catch (error) {
      bg.result = t('Résultat indisponible : {message}', {message: error.message});
    }
    refresh();
  });

  $('music-tests').addEventListener('toggle', fitSummary);
  window.addEventListener('resize', fitSummary);

  $('summary-copy').addEventListener('click', async () => {
    const text = $('music-summary').value;
    try {
      await navigator.clipboard.writeText(text);
      toast(t('Résumé copié.'));
    } catch {
      $('music-summary').select();
      toast(t('Sélectionne le texte et copie-le (Ctrl+C).'));
    }
  });
}
