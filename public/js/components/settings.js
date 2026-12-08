import {askUnsaved, unsavedOpen} from './unsaved.js';
import {bindTheme} from './theme-switch.js';
import {$} from '../core/dom.js';
import {lang, saveLang, t} from '../core/i18n.js';
import {currentView} from '../core/router.js';

/*
 * Réglages : roue crantée en haut à droite, sur tous les écrans sauf l'éditeur à blocs.
 * Pour l'instant : la langue (français, anglais) et l'apparence (système, sombre, clair).
 *
 * Inaccessible quand une fenêtre est ouverte par-dessus (éditeur de forme, de dessin, des
 * couleurs d'une ambiance, question « modifications non enregistrées »…) : la roue est cachée.
 * Changer de langue recharge la page ; si l'écran a des modifications non enregistrées, une
 * question le dit d'abord.
 */

const root = $('settings');
const button = $('settings-button');
const panel = $('settings-panel');

// On n'écrit que ce qui change : chaque écriture de « hidden » réveille l'observateur plus bas.
function setOpen(open) {
  if (panel.hidden === !open) return;
  panel.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}

// Une fenêtre ouverte par-dessus la page (dialogue modal visible).
function overlayOpen() {
  if (unsavedOpen()) return true;
  for (const dialog of document.querySelectorAll('[aria-modal="true"]')) {
    if (dialog.closest('[hidden]') === null && dialog.getClientRects().length > 0) return true;
  }
  return false;
}

function syncVisibility() {
  const hide = currentView().name === 'blocks' || overlayOpen();
  if (hide) setOpen(false);
  if (root.hidden !== hide) root.hidden = hide;
}

function changeLang(value) {
  if (value === lang) return;
  const apply = () => {
    saveLang(value);
    location.reload();
  };
  if (currentView().view?.isDirty?.()) {
    setOpen(false);
    askUnsaved({
      message: t('Changer de langue recharge la page : les modifications non enregistrées seront perdues.'),
      answers: [
        {label: t('Changer quand même'), action: 'discard', onClick: apply},
        {label: t('Annuler'), action: 'cancel', onClick: () => syncRadios()},
      ],
    });
    return;
  }
  apply();
}

function syncRadios() {
  for (const radio of panel.querySelectorAll('input[name="lang"]')) radio.checked = radio.value === lang;
}

export function bindSettings() {
  bindTheme();
  syncRadios();
  for (const radio of panel.querySelectorAll('input[name="lang"]')) {
    radio.addEventListener('change', () => { if (radio.checked) changeLang(radio.value); });
  }
  button.addEventListener('click', () => setOpen(panel.hidden));
  // Toucher ailleurs ou Échap referme le panneau.
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !root.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      setOpen(false);
      button.focus();
    }
  });
  window.addEventListener('hashchange', () => setTimeout(syncVisibility));
  new MutationObserver(syncVisibility).observe(document.body, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'],
  });
  syncVisibility();
}
