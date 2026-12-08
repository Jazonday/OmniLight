import {Light} from '../light.js';
import {HttpError} from '../../errors.js';
import {cololightEffect} from '../../../shared/cololight.js';
import {cololightCodec, colourRgb, whiteRgb} from './format.js';
import {minSafeInterval} from '../../../shared/cololight-drawing.js';
import {CololightSocket, commands, decodeLedCount, decodeState, groupsOf, imageFrame, perLedGroups} from './protocol.js';

const POLL_MS = 4000;
const MISSES_OFFLINE = 2;
const COMMAND_TRIES = 2;

/*
 * Journal des commandes, pour comprendre une lampe qui n'obéit pas : COLOLIGHT_LOG=1 npm start.
 * Chaque commande envoyée, avec la réponse de la lampe (code 0 = acceptée), et chaque réglage
 * jugé « déjà affiché » (rien d'envoyé). Les images du flux direct ne sont pas notées.
 */
const LOG = Boolean(process.env.COLOLIGHT_LOG);
const hex = bytes => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
// Journal COLOLIGHT_LOG=1 : en anglais, comme le reste du terminal.
const COMMAND_NAMES = {'01 ce': 'turn off', '01 cf': 'turn on / brightness', '02 ff': 'colour or effect', '02 80': 'TL1 command mode off (image)', '02 81': 'TL1 command mode on (colour)', '01 81': 'back on in normal mode (leave direct stream)', '01': 'state', '86 01': 'LED count'};
function logLine(light, text) {
  if (LOG) console.log(`[cololight ${new Date().toISOString().slice(11, 23)}] ${light.name}: ${text}`);
}
function describeCommand(command) {
  if (command.direct) return `direct stream ${hex(command.direct)}`;
  const name = COMMAND_NAMES[hex(command.data.slice(0, 2))] || COMMAND_NAMES[hex(command.data.slice(0, 1))] || 'command';
  return `${name} [${hex([command.verb, ...command.data])}]`;
}

/*
 * Cololight pilotée en local (UDP 8900, sans clé ni cloud). Pas de connexion permanente :
 * on interroge l'état toutes les 4 s pour savoir si elle répond. Le pilote reçoit l'état
 * complet voulu (_send) et l'envoie en une ou deux commandes, en évitant les répétitions.
 *
 * Intensité : on garde la luminosité maître de la lampe à 100 % et on met l'intensité dans
 * les couleurs envoyées — une seule commande par changement, et l'état se relit simplement.
 */
/*
 * Vues d'une Cololight pour les écrans (aussi pour la Cololight de démo), voir Light.snapshot.
 *
 * cololightPublic : l'état sans les images d'un dessin animé. Du dessin affiché, on ne garde
 * que son id, sa première image et, s'il est animé, le nombre d'images et la cadence —
 * l'interface anime sa figure avec le résumé de la création (details). Hors mode dessin,
 * rien : cet état part à chaque changement, jusqu'à 10 fois par seconde en Musique.
 *
 * cololightDetails : forme, « Mes créations » et dessins natifs (résumés, voir
 * cololight-drawings.js). Lourd, et ne change que quand on les modifie.
 */
export function cololightPublic(snapshot) {
  const drawing = snapshot.mode === 'drawing' ? snapshot.drawing : null;
  if (!drawing) return {...snapshot, drawing: null};
  const slim = {id: drawing.id ?? null, leds: drawing.leds};
  if (Array.isArray(drawing.frames) && drawing.frames.length > 1) {
    slim.frameCount = drawing.frames.length;
    slim.interval = drawing.interval;
  }
  return {...snapshot, drawing: slim};
}

export function cololightDetails(light) {
  return {id: light.id, shape: light.shape || null, creations: light.creations || [], nativeDrawings: light.nativeDrawings || []};
}

export class CololightLight extends Light {
  constructor(config) {
    super({id: config.id || `cololight-${slug(config.name || config.ip)}`, name: config.name, kelvin: config.kelvin, codec: cololightCodec});
    this.config = config;
    this.host = config.ip;
    this.type = 'cololight';
    this.beads = null;
    this.groups = null;
    this.misses = 0;
    this._shown = null;
    this.socket = null;
    this.pollTimer = null;
    this._previewing = false;
    this._previewTimer = null;
    this._animation = null; // { key, frames, interval, index, started, timer } quand un dessin animé joue
    // Mode commandes TL1 (voir commands.commandMode) : true = désactivé par OmniLight (image),
    // false = réactivé, null = inconnu (au démarrage : la lampe le garde d'une fois sur l'autre).
    this._imageMode = null;
    this._setFeatures();
  }

  publicSnapshot() {
    return cololightPublic(this.snapshot());
  }

  details() {
    return cololightDetails(this);
  }

  _setFeatures() {
    this.features = {effects: true, drawing: true, musicMethods: ['colour'], leds: this.beads};
  }

  start() {
    // port et replyTimeoutMs : pour les essais contre une fausse lampe.
    const {port, replyTimeoutMs} = this.config;
    this.socket = new CololightSocket(this.host, {...(port ? {port} : {}), ...(replyTimeoutMs ? {replyTimeoutMs} : {})});
    // En ligne : lecture de l'état toutes les 4 s. Hors ligne : les essais de reconnexion
    // (premier tout de suite, puis toutes les 30 s, 5 en tout ; voir devices/light.js).
    this._startReconnecting(0);
    this.pollTimer = setInterval(() => { if (this.online) this._poll(); }, POLL_MS);
    this.pollTimer.unref?.();
  }

  async _attempt() {
    await this._poll();
    return this.online;
  }

  stop() {
    this._stopReconnecting();
    clearInterval(this.pollTimer);
    clearTimeout(this._previewTimer);
    this._stopAnimation();
    this.socket?.close();
  }

  async _poll() {
    if (this.stopped || !this.socket || (this.sending && this.online)) return;
    const reply = await this.socket.send(commands.state()).catch(() => null);
    if (reply) {
      const state = decodeState(reply);
      this.misses = 0;
      if (this.beads === null) {
        const count = await this.socket.send(commands.ledCount()).catch(() => null);
        this.beads = decodeLedCount(count) || 114;
        this.groups = groupsOf(this.beads);
        this._setFeatures();
        this._emitDetails(); // les dessins natifs dépendent du nombre de LED
      }
      // De retour après une absence (coupure de courant…) : on ne sait plus ce qu'elle
      // affiche, le prochain envoi repartira de zéro.
      if (!this.online) this._shown = null;
      this._setOnline(true);
      // Reflète un allumage/extinction fait ailleurs (bouton physique, app Cololight) — sauf
      // pendant un aperçu, où c'est OmniLight qui l'a allumée sans changer l'état retenu.
      if (!this._previewing && state && typeof state.on === 'boolean' && this.dps.on !== state.on) {
        this.dps.on = state.on;
        this._shown = null;
        this._emitChange();
      }
    } else if (++this.misses >= MISSES_OFFLINE) {
      this._setOnline(false);
    }
  }

  /*
   * Une commande dont la lampe doit accuser réception. En UDP un paquet peut se perdre : sans
   * réponse, on réessaie une fois ; toujours rien, c'est un échec — la commande n'est pas
   * tenue pour appliquée (this._shown oublié : le prochain envoi repartira de zéro) et compte
   * comme une absence, si bien qu'une lampe coupée pendant qu'on la pilote sans arrêt
   * (Musique) passe hors ligne au lieu de rester « en ligne » indéfiniment.
   */
  async _command(command) {
    for (let attempt = 0; attempt < COMMAND_TRIES; attempt++) {
      const reply = await this.socket.send(command);
      logLine(this, `${describeCommand(command)}${attempt ? ' (resent)' : ''} → ${reply ? `code ${reply.error} in ${reply.ms} ms${reply.data?.length ? ` [${hex(reply.data)}]` : ''}` : 'no answer'}`);
      if (reply) {
        this.misses = 0;
        return reply;
      }
      if (this.stopped) break;
    }
    this._shown = null;
    if (!this.stopped && ++this.misses >= MISSES_OFFLINE) this._setOnline(false);
    throw new HttpError(503, 'pas de réponse de la lampe');
  }

  /*
   * Avant une couleur unique (blanc, couleur, couleurs de la musique) : la lampe applique une
   * couleur seulement en mode commandes TL1. Après une image (dessin, effet musical, aperçu),
   * ce mode est désactivé, et la lampe le reste même après un redémarrage du hub : sans le
   * réactiver, elle acceptait la couleur (code 0) sans l'afficher.
   */
  async _armImage() {
    await this._command(commands.armImage());
    this._imageMode = true;
  }

  /*
   * Sortie complète du mode image, avant une couleur unie : fin du flux direct (04 00 d7),
   * lampe rallumée en mode normal (01 81 01, relevé sur la lampe de Jazonday le 5 novembre),
   * mode commandes TL1 réactivé (07 02 81). Faite chaque fois que la lampe a pu rester en
   * mode image — y compris au démarrage du hub, qui ne sait pas ce qu'elle affiche : le
   * 18 novembre, la lampe acceptait le blanc (code 0, couleur notée dans sa réponse) sans
   * l'afficher, l'image d'avant le redémarrage restant à l'écran.
   * exited : fin du flux direct et rallumage déjà faits (sortie d'un dessin connu).
   */
  async _leaveImageMode({exited = false} = {}) {
    if (this._imageMode === false) return;
    if (!exited) {
      await this.socket.send(commands.endDirect());
      await this._command(commands.resume());
    }
    await this._command(commands.commandMode());
    this._imageMode = false;
  }

  // target = état complet voulu (toDps renvoie l'état entier).
  async _send(target) {
    if (!this.socket) return;
    const prev = this._shown;
    logLine(this, `wanted: ${target.on ? target.mode : 'off'} (shown according to the hub: ${prev ? (prev.on ? prev.key || prev.mode : 'off') : 'unknown'})`);
    this._previewing = false; // un envoi normal met fin à l'aperçu éventuel

    if (!target.on) {
      this._stopAnimation();
      await this._command(commands.off());
      this._shown = {on: false};
      return;
    }

    if (target.mode !== 'drawing') this._stopAnimation();
    const turningOn = !prev || prev.on !== true;
    // Sortie du mode dessin (flux direct) avant un mode normal.
    let exited = false;
    if (prev && prev.mode === 'drawing' && target.mode !== 'drawing') {
      await this.socket.send(commands.endDirect());
      await this._command(commands.resume());
      exited = true;
    }
    if (turningOn) {
      await this._command(commands.brightness(100)); // allume + luminosité maître à fond
    }

    const shown = {on: true, mode: target.mode};
    if (target.mode === 'effect' && cololightEffect(target.effect)) {
      shown.key = `effect:${target.effect}`;
      if (turningOn || !prev || prev.key !== shown.key) await this._command(commands.effect(cololightEffect(target.effect).code));
    } else if (target.mode === 'drawing' && target.drawing && Array.isArray(target.drawing.leds)) {
      const {leds, frames, interval} = target.drawing;
      const animated = Array.isArray(frames) && frames.length > 1;
      shown.key = animated
        ? `drawing:${target.drawing.id || ''}:${frames.length}x${leds.length}@${interval}:${frames.map(hashLeds).join('.')}`
        : `drawing:${target.drawing.id || ''}:${leds.length}:${hashLeds(leds)}`;
      if (turningOn || !prev || prev.key !== shown.key) {
        this._stopAnimation();
        if (!prev || prev.mode !== 'drawing' || turningOn) await this._armImage();
        await this.socket.send(imageFrame(perLedGroups(leds.length), leds));
        if (animated) this._startAnimation(shown.key, frames, interval);
      }
    } else {
      const rgb = target.mode === 'white' ? whiteRgb(target.temperature, target.brightness) : colourRgb(target.color);
      shown.key = `rgb:${rgb.join(',')}`;
      if (turningOn || !prev || prev.key !== shown.key) {
        await this._leaveImageMode({exited});
        await this._command(commands.colour(rgb));
      } else logLine(this, `nothing sent: ${shown.key} already shown`);
    }
    this._shown = shown;
  }

  /*
   * Aperçu (éditeur de forme) : montre une image LED par LED sans changer l'état retenu
   * (this.dps). endPreview() rend à la lampe son état — allumée ou non, mode, couleur… Par
   * sécurité, l'aperçu s'arrête seul après PREVIEW_MAX_MS sans nouvelle image.
   */
  async preview(frames, interval) {
    clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => this.endPreview(), PREVIEW_MAX_MS);
    this._previewTimer.unref?.();
    await this.sendRaw({preview: frames, interval});
  }

  endPreview() {
    clearTimeout(this._previewTimer);
    if (!this._previewing) return;
    this._stopAnimation();
    this._previewing = false;
    this.pending = {...this.dps};
    if (!this.sending && this.online) this._flush();
  }

  // Synchro musicale (couleur unique) et aperçu : envoi direct, hors état retenu.
  async _sendRaw(dps) {
    if (!dps || !this.socket) return;
    if (dps.preview) {
      // preview : une image [[r,g,b]…] ou plusieurs [[[r,g,b]…], …] (animation jouée en boucle).
      const frames = Array.isArray(dps.preview[0]?.[0]) ? dps.preview : [dps.preview];
      if (!this._previewing) {
        await this._command(commands.brightness(100)); // allume pour qu'on voie l'aperçu
        await this._armImage();
      }
      this._previewing = true;
      const key = `preview:${frames.length}x${frames[0].length}@${dps.interval}:${frames.map(hashLeds).join('.')}`;
      if (this._animation?.key === key) return; // même animation : elle continue sans à-coup
      this._stopAnimation();
      await this.socket.send(imageFrame(perLedGroups(frames[0].length), frames[0]));
      if (frames.length > 1) this._startAnimation(key, frames, dps.interval);
      // La lampe est en mode image : le prochain envoi normal devra en sortir proprement.
      this._shown = {on: true, mode: 'drawing', key: 'preview'};
      return;
    }
    if (dps.musicImage) {
      // Effet musical de la Cololight : une image par envoi, en flux direct (sans réponse).
      this._stopAnimation();
      if (this._shown?.key !== 'music') {
        await this._armImage();
        // La lampe est en mode image : le prochain envoi normal devra en sortir proprement.
        this._shown = {on: true, mode: 'drawing', key: 'music'};
      }
      this.socket.send(imageFrame(perLedGroups(dps.musicImage.length), dps.musicImage)).catch(() => {});
      return;
    }
    if (dps.colour) {
      this._stopAnimation();
      // Sortie du mode image (effet musical d'avant, ou inconnu au démarrage) pour une couleur unique.
      await this._leaveImageMode();
      await this._command(commands.colour(dps.colour));
      // Noté : sans cela, en quittant la Musique, le pilote croyait la lampe encore dans son
      // réglage d'avant, et un même blanc (ou une même couleur, un même effet) choisi ensuite
      // n'était pas envoyé — la lampe restait sur la dernière couleur de la musique.
      this._shown = {on: true, mode: 'colour', key: `music:${dps.colour.join(',')}`};
    }
  }

  /*
   * Dessin animé : les images sont envoyées en boucle, une toutes les `interval` ms, en flux
   * direct (sans réponse attendue). L'horaire est fixé depuis le départ (image n à
   * départ + n × interval) pour que la cadence reste juste même rapide ; si le PC a pris du
   * retard (veille…), on repart de maintenant au lieu d'envoyer les images en rafale.
   */
  _startAnimation(key, frames, interval) {
    this._stopAnimation();
    // Dernier rempart du garde-fou : jamais plus vite que ce que l'animation permet sans
    // dépasser 3 éclats par seconde (anciennes créations, appels directs).
    const every = Math.max(minSafeInterval(frames), Number(interval) || 200);
    const animation = {key, frames, interval: every, index: 0, started: Date.now(), sent: 0, timer: null};
    this._animation = animation;
    const tick = () => {
      if (this._animation !== animation || this.stopped || !this.socket) return;
      animation.sent += 1;
      animation.index = animation.sent % frames.length;
      const frame = frames[animation.index];
      this.socket.send(imageFrame(perLedGroups(frame.length), frame)).catch(() => {});
      let due = animation.started + (animation.sent + 1) * every;
      if (due < Date.now() - every * 5) {
        animation.started = Date.now() - animation.sent * every;
        due = Date.now() + every;
      }
      animation.timer = setTimeout(tick, Math.max(0, due - Date.now()));
      animation.timer.unref?.();
    };
    animation.timer = setTimeout(tick, every);
    animation.timer.unref?.();
  }

  _stopAnimation() {
    if (!this._animation) return;
    clearTimeout(this._animation.timer);
    this._animation = null;
  }
}

const PREVIEW_MAX_MS = 120000;

function slug(text) {
  return String(text || 'lampe').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'lampe';
}

function hashLeds(leds) {
  let hash = 0;
  for (const led of leds) {
    for (const channel of (Array.isArray(led) ? led : [0, 0, 0])) hash = (hash * 31 + (channel | 0)) >>> 0;
  }
  return hash.toString(16);
}
