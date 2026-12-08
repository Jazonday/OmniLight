import {storage} from '../core/dom.js';

// État du mode Musique reçu du hub, et observations notées sur cet appareil.

export const music = {
  status: {capturing: false},
  test: {running: false},
  results: [],
  observations: {},
  background: null,
};

try {
  music.observations = JSON.parse(storage('ml-music-observations') || '{}') || {};
} catch {
  music.observations = {};
}
