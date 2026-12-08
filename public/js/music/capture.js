import {$, storage, toast} from '../core/dom.js';
import {t} from '../core/i18n.js';

/*
 * Capture du son pour le mode Musique.
 *
 * Seulement dans un contexte sécurisé (http://localhost ou HTTPS), sur l'appareil qui joue la
 * musique. Le son est analysé par un AudioWorklet (worklet.js) et les mesures partent au hub
 * par WebSocket ; le hub pilote les lampes en mode Musique.
 */

export const capture = {
  active: false,
  starting: false,
  context: null,
  stream: null,
  node: null,
  socket: null,
  retry: null,
  source: '',
  sampleRate: 0,
  deviceId: null,
  last: null,
};

export const canCapture = () => window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia) && 'AudioWorkletNode' in window;

// Le panneau Musique se redessine quand la capture change (change) et à chaque mesure (frame).
const listener = {change: () => {}, frame: () => {}};

export function setCaptureListener({change, frame}) {
  listener.change = change;
  listener.frame = frame;
}

function openSocket() {
  clearTimeout(capture.retry);
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${scheme}://${location.host}/api/music/stream`);
  capture.socket = socket;
  socket.addEventListener('open', () => {
    socket.send(JSON.stringify({t: 'hello', source: capture.source, sampleRate: capture.sampleRate}));
  });
  socket.addEventListener('close', event => {
    if (capture.socket !== socket) return;
    capture.socket = null;
    if (event.code === 4000) {
      // Un autre appareil a pris la capture.
      stopCapture();
      toast(t('La capture du son a été reprise par un autre appareil.'));
      return;
    }
    if (capture.active) capture.retry = setTimeout(openSocket, 1500);
  });
}

async function startCapture(deviceId = capture.deviceId || storage('ml-music-device')) {
  if (capture.active || capture.starting) return;
  capture.starting = true;
  listener.change();
  try {
    const audio = {echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2};
    if (deviceId) audio.deviceId = {exact: deviceId};
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio});
    } catch (error) {
      // La source mémorisée n'existe plus : on laisse Firefox proposer la liste.
      if (deviceId && error.name === 'OverconstrainedError') {
        delete audio.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({audio});
      } else {
        throw error;
      }
    }
    const track = stream.getAudioTracks()[0];
    capture.stream = stream;
    capture.source = track?.label || t('Source sans nom');
    capture.deviceId = track?.getSettings?.().deviceId || null;
    if (capture.deviceId) storage('ml-music-device', capture.deviceId);

    let context = new AudioContext({latencyHint: 'interactive'});
    let source;
    try {
      source = context.createMediaStreamSource(stream);
    } catch (error) {
      // Firefox refuse une source dont la fréquence diffère de celle du contexte : on s'aligne dessus.
      const rate = track?.getSettings?.().sampleRate;
      if (!rate) throw error;
      await context.close();
      context = new AudioContext({latencyHint: 'interactive', sampleRate: rate});
      source = context.createMediaStreamSource(stream);
    }
    await context.audioWorklet.addModule('/js/music/worklet.js');
    const node = new AudioWorkletNode(context, 'ml-analyser', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]});
    // Sortie muette : le nœud doit être relié à la sortie pour tourner, mais rien ne doit s'entendre.
    const silence = context.createGain();
    silence.gain.value = 0;
    source.connect(node).connect(silence).connect(context.destination);
    node.port.onmessage = event => onFrame(event.data);
    if (context.state === 'suspended') await context.resume();

    capture.context = context;
    capture.node = node;
    capture.sampleRate = context.sampleRate;
    capture.active = true;
    track?.addEventListener('ended', () => stopCapture());
    openSocket();
    await listSources();
  } catch (error) {
    stopCapture();
    const message = error.name === 'NotAllowedError'
      ? t('Capture refusée. Autorise l\'accès dans la demande de Firefox (icône à gauche de l\'adresse).')
      : t('Capture impossible : {message}', {message: error.message});
    toast(message);
  } finally {
    capture.starting = false;
    listener.change();
  }
}

function stopCapture() {
  capture.active = false;
  clearTimeout(capture.retry);
  try {
    capture.socket?.close(1000, t('Capture arrêtée.'));
  } catch {}
  capture.socket = null;
  capture.stream?.getTracks().forEach(track => track.stop());
  capture.stream = null;
  capture.node?.port.close?.();
  capture.node = null;
  capture.context?.close().catch(() => {});
  capture.context = null;
  capture.last = null;
  listener.change();
}

function onFrame(frame) {
  capture.last = frame;
  const socket = capture.socket;
  if (socket && socket.readyState === WebSocket.OPEN) {
    const {db, ...data} = frame;
    socket.send(JSON.stringify(data));
  }
  listener.frame();
}

async function listSources() {
  const select = $('capture-source');
  let devices = [];
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'audioinput');
  } catch {
    devices = [];
  }
  select.replaceChildren(...devices.map((device, i) => {
    const option = document.createElement('option');
    option.value = device.deviceId;
    option.textContent = device.label || t('Entrée {n}', {n: i + 1});
    option.selected = device.deviceId === capture.deviceId;
    return option;
  }));
  $('capture-source-field').hidden = devices.length === 0;
}

$('capture-toggle').addEventListener('click', () => {
  if (capture.active) stopCapture();
  else startCapture();
});

$('capture-source').addEventListener('change', async () => {
  const deviceId = $('capture-source').value;
  storage('ml-music-device', deviceId);
  stopCapture();
  await startCapture(deviceId);
});

// Arrêt propre de la capture quand on quitte la page.
window.addEventListener('pagehide', () => {
  if (capture.active) stopCapture();
});
