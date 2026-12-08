import {VERSION} from '../config.js';
import {SECURITY_HEADERS} from './respond.js';

/*
 * Flux temps réel (Server-Sent Events) : /api/events.
 * À la connexion : fuseau et version du hub, lampes (état, forme et créations), favoris,
 * programmes, état de la musique.
 * Ensuite : chaque changement, au fil de l'eau. Pour une lampe, « light » ne porte que son
 * état allégé (il part souvent : jusqu'à 10 fois par seconde en Musique) ; la forme et les
 * créations d'une Cololight, lourdes, partent à part (« lightdetails ») quand elles changent.
 */
const MAX_BACKLOG = 1_000_000;

export function createEvents({lights, favorites, programs, music}) {
  const streams = new Set();

  /*
   * Un écran qui ne lit plus (onglet gelé, réseau coupé sans fermeture) ferait grossir la
   * mémoire du hub sans fin : au-delà de 1 Mo en attente, son flux est coupé. L'interface se
   * reconnecte seule et reçoit alors un état complet.
   */
  const write = (res, message) => {
    if (res.writableLength > MAX_BACKLOG) {
      streams.delete(res);
      res.destroy();
      return;
    }
    res.write(message);
  };

  const broadcast = (event, data) => {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) write(res, message);
  };

  for (const light of lights) {
    light.on('change', snapshot => broadcast('light', snapshot));
    light.on('details', details => broadcast('lightdetails', details));
    light.on('frame', frame => broadcast('lightframe', frame));
    light.on('notice', notice => broadcast('notice', notice));
  }
  favorites.on('change', data => broadcast('favorites', data));
  programs.on('change', data => broadcast('programs', data));
  programs.on('notice', notice => broadcast('notice', notice));
  music.on('status', status => broadcast('music', status));
  music.on('test', progress => broadcast('musictest', progress));

  const ping = setInterval(() => {
    for (const res of streams) write(res, ': ping\n\n');
  }, 25000);
  ping.unref();

  return {
    open(req, res) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      // Fuseau du hub (l'interface affiche les heures des programmes dans ce fuseau) et version.
      send('hub', {timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, version: VERSION});
      send('snapshot', lights.map(light => light.wire()));
      send('favorites', favorites.list());
      send('programs', programs.list());
      send('music', music.status());
      send('musictest', music.testProgress());
      streams.add(res);
      req.on('close', () => streams.delete(res));
    },

    close() {
      clearInterval(ping);
      for (const res of streams) res.end();
    },
  };
}
