import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import {HttpError} from './errors.js';
import {loadVersioned, writeJson} from './storage.js';

const MAX_PER_MODE = 16;

/*
 * Préréglages favoris, communs à toutes les lampes, séparés par mode :
 *   white  : { id, brightness, temperature }
 *   colour : { id, h, s, v }
 * Enregistrés dans data/favorites.json pour être partagés entre le PC et le téléphone.
 *
 * Événement émis : "change" (liste complète) après chaque ajout ou suppression.
 */
// Versions de data/favorites.json : 0 = { white, colour } sans numéro (avant la v0.6).
const MIGRATIONS = [
  data => ({white: data.white || [], colour: data.colour || []}),
];

export class Favorites extends EventEmitter {
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this.data = {white: [], colour: []};
    this._load();
  }

  list() {
    return this.data;
  }

  add(mode, values) {
    const list = this.data[mode];
    const same = list.find(favorite => sameValues(mode, favorite, values));
    if (same) {
      throw new HttpError(409, 'Ce favori existe déjà.');
    }
    if (list.length >= MAX_PER_MODE) {
      throw new HttpError(409, `${MAX_PER_MODE} favoris maximum par mode : supprimes-en un d'abord.`);
    }
    const favorite = {id: crypto.randomUUID().slice(0, 8), ...values};
    list.push(favorite);
    this._save();
    return favorite;
  }

  remove(mode, id) {
    const list = this.data[mode];
    const index = list.findIndex(favorite => favorite.id === id);
    if (index === -1) {
      throw new HttpError(404, 'Favori introuvable.');
    }
    list.splice(index, 1);
    this._save();
  }

  _load() {
    const saved = loadVersioned(this.filePath, MIGRATIONS, {white: [], colour: []});
    for (const mode of ['white', 'colour']) {
      if (Array.isArray(saved[mode])) {
        this.data[mode] = saved[mode].filter(item => item && typeof item.id === 'string').slice(0, MAX_PER_MODE);
      }
    }
  }

  _save() {
    writeJson(this.filePath, {version: MIGRATIONS.length, ...this.data});
    this.emit('change', this.data);
  }
}

function sameValues(mode, a, b) {
  if (mode === 'white') {
    return a.brightness === b.brightness && Math.abs(a.temperature - b.temperature) < 0.05;
  }
  return a.h === b.h && a.s === b.s && a.v === b.v;
}

