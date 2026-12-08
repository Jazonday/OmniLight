import {$} from './dom.js';
import {state} from './state.js';

/*
 * Écrans de l'app. Chaque écran est un <main class="view"> et s'enregistre avec registerView :
 *   { element: id du <main>, enter(param, précédent), leave(), render(), shown(précédent, lampe précédente) }
 * render() est appelé à chaque changement venu du hub ou d'un réglage, pour l'écran affiché.
 * shown() est appelé après le premier rendu ; sans lui, la page remonte en haut quand on change d'écran.
 * beforeLeave(cible) : renvoie true pour retenir l'utilisateur (modifications non enregistrées) ;
 * l'adresse revient alors sur l'écran, qui ira vers la cible plus tard avec leaveTo(cible).
 * isDirty() : true si l'écran a des modifications non enregistrées (changer de langue recharge
 * la page : on prévient avant).
 */

const views = {};
let currentHash = null;
let skipGuard = false;

// Quitter l'écran sans repasser par son beforeLeave (après « Ne pas enregistrer »).
export function leaveTo(hash) {
  skipGuard = true;
  if (location.hash === hash) route();
  else location.hash = hash;
}

const ROUTES = [
  [/^#\/lampe\/(.+)$/, 'detail'],
  [/^#\/programmes\/simple\/(.+)$/, 'simple'],
  [/^#\/programmes\/blocs\/(.+)$/, 'blocks'],
  [/^#\/programmes\/?$/, 'programs'],
];

// Rendus faits quel que soit l'écran affiché (la liste et la fiche lampe restent à jour).
const always = [];

export function registerView(name, view) {
  views[name] = view;
}

// L'écran affiché (pour les réglages : modifications en cours, éditeur à blocs).
export function currentView() {
  return {name: state.view, view: views[state.view]};
}

export function onRender(renderer) {
  always.push(renderer);
}

export function render() {
  for (const renderer of always) renderer();
  views[state.view]?.render?.();
}

function parseRoute() {
  for (const [pattern, name] of ROUTES) {
    const match = location.hash.match(pattern);
    if (match && views[name]) {
      return {name, param: match[1] ? decodeURIComponent(match[1]) : null};
    }
  }
  return {name: 'list', param: null};
}

export function route() {
  const previous = state.view;
  const previousId = state.currentId;
  const {name, param} = parseRoute();

  const guarded = !skipGuard;
  skipGuard = false;
  if (guarded && previous && location.hash !== currentHash && views[previous].beforeLeave?.(location.hash || '#/')) {
    history.replaceState(null, '', currentHash || '#/');
    return;
  }
  currentHash = location.hash;

  if (previous && previous !== name) {
    views[previous].leave?.();
  }
  state.view = name;
  state.currentId = name === 'detail' ? param : null;
  for (const [key, view] of Object.entries(views)) {
    $(view.element).hidden = key !== name;
  }

  document.title = 'OmniLight';
  const view = views[name];
  view.enter?.(param, previous);
  render();

  if (view.shown) {
    view.shown(previous, previousId);
  } else if (name !== previous) {
    window.scrollTo(0, 0);
  }
}
