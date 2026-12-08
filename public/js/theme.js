'use strict';

// Chargé avant le CSS pour appliquer le thème choisi sans flash au démarrage.
(function () {
  try {
    const theme = localStorage.getItem('ml-theme');
    if (theme === 'dark' || theme === 'light') {
      document.documentElement.dataset.theme = theme;
    }
  } catch {}
})();
