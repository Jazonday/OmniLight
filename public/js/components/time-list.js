import {pad} from '../core/dom.js';
import {t} from '../core/i18n.js';

/*
 * Liste des heures sur 24 h (heures 00–23, minutes de 5 en 5), quel que soit le réglage
 * régional du navigateur. Sous les cases du mode simplifié, ou dans une bulle de l'éditeur à blocs.
 */

function parseTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value || '');
  if (!match) return {h: 7, m: 0};
  return {h: Math.min(23, Number(match[1])), m: Math.min(59, Number(match[2]))};
}

/*
 * options : { value: "HH:MM", onHour(value), onPick(value) }
 * Toucher une heure la règle tout de suite (onHour) ; toucher les minutes termine (onPick).
 */
export function createTimeList({value, onHour = () => {}, onPick = () => {}}) {
  let {h, m} = parseTime(value);
  const root = document.createElement('div');
  root.className = 'time-list';

  const column = (label, values, isSelected, choose) => {
    const box = document.createElement('div');
    box.className = 'time-column';
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', label);
    for (const v of values) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'time-option';
      button.textContent = pad(v);
      button.dataset.value = String(v);
      button.setAttribute('role', 'option');
      button.addEventListener('click', () => choose(v));
      box.append(button);
    }
    box.mark = () => {
      for (const button of box.children) {
        const selected = isSelected(Number(button.dataset.value));
        button.setAttribute('aria-selected', String(selected));
      }
    };
    return box;
  };

  const hours = column(t('Heures'), Array.from({length: 24}, (_, i) => i), v => v === h, v => {
    h = v;
    hours.mark();
    onHour(`${pad(h)}:${pad(m)}`);
  });
  const minutes = column(t('Minutes'), Array.from({length: 12}, (_, i) => i * 5), v => v === m, v => {
    m = v;
    minutes.mark();
    onPick(`${pad(h)}:${pad(m)}`);
  });
  const separator = document.createElement('span');
  separator.className = 'time-list-sep';
  separator.textContent = ':';
  separator.setAttribute('aria-hidden', 'true');
  root.append(hours, separator, minutes);

  const mark = () => {
    hours.mark();
    minutes.mark();
  };
  mark();

  return {
    element: root,
    setValue(next) {
      ({h, m} = parseTime(next));
      mark();
    },
    // Fait défiler chaque colonne jusqu'à la valeur choisie.
    reveal() {
      for (const box of [hours, minutes]) {
        const selected = box.querySelector('[aria-selected="true"]');
        if (selected) box.scrollTop = selected.offsetTop - box.clientHeight / 2 + selected.offsetHeight / 2;
      }
    },
  };
}
