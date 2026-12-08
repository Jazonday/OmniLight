import fs from 'node:fs';
import vm from 'node:vm';

/*
 * Banc d'essai de l'analyse du son (public/js/music/worklet.js) hors navigateur :
 * - runAnalyser() fait tourner le vrai AudioWorklet sur un son, par blocs de 128 échantillons ;
 * - synth() fabrique de la musique dont on connaît chaque coup de grosse caisse.
 */

export const SAMPLE_RATE = 48000;

export function runAnalyser(file, samples, sampleRate = SAMPLE_RATE) {
  const frames = [];
  const context = {
    sampleRate,
    currentTime: 0,
    Math, Float32Array, Uint32Array, Array, Number, Object,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = {postMessage: message => frames.push({...message, time: context.currentTime})};
      }
    },
    registerProcessor(name, Processor) {
      context.Processor = Processor;
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  const analyser = new context.Processor();
  const BLOCK = 128;
  for (let start = 0; start + BLOCK <= samples.length; start += BLOCK) {
    const block = samples.subarray(start, start + BLOCK);
    context.currentTime = (start + BLOCK) / sampleRate;
    analyser.process([[block, block]]);
  }
  return frames;
}

// Générateur pseudo-aléatoire reproductible (même bruit à chaque test).
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32 * 2 - 1;
  };
}

/*
 * Musique de synthèse, 120 BPM par défaut.
 * options : { seconds, bpm, kick, accent, bass, hats, snare, pad }
 *   kick    volume de la grosse caisse (0 = pas de grosse caisse)
 *   accent  volume en plus sur le 1er temps de chaque mesure (coup fort)
 *   bass    volume de la ligne de basse (notes sur les contretemps)
 *   kickStart / kickSweep / kickDecay   forme de la grosse caisse (fréquence de départ en Hz,
 *           vitesse de la descente et de l'extinction en s) ; bassAttack   attaque des notes de basse
 * Retourne { samples, kicks: [s], strong: [s] }.
 */
export function synth({seconds = 16, bpm = 120, kick = 0.9, accent = 0, bass = 0.5, hats = 0.15, snare = 0.35, pad = 0.08, seed = 1,
  kickStart = 150, kickSweep = 0.03, kickDecay = 0.12, bassAttack = 0.008} = {}) {
  const sr = SAMPLE_RATE;
  const samples = new Float32Array(Math.round(seconds * sr));
  const noise = random(seed);
  const beat = 60 / bpm;
  const kicks = [];
  const strong = [];

  const add = (startS, durationS, voice) => {
    const start = Math.round(startS * sr);
    const end = Math.min(samples.length, start + Math.round(durationS * sr));
    for (let i = start; i < end; i++) samples[i] += voice((i - start) / sr);
  };

  for (let n = 0; n * beat < seconds - 0.5; n++) {
    const t = n * beat;
    const first = n % 4 === 0;
    if (kick > 0) {
      const volume = kick + (first ? accent : 0);
      kicks.push(t);
      if (first && accent > 0) strong.push(t);
      let phase = 0;
      add(t, 0.35, x => {
        const freq = 45 + (kickStart - 45) * Math.exp(-x / kickSweep);
        phase += (2 * Math.PI * freq) / sr;
        const click = x < 0.003 ? noise() * 0.3 : 0;
        return volume * (Math.sin(phase) * Math.exp(-x / kickDecay) + click);
      });
    }
    if (snare > 0 && n % 2 === 1) {
      add(t, 0.15, x => snare * (noise() * 0.7 + Math.sin(2 * Math.PI * 190 * x) * 0.5) * Math.exp(-x / 0.05));
    }
    if (hats > 0) {
      for (const offset of [0, beat / 2]) {
        let last = 0;
        add(t + offset, 0.04, x => {
          const value = noise();
          const high = value - last; // bruit filtré vers les aigus
          last = value;
          return hats * high * Math.exp(-x / 0.012);
        });
      }
    }
    if (bass > 0) {
      // Une note de basse sur chaque contretemps, la hauteur change à chaque mesure.
      const notes = [55, 65.4, 73.4, 49];
      const freq = notes[Math.floor(n / 4) % notes.length];
      add(t + beat / 2, beat / 2, x => {
        const env = Math.min(1, x / bassAttack) * Math.exp(-x / 0.25);
        return bass * env * (Math.sin(2 * Math.PI * freq * x) + 0.4 * Math.sin(4 * Math.PI * freq * x) + 0.2 * Math.sin(6 * Math.PI * freq * x));
      });
    }
  }
  if (pad > 0) {
    // Accord tenu (médiums), qui change toutes les 2 mesures.
    const chords = [[220, 277, 330], [196, 247, 294], [175, 220, 262], [196, 247, 330]];
    for (let i = 0; i < samples.length; i++) {
      const x = i / sr;
      const chord = chords[Math.floor(x / (8 * beat)) % chords.length];
      let value = 0;
      for (const f of chord) value += Math.sin(2 * Math.PI * f * x);
      samples[i] += (pad * value) / chord.length;
    }
  }
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  if (peak > 1) for (let i = 0; i < samples.length; i++) samples[i] /= peak;
  return {samples, kicks, strong};
}

// Coups détectés comparés aux vrais coups de grosse caisse (tolérance : 0 à 90 ms après).
export function scoreBeats(frames, kicks, {from = 2} = {}) {
  const detected = frames.filter(frame => frame.bt && frame.time >= from).map(frame => frame.time);
  const expected = kicks.filter(time => time >= from);
  const hit = new Set();
  let falsePositives = 0;
  for (const time of detected) {
    const match = expected.find(kick => time >= kick && time - kick <= 0.09);
    if (match === undefined) falsePositives += 1;
    else hit.add(match);
  }
  return {detected: detected.length, expected: expected.length, found: hit.size, falsePositives};
}
