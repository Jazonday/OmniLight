import {request} from '../core/api.js';
import {hsvToRgb, intensityAlpha, temperatureRgb} from '../core/colors.js';
import {SUGGESTED_COLOURS, SUGGESTED_WHITES} from '/shared/colour.js';
import {$, toast} from '../core/dom.js';
import {percent} from '../core/format.js';
import {displayed, kelvinText, queueSend} from '../core/lights.js';
import {render} from '../core/router.js';
import {state} from '../core/state.js';
import {t} from '../core/i18n.js';

/*
 * Suggestions et favoris de la fiche lampe, par mode (Blanc, Coloré) : d'abord les couleurs
 * (ou le dégradé de blancs) suggérés, puis les favoris — une étoile discrète les distingue —,
 * puis « Ajouter ». « Modifier » ne touche que les favoris.
 * Une suggestion garde l'intensité actuelle de la lampe : elle ne change que la teinte (ou la
 * température du blanc).
 */
const SUGGESTIONS = {
  white: SUGGESTED_WHITES.map((white, i) => ({id: `sug-${i}`, suggestion: true, ...white})),
  colour: SUGGESTED_COLOURS.map((colour, i) => ({id: `sug-${i}`, suggestion: true, ...colour})),
};

const favoriteTemplate = $('favorite-template');
const favoriteAddTemplate = $('favorite-add-template');

// Une seule sélection dans toute la fiche : rien n'est coché ici quand la lampe est en
// Musique (seule l'ambiance l'est) ou dans un autre mode.
function favoriteMatches(mode, light, favorite) {
  if (light.mode !== mode || light.music) {
    return false;
  }
  if (favorite.suggestion) {
    return mode === 'white'
      ? Math.abs(light.temperature - favorite.temperature) < 0.05
      : light.color.h === favorite.h && light.color.s === favorite.s;
  }
  if (mode === 'white') {
    return light.brightness === favorite.brightness && Math.abs(light.temperature - favorite.temperature) < 0.05;
  }
  return light.color.h === favorite.h && light.color.s === favorite.s && light.color.v === favorite.v;
}

function describeFavorite(mode, favorite, light) {
  if (favorite.suggestion) return favorite.name.toLowerCase();
  if (mode === 'white') {
    const temperature = light.kelvin ? kelvinText(light, favorite.temperature) : t('température {value}', {value: Math.round(favorite.temperature)});
    return t('blanc {temperature}, intensité {value}', {temperature, value: percent(favorite.brightness)});
  }
  return t('couleur teinte {h}°, saturation {s}, intensité {v}', {h: favorite.h, s: percent(favorite.s), v: percent(favorite.v)});
}

export function renderFavorites(light) {
  for (const mode of ['white', 'colour']) {
    const favorites = state.favorites[mode];
    if (favorites.length === 0) {
      state.editing[mode] = false;
    }
    const items = [...SUGGESTIONS[mode], ...favorites];
    const editing = state.editing[mode];
    const listEl = $(`favorites-${mode}`);
    const editButton = document.querySelector(`.favorites-edit[data-mode="${mode}"]`);

    editButton.hidden = favorites.length === 0;
    editButton.textContent = editing ? t('Terminé') : t('Modifier');
    editButton.setAttribute('aria-pressed', String(editing));
    listEl.dataset.editing = String(editing);

    const existing = new Map([...listEl.children].map(item => [item.dataset.key, item]));
    const keys = [...items.map(favorite => favorite.id), 'add'];

    keys.forEach((key, index) => {
      let item = existing.get(key);
      if (!item) {
        const template = key === 'add' ? favoriteAddTemplate : favoriteTemplate;
        item = template.content.firstElementChild.cloneNode(true);
        item.dataset.key = key;
        const entry = items.find(candidate => candidate.id === key);
        if (entry && !entry.suggestion) {
          // Étoile au milieu ; au survol, une petite croix dans le coin pour supprimer le favori (ici
          // seulement : Blanc pour les blancs, Coloré pour les couleurs).
          const star = document.createElement('span');
          star.className = 'favorite-star';
          star.setAttribute('aria-hidden', 'true');
          star.textContent = '★';
          item.querySelector('.favorite-swatch').append(star);
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'favorite-delete';
          remove.dataset.delete = key;
          remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
          item.append(remove);
        } else if (entry) {
          item.querySelector('.favorite').classList.add('is-suggestion');
        }
      }
      existing.delete(key);
      if (listEl.children[index] !== item) {
        listEl.insertBefore(item, listEl.children[index] || null);
      }

      const button = item.querySelector('.favorite');
      button.disabled = !light.online;

      if (key === 'add') {
        item.hidden = editing;
        return;
      }

      const favorite = items.find(entry => entry.id === key);
      // En « Modifier », seules les favoris restent (les suggestions ne se suppriment pas).
      item.hidden = Boolean(favorite.suggestion && editing);
      const rgb = mode === 'white' ? temperatureRgb(favorite.temperature) : hsvToRgb(favorite.h, favorite.s, 100);
      const intensity = favorite.suggestion ? 100 : mode === 'white' ? favorite.brightness : favorite.v;
      const swatch = button.querySelector('.favorite-swatch');
      swatch.style.setProperty('--swatch', rgb.join(' '));
      swatch.style.setProperty('--swatch-alpha', intensityAlpha(intensity));
      button.querySelector('.favorite-caption').textContent = favorite.suggestion ? (favorite.short || favorite.name) : percent(intensity);

      const description = describeFavorite(mode, favorite, light);
      const remove = item.querySelector('.favorite-delete');
      if (remove) {
        remove.setAttribute('aria-label', t('Supprimer le favori {description}', {description}));
        remove.title = t('Supprimer ce favori');
      }
      button.dataset.id = favorite.id;
      button.title = description.charAt(0).toUpperCase() + description.slice(1);
      button.setAttribute('aria-label', favorite.suggestion
        ? t('Appliquer la suggestion {description}', {description})
        : t(editing ? 'Supprimer le favori {description}' : 'Appliquer le favori {description}', {description}));
      if (!editing && favoriteMatches(mode, light, favorite)) {
        button.setAttribute('aria-current', 'true');
      } else {
        button.removeAttribute('aria-current');
      }
    });

    for (const item of existing.values()) {
      item.remove();
    }
  }
}

async function addFavorite(mode) {
  const light = displayed(state.currentId);
  if (!light || !light.online) {
    return;
  }
  const values = mode === 'white'
    ? {brightness: light.brightness, temperature: light.temperature}
    : {h: light.color.h, s: light.color.s, v: light.color.v};
  try {
    const favorite = await request('POST', `/api/favorites/${mode}`, values);
    if (!state.favorites[mode].some(entry => entry.id === favorite.id)) {
      state.favorites[mode].push(favorite);
    }
    render();
  } catch (error) {
    toast(error.message);
  }
}

async function removeFavorite(mode, id) {
  try {
    await request('DELETE', `/api/favorites/${mode}/${encodeURIComponent(id)}`);
    state.favorites[mode] = state.favorites[mode].filter(favorite => favorite.id !== id);
    render();
  } catch (error) {
    toast(error.message);
  }
}

function applyFavorite(mode, favorite) {
  if (favorite.suggestion) {
    // Suggestion : la teinte (ou la température), à l'intensité actuelle de la lampe.
    queueSend(state.currentId, mode === 'white' ? {temperature: favorite.temperature} : {color: {h: favorite.h, s: favorite.s}}, true);
    return;
  }
  if (mode === 'white') {
    queueSend(state.currentId, {brightness: favorite.brightness, temperature: favorite.temperature}, true);
  } else {
    queueSend(state.currentId, {color: {h: favorite.h, s: favorite.s, v: favorite.v}}, true);
  }
}

export function bindFavorites() {
  for (const mode of ['white', 'colour']) {
    $(`favorites-${mode}`).addEventListener('click', event => {
      const remove = event.target.closest('.favorite-delete');
      if (remove) {
        removeFavorite(mode, remove.dataset.delete);
        return;
      }
      const button = event.target.closest('.favorite');
      if (!button || button.disabled) {
        return;
      }
      if (button.classList.contains('favorite-add')) {
        addFavorite(mode);
        return;
      }
      const favorite = [...SUGGESTIONS[mode], ...state.favorites[mode]].find(entry => entry.id === button.dataset.id);
      if (!favorite) {
        return;
      }
      if (state.editing[mode] && !favorite.suggestion) {
        removeFavorite(mode, favorite.id);
      } else {
        applyFavorite(mode, favorite);
      }
    });
  }

  for (const button of document.querySelectorAll('.favorites-edit')) {
    button.addEventListener('click', () => {
      const mode = button.dataset.mode;
      state.editing[mode] = !state.editing[mode];
      render();
    });
  }
}
