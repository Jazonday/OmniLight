import {$} from '../core/dom.js';

/*
 * Menu latéral de l'éditeur à blocs : à l'ouverture, la caméra glisse vers la droite si des
 * blocs sont cachés dessous ; à la fermeture, elle revient exactement à sa place (une fois le
 * bloc lâché, si on vient d'en sortir un du menu). Les blocs eux-mêmes ne bougent jamais.
 *
 * Une caméra par espace de travail : createCamera(workspace) → { reveal(), restore(), dispose() }.
 */
export function createCamera(workspace) {
  let disposed = false;
  let animation = 0;
  let shifted = 0; // décalage de la caméra en cours, en pixels
  let restoreTimer = null;

  function slide(delta) {
    return new Promise(resolve => {
      const startX = workspace.scrollX;
      const started = performance.now();
      cancelAnimationFrame(animation);
      const finish = () => resolve(disposed ? 0 : workspace.scrollX - startX);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        workspace.scroll(startX + delta, workspace.scrollY);
        finish();
        return;
      }
      const stepFrame = now => {
        if (disposed) return resolve(0);
        const t = Math.min(1, (now - started) / 220);
        workspace.scroll(startX + delta * (1 - (1 - t) ** 3), workspace.scrollY);
        if (t < 1) animation = requestAnimationFrame(stepFrame);
        else finish();
      };
      animation = requestAnimationFrame(stepFrame);
    });
  }

  async function reveal() {
    clearTimeout(restoreTimer); // menu rouvert avant le retour : la caméra reste décalée
    restoreTimer = null;
    if (disposed) return;
    const toolbox = workspace.getToolbox();
    const flyout = toolbox?.getFlyout();
    if (!flyout || !flyout.isVisible()) return;

    const area = $('blocks-area').getBoundingClientRect();
    const coveredRight = area.left + toolbox.getWidth() + flyout.getWidth() + 16;
    // Écran étroit (téléphone) : le menu occupe presque toute la largeur, décaler n'aiderait pas.
    if (area.right - coveredRight < 200) return;
    let left = Infinity;
    for (const block of workspace.getTopBlocks(false)) {
      const rect = block.getSvgRoot().getBoundingClientRect();
      if (rect.bottom < area.top || rect.top > area.bottom) continue; // hors de la vue
      left = Math.min(left, rect.left);
    }
    if (left >= coveredRight) return;
    shifted += await slide(coveredRight - left);
  }

  // On attend que le bloc soit lâché, ou que la bulle / la saisie ouverte d'un clic soit
  // refermée : la caméra ne bouge pas pendant qu'on manipule un bloc.
  function restore() {
    clearTimeout(restoreTimer);
    restoreTimer = null;
    if (disposed || shifted === 0) return;
    if (workspace.isDragging() || Blockly.DropDownDiv.isVisible() || Blockly.WidgetDiv.isVisible()) {
      restoreTimer = setTimeout(restore, 150);
      return;
    }
    const delta = -shifted;
    shifted = 0;
    slide(delta);
  }

  function dispose() {
    disposed = true;
    cancelAnimationFrame(animation);
    clearTimeout(restoreTimer);
    shifted = 0;
  }

  return {reveal, restore, dispose};
}
