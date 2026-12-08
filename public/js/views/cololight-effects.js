import {request} from '../core/api.js';
import {$, toast} from '../core/dom.js';
import {formatNumber} from '../core/format.js';
import {dropLocalEdits} from '../core/lights.js';
import {COLOLIGHT_EFFECTS} from '/shared/cololight.js';
import {hexCorners, hexPixel, hexesOf, shapeBounds} from '/shared/cololight-shape.js';
import {animateColours} from './cololight-figure.js';
import {t} from '../core/i18n.js';

/*
 * Panneau « Effets » de la Cololight, en deux catégories :
 *
 *   Statiques   Natifs (dessins d'OmniLight) · Mes créations (une image)
 *   Animés      Natifs (effets de la lampe + « Tour de piste ») · Mes créations (plusieurs images)
 *
 * Les dessins natifs d'OmniLight s'affichent comme une création, mais sans crayon.
 * Un effet natif s'envoie comme un réglage (`apply({effect})`). Une création s'affiche par le
 * hub (POST …/creations/:cid/show) ; le crayon ouvre l'éditeur dessus, « + » en commence une.
 * Une création change de catégorie d'elle-même si on lui ajoute ou retire des images.
 */
const FIG = 8;
const round = value => Math.round(value * 100) / 100;
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/></svg>';
const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

/*
 * La fiche est redessinée à chaque changement reçu du hub — pendant une capture musicale,
 * jusqu'à 10 fois par seconde (état des lampes en Musique). Reconstruire le panneau à chaque
 * fois faisait perdre le survol (fond qui clignote) et repartir les vignettes animées de leur
 * première image (saccades, voire vignettes figées). On ne le reconstruit donc que si son
 * contenu change (lampe, en ligne, forme, créations, dessins natifs : le hub ne renvoie ces
 * listes que quand elles changent) ; sinon on met seulement à jour la tuile enfoncée.
 */
let built = null; // {body, light id, online, shape, creations, nativeDrawings}

export function renderEffectsPanel(light, {apply, openEditor}) {
  const body = $('effects-body');
  const creations = Array.isArray(light.creations) ? light.creations : [];
  const nativeDrawings = Array.isArray(light.nativeDrawings) ? light.nativeDrawings : [];
  const drawings = [...nativeDrawings, ...creations];
  // Une seule sélection dans toute la fiche : en Musique, aucune tuile n'est enfoncée.
  const playing = light.mode === 'drawing' && !light.music ? light.drawing?.id || null : null;
  const effect = light.mode === 'effect' && !light.music ? light.effect : null;
  const online = light.online;

  const same = built && built.body === body && body.isConnected && body.firstElementChild
    && built.id === light.id && built.online === online && built.shape === light.shape
    && built.creations === light.creations && built.nativeDrawings === light.nativeDrawings;
  if (same) {
    for (const button of body.querySelectorAll('[data-effect]')) button.setAttribute('aria-pressed', String(button.dataset.effect === effect));
    for (const button of body.querySelectorAll('[data-creation-show]')) button.setAttribute('aria-pressed', String(button.dataset.creationShow === playing));
    Object.assign(built, {apply, openEditor, light});
    return;
  }
  built = {body, id: light.id, online, shape: light.shape, creations: light.creations, nativeDrawings: light.nativeDrawings, apply, openEditor};

  const section = (title, natives, nativeMine, mine, animated) => `
    <section class="effects-section" aria-label="${title}">
      <h2 class="effects-title">${title}</h2>
      <h3 class="effects-sub">${t('Natifs')}</h3>
      ${natives.length ? `<ul class="effects-grid">${natives.map(item => nativeTile(item, item.id === effect, online)).join('')}</ul>` : ''}
      ${nativeMine.length ? `<ul class="effects-grid creations-grid native-drawings">${nativeMine.map(item => creationTile(item, item.id === playing, online, false)).join('')}</ul>` : ''}
      <h3 class="effects-sub">${t('Mes créations')}</h3>
      <ul class="effects-grid creations-grid" data-animated="${animated}">
        ${mine.map(item => creationTile(item, item.id === playing, online)).join('')}
        <li><button type="button" class="effect-tile creation-new" data-new="${animated ? 'animated' : 'static'}"${online ? '' : ' disabled'}>
          ${PLUS}<span>${animated ? t('Nouvelle animation') : t('Nouveau dessin')}</span></button></li>
      </ul>
    </section>`;

  const still = item => item.frameCount <= 1;
  body.innerHTML = section(t('Statiques'), COLOLIGHT_EFFECTS.filter(item => item.static), nativeDrawings.filter(still), creations.filter(still), false)
    + section(t('Animés'), COLOLIGHT_EFFECTS.filter(item => !item.static), nativeDrawings.filter(item => !still(item)), creations.filter(item => !still(item)), true);

  // Vignettes des créations (animées : au rythme de l'animation, voir animateColours).
  const hexes = hexesOf(light.shape);
  for (const svg of body.querySelectorAll('.creation-figure')) {
    const creation = drawings.find(item => item.id === svg.dataset.creation);
    drawFigure(svg, hexes, creation.hexColours[0]);
    animateColours(svg, creation.hexColours, creation.interval);
  }

  // Les boutons gardent leur place d'un rendu à l'autre : ils appellent les fonctions et
  // l'état de lampe du dernier rendu.
  const current = built;
  current.light = light;
  body.querySelectorAll('[data-effect]').forEach(button =>
    button.addEventListener('click', () => current.apply({effect: button.dataset.effect})));
  body.querySelectorAll('[data-creation-show]').forEach(button =>
    button.addEventListener('click', () => show(current.light.id, button.dataset.creationShow)));
  body.querySelectorAll('[data-creation-edit]').forEach(button =>
    button.addEventListener('click', () => current.openEditor(current.light, {creationId: button.dataset.creationEdit})));
  body.querySelectorAll('[data-new]').forEach(button =>
    button.addEventListener('click', () => current.openEditor(current.light, {animated: button.dataset.new === 'animated'})));
}

function nativeTile(effect, pressed, online) {
  const title = effect.description ? ` title="${effect.description}"` : '';
  return `<li><button type="button" class="effect-tile" data-effect="${effect.id}" aria-pressed="${pressed}"${title}${online ? '' : ' disabled'}>`
    + `<span class="effect-name">${effect.name}</span></button></li>`;
}

function creationTile(creation, pressed, online, editable = true) {
  const name = escapeHtml(creation.name);
  const speed = creation.frameCount > 1
    ? `<span class="creation-meta">${t('{n} images · {rate} img/s', {n: creation.frameCount, rate: formatNumber.format(Math.round((1000 / creation.interval) * 10) / 10)})}</span>`
    : '';
  return `<li class="creation">
    <button type="button" class="effect-tile creation-tile${editable ? '' : ' native-drawing'}" data-creation-show="${creation.id}" aria-pressed="${pressed}"${online ? '' : ' disabled'}>
      <svg class="creation-figure" data-creation="${creation.id}" aria-hidden="true"></svg>
      <span class="creation-text"><span class="effect-name">${name}</span>${speed}</span>
    </button>
    ${editable ? `<button type="button" class="creation-edit" data-creation-edit="${creation.id}" aria-label="${t('Modifier « {name} »', {name})}"${online ? '' : ' disabled'}>${PENCIL}</button>` : ''}
  </li>`;
}

async function show(lightId, creationId) {
  dropLocalEdits(lightId);
  try {
    await request('POST', `/api/cololight/${encodeURIComponent(lightId)}/creations/${encodeURIComponent(creationId)}/show`);
  } catch (error) {
    toast(error.message);
  }
}

// Vignette : les hexagones de la forme, chacun de sa couleur (LED centrale, calculée au hub).
function drawFigure(svg, hexes, colours) {
  const bounds = shapeBounds(hexes, FIG);
  svg.setAttribute('viewBox', `${round(bounds.minX)} ${round(bounds.minY)} ${round(bounds.maxX - bounds.minX)} ${round(bounds.maxY - bounds.minY)}`);
  svg.innerHTML = hexes.map((hex, i) => {
    const points = hexCorners(hexPixel(hex, FIG), FIG * 0.9).map(p => `${round(p.x)},${round(p.y)}`).join(' ');
    const rgb = colours?.[i];
    return `<polygon class="figure-hex" points="${points}" fill="${rgb ? `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})` : 'var(--plate)'}" />`;
  }).join('');
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'})[char]);
}
