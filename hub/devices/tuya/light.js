import TuyAPI from 'tuyapi';
import {Light} from '../light.js';
import {tuyaCodec} from './format.js';

const TIMEOUT_MS = 6000;

// Terminal en anglais. Les messages d'erreur, eux, restent en français : ils peuvent aussi
// partir vers l'interface, qui les traduit (public/js/i18n/en.js).
const ENGLISH = {
  'délai dépassé (connexion)': 'timed out (connect)',
  'délai dépassé (lecture)': 'timed out (read)',
  'délai dépassé (commande)': 'timed out (command)',
  'réponse illisible, vérifie la clé locale': 'unreadable answer, check the local key',
};
const inEnglish = message => ENGLISH[message] || message;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`délai dépassé (${label})`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/*
 * Ampoule Tuya pilotée en local avec une connexion permanente.
 * Une ampoule Tuya n'accepte qu'une connexion locale à la fois : tant que le hub
 * tourne, le script de test ne pourra pas s'y connecter.
 */
export class TuyaLight extends Light {
  constructor(config) {
    super({...config, codec: tuyaCodec});
    this.config = config;
    this.connecting = false;

    this.device = new TuyAPI({
      id: config.id,
      key: config.key,
      ip: config.ip,
      version: String(config.version || '3.3'),
      issueGetOnConnect: false,
    });

    // L'ampoule signale ses changements (y compris ceux faits depuis Smart Life).
    this.device.on('data', data => this._mergeDps(data && data.dps));
    this.device.on('dp-refresh', data => this._mergeDps(data && data.dps));

    // Connexion perdue : _setOnline(false) lance la série d'essais (voir devices/light.js).
    this.device.on('disconnected', () => this._setOnline(false));

    // Sans écouteur, une erreur réseau ferait planter tout le serveur.
    this.device.on('error', error => {
      this.lastError = error && error.message ? error.message : String(error);
    });
  }

  // Premier essai tout de suite, puis toutes les 30 s s'il échoue (5 en tout).
  start() {
    this._startReconnecting(0);
  }

  _attempt() {
    return this._connect();
  }

  stop() {
    this._stopReconnecting();
    try {
      this.device.disconnect();
    } catch {}
  }

  // Un essai de connexion : true si l'ampoule répond.
  async _connect() {
    if (this.stopped || this.connecting) {
      return false;
    }
    this.connecting = true;

    try {
      await withTimeout(this.device.connect(), TIMEOUT_MS, 'connexion');
      const data = await withTimeout(this.device.get({schema: true}), TIMEOUT_MS, 'lecture');
      if (!data || typeof data !== 'object' || !data.dps) {
        throw new Error('réponse illisible, vérifie la clé locale');
      }
      this._mergeDps(data.dps);
      this.connecting = false;
      this._setOnline(true);
      console.log(`[${this.name}] connected (${this.config.ip})`);
      return true;
    } catch (error) {
      this.lastError = error.message;
      const {attempt} = this.reconnect;
      const {tries} = this.reconnectTiming;
      console.log(`[${this.name}] unreachable: ${inEnglish(error.message)} (attempt ${attempt} of ${tries}).`);
      try {
        this.device.disconnect();
      } catch {}
      this.connecting = false;
      return false;
    }
  }

  async _send(data) {
    await withTimeout(this.device.set({multiple: true, data}), TIMEOUT_MS, 'commande');
  }

  async _sendRaw(data, wait) {
    await withTimeout(this.device.set({multiple: true, data, shouldWaitForResponse: wait}), TIMEOUT_MS, 'commande');
  }

  async _resync() {
    try {
      const data = await withTimeout(this.device.get({schema: true}), TIMEOUT_MS, 'lecture');
      this._mergeDps(data && data.dps);
    } catch {}
  }
}

