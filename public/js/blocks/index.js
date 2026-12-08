import {request} from '../core/api.js';
import {$, toast} from '../core/dom.js';
import {registerView} from '../core/router.js';
import {state} from '../core/state.js';
import {createCamera} from './camera.js';
import {defineBlocks} from './definitions.js';
import {BlockError, generate} from './generator.js';
import {TOOLBOX, makeTheme} from './toolbox.js';
import {lang, t, tn} from '../core/i18n.js';

/*
 * Programmes à blocs (façon Scratch), avec Blockly.
 * Blockly n'est chargé qu'à l'ouverture de l'éditeur.
 *
 * L'espace de travail est enregistré tel quel (pour le rouvrir) et converti en
 * « scripts » que le hub exécute (voir generator.js et hub/programs/schema.js).
 * Les espaces de travail des anciennes versions sont mis à jour par le hub
 * (hub/programs/migrations.js).
 */

let loading = null;
let workspace = null;
let camera = null;
let editingId = null;
let dirty = false;
let leaveArmed = false;
let deleteArmed = false;

// ─── Chargement de Blockly ───────────────────────────────────────────────────

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Impossible de charger ${src}`));
    document.head.append(script);
  });
}

function ensureBlockly() {
  if (!loading) {
    loading = loadScript('/vendor/blockly/blockly_compressed.js')
      .then(() => loadScript(`/vendor/blockly/${lang === 'fr' ? 'fr' : 'en'}.js`))
      .then(defineBlocks);
  }
  return loading;
}

// ─── Écran ───────────────────────────────────────────────────────────────────

function showMessage(text) {
  $('blocks-message').textContent = text;
  $('blocks-message').hidden = !text;
}

/*
 * « Tester » : le hub lance tout de suite les blocs tels qu'ils sont (sans les enregistrer ni
 * attendre leur déclencheur). Le bouton devient « Arrêter » tant que l'essai tourne.
 */
let testTimer = null;

function setTesting(running) {
  $('blocks-test').textContent = running ? t('Arrêter') : t('Tester');
  $('blocks-test').setAttribute('aria-pressed', String(running));
  clearInterval(testTimer);
  testTimer = null;
  if (!running) return;
  testTimer = setInterval(async () => {
    try {
      const {running: still} = await request('GET', '/api/programs/test');
      if (!still) setTesting(false);
    } catch {
      setTesting(false);
    }
  }, 700);
}

async function test() {
  showMessage('');
  if ($('blocks-test').getAttribute('aria-pressed') === 'true') {
    await request('DELETE', '/api/programs/test').catch(() => {});
    setTesting(false);
    return;
  }
  let result;
  try {
    result = generate(workspace);
  } catch (error) {
    if (error instanceof BlockError) {
      error.block.select();
      workspace.centerOnBlock(error.block.id);
      showMessage(error.message);
      return;
    }
    throw error;
  }
  if (result.scripts.length === 0) {
    showMessage(t('Ajoute un déclencheur (catégorie Déclencheurs) et accroche des blocs dessous.'));
    return;
  }
  try {
    const {running} = await request('POST', '/api/programs/test', {
      name: $('blocks-name').value.trim() || t('Programme à blocs'), editor: 'blocks', enabled: true, scripts: result.scripts,
    });
    setTesting(running);
  } catch (error) {
    showMessage(error.message);
  }
}

async function save() {
  showMessage('');
  let result;
  try {
    result = generate(workspace);
  } catch (error) {
    if (error instanceof BlockError) {
      error.block.select();
      workspace.centerOnBlock(error.block.id);
      showMessage(error.message);
      return;
    }
    throw error;
  }
  if (result.scripts.length === 0) {
    showMessage(t('Ajoute un déclencheur (catégorie Déclencheurs) et accroche des blocs dessous.'));
    return;
  }

  const existing = editingId ? state.programs.find(entry => entry.id === editingId) : null;
  const program = {
    name: $('blocks-name').value.trim() || t('Programme à blocs'),
    editor: 'blocks',
    enabled: existing ? existing.enabled : true,
    workspace: Blockly.serialization.workspaces.save(workspace),
    scripts: result.scripts,
  };

  try {
    if (editingId) {
      await request('PUT', `/api/programs/${encodeURIComponent(editingId)}`, program);
    } else {
      await request('POST', '/api/programs', program);
    }
    dirty = false;
    if (result.orphans > 0) {
      toast(tn('{n} groupe de blocs sans déclencheur ignoré.', '{n} groupes de blocs sans déclencheur ignorés.', result.orphans));
    }
    location.hash = '#/programmes';
  } catch (error) {
    showMessage(error.message);
  }
}

async function open(param) {
  editingId = param === 'nouveau' ? null : param;
  dirty = false;
  leaveArmed = false;
  deleteArmed = false;
  showMessage('');
  $('blocks-delete').hidden = !editingId;
  $('blocks-delete').textContent = t('Supprimer');

  try {
    await ensureBlockly();
  } catch (error) {
    showMessage(error.message);
    return;
  }
  if (state.view !== 'blocks') return; // l'utilisateur est reparti entre-temps

  // Le programme peut arriver du hub juste après un rechargement de page.
  let program = null;
  if (editingId) {
    for (let i = 0; i < 20 && !program; i++) {
      program = state.programs.find(entry => entry.id === editingId);
      if (!program) await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (!program) {
      showMessage(t('Programme introuvable.'));
      return;
    }
  }

  $('blocks-name').value = program ? program.name : '';
  document.title = `${program ? program.name : t('Nouveau programme')} – OmniLight`;

  camera?.dispose();
  workspace?.dispose();
  workspace = Blockly.inject($('blocks-area'), {
    toolbox: TOOLBOX,
    theme: makeTheme(),
    renderer: 'zelos',
    media: '/vendor/blockly/media/',
    sounds: false,
    trashcan: true,
    move: {scrollbars: true, drag: true, wheel: true},
    zoom: {controls: true, wheel: false, pinch: true, startScale: window.innerWidth < 600 ? 0.7 : 0.9, maxScale: 2, minScale: 0.4},
  });
  camera = createCamera(workspace);
  const shown = camera;

  if (program?.workspace) {
    try {
      Blockly.serialization.workspaces.load(structuredClone(program.workspace), workspace);
    } catch (error) {
      showMessage(t('Une partie du programme n\'a pas pu être rouverte : {message}', {message: error.message}));
    }
  } else {
    Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 40, y: 40}, workspace);
  }

  workspace.addChangeListener(event => {
    if (event.type === Blockly.Events.TOOLBOX_ITEM_SELECT) {
      if (event.newItem) requestAnimationFrame(shown.reveal);
      else shown.restore();
    }
    if (!event.isUiEvent) {
      dirty = true;
      leaveArmed = false;
    }
  });
  setTimeout(() => {
    dirty = false;
  }, 0);
}

function close() {
  camera?.dispose();
  camera = null;
  workspace?.dispose();
  workspace = null;
  $('blocks-area').replaceChildren();
}

$('blocks-save').addEventListener('click', () => save());
$('blocks-test').addEventListener('click', () => test());

$('blocks-name').addEventListener('input', () => {
  dirty = true;
});

$('blocks-back').addEventListener('click', event => {
  if (dirty && !leaveArmed) {
    event.preventDefault();
    leaveArmed = true;
    showMessage(t('Modifications non enregistrées. Touche encore « Programmes » pour quitter sans enregistrer.'));
  }
});

$('blocks-delete').addEventListener('click', async () => {
  if (!deleteArmed) {
    deleteArmed = true;
    $('blocks-delete').textContent = t('Confirmer');
    return;
  }
  try {
    await request('DELETE', `/api/programs/${encodeURIComponent(editingId)}`);
    dirty = false;
    location.hash = '#/programmes';
  } catch (error) {
    showMessage(error.message);
  }
});

registerView('blocks', {
  element: 'view-blocks',
  enter(param) {
    open(param);
  },
  leave: close,
});
