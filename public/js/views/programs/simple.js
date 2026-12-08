import {request} from '../../core/api.js';
import {$, pad, selectOnFocus, toast} from '../../core/dom.js';
import {formatDuration} from '../../core/format.js';
import {formatClock, formatWhen, hubNow} from '../../core/hub-time.js';
import {lampName} from '../../core/lights.js';
import {leaveTo, registerView} from '../../core/router.js';
import {askUnsaved} from '../../components/unsaved.js';
import {state} from '../../core/state.js';
import {createDateField} from '../../components/date-field.js';
import {createLookEditor, kelvinRange} from '../../components/look-editor.js';
import {createRepeatField} from '../../components/repeat-field.js';
import {createTimeList} from '../../components/time-list.js';
import {t, tHub} from '../../core/i18n.js';

/*
 * Mode simplifié : minuteur, alarme ou soleil, puis une action sur des lampes.
 * Le formulaire garde ses choix dans program.simple pour être rouvert tel quel ;
 * le hub n'exécute que program.scripts.
 * Les programmes des anciennes versions sont mis à jour par le hub (hub/programs/migrations.js).
 */

const form = $('simple-form');
const hourInput = $('alarm-hour');
const minuteInput = $('alarm-minute');
const FADE_PRESETS = [0, 10, 30, 60, 300, 900, 1800];
const FADE_MAX = 6 * 3600;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
let editingId = null;
let deleteArmed = false;
let lookEditor = null;
let previewTimer = null;
let previewSeq = 0;
let previewZone = null; // fuseau utilisé pour le dernier aperçu

function radioValue(name) {
  return form.querySelector(`input[name="${name}"]:checked`)?.value;
}

function setRadio(name, value) {
  for (const radio of form.querySelectorAll(`input[name="${name}"]`)) {
    radio.checked = radio.value === String(value);
  }
}

// ─── Lampes ──────────────────────────────────────────────────────────────────

function buildLampChips(selected) {
  const container = $('simple-lamps');
  const all = selected.includes('*');
  const chips = [{id: '*', name: t('Toutes les lampes')}, ...state.order.map(id => ({id, name: lampName(id)}))];
  container.replaceChildren(...chips.map(({id, name}) => {
    const label = document.createElement('label');
    label.className = 'chip';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = id;
    input.checked = id === '*' ? all : !all && selected.includes(id);
    input.disabled = id !== '*' && all;
    const span = document.createElement('span');
    span.textContent = name;
    label.append(input, span);
    return label;
  }));
}

function selectedLamps() {
  const inputs = [...$('simple-lamps').querySelectorAll('input:checked')];
  if (inputs.some(input => input.value === '*')) return ['*'];
  return inputs.map(input => input.value);
}

// ─── Heure sur 24 h (deux cases + liste) ─────────────────────────────────────

function setTime(text) {
  const [h = '', m = ''] = (text || '').split(':');
  hourInput.value = h;
  minuteInput.value = m;
}

function readTime() {
  const h = hourInput.value.trim();
  const m = minuteInput.value.trim();
  if (!/^\d{1,2}$/.test(h) || !/^\d{1,2}$/.test(m)) return null;
  if (Number(h) > 23 || Number(m) > 59) return null;
  return `${pad(Number(h))}:${pad(Number(m))}`;
}

for (const [input, max] of [[hourInput, 23], [minuteInput, 59]]) {
  selectOnFocus(input);
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 2);
    if (digits !== input.value) input.value = digits;
    // « 7 » ne peut être que 07 : on passe directement aux minutes.
    if (input === hourInput && (digits.length === 2 || Number(digits) > 2)) {
      input.value = pad(digits);
      minuteInput.focus();
      minuteInput.select();
    }
  });
  input.addEventListener('blur', () => {
    if (/^\d$/.test(input.value)) input.value = pad(input.value);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const value = Number(input.value) || 0;
      const next = (value + (event.key === 'ArrowUp' ? 1 : -1) + max + 1) % (max + 1);
      input.value = pad(next);
      input.dispatchEvent(new Event('change', {bubbles: true}));
    } else if (event.key === 'Backspace' && input === minuteInput && input.value === '') {
      hourInput.focus();
    } else if (event.key === ':' && input === hourInput) {
      event.preventDefault();
      minuteInput.focus();
      minuteInput.select();
    }
  });
}

// Liste déroulante des heures (24 h), à côté des deux cases.
const timeList = createTimeList({
  value: '07:00',
  onHour: value => {
    setTime(value);
    schedulePreview();
  },
  onPick: value => {
    setTime(value);
    closeTimeList();
    schedulePreview();
    $('alarm-time-pick').focus();
  },
});
$('alarm-time-list').append(timeList.element);

function closeTimeList() {
  $('alarm-time-list').hidden = true;
  $('alarm-time-pick').setAttribute('aria-expanded', 'false');
}

$('alarm-time-pick').addEventListener('click', () => {
  if (!$('alarm-time-list').hidden) {
    closeTimeList();
    return;
  }
  timeList.setValue(readTime() || '07:00');
  $('alarm-time-list').hidden = false;
  $('alarm-time-pick').setAttribute('aria-expanded', 'true');
  timeList.reveal();
});

document.addEventListener('pointerdown', event => {
  if (!$('alarm-time-list').hidden && !event.target.closest('.time-24')) closeTimeList();
});

$('alarm-time-list').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeTimeList();
    $('alarm-time-pick').focus();
  }
});

// ─── Dates et « Répéter » ────────────────────────────────────────────────────

const alarmDate = createDateField($('alarm-date'));
const sunDate = createDateField($('sun-date'));
const alarmRepeat = createRepeatField($('alarm-repeat'), 'alarm');
const sunRepeat = createRepeatField($('sun-repeat'), 'sun');

// ─── Fondu (valeurs proposées ou durée personnalisée) ────────────────────────

function setFade(seconds) {
  if (FADE_PRESETS.includes(seconds)) {
    $('simple-fade').value = String(seconds);
    return;
  }
  const unit = seconds % 3600 === 0 ? 3600 : seconds % 60 === 0 ? 60 : 1;
  $('simple-fade').value = 'custom';
  $('simple-fade-unit').value = String(unit);
  $('simple-fade-value').value = String(seconds / unit);
}

function readFade() {
  if ($('simple-fade').value !== 'custom') return Number($('simple-fade').value) || 0;
  const value = Number($('simple-fade-value').value);
  if ($('simple-fade-value').value === '' || !Number.isFinite(value) || value <= 0) {
    throw new Error(t('Indique la durée du fondu personnalisé.'));
  }
  const seconds = Math.round(value * Number($('simple-fade-unit').value));
  if (seconds > FADE_MAX) throw new Error(t('Le fondu ne peut pas dépasser 6 heures.'));
  return seconds;
}

// ─── Réglage à appliquer (curseurs comme sur la fiche d'une lampe) ───────────

function showLook(look) {
  const range = kelvinRange(selectedLamps());
  if (!lookEditor) {
    lookEditor = createLookEditor({look, kelvin: range, music: true, onChange: () => syncSimpleForm()});
    $('simple-look').replaceChildren(lookEditor.element);
  } else {
    lookEditor.setKelvin(range);
    lookEditor.setLook(look);
  }
}

// ─── Formulaire ──────────────────────────────────────────────────────────────

function syncSimpleForm() {
  const kind = radioValue('simple-kind');
  for (const panel of form.querySelectorAll('.kind-panel')) {
    panel.hidden = panel.dataset.kind !== kind;
  }
  $('alarm-date-field').hidden = alarmRepeat.hasDays();
  $('sun-date-field').hidden = sunRepeat.hasDays();
  $('simple-look-field').hidden = radioValue('simple-action') !== 'look';
  // La musique, les effets et les dessins de la Cololight n'ont pas de fondu.
  $('simple-fade-field').hidden = radioValue('simple-action') === 'look' && !hasFade(lookEditor?.getLook());
  const custom = $('simple-fade').value === 'custom';
  $('simple-fade-custom').hidden = !custom;
  $('simple-fade-hint').hidden = !custom;
}

function defaultSimple() {
  return {
    kind: 'alarm',
    timer: {hours: 0, minutes: 30},
    alarm: {time: '07:00', repeat: {weeks: 1, days: [[]]}, date: ''},
    sun: {event: 'sunset', offset: 0, direction: -1, repeat: {weeks: 1, days: [ALL_DAYS]}, date: ''},
    action: 'on',
    look: null,
    lamps: ['*'],
    fade: 0,
  };
}

function fillSimpleForm(program) {
  const simple = {...defaultSimple(), ...program?.simple};

  $('simple-title').textContent = program ? program.name : t('Nouveau programme');
  $('simple-name').value = program ? program.name : '';
  setRadio('simple-kind', simple.kind);
  $('timer-hours').value = String(simple.timer.hours);
  $('timer-minutes').value = String(simple.timer.minutes);
  setTime(simple.alarm.time);
  alarmRepeat.value = simple.alarm.repeat;
  alarmDate.value = simple.alarm.date || '';
  setRadio('sun-event', simple.sun.event);
  $('sun-offset').value = String(simple.sun.offset);
  setRadio('sun-direction', simple.sun.direction);
  sunRepeat.value = simple.sun.repeat;
  sunDate.value = simple.sun.date || '';

  buildLampChips(simple.lamps);
  setRadio('simple-action', simple.action);
  showLook(simple.look);
  setFade(simple.fade);

  $('simple-error').hidden = true;
  $('simple-delete').hidden = !program;
  $('simple-delete').textContent = t('Supprimer');
  deleteArmed = false;
  syncSimpleForm();
  schedulePreview(0);
  savedSnapshot = snapshotOf();
}

/*
 * Modifications non enregistrées : en quittant l'éditeur (retour, bouton Précédent du
 * navigateur…), la même question que dans l'éditeur d'effets — « Enregistrer » ou « Ne pas
 * enregistrer » ; toucher le fond ou Échap ramène au formulaire.
 */
let savedSnapshot = null;

function snapshotOf() {
  return JSON.stringify({
    name: $('simple-name').value.trim(),
    state: readSimpleState(),
    fade: [$('simple-fade').value, $('simple-fade-value').value, $('simple-fade-unit').value],
  });
}

function confirmLeave(target) {
  if (savedSnapshot === null || snapshotOf() === savedSnapshot) return false;
  const name = $('simple-name').value.trim();
  askUnsaved({
    message: name
      ? t('Les modifications de « {name} » ne sont pas enregistrées. Les enregistrer ?', {name})
      : t('Les modifications du programme ne sont pas enregistrées. Les enregistrer ?'),
    answers: [
      {label: t('Enregistrer'), action: 'save', onClick: () => form.requestSubmit()},
      {label: t('Ne pas enregistrer'), action: 'discard', onClick: () => { savedSnapshot = null; leaveTo(target); }},
    ],
  });
  return true;
}

function nextOccurrenceDate(time) {
  const now = hubNow();
  if (time > now.time) return now.date;
  const next = new Date(Date.UTC(now.parts.y, now.parts.m - 1, now.parts.d + 1));
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

function readSimpleState() {
  return {
    kind: radioValue('simple-kind'),
    timer: {hours: Number($('timer-hours').value) || 0, minutes: Number($('timer-minutes').value) || 0},
    alarm: {time: readTime() || '', repeat: alarmRepeat.value, date: alarmDate.value},
    sun: {
      event: radioValue('sun-event') || 'sunset',
      offset: Math.min(180, Math.max(0, Math.round(Number($('sun-offset').value)) || 0)),
      direction: Number(radioValue('sun-direction') || -1),
      repeat: sunRepeat.value,
      date: sunDate.value,
    },
    action: radioValue('simple-action'),
    look: lookEditor ? lookEditor.getLook() : null,
    lamps: selectedLamps(),
  };
}

function buildTrigger(simple) {
  if (simple.kind === 'timer') {
    const seconds = simple.timer.hours * 3600 + simple.timer.minutes * 60;
    if (seconds <= 0) throw new Error(t('Indique une durée pour le minuteur.'));
    return {trigger: {type: 'timer', seconds}, defaultName: t('Minuteur {duration}', {duration: formatDuration(seconds)})};
  }
  if (simple.kind === 'alarm') {
    if (!simple.alarm.time) throw new Error(t('Indique l\'heure de l\'alarme (heures de 0 à 23, minutes de 0 à 59).'));
    const defaultName = t('Alarme {time}', {time: simple.alarm.time});
    const repeat = simple.alarm.repeat;
    if (repeat.days.some(days => days.length > 0)) {
      if (repeat.weeks === 1) {
        return {trigger: {type: 'every', n: 1, unit: 'weeks', time: simple.alarm.time, days: repeat.days[0]}, defaultName};
      }
      return {trigger: {type: 'cycle', time: simple.alarm.time, weeks: repeat.weeks, days: repeat.days, anchor: repeat.anchor}, defaultName};
    }
    if (simple.alarm.date === null) throw new Error(t('Date incomplète ou impossible (jj/mm/aaaa).'));
    const date = simple.alarm.date || nextOccurrenceDate(simple.alarm.time);
    const now = hubNow();
    if (`${date} ${simple.alarm.time}` <= `${now.date} ${now.time}`) throw new Error(t('Cette date et cette heure sont déjà passées.'));
    return {trigger: {type: 'at', date, time: simple.alarm.time}, defaultName};
  }
  if (simple.kind === 'sun') {
    const {event, offset, direction, repeat, date} = simple.sun;
    const trigger = {type: 'sun', event, offset: offset * direction, days: repeat.weeks === 1 ? repeat.days[0] : []};
    const any = repeat.days.some(days => days.length > 0);
    if (any && repeat.weeks > 1) {
      trigger.cycle = {weeks: repeat.weeks, days: repeat.days, anchor: repeat.anchor};
    }
    if (!any) {
      if (date === null) throw new Error(t('Date incomplète ou impossible (jj/mm/aaaa).'));
      if (date) trigger.date = date;
      else trigger.once = true;
    }
    return {trigger, defaultName: event === 'sunrise' ? t('Lever du soleil') : t('Coucher du soleil')};
  }
  throw new Error(t('Choisis Minuteur, Alarme ou Soleil.'));
}

function buildStep(simple, fade) {
  if (simple.lamps.length === 0) throw new Error(t('Choisis au moins une lampe.'));
  const targets = simple.lamps;
  if (simple.action === 'on' || simple.action === 'off') {
    return {type: 'power', on: simple.action === 'on', targets, fade};
  }
  if (simple.action === 'look') {
    const look = simple.look;
    if (look.mode === 'music') return {type: 'music', targets, ambiance: look.ambiance};
    if (look.mode === 'effect') return {type: 'effect', targets, effect: look.effect};
    if (look.mode === 'drawing') return {type: 'drawing', targets, id: look.id};
    return look.mode === 'white'
      ? {type: 'white', targets, brightness: look.brightness, kelvin: look.kelvin, fade}
      : {type: 'colour', targets, h: look.h, s: look.s, v: look.v, fade};
  }
  throw new Error(t('Choisis une action.'));
}

const hasFade = look => !look || look.mode === 'white' || look.mode === 'colour';

function readSimpleForm() {
  const simple = readSimpleState();
  simple.fade = simple.action === 'look' && !hasFade(simple.look) ? 0 : readFade();
  const {trigger, defaultName} = buildTrigger(simple);
  const step = buildStep(simple, simple.fade);
  if (simple.action !== 'look') simple.look = null;
  return {
    name: $('simple-name').value.trim() || defaultName,
    editor: 'simple',
    enabled: true,
    simple,
    scripts: [{trigger, steps: [step]}],
  };
}

// ─── Aperçu : quand le programme s'exécutera-t-il ? ──────────────────────────

function showPreview(parts, tone) {
  const preview = $('simple-preview');
  preview.replaceChildren(...parts.map(part => {
    if (typeof part === 'string') return document.createTextNode(part);
    const strong = document.createElement('strong');
    strong.textContent = part.strong;
    return strong;
  }));
  preview.dataset.tone = tone || '';
  preview.hidden = parts.length === 0;
}

async function updatePreview() {
  const seq = ++previewSeq;
  previewZone = state.timezone;
  let trigger;
  try {
    ({trigger} = buildTrigger(readSimpleState()));
  } catch (error) {
    showPreview([error.message], 'error');
    return;
  }
  let result;
  try {
    result = await request('POST', '/api/programs/preview', trigger);
  } catch (error) {
    if (seq === previewSeq) showPreview([t('Aperçu indisponible : {message}', {message: error.message})], 'error');
    return;
  }
  if (seq !== previewSeq) return; // une saisie plus récente a pris le relais

  if (result.error) {
    showPreview([tHub(result.error)], 'error');
  } else if (result.nextRun === null) {
    showPreview([trigger.type === 'sun' && trigger.date ? t('Ce jour-là, cette heure est déjà passée.') : t('Aucune exécution à venir.')], 'error');
  } else if (trigger.type === 'sun') {
    const name = trigger.event === 'sunrise' ? t('Lever du soleil') : t('Coucher du soleil');
    const parts = [`${name} `, {strong: formatWhen(result.base)}];
    if (trigger.offset !== 0) parts.push(t(' · exécution à '), {strong: formatClock(result.nextRun)});
    showPreview(parts);
  } else if (trigger.type === 'timer') {
    showPreview([t('Si tu enregistres maintenant : '), {strong: formatWhen(result.nextRun)}, ` (${formatClock(result.nextRun)})`]);
  } else {
    showPreview([t('Prochaine exécution : '), {strong: formatWhen(result.nextRun)}]);
  }
}

function schedulePreview(delay = 250) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, delay);
}

// ─── Évènements ──────────────────────────────────────────────────────────────

form.addEventListener('change', event => {
  if (event.target.closest('#simple-lamps')) {
    if (event.target.value === '*') buildLampChips(event.target.checked ? ['*'] : []);
    lookEditor?.setKelvin(kelvinRange(selectedLamps()));
  }
  if (event.target.id === 'simple-fade' && event.target.value === 'custom' && $('simple-fade-value').value === '') {
    $('simple-fade-value').value = '2';
    $('simple-fade-unit').value = '60';
  }
  syncSimpleForm();
  if (event.target.closest('.kind-panel, [name="simple-kind"]')) schedulePreview();
});

form.addEventListener('input', event => {
  if (event.target.closest('.kind-panel')) schedulePreview(400);
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  let program;
  try {
    program = readSimpleForm();
  } catch (error) {
    $('simple-error').textContent = error.message;
    $('simple-error').hidden = false;
    return;
  }
  try {
    // Soleil à une date précise : on vérifie que l'heure n'est pas déjà passée ce jour-là.
    const trigger = program.scripts[0].trigger;
    if (trigger.type === 'sun' && trigger.date) {
      const check = await request('POST', '/api/programs/preview', trigger);
      if (check.nextRun === null) throw new Error(check.error ? tHub(check.error) : t('Ce jour-là, cette heure est déjà passée.'));
    }
    if (editingId) {
      await request('PUT', `/api/programs/${encodeURIComponent(editingId)}`, program);
    } else {
      await request('POST', '/api/programs', program);
    }
    savedSnapshot = null;
    location.hash = '#/programmes';
  } catch (error) {
    $('simple-error').textContent = error.message;
    $('simple-error').hidden = false;
  }
});

$('simple-delete').addEventListener('click', async () => {
  if (!deleteArmed) {
    deleteArmed = true;
    $('simple-delete').textContent = t('Confirmer la suppression');
    return;
  }
  try {
    await request('DELETE', `/api/programs/${encodeURIComponent(editingId)}`);
    savedSnapshot = null;
    location.hash = '#/programmes';
  } catch (error) {
    toast(error.message);
  }
});

// ─── Écran ───────────────────────────────────────────────────────────────────

let favoritesSeen = '';

registerView('simple', {
  element: 'view-simple',
  enter(param) {
    editingId = param === 'nouveau' ? null : param;
    const program = editingId ? state.programs.find(entry => entry.id === editingId) : null;
    if (editingId && !program) {
      // Programme pas encore reçu du hub (rechargement de page) : on réessaie au prochain rendu.
      this.pending = true;
      return;
    }
    this.pending = false;
    favoritesSeen = JSON.stringify(state.favorites);
    fillSimpleForm(program);
    document.title = `${program ? program.name : t('Nouveau programme')} – OmniLight`;
  },
  leave() {
    clearTimeout(previewTimer);
    savedSnapshot = null;
  },
  beforeLeave: confirmLeave,
  isDirty: () => savedSnapshot !== null && snapshotOf() !== savedSnapshot,
  render() {
    if (this.pending && editingId) {
      const program = state.programs.find(entry => entry.id === editingId);
      if (program) {
        this.pending = false;
        favoritesSeen = JSON.stringify(state.favorites);
        fillSimpleForm(program);
      }
      return;
    }
    // Lampes ou favoris arrivés (ou modifiés) après l'ouverture du formulaire.
    if ($('simple-lamps').children.length !== state.order.length + 1) {
      const lamps = selectedLamps();
      buildLampChips(lamps.length > 0 ? lamps : ['*']);
      lookEditor?.setKelvin(kelvinRange(selectedLamps()));
    }
    if (state.timezone !== previewZone) schedulePreview(0);
    const favorites = JSON.stringify(state.favorites);
    if (favorites !== favoritesSeen) {
      favoritesSeen = favorites;
      lookEditor?.refresh();
    }
  },
});
