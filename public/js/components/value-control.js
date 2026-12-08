import {clamp, element} from '../core/dom.js';
import {t} from '../core/i18n.js';

let counter = 0;

/*
 * Un réglage : libellé, valeur à saisir au clavier (avec son unité) et curseur, synchronisés
 * dans les deux sens — comme les onglets Blanc et Coloré de la fiche. Sert à l'éditeur de
 * réglages (programmes), à l'éditeur d'effets et aux couleurs des ambiances musicales.
 *
 *   valueControl({label, unit, min, max, step, sliderClass, onInput, onCommit})
 *     onInput(valeur)  : pendant qu'on glisse le curseur ;
 *     onCommit(valeur) : curseur lâché, ou valeur saisie validée (Entrée, sortie du champ) —
 *                        ramenée dans la plage et au pas.
 *   → {root, unitEl, slider, number, setRange(min, max, step), set(valeur)}
 */
export function valueControl({label, unit, min, max, step, sliderClass, onInput, onCommit}) {
  const id = `value-${++counter}`;
  const root = element('div', 'control');
  const labelEl = element('label', 'control-label', label);
  labelEl.htmlFor = id;
  const valueBox = element('span', 'control-value');
  const number = element('input', 'number');
  number.type = 'number';
  number.inputMode = 'numeric';
  number.setAttribute('aria-label', t('{label}, valeur', {label}));
  const unitEl = element('span', 'unit', unit);
  valueBox.append(number, unitEl);
  const slider = element('input', `slider ${sliderClass}`);
  slider.type = 'range';
  slider.id = id;
  root.append(labelEl, valueBox, slider);

  const setRange = (rangeMin, rangeMax, rangeStep) => {
    for (const input of [number, slider]) {
      input.min = String(rangeMin);
      input.max = String(rangeMax);
      input.step = String(rangeStep);
    }
  };
  setRange(min, max, step);

  const commit = () => {
    const value = Number(number.value);
    if (number.value === '' || !Number.isFinite(value)) {
      number.value = slider.value;
      return;
    }
    const stepValue = Number(number.step) || 1;
    const cleaned = clamp(Math.round(value / stepValue) * stepValue, Number(number.min), Number(number.max));
    number.value = String(cleaned);
    slider.value = String(cleaned);
    onCommit(cleaned);
  };

  slider.addEventListener('input', () => {
    number.value = slider.value;
    onInput(Number(slider.value));
  });
  slider.addEventListener('change', () => onCommit(Number(slider.value)));
  number.addEventListener('input', () => {
    const value = Number(number.value);
    if (number.value !== '' && value >= Number(number.min) && value <= Number(number.max)) slider.value = String(value);
  });
  number.addEventListener('change', commit);
  number.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  });

  return {
    root,
    unitEl,
    slider,
    number,
    setRange,
    set(value) {
      slider.value = String(value);
      if (document.activeElement !== number) number.value = String(value);
    },
  };
}
