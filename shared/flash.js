/*
 * Garde-fou contre les clignotements (personnes sensibles aux lumières qui clignotent), commun
 * au hub et à l'interface. Repère : WCAG 2.3.1, « pas plus de trois flashs par seconde ».
 *
 *   - Luminance : part de lumière émise, de 0 (éteinte) à 1 (blanc à fond), voir
 *     shared/colour.js (rgbLuminance, stateLuminance).
 *   - Éclat : une montée d'au moins 10 % de la luminance après une descente d'au moins 10 %,
 *     partie d'un creux sous 80 %. Une montée progressive (fondu) ne compte donc qu'une fois ;
 *     un passage du bleu au jaune à intensité égale compte, lui, comme un éclat.
 *   - Limite : 3 éclats par seconde glissante, par lampe (avec 50 ms de marge pour les
 *     délais d'envoi).
 *
 * FlashGuard suit ce qui part vers une lampe ; loopFlashes compte les éclats d'une animation
 * jouée en boucle (une luminance par image).
 */

export const FLASH_RISE = 0.10;      // montée (ou descente) qui compte
export const FLASH_DARK = 0.80;      // un creux au-dessus ne donne pas d'éclat
export const MAX_FLASHES = 3;        // par seconde
export const FLASH_WINDOW_MS = 1000;
const SEND_MARGIN_MS = 50;           // délais d'envoi : la lampe ne reçoit pas à la milliseconde près
const GUARD_WINDOW_MS = FLASH_WINDOW_MS + SEND_MARGIN_MS;
const CEILING_MARGIN = 0.01;         // arrondis des valeurs envoyées

export class FlashGuard {
  constructor() {
    this.direction = 'down'; // sens de la dernière variation qui compte
    this.extreme = null;     // creux (sens « down ») ou sommet (sens « up ») en cours
    this.rises = [];         // instants des derniers éclats
  }

  _recent(now) {
    this.rises = this.rises.filter(at => now - at < GUARD_WINDOW_MS);
    return this.rises;
  }

  _isRise(luminance) {
    return this.direction === 'down' && this.extreme !== null && this.extreme < FLASH_DARK && luminance - this.extreme >= FLASH_RISE;
  }

  // Combien de ms attendre avant d'envoyer cette luminance sans dépasser la limite (0 = aucune).
  wait(luminance, now) {
    if (!this._isRise(luminance)) return 0;
    const recent = this._recent(now);
    return recent.length >= MAX_FLASHES ? Math.max(1, recent[recent.length - MAX_FLASHES] + GUARD_WINDOW_MS - now) : 0;
  }

  // Luminance la plus haute qu'on peut envoyer maintenant sans éclat de trop (Infinity = libre).
  ceiling(now) {
    if (this.direction !== 'down' || this.extreme === null || this.extreme >= FLASH_DARK) return Infinity;
    return this._recent(now).length >= MAX_FLASHES ? this.extreme + FLASH_RISE - CEILING_MARGIN : Infinity;
  }

  // Note ce qui vient de partir vers la lampe.
  record(luminance, now) {
    if (this.extreme === null) {
      this.extreme = luminance;
    } else if (this._isRise(luminance)) {
      this._recent(now).push(now);
      this.direction = 'up';
      this.extreme = luminance;
    } else if (this.direction === 'down') {
      this.extreme = Math.min(this.extreme, luminance);
    } else if (this.extreme - luminance >= FLASH_RISE) {
      this.direction = 'down';
      this.extreme = luminance;
    } else {
      this.extreme = Math.max(this.extreme, luminance);
    }
  }
}

/*
 * Éclats d'une animation jouée en boucle : luminances = une valeur par image. On déroule la
 * boucle deux fois et on compte la seconde, pour que le passage de la dernière image à la
 * première compte comme les autres.
 */
export function loopFlashes(luminances) {
  if (luminances.length < 2) return 0;
  const guard = new FlashGuard();
  let flashes = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (const luminance of luminances) {
      if (pass === 1 && guard._isRise(luminance)) flashes += 1;
      guard.record(luminance, 0);
      guard.rises.length = 0; // ici on compte, on ne limite pas
    }
  }
  return flashes;
}
