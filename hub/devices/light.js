import EventEmitter from 'node:events';
import {HttpError} from '../errors.js';
import {stateLuminance} from '../../shared/colour.js';
import {FlashGuard} from '../../shared/flash.js';

const FLASH_NOTICE_MS = 10000; // au plus un message « clignotement limité » toutes les 10 s

/*
 * Lampe injoignable : 5 essais de connexion, le premier tout de suite au démarrage (2 s
 * après une coupure, pour rattraper une micro-coupure), les suivants toutes les 30 s. Ensuite
 * le hub arrête : retry() (bouton ↻ de l'interface) relance une série de 5 essais.
 */
export const RECONNECT = {tries: 5, firstMs: 2000, everyMs: 30000};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/*
 * Base commune à toutes les lampes : état, file d'attente des commandes, événements.
 *
 * Chaque marque fournit un « codec » qui traduit ses réglages bruts (this.dps) en état
 * normalisé et inversement (voir devices/tuya/format.js) :
 *   toState(dps)            → { on, mode, brightness, temperature, color }
 *   toDps(patch, dps)       → réglages bruts à envoyer
 *   live(method, color, …)  → réglages bruts pour la synchro musicale et les essais
 *
 * File d'attente : quand un curseur bouge, l'interface envoie beaucoup de valeurs.
 * Une seule commande part à la fois vers l'ampoule ; les valeurs arrivées pendant
 * ce temps sont fusionnées et seule la plus récente est envoyée ensuite.
 * L'ampoule n'est jamais submergée et suit le curseur au rythme qu'elle supporte.
 *
 * Garde-fou contre les clignotements (shared/flash.js) : tout ce qui part vers la lampe passe
 * par ici, quelle que soit la source — interface, programmes, musique, plus tard Twitch. Au
 * plus 3 éclats par seconde : une commande qui en ferait un de plus attend son tour dans la
 * file (et se fond avec les suivantes) ; un envoi direct de trop est simplement sauté.
 *
 * Événements émis :
 *   "change"  (publicSnapshot)      l'état a changé
 *   "details" (details)             forme ou créations d'une Cololight ont changé
 *   "notice"  ({level, message})    message à afficher dans l'interface
 */
export class Light extends EventEmitter {
  constructor({id, name, kelvin, codec}) {
    super();
    this.codec = codec;
    this.id = id;
    this.name = name || id;
    this.kelvin = kelvin || null; // plage { min, max } pour afficher la température en kelvins
    this.dps = {};
    this.online = false;
    this.pending = null;
    this.sending = false;
    this.music = null; // réglages du mode Musique quand la lampe y est (voir hub/music)
    this.flash = new FlashGuard();
    this._flashNoticeAt = 0;
    this.type = 'tuya';
    // Fonctions propres à la lampe, pour l'interface : effets et dessin (Cololight),
    // méthodes d'envoi disponibles en musique.
    this.features = {effects: false, drawing: false, musicMethods: ['colour', 'music', 'realtime']};
    // Essais de reconnexion (voir RECONNECT) : numéro de l'essai, abandon après le dernier.
    this.reconnectTiming = RECONNECT;
    this.reconnect = {attempt: 0, gaveUp: false};
    this._reconnectTimer = null;
    this._attempting = false;
    this.stopped = false;
  }

  // ─── Reconnexion ───────────────────────────────────────────────────────────

  /*
   * Un essai de connexion propre à la marque : renvoie true si la lampe répond (et l'a
   * remise en ligne). Par défaut, aucun moyen d'essayer.
   */
  async _attempt() {
    return this.online;
  }

  // Lance une série d'essais. firstDelay : délai avant le premier.
  _startReconnecting(firstDelay = this.reconnectTiming.firstMs) {
    clearTimeout(this._reconnectTimer);
    this.reconnect = {attempt: 0, gaveUp: false};
    this._scheduleAttempt(firstDelay);
    this._emitChange();
  }

  _scheduleAttempt(delay) {
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => this._runAttempt(), delay);
    this._reconnectTimer.unref?.();
  }

  async _runAttempt() {
    this._reconnectTimer = null;
    if (this.stopped || this.online || this._attempting) return;
    this._attempting = true;
    this.reconnect = {attempt: this.reconnect.attempt + 1, gaveUp: false};
    this._emitChange();
    let ok = false;
    try {
      ok = await this._attempt();
    } catch (error) {
      this.lastError = error.message;
    }
    this._attempting = false;
    if (this.stopped) return;
    if (ok || this.online) {
      this.reconnect = {attempt: 0, gaveUp: false};
      this._emitChange();
      return;
    }
    const {tries, everyMs} = this.reconnectTiming;
    if (this.reconnect.attempt >= tries) {
      this.reconnect = {attempt: this.reconnect.attempt, gaveUp: true};
      console.log(`[${this.name}] unreachable after ${tries} attempts: the hub stops trying (↻ button to try again).`);
      this._emitChange();
      return;
    }
    this._scheduleAttempt(everyMs);
  }

  // Bouton ↻ : relance une série d'essais, le premier tout de suite.
  retry() {
    if (this.online || this._attempting || (this._reconnectTimer && !this.reconnect.gaveUp)) return;
    this._startReconnecting(0);
  }

  _stopReconnecting() {
    this.stopped = true;
    clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
  }

  /*
   * Trois vues de la lampe :
   *   - snapshot()        l'état complet, pour le hub lui-même (programmes, musique : de quoi
   *                       remettre la lampe comme elle était, dessin animé compris) ;
   *   - publicSnapshot()  l'état pour les écrans, envoyé à chaque changement (évènement
   *                       « light ») : le même, allégé de ce qui pèse lourd (toutes les images
   *                       d'un dessin animé) ;
   *   - details()         ce qui change rarement et pèse lourd (Cololight : forme, créations),
   *                       envoyé à part quand il change (évènement « lightdetails »).
   * wire() réunit les deux dernières : c'est ce que reçoit un écran qui se connecte et ce
   * que renvoient les routes.
   */
  snapshot() {
    return {
      id: this.id, name: this.name, kelvin: this.kelvin, online: this.online, type: this.type,
      features: this.features,
      ...this.codec.toState(this.dps),
      music: this.music ? {...this.music} : null,
      musicColours: this.musicColours || null, // couleurs des ambiances choisies pour cette lampe
      // Hors ligne : où en sont les essais de reconnexion (essai n sur tries, abandon).
      reconnect: this.online ? null : {...this.reconnect, tries: this.reconnectTiming.tries},
    };
  }

  publicSnapshot() {
    return this.snapshot();
  }

  details() {
    return null;
  }

  wire() {
    return {...this.publicSnapshot(), ...(this.details() || {})};
  }

  apply(patch) {
    if (!this.online) {
      throw new HttpError(503, `${this.name} ne répond pas : vérifie qu'elle est sous tension.`);
    }

    const dps = this.codec.toDps(patch, this.dps);
    this.pending = {...this.pending, ...dps};

    // Mise à jour immédiate de l'état connu, l'interface n'attend pas l'ampoule.
    Object.assign(this.dps, dps);
    this._emitChange();

    if (!this.sending) {
      this._flush();
    }
    return this.snapshot();
  }

  async _flush() {
    this.sending = true;
    try {
      while (this.pending && this.online) {
        // Un éclat de trop dans la seconde : on attend. Les commandes arrivées entre-temps se
        // fondent dans this.pending, seule la dernière valeur partira.
        const wait = this.flash.wait(this._luminance(), Date.now());
        if (wait > 0) {
          this._noticeFlash();
          await sleep(wait);
          continue;
        }
        const data = this.pending;
        this.pending = null;
        this.flash.record(this._luminance(), Date.now());
        try {
          await this._send(data);
        } catch (error) {
          this.emit('notice', {
            level: 'error',
            message: `${this.name} n'a pas appliqué la commande (${error.message}).`,
          });
          await this._resync();
        }
      }
    } finally {
      this.sending = false;
      this.emit('idle');
    }
  }

  /*
   * Envoi direct de DPs (essais de vitesse, synchro musicale) : pas de fusion avec l'état
   * connu, mais une seule commande à la fois avec la file normale.
   * wait = false : n'attend pas la réponse de l'ampoule (DPs en envoi seul, 27 et 28).
   * Retourne la durée de l'envoi en millisecondes.
   */
  async sendRaw(dps, {wait = true} = {}) {
    if (!this.online) {
      throw new HttpError(503, `${this.name} ne répond pas.`);
    }
    while (this.sending) {
      await new Promise(resolve => this.once('idle', resolve));
    }
    // Garde-fou : un envoi direct qui ferait un éclat de trop est sauté (le suivant passera).
    const luminance = this._rawLuminance(dps);
    if (luminance !== null) {
      if (this.flash.wait(luminance, Date.now()) > 0) return 0;
      this.flash.record(luminance, Date.now());
    }
    this.sending = true;
    const started = Date.now();
    try {
      await this._sendRaw(dps, wait);
      return Date.now() - started;
    } finally {
      this.sending = false;
      this.emit('idle');
      if (this.pending) this._flush();
    }
  }

  async _sendRaw(dps) {
    await this._send(dps);
  }

  // Luminance (0 à 1) de l'état voulu : ce que la prochaine commande fera afficher.
  _luminance() {
    return stateLuminance(this.codec.toState(this.dps));
  }

  // Luminance d'un envoi direct, ou null s'il ne change pas la lumière.
  _rawLuminance(dps) {
    return this.codec.rawLuminance ? this.codec.rawLuminance(dps, this.dps) : null;
  }

  // Luminance la plus haute qu'on peut envoyer maintenant sans éclat de trop (la musique s'en
  // sert pour assombrir sa couleur plutôt que de voir son envoi retardé).
  flashCeiling(now = Date.now()) {
    return this.flash.ceiling(now);
  }

  _noticeFlash() {
    const now = Date.now();
    if (now - this._flashNoticeAt < FLASH_NOTICE_MS) return;
    this._flashNoticeAt = now;
    this.emit('notice', {
      level: 'info',
      message: `${this.name} : changements trop rapides, limités à 3 éclats par seconde (protection contre les clignotements).`,
    });
  }

  _mergeDps(dps) {
    if (!dps || typeof dps !== 'object') {
      return;
    }
    Object.assign(this.dps, dps);
    this._emitChange();
  }

  _setOnline(online) {
    if (this.online === online) {
      return;
    }
    const wasOnline = this.online;
    this.online = online;
    if (!online) {
      this.pending = null;
    }
    // Coupure d'une lampe qui répondait : une série d'essais commence.
    if (wasOnline && !online && !this.stopped) this._startReconnecting();
    else this._emitChange();
  }

  _emitChange() {
    this.emit('change', this.publicSnapshot());
  }

  _emitDetails() {
    const details = this.details();
    if (details) this.emit('details', details);
  }

  // À implémenter par chaque type de lampe.
  async _send() {
    throw new Error('non implémenté');
  }

  async _resync() {}

  start() {}

  stop() {}
}

