import {pad, selectOnFocus} from '../core/dom.js';
import {hubNow} from '../core/hub-time.js';
import {t} from '../core/i18n.js';

/*
 * Date au format jj/mm/aaaa (trois cases), avec le calendrier du navigateur en complément.
 * Le conteneur reçoit un évènement « change » quand la date est choisie ou effacée.
 *
 * field.value : '' pas de date ; null date incomplète ou impossible ; sinon AAAA-MM-JJ.
 */
export function createDateField(container) {
  const make = (placeholder, label, length) => {
    const input = document.createElement('input');
    input.className = 'number date-part';
    input.inputMode = 'numeric';
    input.maxLength = length;
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', label);
    return input;
  };
  const separator = () => {
    const span = document.createElement('span');
    span.className = 'time-sep';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = '/';
    return span;
  };
  const day = make(t('jj'), t('Jour'), 2);
  const month = make('mm', t('Mois'), 2);
  const year = make(t('aaaa'), t('Année'), 4);
  year.classList.add('date-year');
  const parts = [day, month, year];

  const pickBox = document.createElement('span');
  pickBox.className = 'date-pick';
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'icon-button';
  pick.setAttribute('aria-label', t('Choisir dans le calendrier'));
  pick.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>';
  const native = document.createElement('input');
  native.type = 'date';
  native.className = 'date-native';
  native.tabIndex = -1;
  native.setAttribute('aria-hidden', 'true');
  pickBox.append(pick, native);

  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'chip-button';
  clear.textContent = t('Effacer');
  container.replaceChildren(day, separator(), month, separator(), year, pickBox, clear);

  const changed = () => container.dispatchEvent(new Event('change', {bubbles: true}));
  const syncClear = () => {
    clear.hidden = parts.every(input => input.value === '');
  };

  parts.forEach((input, i) => {
    const next = parts[i + 1];
    selectOnFocus(input);
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '').slice(0, input.maxLength);
      if (digits !== input.value) input.value = digits;
      // « 5 » pour le jour ou « 2 » pour le mois ne peuvent pas être suivis d'un autre chiffre.
      const complete = digits.length === input.maxLength || (i === 0 && Number(digits) > 3) || (i === 1 && Number(digits) > 1);
      if (next && complete) {
        input.value = pad(digits);
        next.focus();
        next.select();
      }
      syncClear();
    });
    input.addEventListener('blur', () => {
      if (i < 2 && /^\d$/.test(input.value)) input.value = pad(input.value);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Backspace' && input.value === '' && i > 0) {
        parts[i - 1].focus();
      } else if (['/', '.', '-'].includes(event.key) && next) {
        event.preventDefault();
        next.focus();
        next.select();
      }
    });
  });

  const field = {
    get value() {
      const [d, m, y] = parts.map(input => input.value.trim());
      if (!d && !m && !y) return '';
      if (!/^\d{1,2}$/.test(d) || !/^\d{1,2}$/.test(m) || !/^\d{4}$/.test(y)) return null;
      const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
      if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
      return `${y}-${pad(Number(m))}-${pad(Number(d))}`;
    },
    set value(text) {
      const [y = '', m = '', d = ''] = text ? text.split('-') : [];
      day.value = d;
      month.value = m;
      year.value = y;
      syncClear();
    },
  };

  pick.addEventListener('click', () => {
    native.value = field.value || hubNow().date;
    try {
      native.showPicker();
    } catch {
      native.focus();
    }
  });
  native.addEventListener('change', () => {
    if (!native.value) return;
    field.value = native.value;
    changed();
  });
  clear.addEventListener('click', () => {
    field.value = '';
    changed();
    day.focus();
  });

  syncClear();
  return field;
}
