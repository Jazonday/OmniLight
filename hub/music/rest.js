/*
 * Lumière « de repos » : celle d'avant le mode Musique (ou d'avant un programme), toujours
 * allumée. Blanc, couleur, et pour la Cololight un effet intégré ou un dessin (statique ou
 * animé) : on y revient tel quel.
 */
export function restOf(snapshot) {
  if (snapshot.mode === 'white') return {mode: 'white', brightness: snapshot.brightness, temperature: snapshot.temperature};
  if (snapshot.mode === 'effect' && snapshot.effect) return {mode: 'effect', effect: snapshot.effect};
  if (snapshot.mode === 'drawing' && snapshot.drawing) return {mode: 'drawing', drawing: snapshot.drawing};
  return {mode: 'colour', color: {...snapshot.color}};
}

export function restPatch(rest) {
  switch (rest.mode) {
    case 'white': return {on: true, brightness: rest.brightness, temperature: rest.temperature};
    case 'effect': return {on: true, effect: rest.effect};
    case 'drawing': return {on: true, drawing: rest.drawing};
    default: return {on: true, color: {...rest.color}};
  }
}
