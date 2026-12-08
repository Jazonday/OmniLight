import {hexCorners, hexPixel, hexesOf, layoutsOf, shapeBounds} from '/shared/cololight-shape.js';
import {hexColour} from '/shared/cololight-drawing.js';
import {appearance} from '../core/lights.js';

/*
 * Dessine la Cololight comme ses hexagones réels (sa « forme »), chacun de la couleur qu'il émet.
 * Sans forme définie, on montre un seul hexagone. Utilisé sur la fiche de la lampe, et plus tard
 * dans l'éditeur de dessin. `colourAt(index)` donne la couleur « r g b » d'un hexagone (ordre de
 * la chaîne) ; par défaut tous prennent la couleur émise par la lampe.
 */
const SIZE = 10;
const GAP = 0.9; // hexagones légèrement détachés, comme les vrais panneaux

export function figureHexes(light) {
  return hexesOf(light.shape);
}

export function renderCololightFigure(svg, light, {colourAt} = {}) {
  const hexes = figureHexes(light);
  const bounds = shapeBounds(hexes, SIZE);
  svg.setAttribute('viewBox', `${round(bounds.minX)} ${round(bounds.minY)} ${round(bounds.maxX - bounds.minX)} ${round(bounds.maxY - bounds.minY)}`);

  const look = appearance(light);
  const lit = look.status === 'on';
  svg.dataset.state = look.status;
  // En mode dessin, chaque hexagone montre sa propre couleur (celle de sa LED centrale).
  const leds = light.mode === 'drawing' && Array.isArray(light.drawing?.leds) ? light.drawing.leds : null;
  const layouts = layoutsOf(light.shape);
  const custom = Boolean(colourAt); // couleurs imposées par l'appelant : pas d'animation
  if (!colourAt && leds) colourAt = index => hexColour(leds, index, layouts[index]).join(' ');

  svg.innerHTML = hexes.map((hex, index) => {
    const center = hexPixel(hex, SIZE);
    const points = hexCorners(center, SIZE * GAP).map(point => `${round(point.x)},${round(point.y)}`).join(' ');
    const rgb = colourAt ? colourAt(index) : look.rgb;
    const fill = lit ? `rgb(${rgb.split(' ').join(' ')})` : 'var(--unlit)';
    return `<polygon class="figure-hex" data-index="${index}" points="${points}" fill="${fill}" />`;
  }).join('');

  // Dessin animé affiché sur la lampe : la figure le suit. L'état de la lampe ne porte que
  // la première image ; les autres viennent du résumé de la création (couleur de chaque
  // hexagone, image par image).
  const playing = lit && !custom && light.mode === 'drawing' ? playingSummary(light) : null;
  animateColours(svg, playing ? playing.hexColours : [], light.drawing?.interval ?? playing?.interval);
}

// Résumé de la création que la lampe affiche (parmi ses créations et ses dessins natifs).
function playingSummary(light) {
  const id = light.drawing?.id;
  if (!id) return null;
  return [...(light.nativeDrawings || []), ...(light.creations || [])].find(item => item.id === id) || null;
}

/*
 * animateColours anime les hexagones d'une figure (ses <polygon>, dans l'ordre de la chaîne) au
 * rythme d'un dessin animé : chacun prend la couleur de sa LED centrale dans l'image du moment.
 *
 * Coût : on ne change que l'attribut fill de quelques polygones, au plus 10 fois par seconde
 * (au-delà, on saute des images à l'écran pour garder la vraie vitesse, la lampe, elle, les
 * joue toutes). Rien ne tourne quand l'onglet est caché, quand la figure n'est plus affichée,
 * ou si le système demande de réduire les animations (on montre alors la première image).
 */
const SCREEN_MAX_FPS = 10;
const players = new WeakMap(); // svg → { key, timer, started }

// colourFrames[image][hexagone] = [r, v, b] : le résumé d'une création, calculé au hub
// (vignettes de « Mes créations », figure de la fiche).
export function animateColours(svg, colourFrames, interval) {
  const previous = players.get(svg);
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!Array.isArray(colourFrames) || colourFrames.length < 2 || reduce) {
    if (previous) clearInterval(previous.timer);
    players.delete(svg);
    svg.classList.remove('is-animated');
    return;
  }
  // Pas de fondu entre deux images : il redessinerait la figure 60 fois par seconde.
  svg.classList.add('is-animated');
  const every = Math.max(10, Number(interval) || 200);
  // Couleurs mises en texte une fois pour toutes ; à chaque pas, on ne touche que ce qui change.
  const colours = colourFrames.map(frame => frame.map(rgb => `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`));
  const key = `${colours.length}@${every}:${colours.map(frame => frame.join(',')).join('|')}`;
  // La figure est redessinée à chaque changement d'état : même animation → même départ.
  const started = previous?.key === key ? previous.started : Date.now();
  if (previous) clearInterval(previous.timer);
  const player = {key, started, timer: null};
  const polygons = [...svg.querySelectorAll('polygon')];
  let shown = -1;
  const paint = () => {
    if (!svg.isConnected) { clearInterval(player.timer); players.delete(svg); return; }
    if (document.hidden) return;
    const index = Math.floor((Date.now() - player.started) / every) % colours.length;
    if (index === shown) return;
    polygons.forEach((polygon, i) => {
      const colour = colours[index][i];
      if (colour && (shown === -1 || colour !== colours[shown][i])) polygon.setAttribute('fill', colour);
    });
    shown = index;
  };
  paint();
  player.timer = setInterval(paint, Math.max(every, 1000 / SCREEN_MAX_FPS));
  players.set(svg, player);
}

const round = value => Math.round(value * 100) / 100;
