/*
 * Protocole local de la Cololight (LifeSmart), en UDP sur le port 8900, sans clé ni cloud.
 * Relevé et vérifié sur la lampe de Jazonday (OD_WE_QUAN, 6 hexagones de 19 LED) ; voir aussi
 * Hyperion.NG (LedDeviceCololight.cpp) et pycololight, et tools/test-cololight.js.
 *
 * Paquet : en-tête « SZ00 », application (2 octets : 0 = commande « TL1 », 1 = flux direct),
 * taille (4 octets = 17 + contenu), 16 octets de sécurité à zéro, numéro de paquet (1 octet),
 * puis le contenu. Les commandes TL1 reçoivent une réponse (application 0x8000) ; le flux
 * direct aussi (0x8001), mais on ne l'attend pas.
 */

import dgram from 'node:dgram';

export const PORT = 8900;
export const BEADS_PER_MODULE = 19;
export const DISCOVERY_PORT = 12345;
const APP_TL1 = 0x0000;
const APP_DIRECT = 0x0001;
const VERB = {get: 0x03, set: 0x04, eeprom: 0x07, variable: 0x0b};
const REPLY_TIMEOUT_MS = 1500;

// ─── Construction des commandes (octets du contenu) ──────────────────────────────────
// Voir la fiche protocole dans le document projet « cololight.md ».

export const commands = {
  off: () => ({verb: VERB.set, data: [0x01, 0xce, 0x1e]}),
  brightness: percent => ({verb: VERB.set, data: [0x01, 0xcf, clampByte(percent)]}),
  colour: ([r, g, b]) => ({verb: VERB.set, data: [0x02, 0xff, 0x00, clampByte(r), clampByte(g), clampByte(b)]}),
  effect: code => ({verb: VERB.set, data: [0x02, 0xff, (code >>> 24) & 255, (code >>> 16) & 255, (code >>> 8) & 255, code & 255]}),
  state: () => ({verb: VERB.get, data: [0x01]}),
  ledCount: () => ({verb: VERB.variable, data: [0x86, 0x01]}),
  // Mode « commandes TL1 » de la lampe, écrit dans sa mémoire permanente (EEPROM) : 02 80 =
  // désactivé, 02 81 = activé (noms tirés de Hyperion.NG, setTL1CommandMode). Désactivé, la
  // lampe garde l'image envoyée en flux direct (« mode image fixe ») ; il faut le réactiver
  // pour qu'elle applique de nouveau une couleur unique.
  armImage: () => ({verb: VERB.eeprom, data: [0x02, 0x80]}),
  commandMode: () => ({verb: VERB.eeprom, data: [0x02, 0x81]}),
  endDirect: () => ({direct: [0x04, 0x00, 0xd7]}),
  resume: () => ({verb: VERB.set, data: [0x01, 0x81, 0x01]}),     // sortie du flux direct
};

/*
 * Image du flux direct : une couleur par groupe de LED. groups = [[première, dernière], …].
 * Les numéros de LED tiennent sur UN octet (1 à 255), comme dans les sources (Hyperion.NG,
 * pycololight) : au-delà de la LED 255 (soit 13 hexagones complets), on ne sait pas encore
 * les adresser. Ces groupes sont laissés de côté plutôt qu'envoyés avec un numéro faux.
 */
export const MAX_DIRECT_LED = 255;

export function imageFrame(groups, colours) {
  const content = [0x02];
  groups.forEach(([first, last], i) => {
    if (first > MAX_DIRECT_LED) return;
    last = Math.min(last, MAX_DIRECT_LED);
    const [r, g, b] = colours[i] || [0, 0, 0];
    content.push(first, last, clampByte(r), clampByte(g), clampByte(b));
  });
  return {direct: content};
}

// Hexagones de 19 LED ; repli en tronçons si le nombre de LED n'est pas un multiple de 19.
export function groupsOf(beads) {
  if (beads && beads % BEADS_PER_MODULE === 0) {
    return Array.from({length: beads / BEADS_PER_MODULE}, (_, i) => [i * BEADS_PER_MODULE + 1, (i + 1) * BEADS_PER_MODULE]);
  }
  const count = beads ? Math.min(10, beads) : 6;
  const total = beads || 6 * BEADS_PER_MODULE;
  return Array.from({length: count}, (_, i) => [Math.floor((i * total) / count) + 1, Math.floor(((i + 1) * total) / count)]);
}

// Une LED par groupe (adressage fin), pour un dessin.
export function perLedGroups(count) {
  return Array.from({length: count}, (_, i) => [i + 1, i + 1]);
}

const clampByte = value => Math.max(0, Math.min(255, Math.round(Number(value) || 0)));

/*
 * Transport UDP vers une Cololight. sendCommand() envoie une commande TL1 et attend la
 * réponse (ou null si pas de réponse) ; sendDirect() envoie une image du flux direct sans
 * attendre. discover() cherche les Cololight du réseau.
 */
export class CololightSocket {
  constructor(host, {port = PORT, replyTimeoutMs = REPLY_TIMEOUT_MS} = {}) {
    this.host = host;
    this.port = port;
    this.replyTimeoutMs = replyTimeoutMs;
    this.sn = 0;
    this.pending = new Map();
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', message => this._receive(message));
    this.socket.on('error', () => {});
    this.bound = new Promise(resolve => this.socket.bind(0, resolve));
  }

  async close() {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    this.pending.clear();
    try {
      this.socket.close();
    } catch { /* déjà fermé */ }
  }

  _packet(app, content) {
    this.sn = (this.sn % 255) + 1;
    const packet = Buffer.alloc(27 + content.length);
    packet.write('SZ00', 0, 'latin1');
    packet.writeUInt16BE(app, 4);
    packet.writeUInt32BE(17 + content.length, 6);
    packet[26] = this.sn;
    Buffer.from(content).copy(packet, 27);
    return {packet, sn: this.sn};
  }

  async send(command) {
    await this.bound;
    if (command.direct) {
      const {packet} = this._packet(APP_DIRECT, command.direct);
      return new Promise((resolve, reject) => this.socket.send(packet, this.port, this.host, error => (error ? reject(error) : resolve(null))));
    }
    const content = [0, 0, 0, 0, 0, 0, 0, 0, 0, command.verb, (this.sn % 255) + 1, command.data.length, ...command.data];
    const {packet, sn} = this._packet(APP_TL1, content);
    return new Promise((resolve, reject) => {
      this.socket.send(packet, this.port, this.host, error => {
        if (error) return reject(error);
        const timer = setTimeout(() => {
          this.pending.delete(sn);
          resolve(null);
        }, this.replyTimeoutMs);
        this.pending.set(sn, {resolve, timer, sentAt: Date.now()});
      });
    });
  }

  _receive(message) {
    if (message.length < 28 || message.toString('latin1', 0, 2) !== 'SZ') return;
    // Accusé d'une image du flux direct (application 0x8001) : personne ne l'attend. Sans ce
    // tri, il passait pour la réponse d'une commande en cours (lecture d'état faussée
    // pendant une animation).
    if ((message.readUInt16BE(4) & 0x7fff) === APP_DIRECT) return;
    const sn = message[26];
    let entry = this.pending.get(sn);
    let key = sn;
    if (!entry && this.pending.size) [key, entry] = this.pending.entries().next().value; // numéro non renvoyé : la plus ancienne
    if (!entry) return;
    this.pending.delete(key);
    clearTimeout(entry.timer);
    const length = message.length > 38 ? message[38] : 0;
    entry.resolve({error: message[27], data: message.subarray(39, 39 + length), ms: Date.now() - entry.sentAt});
  }
}

// Recherche des Cololight du réseau : diffusion « Z-SEARCH », réponses clé=valeur.
export function discover({timeoutMs = 2500, address = '255.255.255.255'} = {}) {
  return new Promise(resolve => {
    const socket = dgram.createSocket('udp4');
    const found = new Map();
    socket.on('message', (message, sender) => {
      const fields = {};
      for (const line of message.toString('utf8').split(/\r?\n/)) {
        const at = line.indexOf('=');
        if (at > 0) fields[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
      }
      found.set(sender.address, fields);
    });
    socket.on('error', () => { try { socket.close(); } catch { /* */ } resolve([]); });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      socket.send(Buffer.from('Z-SEARCH * \r\n'), DISCOVERY_PORT, address);
      setTimeout(() => {
        try { socket.close(); } catch { /* */ }
        resolve([...found].map(([ip, fields]) => ({ip, fields})));
      }, timeoutMs);
    });
  });
}

// Décodage de la réponse d'état (03 01) : { on, brightness } ou null.
export function decodeState(reply) {
  if (!reply || !reply.data || reply.data.length < 3) return null;
  const type = reply.data[1];
  if (type === 0xcf) return {on: true, brightness: reply.data[2]};
  if (type === 0xce) return {on: false, brightness: null};
  return null;
}

export function decodeLedCount(reply) {
  if (!reply || !reply.data || reply.data.length < 3) return null;
  const beads = reply.data.readUInt16BE(1);
  return beads === 0xffff ? null : beads;
}
