import './core/i18n.js'; // en premier : traduit la page avant tout affichage
import {bindSettings} from './components/settings.js';
import {connect} from './core/events.js';
import {route} from './core/router.js';

/*
 * Démarrage de l'interface. Chaque écran s'enregistre en étant importé ;
 * l'ordre compte pour les rendus faits sur tous les écrans (liste, puis fiche lampe).
 *
 *   core/        état, API, lampes, routeur, flux du hub, heure du hub
 *   components/  éléments réutilisés (éditeur de réglages, heure, date, « Répéter », réglages)
 *   views/       écrans : lampes, fiche lampe, programmes (liste, mode simplifié)
 *   blocks/      éditeur à blocs (Blockly, chargé à la demande)
 *   music/       mode Musique : capture du son, panneau, essais
 */
import './views/lamps.js';
import './views/lamp.js';
import './views/programs/list.js';
import './views/programs/simple.js';
import './blocks/index.js';

bindSettings();
window.addEventListener('hashchange', route);
route();
connect();
