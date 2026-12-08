import {request} from '../../core/api.js';
import {$, toast} from '../../core/dom.js';
import {registerView} from '../../core/router.js';
import {state} from '../../core/state.js';
import {describeProgram, describeStatus} from './describe.js';
import {t, tn} from '../../core/i18n.js';

// Liste des programmes : la pastille à gauche active / désactive ; le bouton rond à droite
// teste (▶) puis arrête (■). Redémarrer reste possible par l'API et le bloc « Redémarrer ».
// « Tester » : le hub remet les lampes comme avant 5 s après la fin de l'essai. Un programme
// qui ne se lance qu'à la demande garde « Lancer » : c'est sa seule façon de démarrer.

const onDemand = program => program.scripts.length > 0 && program.scripts.every(script => script.trigger.type === 'manual');

const listElement = $('program-list');
const rowTemplate = $('program-row-template');
let refreshTimer = null;

async function command(id, path, method = 'POST', body) {
  try {
    await request(method, `/api/programs/${encodeURIComponent(id)}${path}`, body);
  } catch (error) {
    toast(error.message);
  }
}

function renderPrograms() {
  const programs = state.programs;
  const rows = new Map([...listElement.children].map(row => [row.dataset.id, row]));

  programs.forEach((program, index) => {
    let row = rows.get(program.id);
    if (!row) {
      row = rowTemplate.content.firstElementChild.cloneNode(true);
      row.dataset.id = program.id;
      row.querySelector('.program-toggle').addEventListener('click', () => {
        const current = state.programs.find(entry => entry.id === program.id);
        if (current) command(program.id, '', 'PATCH', {enabled: !current.enabled});
      });
      const play = row.querySelector('.program-play');
      play.addEventListener('click', () => command(program.id, `/${play.dataset.command}`));
    }
    rows.delete(program.id);
    if (listElement.children[index] !== row) {
      listElement.insertBefore(row, listElement.children[index] || null);
    }

    const running = program.status.running;
    row.dataset.state = running ? 'running' : program.enabled ? 'enabled' : 'disabled';
    row.querySelector('.program-link').href = `#/programmes/${program.editor === 'simple' ? 'simple' : 'blocs'}/${encodeURIComponent(program.id)}`;
    row.querySelector('.program-name').textContent = program.name;
    row.querySelector('.program-summary').textContent = describeProgram(program);
    row.querySelector('.program-status').textContent = describeStatus(program);

    const toggle = row.querySelector('.program-toggle');
    toggle.setAttribute('aria-checked', String(program.enabled));
    toggle.setAttribute('aria-label', t('Activer {name}', {name: program.name}));
    toggle.title = program.enabled ? t('Activé : toucher pour désactiver') : t('Désactivé : toucher pour activer');

    const play = row.querySelector('.program-play');
    const action = running ? ['stop', t('Arrêter')] : onDemand(program) ? ['start', t('Lancer')] : ['test', t('Tester')];
    play.dataset.command = action[0];
    play.title = action[1];
    play.setAttribute('aria-label', t('{action} {name}', {action: action[1], name: program.name}));
  });

  for (const row of rows.values()) row.remove();

  $('programs-empty').hidden = programs.length > 0;
  const active = programs.filter(program => program.enabled).length;
  $('programs-summary').textContent = programs.length === 0
    ? ''
    : `${tn('{n} programme', '{n} programmes', programs.length)}, ${tn('{n} activé', '{n} activés', active)}`;
}

registerView('programs', {
  element: 'view-programs',
  enter() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(renderPrograms, 30000); // « dans 12 min » reste à jour
    document.title = t('Programmes – OmniLight');
  },
  leave() {
    clearInterval(refreshTimer);
  },
  render: renderPrograms,
});
