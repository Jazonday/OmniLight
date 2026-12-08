import {$, storage} from '../core/dom.js';

/*
 * Apparence : Système / Sombre / Clair (panneau des réglages, roue crantée).
 * Le choix est appliqué avant l'affichage par js/theme.js, sans flash au démarrage.
 */

function savedTheme() {
  return storage('ml-theme') || 'auto';
}

function updateThemeColor() {
  const room = getComputedStyle(document.documentElement).getPropertyValue('--room').trim();
  $('theme-color').setAttribute('content', room);
}

function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.dataset.theme = theme;
  } else {
    delete document.documentElement.dataset.theme;
  }
  storage('ml-theme', theme === 'auto' ? null : theme);
  updateThemeColor();
}

export function bindTheme() {
  const theme = savedTheme();
  for (const radio of document.querySelectorAll('input[name="theme"]')) {
    radio.checked = radio.value === theme;
    radio.addEventListener('change', () => {
      if (radio.checked) applyTheme(radio.value);
    });
  }
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', updateThemeColor);
  updateThemeColor();
}
