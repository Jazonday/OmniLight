import {ALL_COLOURS, COLOUR_RULES, ambianceColours, ambianceName, sameColours} from '/shared/music.js';
import {byKind, favoriteEntries, paletteButton, paletteRows, suggestedEntries} from '../components/palette.js';
import {askUnsaved, closeUnsaved} from '../components/unsaved.js';
import {valueControl} from '../components/value-control.js';
import {request} from '../core/api.js';
import {hsvToRgb} from '../core/colors.js';
import {$, element, toast} from '../core/dom.js';
import {t, tn} from '../core/i18n.js';

/*
 * Couleurs des ambiances, sur la fiche de la lampe (panneau Musique).
 *
 * Chaque ambiance est une carte : on la choisit en la touchant ; ses couleurs apparaissent en
 * pastilles sous sa description (dans le texte pour « spectre », où chacune a un rôle).
 * « Toutes les couleurs » (tout le cercle, d'origine pour la pulsation et l'ambiance lente)
 * n'a qu'une pastille arc-en-ciel.
 *
 * Le crayon ouvre l'éditeur (et devient une croix pour le fermer) :
 *   - « Couleurs choisies » : une croix au survol retire une couleur ;
 *   - « Ajouter » : couleurs et blancs suggérés, arc-en-ciel (toutes les couleurs), couleur
 *     personnalisée des curseurs (un + au survol), puis les favoris de l'app, blancs et
 *     couleurs ensemble (étoile discrète, remplacée par le + au survol) — palette commune avec
 *     l'éditeur d'effets (components/palette.js). L'arc-en-ciel remplace les autres couleurs
 *     et verrouille leur ajout tant qu'il est choisi.
 *   - Spectre : on choisit le rôle (basses, médiums, aigus) puis sa couleur.
 * Rien n'est envoyé avant « Appliquer à cette lampe » ou « Appliquer à toutes les lampes ».
 * Fermer avec des changements non enregistrés demande quoi en faire.
 */

// Édition en cours : { lightId, light, ambiance, draft (ALL_COLOURS ou liste), saved (couleurs
// de la lampe à l'ouverture), index (rôle choisi, spectre), custom (couleur des curseurs) }.
let editing = null;

const rgbOf = ({h, s}) => hsvToRgb(h, s, 100);
const css = ({h, s}) => {
  const [r, g, b] = hsvToRgb(h, s, 100);
  return `rgb(${r} ${g} ${b})`;
};

const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"/></svg>';
const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';

function swatch(colour, className = 'colour-dot') {
  if (colour === ALL_COLOURS) return element('span', `${className} colour-dot-all`);
  const dot = element('span', className);
  dot.style.setProperty('--dot', css(colour));
  return dot;
}

// Description : le template où {0}, {1}… deviennent des pastilles, ou le texte seul.
function describe(node, ambiance, colours) {
  if (!ambiance.template) {
    node.textContent = ambiance.description;
    return;
  }
  const list = Array.isArray(colours) ? colours : [];
  const parts = ambiance.template.split(/(\{\d\})/);
  node.replaceChildren(...parts.filter(Boolean).map(part => {
    const one = part.match(/^\{(\d)\}$/);
    return one ? swatch(list[Number(one[1])] || list[0] || {h: 0, s: 0}) : document.createTextNode(part);
  }));
}

// Pastilles sous la description (ambiances sans template).
function palette(node, ambiance, colours) {
  node.hidden = Boolean(ambiance.template);
  if (ambiance.template) return node.replaceChildren();
  if (colours === ALL_COLOURS) {
    node.replaceChildren(element('span', 'colour-dot colour-dot-all'), element('span', 'colour-all', t('Toutes les couleurs')));
    node.setAttribute('aria-label', t('Toutes les couleurs'));
    return;
  }
  node.replaceChildren(...colours.map(colour => swatch(colour)));
  node.setAttribute('aria-label', tn('{n} couleur choisie', '{n} couleurs choisies', colours.length));
}

/*
 * Carte d'une ambiance. onPick(id) : l'ambiance est choisie pour la lampe.
 * editable : false pour les effets de la Cololight (couleurs fixes, pas de crayon).
 */
export function ambianceCard(ambiance, onPick, {editable = true} = {}) {
  const card = element('div', 'ambiance');
  card.dataset.ambiance = ambiance.id;

  const pick = element('label', 'ambiance-pick');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'ambiance';
  input.value = ambiance.id;
  input.addEventListener('change', () => {
    if (input.checked) onPick(ambiance.id);
  });
  pick.append(input, element('span', 'ambiance-name', ambiance.name), element('span', 'ambiance-description'),
    element('span', 'ambiance-palette'));

  if (!editable) {
    pick.querySelector('.ambiance-description').textContent = ambiance.description;
    pick.querySelector('.ambiance-palette').hidden = true;
    card.append(pick);
    return card;
  }

  const edit = element('button', 'ambiance-edit');
  edit.type = 'button';
  edit.setAttribute('aria-expanded', 'false');
  edit.addEventListener('click', () => (editing?.ambiance === ambiance.id ? requestClose() : openEditor(ambiance.id)));

  const editor = element('div', 'ambiance-colours');
  editor.hidden = true;

  card.append(pick, edit, editor);
  return card;
}

// À chaque affichage de la fiche : pastilles des descriptions, carte ouverte, etc.
export function renderAmbianceColours(light, ambiances) {
  if (editing && editing.lightId !== light.id) closeEditor(); // autre lampe : on referme
  for (const ambiance of ambiances) {
    const card = $('ambiances').querySelector(`[data-ambiance="${ambiance.id}"]`);
    if (!card) continue;
    const open = editing?.ambiance === ambiance.id;
    if (open) editing.light = light;
    const colours = open ? editing.draft : ambianceColours(light.musicColours, ambiance.id);
    describe(card.querySelector('.ambiance-description'), ambiance, colours);
    palette(card.querySelector('.ambiance-palette'), ambiance, colours);
    card.classList.toggle('is-editing', open);
    const edit = card.querySelector('.ambiance-edit');
    edit.setAttribute('aria-expanded', String(open));
    // Ouvert : le crayon devient une croix de fermeture.
    edit.innerHTML = open ? CROSS : PENCIL;
    edit.setAttribute('aria-label', open ? t('Fermer les couleurs de « {name} »', {name: ambiance.name}) : t('Couleurs de « {name} »', {name: ambiance.name}));
    edit.title = open ? t('Fermer') : t('Modifier les couleurs');
    card.querySelector('.ambiance-colours').hidden = !open;
  }
}

function openEditor(id) {
  const light = currentLight();
  if (!light) return;
  if (editing) {
    if (isDirty()) {
      requestClose(() => openEditor(id)); // d'abord décider pour l'ambiance ouverte
      return;
    }
    closeEditor();
  }
  const saved = ambianceColours(light.musicColours, id);
  editing = {
    lightId: light.id, light, ambiance: id, saved, index: 0,
    draft: saved === ALL_COLOURS ? ALL_COLOURS : saved.map(colour => ({...colour})),
    custom: {h: 200, s: 100},
  };
  buildEditor();
  renderAmbianceColours(light, cardsAmbiances());
}

function closeEditor() {
  if (!editing) return;
  const card = $('ambiances').querySelector(`[data-ambiance="${editing.ambiance}"]`);
  if (card) card.querySelector('.ambiance-colours').replaceChildren();
  const light = editing.light;
  editing = null;
  closeUnsaved();
  if (light) renderAmbianceColours(light, cardsAmbiances());
}

const isDirty = () => Boolean(editing) && !sameColours(editing.draft, editing.saved);
// Couleurs modifiées sans être enregistrées (réglages : changer de langue recharge la page).
export const coloursDirty = isDirty;

// ─── Éditeur d'une ambiance ────────────────────────────────────────────────────────────

function buildEditor() {
  const card = $('ambiances').querySelector(`[data-ambiance="${editing.ambiance}"]`);
  const editor = card.querySelector('.ambiance-colours');
  const rule = COLOUR_RULES[editing.ambiance];
  const all = editing.draft === ALL_COLOURS;
  const list = all ? [] : editing.draft;

  // Couleurs choisies.
  const chosen = element('div', 'colour-chips');
  chosen.setAttribute('aria-label', t('Couleurs choisies'));
  if (rule.roles) {
    // Spectre : une pastille par rôle ; on touche le rôle à changer.
    chosen.setAttribute('role', 'listbox');
    list.forEach((colour, i) => {
      const chip = element('button', 'colour-chip');
      chip.type = 'button';
      chip.dataset.index = String(i);
      chip.setAttribute('role', 'option');
      chip.setAttribute('aria-selected', String(i === editing.index));
      chip.setAttribute('aria-label', rule.roles[i]);
      chip.append(swatch(colour, 'colour-chip-dot'), element('span', 'colour-chip-role', rule.roles[i]));
      chip.addEventListener('click', () => { editing.index = i; buildEditor(); });
      chosen.append(chip);
    });
  } else if (all) {
    chosen.append(chip(ALL_COLOURS, t('Retirer « Toutes les couleurs »'), () => setDraft([])));
  } else {
    list.forEach((colour, i) => chosen.append(chip(colour, t('Retirer la couleur {n}', {n: i + 1}), () => setDraft(list.filter((_, k) => k !== i)))));
    if (list.length === 0) chosen.append(element('span', 'colour-empty', t('Ajoute au moins une couleur.')));
  }

  // Couleurs à ajouter (ou à donner au rôle choisi, pour le spectre).
  const full = !rule.roles && list.length >= rule.max;
  const locked = all || full;
  const labelFor = name => (rule.roles ? t('{name} pour les {role}', {name, role: rule.roles[editing.index].toLowerCase()}) : t('Ajouter : {name}', {name: name.toLowerCase()}));
  const pick = entry => paletteButton(entry, {label: labelFor(entry.name), disabled: locked, onClick: () => add(entry)});
  // Une ligne chacun : « toutes les couleurs », couleurs (et la personnalisée), blancs.
  const rainbow = rule.all ? [paletteButton({key: 'all', name: t('Toutes les couleurs'), rgb: 'all'},
    {label: t('Toutes les couleurs (remplace les autres)'), disabled: all, pressed: all, onClick: () => setDraft(ALL_COLOURS)})] : [];
  const custom = paletteButton({key: 'custom', name: t('Couleur personnalisée'), rgb: rgbOf(editing.custom)},
    {label: rule.roles ? t('Couleur personnalisée pour ce rôle') : t('Ajouter la couleur personnalisée'), disabled: locked,
      onClick: () => add({...editing.custom}), extraClass: 'palette-custom'});
  const [colours, whites] = byKind(suggestedEntries(), pick);
  const quick = paletteRows(rule.roles ? t('Couleur du rôle choisi') : t('Ajouter une couleur'), [rainbow, [...colours, custom], whites]);
  // Favoris de l'app : couleurs, puis blancs.
  const favorites = paletteRows(t('Favoris'), byKind(favoriteEntries(), pick));

  // Couleur personnalisée : teinte et saturation, au curseur ou au clavier (comme l'onglet Coloré).
  editor.style.setProperty('--hue-color', `hsl(${editing.custom.h} 100% 50%)`);
  const update = key => value => {
    editing.custom = {...editing.custom, [key]: value};
    editor.style.setProperty('--hue-color', `hsl(${editing.custom.h} 100% 50%)`);
    custom.querySelector('.palette-dot').style.setProperty('--dot', css(editing.custom));
  };
  const hue = valueControl({label: t('Teinte'), unit: '°', min: 0, max: 360, step: 1, sliderClass: 'slider-hue', onInput: update('h'), onCommit: update('h')});
  const sat = valueControl({label: t('Saturation'), unit: '%', min: 0, max: 100, step: 1, sliderClass: 'slider-saturation', onInput: update('s'), onCommit: update('s')});
  hue.set(Math.round(editing.custom.h));
  sat.set(Math.round(editing.custom.s));
  hue.root.classList.add('colour-control');
  sat.root.classList.add('colour-control');

  const valid = all || list.length >= rule.min;
  const actions = element('div', 'colour-actions');
  actions.append(
    button(t('Appliquer à cette lampe'), 'lamp', () => save('lamp'), !valid),
    button(t('Appliquer à toutes les lampes'), 'all', () => save('all'), !valid),
  );

  editor.replaceChildren(
    heading(rule.roles ? t('Rôles') : t('Couleurs choisies')), chosen,
    heading(rule.roles ? t('Couleur des {role}', {role: rule.roles[editing.index].toLowerCase()}) : t('Ajouter')), quick,
    ...(favorites ? [heading(t('Favoris')), favorites] : []),
    heading(t('Couleur personnalisée')), hue.root, sat.root,
    actions,
  );
}

// Pastille choisie : une croix (au survol) la retire.
function chip(colour, label, onRemove) {
  const node = element('button', 'colour-chip colour-chosen');
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.title = label;
  node.append(swatch(colour, 'colour-chip-dot'), element('span', 'colour-chip-icon', '×'));
  node.addEventListener('click', onRemove);
  return node;
}

function add(colour) {
  const rule = COLOUR_RULES[editing.ambiance];
  const {h, s} = colour;
  if (rule.roles) {
    setDraft(editing.draft.map((current, i) => (i === editing.index ? {h, s} : current)));
  } else if (editing.draft !== ALL_COLOURS && editing.draft.length < rule.max) {
    setDraft([...editing.draft, {h, s}]);
  }
}

function setDraft(draft) {
  editing.draft = draft;
  buildEditor();
  renderAmbianceColours(editing.light, cardsAmbiances());
}

function heading(text) {
  return element('span', 'colour-heading', text);
}

function button(label, action, onClick, disabled = false) {
  const node = element('button', 'button button-quiet colour-button', label);
  node.type = 'button';
  node.dataset.action = action;
  node.disabled = disabled;
  node.addEventListener('click', onClick);
  return node;
}

// Enregistre le brouillon pour cette lampe ('lamp') ou toutes ('all'), puis referme.
async function save(target) {
  const session = editing;
  if (!session) return;
  const colours = session.draft === ALL_COLOURS ? ALL_COLOURS : session.draft.map(({h, s}) => ({h, s}));
  try {
    if (target === 'all') {
      await request('PUT', '/api/music/colours', {ambiance: session.ambiance, colours});
      toast(t('Couleurs appliquées à toutes les lampes.'));
    } else {
      await request('PUT', `/api/music/colours/${encodeURIComponent(session.lightId)}`, {ambiance: session.ambiance, colours});
      toast(t('Couleurs appliquées à cette lampe.'));
    }
    if (editing === session) {
      session.saved = session.draft;
      closeEditor();
    }
  } catch (error) {
    toast(error.message);
  }
}

// ─── Fermer avec des changements non enregistrés ──────────────────────────────────────

/*
 * La croix referme l'éditeur ; s'il reste des changements, une question (fond assombri) :
 * « Appliquer à cette lampe », « Appliquer à toutes les lampes » ou « Ne pas enregistrer ».
 * then() : ce qu'on voulait faire ensuite (ouvrir une autre ambiance).
 */
function requestClose(then = null) {
  if (!editing) return;
  if (!isDirty()) {
    closeEditor();
    then?.();
    return;
  }
  const after = () => { if (!editing) then?.(); }; // seulement si l'éditeur s'est bien refermé
  askUnsaved({
    message: t('Les couleurs de « {name} » ont changé sans être enregistrées. Où les enregistrer ?', {name: ambianceName(editing.ambiance)}),
    answers: [
      {label: t('Appliquer à cette lampe'), action: 'lamp', onClick: () => save('lamp').then(after)},
      {label: t('Appliquer à toutes les lampes'), action: 'all', onClick: () => save('all').then(after)},
      {label: t('Ne pas enregistrer'), action: 'discard', onClick: () => { closeEditor(); after(); }},
    ],
  });
}

// ─── Lien avec le panneau ──────────────────────────────────────────────────────────────

let lookup = () => null;
let ambianceList = [];

// Le panneau fournit la lampe affichée et la liste des ambiances.
export function connectColours({currentLight: get, ambiances}) {
  lookup = get;
  ambianceList = ambiances;
}

function currentLight() {
  return lookup();
}

function cardsAmbiances() {
  return ambianceList;
}
