import {hsvToRgb} from '../shared/colour.js';

/*
 * Dessins natifs d'OmniLight pour les Cololight : 4 statiques et une animation, rangés avec
 * les effets natifs de la lampe (ils ne se modifient ni ne se suppriment).
 *
 * Ils s'adaptent à la forme (de 1 à 255 hexagones, dans l'ordre du câblage) : chaque dessin
 * est un dégradé entre quelques couleurs repères, du premier au dernier hexagone, avec autant
 * de nuances intermédiaires qu'il y a d'hexagones. Une couleur par hexagone (ses 19 LED).
 */
const LEDS_PER_HEX = 19;
const MAX_HEXES = 255;
const MAX_FRAMES = 60; // comme une animation faite dans l'éditeur

// Dégradé en RVB entre des couleurs repères réparties du premier (0) au dernier (1) hexagone.
function gradient(stops, t) {
  if (stops.length === 1) return [...stops[0]];
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return stops[i].map((channel, k) => Math.round(channel + (stops[i + 1][k] - channel) * f));
}

const darker = (rgb, factor) => rgb.map(channel => Math.round(channel * factor));

/*
 * colours(t, hex) : couleur de l'hexagone n° hex, t = sa place dans la chaîne (0 → 1).
 * Forêt et Bleu nuit alternent une nuance plus sombre d'un hexagone à l'autre, comme un
 * feuillage ou un ciel étoilé, par-dessus leur dégradé.
 */
const STATIC = [
  {id: 'exemple-arc', name: 'Arc-en-ciel',
    // Tout le cercle des couleurs, sans revenir au rouge sur le dernier hexagone.
    colours: (t, hex, count) => hsvToRgb(count > 1 ? (hex * 300) / (count - 1) : 0, 100, 90)},
  {id: 'exemple-couchant', name: 'Soleil couchant',
    colours: t => gradient([[255, 170, 20], [255, 100, 0], [255, 40, 0], [230, 30, 90], [150, 20, 130], [70, 10, 120]], t)},
  {id: 'exemple-foret', name: 'Forêt',
    colours: (t, hex) => darker(gradient([[140, 210, 40], [60, 160, 20], [20, 120, 30], [10, 90, 50], [30, 70, 20]], t), hex % 2 ? 0.7 : 1)},
  {id: 'exemple-nuit', name: 'Bleu nuit',
    colours: (t, hex) => darker(gradient([[0, 70, 170], [10, 30, 140], [40, 0, 120], [20, 10, 80], [0, 30, 100]], t), hex % 2 ? 0.65 : 1)},
];

// Nombre d'hexagones d'une forme (sans forme : d'après les LED de la lampe).
function hexCountOf(beads, hexCount) {
  const count = hexCount || Math.floor((beads || 0) / LEDS_PER_HEX) || 1;
  return Math.max(1, Math.min(MAX_HEXES, count));
}

export function exampleCreations(beads = 114, hexCount = null) {
  const count = hexCountOf(beads, hexCount);
  const size = Math.max(beads || 0, count * LEDS_PER_HEX);
  const solid = colours => Array.from({length: count}).flatMap((_, hex) =>
    Array.from({length: LEDS_PER_HEX}, () => [...colours[hex]]))
    .concat(Array.from({length: size - count * LEDS_PER_HEX}, () => [0, 0, 0]));
  const place = hex => (count > 1 ? hex / (count - 1) : 0);

  /*
   * Tour de piste : une tête blanche fait le tour de la chaîne avec une traîne qui s'éteint,
   * sur un fond violet sombre. Une image par hexagone, jusqu'à 60 images : au-delà, la tête
   * avance de plusieurs hexagones par image et le tour dure toujours 60 images.
   */
  const frames = Math.min(count, MAX_FRAMES);
  const tail = Math.max(2, Math.round(count / 6));
  const lap = Array.from({length: frames}, (_, step) => {
    const head = Math.floor((step * count) / frames);
    return solid(Array.from({length: count}, (_, hex) => {
      const behind = (head - hex + count) % count; // 0 = la tête, 1 = juste derrière…
      if (behind === 0) return [255, 255, 255];
      if (behind <= tail) return gradient([[255, 255, 255], [150, 90, 255], [20, 10, 40]], behind / (tail + 1));
      return [20, 10, 40];
    }));
  });

  return [
    ...STATIC.map(({id, name, colours}) => ({
      id, name, mesh: 'large',
      frames: [solid(Array.from({length: count}, (_, hex) => colours(place(hex), hex, count)))],
    })),
    {id: 'exemple-tour', name: 'Tour de piste', mesh: 'large', interval: Math.max(40, Math.round(900 / frames)), frames: lap},
  ];
}
