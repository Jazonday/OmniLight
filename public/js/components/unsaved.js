import {element} from '../core/dom.js';

/*
 * Question « modifications non enregistrées », commune aux éditeurs (couleurs d'une ambiance,
 * éditeur d'effets) : fond assombri, un message et des réponses.
 *
 *   askUnsaved({message, answers: [{label, action, onClick}]})
 *
 * Toucher le fond ou Échap referme seulement la question : on revient à l'éditeur, rien n'est
 * perdu. Une réponse referme la question puis lance son onClick.
 */
const ID = 'unsaved-confirm';

export function askUnsaved({message, answers}) {
  closeUnsaved();
  const backdrop = element('div', 'colours-confirm');
  backdrop.id = ID;
  const sheet = element('div', 'colours-confirm-sheet');
  sheet.setAttribute('role', 'alertdialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-labelledby', `${ID}-title`);
  const title = element('p', 'colours-confirm-title', message);
  title.id = `${ID}-title`;
  const list = element('div', 'colours-confirm-actions');
  for (const {label, action, onClick} of answers) {
    const button = element('button', 'button button-quiet colour-button', label);
    button.type = 'button';
    button.dataset.action = action;
    button.addEventListener('click', () => {
      closeUnsaved();
      onClick();
    });
    list.append(button);
  }
  sheet.append(title, list);
  backdrop.append(sheet);
  backdrop.addEventListener('click', event => { if (event.target === backdrop) closeUnsaved(); });
  document.body.append(backdrop);
  list.querySelector('button')?.focus();
}

export function closeUnsaved() {
  document.getElementById(ID)?.remove();
}

export const unsavedOpen = () => Boolean(document.getElementById(ID));

// Échap referme la question avant tout le reste (l'éditeur dessous reste ouvert).
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && unsavedOpen()) {
    closeUnsaved();
    event.stopImmediatePropagation();
  }
}, true);
