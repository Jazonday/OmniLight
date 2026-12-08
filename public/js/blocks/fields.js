import {pad} from '../core/dom.js';
import {openCalendar} from '../components/calendar.js';
import {createLookEditor, kelvinRange, normalizeLook} from '../components/look-editor.js';
import {createTimeList} from '../components/time-list.js';
import {targets} from './generator.js';
import {lookText} from './options.js';
import {t} from '../core/i18n.js';

/*
 * Champs propres à nos blocs : « réglage » (éditeur de la fiche lampe dans une bulle),
 * « heure » (liste sur 24 h + saisie précise) et « date » (calendrier du navigateur).
 * Définis une fois Blockly chargé (ils héritent de Blockly.Field).
 */

function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function validateTime(text) {
  const match = String(text).trim().match(/^(\d{1,2})\s*[:hH]\s*(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h < 24 && m < 60 ? `${pad(h)}:${pad(m)}` : null;
}

function validateDate(text) {
  const match = String(text).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return `${pad(d)}/${pad(m)}/${y}`;
}

// Bulle aux couleurs de l'app.
function colourPopup() {
  const css = getComputedStyle(document.documentElement);
  Blockly.DropDownDiv.setColour(css.getPropertyValue('--room').trim(), css.getPropertyValue('--line').trim());
}

/*
 * Bulle de réglage toujours entière à l'écran : jamais sous la barre du haut (nom, Tester,
 * Enregistrer) ni sous le bas de la fenêtre. Blockly la pose sous le champ, ou au-dessus s'il
 * manque de place ; on la garde du côté choisi et on la raccourcit (elle défile) ; s'il reste
 * trop peu de place, elle prend toute la hauteur libre, quitte à couvrir le bloc.
 */
const POPUP_MARGIN = 8;
const POPUP_MIN = 240;

function popupLimits() {
  const bar = document.querySelector('.blocks-top');
  const top = (bar ? bar.getBoundingClientRect().bottom : 0) + POPUP_MARGIN;
  return {top, bottom: window.innerHeight - POPUP_MARGIN};
}

// Position finale de la bulle (sans l'animation en cours de Blockly).
function popupBox(div) {
  const shift = /translate\(\s*[-\d.]+px\s*,\s*([-\d.]+)px/.exec(div.style.transform || '');
  const top = div.getBoundingClientRect().top - (new DOMMatrixReadOnly(getComputedStyle(div).transform).f || 0)
    + (shift ? Number(shift[1]) : 0);
  return {top, bottom: top + div.offsetHeight};
}

function fitPopup({reposition = false} = {}) {
  const content = Blockly.DropDownDiv.getContentDiv();
  const div = content.parentElement;
  content.style.maxHeight = '';
  if (reposition) Blockly.DropDownDiv.repositionForWindowResize();
  const limits = popupLimits();
  const box = popupBox(div);
  const chrome = div.offsetHeight - content.offsetHeight; // bords et marges de la bulle
  let top = Math.max(box.top, limits.top);
  let bottom = Math.min(box.bottom, limits.bottom);
  if (bottom - top < Math.min(POPUP_MIN, box.bottom - box.top)) {
    // Trop serré de ce côté du champ : toute la hauteur libre.
    top = Math.max(limits.top, Math.min(box.top, limits.bottom - (box.bottom - box.top)));
    bottom = Math.min(limits.bottom, top + (box.bottom - box.top));
  }
  if (bottom - top < box.bottom - box.top) content.style.maxHeight = `${Math.max(120, bottom - top - chrome)}px`;
  if (top !== box.top) div.style.top = `${parseFloat(div.style.top || '0') + (top - box.top)}px`;
  // Bulle déplacée : la flèche de Blockly ne pointerait plus vers le champ.
  div.classList.toggle('look-popup-moved', top !== box.top);
}

/*
 * La molette fait défiler la bulle elle-même, jamais la page ni l'espace de travail dessous
 * (sans quoi il fallait saisir la barre de défilement).
 */
function wheelScrollsPopup(content) {
  if (content.dataset.wheel) return;
  content.dataset.wheel = '1';
  content.addEventListener('wheel', event => {
    if (event.ctrlKey) return; // zoom du navigateur
    const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? content.clientHeight : 1;
    content.scrollTop += event.deltaY * step;
    event.preventDefault();
    event.stopPropagation();
  }, {passive: false});
}

// Champ « réglage » : affiche « blanc 70 % · 3 000 K » et ouvre, au toucher, le même
// éditeur que la fiche d'une lampe (Blanc / Coloré / Musique, favoris, curseurs) dans une bulle.
function defineLookField() {
  class FieldLook extends Blockly.Field {
    constructor(value, validator, config) {
      super(value === undefined ? normalizeLook(null) : value, validator, config);
      this.SERIALIZABLE = true;
      this.CURSOR = 'pointer';
    }

    static fromJson(options) {
      return new this(options.value);
    }

    doClassValidation_(value) {
      if (!value || typeof value !== 'object') return null;
      return normalizeLook(value);
    }

    getText_() {
      return lookText(this.getValue());
    }

    showEditor_() {
      const block = this.getSourceBlock();
      let ids = ['*'];
      try {
        ids = targets(block, 'TARGETS');
      } catch {
        // pas encore de lampe branchée : plage de toutes les lampes
      }
      Blockly.DropDownDiv.clearContent();
      // Tous les changements faits dans la bulle s'annulent d'un coup (un seul groupe d'événements).
      const group = Blockly.utils.idGenerator.genUid();
      const editor = createLookEditor({
        look: this.getValue(),
        kelvin: kelvinRange(ids),
        music: true,
        onChange: look => {
          if (JSON.stringify(look) === JSON.stringify(this.getValue())) return;
          const modeChanged = look.mode !== this.getValue().mode;
          const previous = Blockly.Events.getGroup();
          Blockly.Events.setGroup(group);
          this.setValue(look);
          Blockly.Events.setGroup(previous);
          // Changer de mode change la hauteur de la bulle : on la replace.
          if (modeChanged) fitPopup({reposition: true});
        },
      });
      editor.element.classList.add('look-popup');
      // Les touches servent aux curseurs, pas aux raccourcis de Blockly.
      editor.element.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Escape') Blockly.DropDownDiv.hideIfOwner(this, true);
      });
      Blockly.DropDownDiv.getContentDiv().append(editor.element);
      colourPopup();
      const div = Blockly.DropDownDiv.getContentDiv().parentElement;
      Blockly.DropDownDiv.showPositionedByField(this, () => div.classList.remove('look-popup-moved'));
      wheelScrollsPopup(Blockly.DropDownDiv.getContentDiv());
      fitPopup();
    }
  }

  Blockly.fieldRegistry.register('field_look', FieldLook);
}

function defineTimeFields() {
  class FieldTime extends Blockly.Field {
    constructor(value, validator, config) {
      super(value === undefined ? '07:00' : value, validator, config);
      this.SERIALIZABLE = true;
      this.CURSOR = 'pointer';
    }

    static fromJson(options) {
      return new this(options.value ?? options.text);
    }

    doClassValidation_(value) {
      return validateTime(value);
    }

    showEditor_() {
      Blockly.DropDownDiv.clearContent();
      const group = Blockly.utils.idGenerator.genUid();
      const set = value => {
        if (value === this.getValue()) return;
        const previous = Blockly.Events.getGroup();
        Blockly.Events.setGroup(group);
        this.setValue(value);
        Blockly.Events.setGroup(previous);
      };
      const close = () => Blockly.DropDownDiv.hideIfOwner(this, true);

      const box = document.createElement('div');
      box.className = 'time-popup';
      const row = document.createElement('div');
      row.className = 'time-24';
      const make = label => {
        const input = document.createElement('input');
        input.className = 'number time-part';
        input.inputMode = 'numeric';
        input.maxLength = 2;
        input.setAttribute('aria-label', label);
        input.addEventListener('focus', () => input.select());
        return input;
      };
      const hour = make(t('Heures (0 à 23)'));
      const minute = make(t('Minutes'));
      const separator = document.createElement('span');
      separator.className = 'time-sep';
      separator.textContent = ':';
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'button button-small';
      ok.textContent = 'OK';
      row.append(hour, separator, minute, ok);
      const fill = value => {
        [hour.value, minute.value] = value.split(':');
      };
      fill(this.getValue());

      const list = createTimeList({
        value: this.getValue(),
        onHour: value => {
          set(value);
          fill(value);
        },
        onPick: value => {
          set(value);
          close();
        },
      });
      const commit = () => {
        const value = validateTime(`${hour.value}:${minute.value.padStart(2, '0')}`);
        if (!value) {
          row.dataset.invalid = 'true';
          return;
        }
        set(value);
        close();
      };
      ok.addEventListener('click', commit);
      box.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Escape') close();
        if (event.key === 'Enter' && event.target.tagName === 'INPUT') commit();
      });
      box.append(row, list.element);
      Blockly.DropDownDiv.getContentDiv().append(box);
      colourPopup();
      Blockly.DropDownDiv.showPositionedByField(this);
      requestAnimationFrame(() => list.reveal());
    }
  }

  class FieldDate extends Blockly.Field {
    constructor(value, validator, config) {
      super(value === undefined ? tomorrow() : value, validator, config);
      this.SERIALIZABLE = true;
      this.CURSOR = 'pointer';
    }

    static fromJson(options) {
      return new this(options.value ?? options.text);
    }

    doClassValidation_(value) {
      return validateDate(value);
    }

    showEditor_() {
      const [d, m, y] = this.getValue().split('/');
      const pick = iso => {
        const [yy, mm, dd] = iso.split('-');
        this.setValue(`${dd}/${mm}/${yy}`);
      };
      const rect = this.getSvgRoot().getBoundingClientRect();
      if (openCalendar({rect, value: `${y}-${m}-${d}`, onPick: pick})) return;

      // Navigateur sans calendrier à ouvrir : champ date affiché dans une bulle.
      Blockly.DropDownDiv.clearContent();
      const input = document.createElement('input');
      input.type = 'date';
      input.className = 'text-input';
      input.value = `${y}-${m}-${d}`;
      input.addEventListener('change', () => {
        if (input.value) pick(input.value);
      });
      input.addEventListener('keydown', event => event.stopPropagation());
      Blockly.DropDownDiv.getContentDiv().append(input);
      Blockly.DropDownDiv.showPositionedByField(this);
    }
  }

  Blockly.fieldRegistry.register('field_time', FieldTime);
  Blockly.fieldRegistry.register('field_date', FieldDate);
  return {FieldTime};
}

// Enregistre les trois champs ; FieldTime sert aussi au bloc « Cycle ».
export function defineFields() {
  defineLookField();
  return defineTimeFields();
}
