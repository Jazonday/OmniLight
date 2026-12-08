import {$, toast} from './dom.js';
import {render} from './router.js';
import {state} from './state.js';
import {t, tHub} from './i18n.js';

/*
 * Flux temps réel du hub (/api/events, Server-Sent Events).
 * Les modules qui veulent d'autres évènements s'y abonnent avec onHubEvent(nom, fonction).
 */

const handlers = new Map();

export function onHubEvent(name, handler) {
  if (!handlers.has(name)) handlers.set(name, []);
  handlers.get(name).push(handler);
}

function setConnected(connected) {
  state.connected = connected;
  const banner = $('banner');
  banner.hidden = connected || !state.loaded;
  banner.textContent = t('Hub injoignable. Nouvelle tentative automatique : vérifie que le serveur tourne.');
}

onHubEvent('hub', data => {
  state.timezone = data.timezone || undefined;
  state.version = data.version || '';
  render();
});

// Dessins natifs de la Cololight : leur nom vient du hub, en français.
function translateNatives(light) {
  if (Array.isArray(light.nativeDrawings)) {
    light.nativeDrawings = light.nativeDrawings.map(drawing => ({...drawing, name: t(drawing.name)}));
  }
  return light;
}

onHubEvent('snapshot', lights => {
  lights.forEach(translateNatives);
  state.order = lights.map(light => light.id);
  state.lights = new Map(lights.map(light => [light.id, light]));
  state.loaded = true;
  setConnected(true);
  render();
});

/*
 * « light » : l'état d'une lampe, envoyé à chaque changement — allégé. Ce qui pèse lourd et
 * change rarement (forme et créations d'une Cololight) arrive à la connexion puis par
 * « lightdetails » ; on le garde d'un état au suivant.
 */
const DETAILS = ['shape', 'creations', 'nativeDrawings'];

onHubEvent('light', light => {
  const known = state.lights.get(light.id);
  if (!known) {
    state.order.push(light.id);
  }
  const kept = {};
  for (const key of DETAILS) {
    if (known && known[key] !== undefined) kept[key] = known[key];
  }
  state.lights.set(light.id, {...kept, ...light});
  render();
});

onHubEvent('lightdetails', details => {
  const known = state.lights.get(details.id);
  if (!known) return; // lampe inconnue : son état complet arrivera à la (re)connexion
  state.lights.set(details.id, {...known, ...translateNatives(details)});
  render();
});

/*
 * « lightframe » : ce que la musique affiche en direct sur une lampe (couleur, ou couleur de
 * chaque hexagone d'une Cololight), au plus 10 fois par seconde. Hors état de la lampe : la
 * fiche le peint sur son aperçu sans tout redessiner (views/lamp.js).
 */
state.musicFrames = new Map();
onHubEvent('lightframe', frame => {
  state.musicFrames.set(frame.id, {...frame, at: Date.now()});
  document.dispatchEvent(new CustomEvent('ml-lightframe', {detail: frame.id}));
});

onHubEvent('favorites', favorites => {
  state.favorites = favorites;
  render();
});

onHubEvent('programs', programs => {
  state.programs = programs;
  render();
});

onHubEvent('notice', notice => {
  toast(tHub(notice.message));
});

export function connect() {
  const events = new EventSource('/api/events');
  for (const [name, list] of handlers) {
    events.addEventListener(name, event => {
      const data = JSON.parse(event.data);
      for (const handler of list) handler(data);
    });
  }
  events.addEventListener('error', () => setConnected(false));
}
