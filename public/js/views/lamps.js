import {$} from '../core/dom.js';
import {appearance, displayed, paintRetry, queueSend, retryLight, statusText} from '../core/lights.js';
import {onRender, registerView} from '../core/router.js';
import {state} from '../core/state.js';
import {describePrograms} from './programs/describe.js';
import {t, tn} from '../core/i18n.js';

// Écran d'accueil : logo, liste des lampes (toucher l'ampoule l'allume ou l'éteint, comme sur la
// fiche ; toucher le nom ouvre la fiche), lien vers les programmes.

const rowTemplate = $('lamp-row-template');
const list = $('lamp-list');

function renderList() {
  const rows = new Map([...list.children].map(row => [row.dataset.id, row]));

  state.order.forEach((id, index) => {
    const light = displayed(id);
    let row = rows.get(id);
    if (!row) {
      row = rowTemplate.content.firstElementChild.cloneNode(true);
      row.dataset.id = id;
      row.querySelector('.lamp-power').addEventListener('click', () => {
        const current = displayed(id);
        if (current) queueSend(id, {on: !current.on}, true);
      });
      row.querySelector('.lamp-retry').addEventListener('click', () => retryLight(id));
    }
    rows.delete(id);
    if (list.children[index] !== row) {
      list.insertBefore(row, list.children[index] || null);
    }

    const look = appearance(light);
    row.dataset.state = look.status;
    row.classList.toggle('lamp-cololight', light.type === 'cololight');
    row.style.setProperty('--light', look.rgb);
    row.style.setProperty('--light-alpha', look.status === 'on' ? look.alpha : '0');

    row.querySelector('.lamp-link').href = `#/lampe/${encodeURIComponent(id)}`;
    row.querySelector('.lamp-name').textContent = light.name;
    row.querySelector('.lamp-status').textContent = statusText(light);

    const power = row.querySelector('.lamp-power');
    power.setAttribute('aria-checked', String(light.on && light.online));
    power.setAttribute('aria-label', t('Interrupteur {name}', {name: light.name}));
    power.title = light.on ? t('Toucher pour éteindre') : t('Toucher pour allumer');
    power.disabled = !light.online;
    power.hidden = !light.online;
    paintRetry(row.querySelector('.lamp-retry'), light);
  });

  for (const row of rows.values()) {
    row.remove();
  }

  const all = state.order.map(displayed);
  const offline = all.filter(light => !light.online).length;
  const lit = all.filter(light => light.online && light.on).length;

  $('list-empty').hidden = !state.loaded || all.length > 0;
  if (!state.loaded) {
    $('list-summary').textContent = t('Connexion au hub…');
  } else if (all.length === 0) {
    $('list-summary').textContent = '';
  } else {
    let summary = tn('{n} allumée sur {total}', '{n} allumées sur {total}', lit, {total: all.length});
    if (offline > 0) {
      summary += t(', {n} hors ligne', {n: offline});
    }
    $('list-summary').textContent = summary;
  }

  $('programs-link-summary').textContent = describePrograms();
  renderBrand(all);
}

// Logo : l'ampoule prend la couleur moyenne des lampes allumées (ravivée : rouge + bleu donne
// magenta, pas un violet sombre), et s'éteint avec elles.
function renderBrand(lights) {
  const brand = $('brand');
  const colours = lights.filter(light => light.online && light.on).map(light => appearance(light).rgb.split(' ').map(Number));
  brand.dataset.state = colours.length ? 'on' : 'off';
  if (colours.length) {
    const average = [0, 1, 2].map(i => colours.reduce((sum, rgb) => sum + rgb[i], 0) / colours.length);
    const lift = 255 / Math.max(1, ...average);
    brand.style.setProperty('--light', average.map(value => Math.round(value * lift)).join(' '));
  }
}

onRender(renderList);

registerView('list', {
  element: 'view-list',
  // Retour depuis une fiche : le focus revient sur la lampe quittée.
  shown(previous, previousId) {
    if (previous === 'detail' && previousId) {
      const row = [...list.children].find(item => item.dataset.id === previousId);
      row?.querySelector('.lamp-link').focus();
    }
  },
});
