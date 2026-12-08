/*
 * Catalogue de la Cololight, commun au hub et à l'interface (l'interface le charge depuis
 * /shared/cololight.js). Effets intégrés de la lampe (code sur 4 octets envoyé en `02 ff …`),
 * relevés via Hyperion.NG / pycololight et l'app. Tous sont animés. (« Dessin de l'app »,
 * code 92000000 = le dessin enregistré dans la lampe par l'app Cololight, retiré à la demande
 * de Jazonday : les dessins se font dans OmniLight.)
 */

export const COLOLIGHT_EFFECTS = [
  {id: 'rainbow', name: 'Arc-en-ciel', code: 0x03810690},
  {id: 'sunrise', name: 'Lever de soleil', code: 0x01c10a00},
  {id: 'cherry', name: 'Fleurs de cerisier', code: 0x04940800},
  {id: 'cocktail', name: 'Cocktail', code: 0x05bd0690},
  {id: 'pensieve', name: 'Pensées', code: 0x04c40600},
  {id: 'savasana', name: 'Savasana', code: 0x04970400},
  {id: 'circus', name: 'Cirque', code: 0x04810130},
  {id: 'unicorns', name: 'Licornes', code: 0x049a0e00},
  {id: 'eighties', name: 'Années 80', code: 0x049a0000},
  {id: 'instagram', name: 'Instagrammeur', code: 0x03bc0190},
  {id: 'christmas', name: 'Noël', code: 0x068b0900},
  {id: 'mic', name: 'Micro de la lampe', code: 0x07bd0990, description: 'La lampe réagit au son avec son propre micro.'},
];

export const COLOLIGHT_EFFECT_IDS = COLOLIGHT_EFFECTS.map(effect => effect.id);

export function cololightEffect(id) {
  return COLOLIGHT_EFFECTS.find(effect => effect.id === id) || null;
}

export function cololightEffectName(id) {
  return cololightEffect(id)?.name || id;
}
