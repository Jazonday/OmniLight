import {DAY_LETTER, DAY_NAME} from '../core/format.js';
import {cycleAnchor, cycleCurrent} from '../core/hub-time.js';
import {t, tn} from '../core/i18n.js';

/*
 * « Répéter » : jours cochés, sur un cycle de 1 à 4 semaines.
 * Valeur : { weeks, days: [[jours de la semaine 1], …], anchor: lundi de la semaine 1 }.
 * name sert à nommer les cases (alarm, sun…).
 */
export function createRepeatField(container, name) {
  const cycle = document.createElement('div');
  cycle.className = 'segmented segmented-small repeat-cycle';
  cycle.setAttribute('role', 'radiogroup');
  cycle.setAttribute('aria-label', t('Cycle'));
  const cycleInputs = [1, 2, 3, 4].map(n => {
    const label = document.createElement('label');
    label.className = 'segment';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = `${name}-weeks`;
    input.value = String(n);
    const span = document.createElement('span');
    span.textContent = tn('{n} semaine', '{n} semaines', n);
    label.append(input, span);
    cycle.append(label);
    return input;
  });

  const rowsBox = document.createElement('div');
  rowsBox.className = 'repeat-weeks';
  const rows = [1, 2, 3, 4].map(week => {
    const row = document.createElement('div');
    row.className = 'repeat-week';
    const title = document.createElement('span');
    title.className = 'repeat-label';
    title.textContent = t('Semaine {n}', {n: week});
    const chips = document.createElement('div');
    chips.className = 'chips';
    chips.append(...DAY_LETTER.map((letter, i) => {
      const label = document.createElement('label');
      label.className = 'chip chip-day';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = `${name}-w${week}`;
      input.value = String(i + 1);
      input.dataset.label = DAY_NAME[i];
      input.dataset.week = String(week);
      const span = document.createElement('span');
      span.textContent = letter;
      label.append(input, span);
      return label;
    }));
    row.append(title, chips);
    rowsBox.append(row);
    return {row, title, chips};
  });

  const current = document.createElement('label');
  current.className = 'repeat-current';
  const select = document.createElement('select');
  select.className = 'text-input select-unit';
  select.name = `${name}-current`;
  current.append(t('Cette semaine est la semaine '), select);

  container.replaceChildren(cycle, rowsBox, current);
  let weeks = 1;

  const layout = () => {
    for (const input of cycleInputs) input.checked = Number(input.value) === weeks;
    rows.forEach(({row, title, chips}, i) => {
      row.hidden = i >= weeks;
      title.hidden = weeks === 1;
      for (const input of chips.querySelectorAll('input')) {
        input.setAttribute('aria-label', weeks === 1 ? input.dataset.label : t('{day}, semaine {n}', {day: input.dataset.label, n: input.dataset.week}));
      }
    });
    const chosen = Math.min(Number(select.value) || 1, weeks);
    select.replaceChildren(...Array.from({length: weeks}, (_, i) => {
      const option = document.createElement('option');
      option.value = String(i + 1);
      option.textContent = String(i + 1);
      return option;
    }));
    select.value = String(chosen);
    current.hidden = weeks === 1;
  };

  for (const input of cycleInputs) {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      weeks = Number(input.value);
      layout();
    });
  }

  const daysOf = i => [...rows[i].chips.querySelectorAll('input:checked')].map(input => Number(input.value));

  layout();
  return {
    get value() {
      const days = Array.from({length: weeks}, (_, i) => daysOf(i));
      return {weeks, days, anchor: weeks > 1 ? cycleAnchor(Number(select.value) || 1) : null};
    },
    set value({weeks: count = 1, days = [[]], anchor = null} = {}) {
      weeks = Math.min(4, Math.max(1, count));
      rows.forEach(({chips}, i) => {
        for (const input of chips.querySelectorAll('input')) {
          input.checked = (days[i] || []).includes(Number(input.value));
        }
      });
      select.value = '1';
      layout();
      select.value = String(weeks > 1 ? cycleCurrent(anchor, weeks) : 1);
    },
    hasDays() {
      return Array.from({length: weeks}, (_, i) => daysOf(i)).some(list => list.length > 0);
    },
  };
}
