/*
 * Forme d'une Cololight : la disposition réelle de ses hexagones et l'ordre dans lequel ils
 * sont câblés (la chaîne). Commun au hub et à l'interface.
 *
 * Une Cololight se compose d'hexagones assemblés à la main : on peut en ajouter, en déplacer.
 * Pour afficher la bonne forme et pour savoir quelle LED est où, il faut deux choses :
 *   1. la POSITION de chaque hexagone (coordonnées « axiales » q, r sur une grille hexagonale) ;
 *   2. l'ORDRE de la chaîne : l'hexagone relié au fil est le n°1, puis on suit le câblage.
 *      L'ordre fixe la numérotation des LED : hexagone n°i → LED (i-1)×19 + 1 … i×19.
 *
 * Une forme est { hexes: [{q, r}, …] } dans l'ordre de la chaîne ; hexes[0] est l'hexagone au
 * fil. Deux hexagones voisins (qui se touchent) ont des coordonnées voisines (NEIGHBOURS).
 */

export const LEDS_PER_HEX = 19;

// Les 6 voisins d'un hexagone, en coordonnées axiales (q, r). L'indice est la face (0 à 5).
export const NEIGHBOURS = [
  {q: 1, r: 0}, {q: 1, r: -1}, {q: 0, r: -1},
  {q: -1, r: 0}, {q: -1, r: 1}, {q: 0, r: 1},
];

// Face par laquelle sort le fil sur l'hexagone n°1 (vers le bas) : on n'y accroche rien.
export const WIRE_FACE = 5; // {q: 0, r: 1}

const key = ({q, r}) => `${q},${r}`;

export function neighboursOf({q, r}) {
  return NEIGHBOURS.map(d => ({q: q + d.q, r: r + d.r}));
}

export function areAdjacent(a, b) {
  return NEIGHBOURS.some(d => a.q + d.q === b.q && a.r + d.r === b.r);
}

export function hexCount(shape) {
  return shape && Array.isArray(shape.hexes) ? shape.hexes.length : 0;
}

export function ledCount(shape) {
  return hexCount(shape) * LEDS_PER_HEX;
}

/*
 * Hexagones à afficher et à dessiner. Sans forme enregistrée, la Cololight compte comme un
 * seul hexagone (celui au fil) : on peut quand même dessiner et choisir des effets dessus.
 */
export const SINGLE_HEX = Object.freeze([Object.freeze({q: 0, r: 0})]);

export function hexesOf(shape) {
  return shape && Array.isArray(shape.hexes) && shape.hexes.length ? shape.hexes : SINGLE_HEX;
}

/*
 * Une forme est valide si : au moins un hexagone ; coordonnées entières, toutes distinctes ;
 * le n°1 est au fil (origine 0,0) et rien n'est accroché sur sa face du fil ; et la chaîne est
 * un vrai trajet (chaque hexagone touche le précédent).
 */
// Une Cololight accepte jusqu'à 255 hexagones (d'après Jazonday).
export const MAX_SHAPE_HEXES = 255;

export function validateShape(shape) {
  if (!shape || !Array.isArray(shape.hexes) || shape.hexes.length === 0) return 'Aucun hexagone.';
  if (shape.hexes.length > MAX_SHAPE_HEXES) return `Une Cololight a ${MAX_SHAPE_HEXES} hexagones au plus.`;
  const hexes = shape.hexes;
  const seen = new Set();
  for (const hex of hexes) {
    if (!Number.isInteger(hex?.q) || !Number.isInteger(hex?.r)) return 'Coordonnées d\'hexagone invalides.';
    if (seen.has(key(hex))) return 'Deux hexagones au même endroit.';
    seen.add(key(hex));
  }
  if (hexes[0].q !== 0 || hexes[0].r !== 0) return 'Le premier hexagone (au fil) doit être à l\'origine.';
  const wire = {q: NEIGHBOURS[WIRE_FACE].q, r: NEIGHBOURS[WIRE_FACE].r};
  if (seen.has(key(wire))) return 'Rien ne peut s\'accrocher sur la face du fil.';
  for (let i = 1; i < hexes.length; i++) {
    if (!areAdjacent(hexes[i - 1], hexes[i])) return 'La chaîne doit passer d\'un hexagone à un voisin.';
  }
  return null; // valide
}

// ─── Position à l'écran (hexagones « à sommet plat » : côté plat en haut et en bas) ──────

export function hexPixel({q, r}, size) {
  return {x: size * 1.5 * q, y: size * Math.sqrt(3) * (r + q / 2)};
}

// Cadre (minX…maxX, minY…maxY) qui contient tous les hexagones, marge comprise.
export function shapeBounds(hexes, size) {
  const points = hexes.map(hex => hexPixel(hex, size));
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  return {
    minX: Math.min(...xs) - size, maxX: Math.max(...xs) + size,
    minY: Math.min(...ys) - size * Math.sqrt(3) / 2, maxY: Math.max(...ys) + size * Math.sqrt(3) / 2,
  };
}

// Contour d'un hexagone à sommet plat (6 points), rayon `size`.
export function hexCorners(center, size) {
  return Array.from({length: 6}, (_, i) => {
    const angle = (Math.PI / 180) * (60 * i);
    return {x: center.x + size * Math.cos(angle), y: center.y + size * Math.sin(angle)};
  });
}

// ─── Disposition des 19 LED dans un hexagone (rangées 3-4-5-4-3) ─────────────────────────
// Les « positions » 0–18 sont les places à l'écran, rangée par rangée. L'ordre réel des LED
// dans un hexagone est différent : il se repère sur la vraie lampe (shape.leds, voir plus bas).
// La LED centrale sert à résumer un hexagone quand on repasse de la maille fine à la large.

const LED_ROWS = [3, 4, 5, 4, 3];

export const ledLayout = (() => {
  const positions = [];
  const rowCount = LED_ROWS.length;
  LED_ROWS.forEach((count, row) => {
    for (let i = 0; i < count; i++) {
      positions.push({
        x: (i - (count - 1) / 2),
        y: (row - (rowCount - 1) / 2),
      });
    }
  });
  return positions; // 19 positions, centrées sur (0, 0)
})();

// Indice (0–18) de la LED centrale : le milieu de la rangée du milieu.
export const CENTER_LED = LED_ROWS.slice(0, 2).reduce((a, b) => a + b, 0) + Math.floor(LED_ROWS[2] / 2);

// Indices globaux (0-based) des 19 LED de l'hexagone n°`chainIndex` (0-based).
export function hexLedRange(chainIndex) {
  const start = chainIndex * LEDS_PER_HEX;
  return Array.from({length: LEDS_PER_HEX}, (_, i) => start + i);
}

/*
 * Repérage des LED (shape.leds) : pour chaque hexagone de la chaîne, une liste de 19
 * positions — leds[i][k] = position à l'écran de la LED n°k (0–18) de l'hexagone n°i.
 * Sans repérage, c'est l'ordre d'origine des Cololight qui s'applique (layoutsOf, plus bas).
 */

// La LED n°k (dans son hexagone) qui est à la position `position`.
export function ledAt(layout, position) {
  if (!Array.isArray(layout)) return position;
  const k = layout.indexOf(position);
  return k === -1 ? position : k;
}

// Liste de 19 positions toutes différentes (0–18) ?
export function isLedLayout(layout) {
  return Array.isArray(layout) && layout.length === LEDS_PER_HEX
    && new Set(layout).size === LEDS_PER_HEX && layout.every(p => Number.isInteger(p) && p >= 0 && p < LEDS_PER_HEX);
}

/*
 * Les 6 rotations (de 60°) d'un hexagone, en positions : LED_ROTATIONS[r][p] = où arrive la
 * position p après r × 60°. Les hexagones d'une Cololight sont identiques, seulement tournés :
 * une fois le premier repéré, une ou deux LED suffisent pour trouver la rotation des autres.
 */
export const LED_ROTATIONS = (() => {
  const points = ledLayout.map(({x, y}) => ({x, y: (y * Math.sqrt(3)) / 2})); // vrai réseau hexagonal
  const nearest = ({x, y}) => {
    let best = 0, bestDistance = Infinity;
    points.forEach((point, i) => {
      const distance = (point.x - x) ** 2 + (point.y - y) ** 2;
      if (distance < bestDistance) { best = i; bestDistance = distance; }
    });
    return best;
  };
  return Array.from({length: 6}, (_, r) => {
    const angle = (r * Math.PI) / 3;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return points.map(({x, y}) => nearest({x: x * cos - y * sin, y: x * sin + y * cos}));
  });
})();

// Repérage d'un hexagone = celui du premier, tourné de r × 60°.
export function rotateLayout(layout, r) {
  return layout.map(position => LED_ROTATIONS[r][position]);
}

/*
 * Ordre d'origine des LED d'une Cololight, relevé sur la lampe de Jazonday (repérage du
 * 8 novembre 2026, 6 hexagones). NATIVE_LED_LAYOUT[k] = position à l'écran de la LED n°k
 * dans un hexagone dont le câble arrive par le bas (face du fil, WIRE_FACE) : la LED n°0 est
 * au centre, puis l'anneau intérieur, puis l'anneau extérieur.
 *
 * Règle trouvée sur les 6 hexagones : chacun est tourné selon la face par laquelle son câble
 * arrive (celle qui touche l'hexagone d'avant dans la chaîne) : rotation = WIRE_FACE − face.
 * Plus besoin de repérer les LED : le repérage reste là si une lampe ne suit pas cette règle.
 */
export const NATIVE_LED_LAYOUT = [9, 5, 10, 14, 13, 8, 4, 1, 2, 6, 11, 15, 18, 17, 16, 12, 7, 3, 0];

// Face (indice dans NEIGHBOURS) de l'hexagone n°i par laquelle arrive son câble.
export function entryFace(hexes, i) {
  if (i === 0) return WIRE_FACE;
  const [hex, previous] = [hexes[i], hexes[i - 1]];
  const face = NEIGHBOURS.findIndex(n => hex.q + n.q === previous.q && hex.r + n.r === previous.r);
  return face === -1 ? WIRE_FACE : face;
}

// Ordre d'origine pour chaque hexagone d'une chaîne.
export function nativeLayouts(hexes) {
  return hexes.map((_, i) => rotateLayout(NATIVE_LED_LAYOUT, (((WIRE_FACE - entryFace(hexes, i)) % 6) + 6) % 6));
}

// Ordre des LED à utiliser : le repérage s'il y en a un, sinon l'ordre d'origine.
export function layoutsOf(shape) {
  const hexes = hexesOf(shape);
  if (Array.isArray(shape?.leds) && shape.leds.length === hexes.length && shape.leds.every(isLedLayout)) return shape.leds;
  return nativeLayouts(hexes);
}
