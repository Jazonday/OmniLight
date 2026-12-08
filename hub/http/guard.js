import net from 'node:net';
import os from 'node:os';

/*
 * Qui a le droit de parler au hub ? Le hub n'a pas de mot de passe : il compte sur le réseau
 * local. Deux vérifications empêchent une page web quelconque, ouverte dans le navigateur
 * d'un appareil de la maison, de le piloter à l'insu de tous :
 *
 *   - Host : le hub ne répond qu'aux noms sous lesquels on l'atteint vraiment — une adresse IP,
 *     « localhost », le nom de la machine (et nom.local), plus ceux déclarés dans config.json
 *     ("hosts") ou la variable ALLOWED_HOSTS. Un nom de domaine inconnu est refusé : c'est la
 *     parade au « DNS rebinding » (un site qui fait pointer son propre nom vers le hub).
 *   - Origin : une requête qui modifie quelque chose (tout sauf GET / HEAD) doit venir d'une
 *     page servie par le hub lui-même. Les navigateurs joignent toujours Origin aux requêtes
 *     venues d'un autre site ; sans Origin (curl, scripts), la requête passe.
 */

const hostnameOf = host => {
  const text = String(host || '').trim().toLowerCase();
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(text); // IPv6 : [::1]:3000
  if (bracket) return bracket[1];
  return text.replace(/:\d+$/, '');
};

export function createGuard({hosts = []} = {}) {
  const machine = os.hostname().toLowerCase();
  const names = new Set(['localhost', machine, `${machine}.local`]);
  const extra = [...hosts, ...String(process.env.ALLOWED_HOSTS || '').split(',')];
  for (const name of extra) {
    const clean = hostnameOf(name);
    if (clean) names.add(clean);
  }

  const hostAllowed = host => {
    const name = hostnameOf(host);
    return Boolean(name) && (net.isIP(name) !== 0 || names.has(name));
  };

  // L'origine désigne-t-elle le hub lui-même (même hôte et même port que la requête) ?
  const sameOrigin = (origin, host) => {
    try {
      return new URL(origin).host.toLowerCase() === String(host || '').trim().toLowerCase();
    } catch {
      return false; // « null » (page isolée, fichier local) ou origine mal formée
    }
  };

  return {
    hostAllowed,
    sameOrigin,
    // Renvoie le motif du refus (texte), ou null si la requête est acceptée.
    refusal(req) {
      const host = req.headers.host;
      if (!hostAllowed(host)) return 'Host refused: add this name to "hosts" in config.json to allow it.';
      if (req.method === 'GET' || req.method === 'HEAD') return null;
      const origin = req.headers.origin;
      if (origin !== undefined && !sameOrigin(origin, host)) return 'Origine refusée.';
      if (origin === undefined && req.headers['sec-fetch-site'] === 'cross-site') return 'Origine refusée.';
      return null;
    },
  };
}
