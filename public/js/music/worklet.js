'use strict';

/*
 * Analyse du son, dans le fil audio du navigateur (AudioWorklet) : elle continue
 * même quand l'onglet est en arrière-plan.
 *
 * Toutes les 1 024 échantillons (≈ 21 ms à 48 kHz) : transformée de Fourier sur 2 048
 * échantillons, puis envoi de mesures normalisées entre 0 et 1 :
 *   l  niveau      ba / mi / tr  basses (40–150 Hz), médiums (150–2 000 Hz), aigus (2–12 kHz)
 *   b  16 bandes pour l'affichage
 *   bt coup de grosse caisse (1 / 0)   bs force du coup (0,5 = habituel)   q silence   db niveau en dB
 * Le niveau est ramené à 0–1 par un contrôle automatique (le volume de la musique compte peu).
 */

const SIZE = 2048;
const HOP = 1024;
const BANDS = 16;

/*
 * Coups de grosse caisse, en deux temps :
 * 1. le tempo et la grille des temps sont estimés sur les 4 dernières secondes, à partir des
 *    attaques (montées brusques) des basses et de tout le spectre (caisse claire, etc.) ;
 * 2. un coup est une attaque des basses (40–150 Hz) qui tombe sur cette grille. Les notes de
 *    basse sur les contretemps, ou une basse qui « pompe » entre deux coups, sont ignorées.
 * Tant que le tempo n'est pas trouvé (début du morceau, passage sans rythme), toute attaque
 * nette des basses compte. Réglages vérifiés par tests/hub/music-analysis.test.js.
 */
const TEMPO_SECONDS = 4;         // historique pour le tempo
const TEMPO_MIN = 70;            // BPM
const TEMPO_MAX = 170;           // BPM (au-delà, un temps sur deux : 174 BPM → 87)
const TEMPO_CONFIDENCE = 0.15;   // régularité minimale pour croire au tempo
const GRID_TOLERANCE = 0.07;     // s : écart accepté entre une attaque et la grille
const GRID_MEMORY = 1;           // s : âge auquel une attaque ne compte plus qu'à moitié pour la grille
const KICK_DEVIATIONS = 4;       // attaque > médiane + 4 écarts médians de la dernière seconde
const KICK_PEAK_SHARE = 0.3;     // … et au moins 30 % des plus fortes attaques récentes
const PEAK_DECAY = 0.995;        // ces plus fortes attaques s'oublient peu à peu (moitié en ≈ 3 s)
const KICK_MIN_RISE = 0.02;      // plancher (bruit de fond)
const KICK_GAP = 0.25;           // sans tempo : au plus 4 coups par seconde

const median = values => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

class BeatTracker {
  constructor(frameSeconds) {
    this.dt = frameSeconds;
    this.size = Math.round(TEMPO_SECONDS / frameSeconds);
    this.envelope = new Float32Array(this.size); // attaques de tout le son, en anneau
    this.index = 0;
    this.count = 0;
    this.lows = [];          // attaques des basses de la dernière seconde
    this.lowPeak = 1e-6;
    this.fullPeak = 1e-6;
    this.period = 0;         // durée d'un temps en secondes (0 = tempo inconnu)
    this.anchor = 0;         // instant d'un temps de la grille
    this.beatLevel = 0;      // attaque habituelle d'un coup
    this.pending = 0;        // coup repéré, envoyé à la mesure suivante
    this.lastBeat = -1;
  }

  // low / full : attaques des basses et de tout le spectre pour cette mesure.
  update(now, low, full, silent) {
    this.lowPeak = Math.max(low, this.lowPeak * PEAK_DECAY, 1e-6);
    this.fullPeak = Math.max(full, this.fullPeak * PEAK_DECAY, 1e-6);
    this.envelope[this.index] = low / this.lowPeak + full / this.fullPeak;
    this.index = (this.index + 1) % this.size;
    this.count += 1;
    if (this.count % 12 === 0 && this.count >= this.size / 2) this.estimateTempo(now);

    // Coup repéré à la mesure précédente : sa force se mesure sur les deux mesures (une attaque
    // peut tomber à cheval entre deux), puis il est envoyé (≈ 21 ms de retard).
    let result = {beat: false, strength: 0};
    if (this.pending) {
      const total = this.pending + low;
      const reference = this.beatLevel || total;
      // Force : 0,5 pour un coup habituel, davantage pour un coup plus fort que d'habitude.
      result = {beat: true, strength: Math.min(1, (0.5 * total) / reference)};
      this.beatLevel = this.beatLevel ? this.beatLevel * 0.8 + total * 0.2 : total;
      this.pending = 0;
    }

    const middle = median(this.lows);
    const spread = median(this.lows.map(value => Math.abs(value - middle)));
    const threshold = Math.max(middle + KICK_DEVIATIONS * spread, KICK_PEAK_SHARE * this.lowPeak, KICK_MIN_RISE * this.lowPeak);
    const rising = low > threshold && low >= (this.lows[this.lows.length - 1] ?? 0);
    this.lows.push(low);
    if (this.lows.length > Math.round(1 / this.dt)) this.lows.shift();
    if (silent || !rising || this.lows.length < 20) return result;

    let onGrid;
    if (this.period) {
      const position = (now - this.anchor) / this.period;
      const distance = Math.abs(position - Math.round(position)) * this.period;
      onGrid = distance <= GRID_TOLERANCE && now - this.lastBeat >= this.period * 0.5;
    } else {
      onGrid = now - this.lastBeat >= KICK_GAP;
    }
    if (!onGrid) return result;

    this.lastBeat = now;
    if (this.period) this.anchor = now; // la grille se recale sur chaque coup
    this.pending = low;
    return result;
  }

  // Tempo : autocorrélation des attaques ; grille : décalage qui rassemble le plus d'attaques.
  estimateTempo(now) {
    const n = Math.min(this.count, this.size);
    const values = new Float32Array(n);
    let mean = 0;
    for (let i = 0; i < n; i++) {
      values[i] = this.envelope[(this.index - n + i + this.size) % this.size];
      mean += values[i];
    }
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      values[i] -= mean;
      energy += values[i] * values[i];
    }
    energy /= n;
    if (energy <= 0) {
      this.period = 0;
      return;
    }
    const minLag = Math.floor(60 / TEMPO_MAX / this.dt);
    const maxLag = Math.ceil(60 / TEMPO_MIN / this.dt);
    const scores = [];
    let best = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = lag; i < n; i++) sum += values[i] * values[i - lag];
      const correlation = sum / (n - lag) / energy;
      // Légère préférence autour de 120 BPM, pour choisir entre un tempo et son double.
      const octaves = Math.log2(60 / (lag * this.dt) / 120);
      scores[lag] = correlation * Math.exp(-0.5 * octaves * octaves);
      if (best < 0 || scores[lag] > scores[best]) best = lag;
    }
    let correlation = 0;
    for (let i = best; i < n; i++) correlation += values[i] * values[i - best];
    correlation = correlation / (n - best) / energy;
    if (correlation < TEMPO_CONFIDENCE) {
      this.period = 0;
      return;
    }
    // Affinage entre deux décalages voisins (interpolation parabolique).
    let lag = best;
    const left = scores[best - 1];
    const right = scores[best + 1];
    if (left !== undefined && right !== undefined) {
      const curve = left - 2 * scores[best] + right;
      if (curve < 0) lag = best + (0.5 * (left - right)) / curve;
    }
    const period = lag * this.dt;

    // Grille : parmi les positions possibles d'un temps, celle où tombent le plus d'attaques.
    // Les attaques récentes comptent davantage (moitié du poids à ≈ 1 s) : la grille se recale
    // vite quand la grosse caisse revient après un passage sans elle.
    const combAt = phase => {
      let sum = 0;
      for (let k = 0; ; k++) {
        const age = phase + Math.round(k * lag);
        const i = n - 1 - age;
        if (i < 0) break;
        sum += values[i] * Math.pow(0.5, (age * this.dt) / GRID_MEMORY);
      }
      return sum;
    };
    let bestPhase = 0;
    let bestSum = -Infinity;
    for (let phase = 0; phase < lag; phase++) {
      const sum = combAt(phase);
      if (sum > bestSum) {
        bestSum = sum;
        bestPhase = phase;
      }
    }
    // La grille actuelle est gardée tant qu'elle reste presque aussi bonne (pas de saut de
    // phase vers les contretemps quand la basse y est aussi forte que la grosse caisse).
    if (this.period) {
      const offset = ((now - this.anchor) / this.dt) % lag;
      const current = combAt(Math.round(offset) % Math.round(lag));
      if (current >= bestSum - 0.25 * Math.abs(bestSum)) {
        this.period = period;
        return;
      }
    }
    const anchor = now - bestPhase * this.dt;
    this.period = period;
    this.anchor = anchor;
  }
}

class Analyser extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(SIZE);
    this.position = 0;
    this.sinceLast = 0;
    this.re = new Float32Array(SIZE);
    this.im = new Float32Array(SIZE);
    this.window = new Float32Array(SIZE);
    for (let i = 0; i < SIZE; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1));
    this.cos = new Float32Array(SIZE / 2);
    this.sin = new Float32Array(SIZE / 2);
    for (let k = 0; k < SIZE / 2; k++) {
      this.cos[k] = Math.cos((-2 * Math.PI * k) / SIZE);
      this.sin[k] = Math.sin((-2 * Math.PI * k) / SIZE);
    }
    this.reverse = new Uint32Array(SIZE);
    const bits = Math.log2(SIZE);
    for (let i = 0; i < SIZE; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.reverse[i] = r;
    }
    // Bandes d'affichage, espacées comme l'oreille (logarithmiques) de 40 Hz à 16 kHz.
    const binHz = sampleRate / SIZE;
    this.bandEdges = [];
    for (let k = 0; k <= BANDS; k++) {
      this.bandEdges.push(Math.max(1, Math.round((40 * Math.pow(16000 / 40, k / BANDS)) / binHz)));
    }
    this.binHz = binHz;
    this.peakLevel = 1e-4;
    this.peakBand = 1e-4;
    this.peaks = {ba: 1e-4, mi: 1e-4, tr: 1e-4};
    // Attaques : montées du son, dans les basses (40–150 Hz) et sur tout le spectre (jusqu'à 8 kHz).
    this.kickFrom = Math.max(1, Math.floor(40 / binHz));
    this.kickTo = Math.ceil(150 / binHz);
    this.fullTo = Math.min(SIZE / 2 - 1, Math.ceil(8000 / binHz));
    this.previous = new Float32Array(this.fullTo + 1);
    this.beats = new BeatTracker(HOP / sampleRate);
    this.frame = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channels = input.length;
    const length = input[0].length;
    for (let i = 0; i < length; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += input[c][i];
      this.buffer[this.position] = sum / channels;
      this.position = (this.position + 1) % SIZE;
    }
    this.sinceLast += length;
    if (this.sinceLast >= HOP) {
      this.sinceLast = 0;
      this.analyse();
    }
    return true;
  }

  fft() {
    const {re, im, reverse} = this;
    for (let i = 0; i < SIZE; i++) {
      const j = reverse[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= SIZE; size <<= 1) {
      const half = size >> 1;
      const stride = SIZE / size;
      for (let start = 0; start < SIZE; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * stride];
          const wi = this.sin[k * stride];
          const a = start + k;
          const b = a + half;
          const tr = wr * re[b] - wi * im[b];
          const ti = wr * im[b] + wi * re[b];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }

  analyse() {
    const {re, im, buffer, window} = this;
    let squares = 0;
    for (let i = 0; i < SIZE; i++) {
      const sample = buffer[(this.position + i) % SIZE];
      squares += sample * sample;
      re[i] = sample * window[i];
      im[i] = 0;
    }
    const rms = Math.sqrt(squares / SIZE);
    this.fft();

    const half = SIZE / 2;
    const power = bin => re[bin] * re[bin] + im[bin] * im[bin];
    const range = (fromHz, toHz) => {
      let total = 0;
      const from = Math.max(1, Math.floor(fromHz / this.binHz));
      const to = Math.min(half - 1, Math.ceil(toHz / this.binHz));
      for (let bin = from; bin <= to; bin++) total += power(bin);
      return Math.sqrt(total / Math.max(1, to - from + 1));
    };

    const bass = range(40, 150);
    const mid = range(150, 2000);
    const treble = range(2000, 12000);

    const bands = [];
    for (let k = 0; k < BANDS; k++) {
      let total = 0;
      const from = this.bandEdges[k];
      const to = Math.max(from, this.bandEdges[k + 1] - 1);
      for (let bin = from; bin <= to && bin < half; bin++) total += power(bin);
      bands.push(Math.sqrt(total / (to - from + 1)));
    }

    // Contrôle automatique du niveau : le maximum récent redescend lentement (≈ 6 s pour moitié).
    const decay = 0.9975;
    const db = 20 * Math.log10(rms + 1e-12);
    const silent = db < -60;
    this.peakLevel = Math.max(rms, this.peakLevel * decay, 1e-4);
    const bandMax = Math.max(...bands);
    this.peakBand = Math.max(bandMax, this.peakBand * decay, 1e-4);
    this.peaks.ba = Math.max(bass, this.peaks.ba * decay, 1e-4);
    this.peaks.mi = Math.max(mid, this.peaks.mi * decay, 1e-4);
    this.peaks.tr = Math.max(treble, this.peaks.tr * decay, 1e-4);

    // Attaques de cette mesure, puis coup de grosse caisse (voir BeatTracker).
    let low = 0;
    let full = 0;
    for (let bin = 1; bin <= this.fullTo; bin++) {
      const magnitude = Math.sqrt(power(bin));
      const rise = magnitude - this.previous[bin];
      if (bin >= this.kickFrom && bin <= this.kickTo && rise > 0) low += rise;
      const compressed = Math.log1p(magnitude) - Math.log1p(this.previous[bin]);
      if (compressed > 0) full += compressed;
      this.previous[bin] = magnitude;
    }
    const {beat, strength} = this.beats.update(currentTime, low, full, silent);

    const round = value => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
    this.port.postMessage({
      t: 'f',
      l: silent ? 0 : round(rms / this.peakLevel),
      ba: silent ? 0 : round(bass / this.peaks.ba),
      mi: silent ? 0 : round(mid / this.peaks.mi),
      tr: silent ? 0 : round(treble / this.peaks.tr),
      bt: beat ? 1 : 0,
      bs: round(strength),
      q: silent,
      db: Math.round(db),
      b: bands.map(value => (silent ? 0 : round(value / this.peakBand))),
    });
  }
}

registerProcessor('ml-analyser', Analyser);
