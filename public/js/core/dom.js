// Petits outils pour la page.

export const $ = id => document.getElementById(id);

export {clamp} from '/shared/colour.js';

export const pad = value => String(value).padStart(2, '0');

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Une case courte se remplace d'un coup : la saisie écrase son contenu.
export function selectOnFocus(input) {
  input.addEventListener('focus', () => input.select());
  input.addEventListener('click', () => {
    if (input.selectionStart === input.selectionEnd) input.select();
  });
}

// Préférences de cet appareil (localStorage), sans erreur si le navigateur le refuse.
// storage(clé) lit, storage(clé, texte) écrit, storage(clé, null) efface.
export function storage(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    return null;
  }
  return null;
}

// action : { label, onClick } — un bouton dans le message (ex. « Annuler »), 8 s pour le toucher.
export function toast(message, {action} = {}) {
  const node = element('div', 'toast', message);
  if (action) {
    node.classList.add('toast-action');
    const button = element('button', 'toast-button', action.label);
    button.type = 'button';
    button.addEventListener('click', () => {
      node.remove();
      action.onClick();
    });
    node.append(button);
  }
  $('toasts').append(node);
  setTimeout(() => node.remove(), action ? 8000 : 5000);
}
