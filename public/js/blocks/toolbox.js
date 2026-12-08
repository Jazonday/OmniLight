import {t} from '../core/i18n.js';
// Boîte à outils (catégories du menu latéral) et thème de l'éditeur à blocs.

const COLOURS = {
  ml_trigger: ['#e2622f', '#ec8a62', '#b44a20'],
  ml_action: ['#4a67e8', '#7b90ee', '#3349b8'],
  ml_control: ['#cc8d12', '#ddaa4a', '#9e6c0a'],
  ml_device: ['#14a364', '#4dbd8c', '#0d7a4a'],
  ml_time: ['#737a85', '#9aa0a8', '#565c66'],
  ml_cond: ['#8f52d6', '#ad80e3', '#6c38ab'],
};

const ALL = {block: {type: 'ml_all'}};
const TEN_MIN = {block: {type: 'ml_duration'}};

export const TOOLBOX = {
  kind: 'categoryToolbox',
  contents: [
    {kind: 'category', name: t('Déclencheurs'), categorystyle: 'ml_trigger', contents: [
      {kind: 'block', type: 'ml_when_manual'},
      {kind: 'block', type: 'ml_when_at'},
      {kind: 'block', type: 'ml_when_schedule'},
      {kind: 'block', type: 'ml_when_cycle'},
      {kind: 'block', type: 'ml_when_interval'},
      {kind: 'block', type: 'ml_when_sun'},
      {kind: 'block', type: 'ml_when_lamp'},
      {kind: 'block', type: 'ml_when_signal'},
    ]},
    {kind: 'category', name: t('Actions'), categorystyle: 'ml_action', contents: [
      {kind: 'block', type: 'ml_power', inputs: {TARGETS: ALL}},
      {kind: 'block', type: 'ml_look', inputs: {TARGETS: ALL}, fields: {LOOK: {mode: 'white', brightness: 70, kelvin: 3000}}},
      {kind: 'block', type: 'ml_look', inputs: {TARGETS: ALL}, fields: {LOOK: {mode: 'colour', h: 275, s: 100, v: 100}}},
      {kind: 'block', type: 'ml_look', inputs: {TARGETS: ALL}, fields: {LOOK: {mode: 'music', ambiance: 'pulse'}}},
      {kind: 'block', type: 'ml_favorite', inputs: {TARGETS: ALL}},
      {kind: 'block', type: 'ml_save', inputs: {TARGETS: ALL}},
      {kind: 'block', type: 'ml_restore'},
      {kind: 'block', type: 'ml_send_signal'},
    ]},
    {kind: 'category', name: t('Contrôle'), categorystyle: 'ml_control', contents: [
      {kind: 'block', type: 'ml_wait', inputs: {UNTIL: TEN_MIN}},
      {kind: 'block', type: 'ml_wait_max', inputs: {UNTIL: {block: {type: 'ml_signal_received'}}, MAX: TEN_MIN}},
      {kind: 'block', type: 'ml_if'},
      {kind: 'block', type: 'ml_repeat'},
      {kind: 'block', type: 'ml_forever'},
      {kind: 'block', type: 'ml_stop'},
      {kind: 'block', type: 'ml_restart'},
    ]},
    {kind: 'category', name: t('Appareils'), categorystyle: 'ml_device', contents: [
      {kind: 'block', type: 'ml_lamp'},
      {kind: 'block', type: 'ml_all'},
      {kind: 'block', type: 'ml_devices_and'},
    ]},
    {kind: 'category', name: t('Temporalités'), categorystyle: 'ml_time', contents: [
      {kind: 'block', type: 'ml_duration'},
      {kind: 'block', type: 'ml_until_time'},
      {kind: 'block', type: 'ml_until_sun'},
    ]},
    {kind: 'category', name: t('Conditions'), categorystyle: 'ml_cond', contents: [
      {kind: 'block', type: 'ml_lamp_is'},
      {kind: 'block', type: 'ml_lamp_changes'},
      {kind: 'block', type: 'ml_signal_received'},
      {kind: 'block', type: 'ml_daylight'},
      {kind: 'block', type: 'ml_between'},
      {kind: 'block', type: 'ml_weekday'},
      {kind: 'block', type: 'ml_and'},
      {kind: 'block', type: 'ml_or'},
      {kind: 'block', type: 'ml_not'},
    ]},
  ],
};

// Couleurs de l'app (thème sombre ou clair au moment de l'ouverture).
export function makeTheme() {
  const css = getComputedStyle(document.documentElement);
  const token = name => css.getPropertyValue(name).trim();
  const blockStyles = {};
  const categoryStyles = {};
  for (const [name, [primary, secondary, tertiary]] of Object.entries(COLOURS)) {
    blockStyles[name] = {colourPrimary: primary, colourSecondary: secondary, colourTertiary: tertiary};
    if (name === 'ml_trigger') blockStyles[name].hat = 'cap'; // forme « chapeau » des déclencheurs, comme Scratch
    categoryStyles[name] = {colour: primary};
  }
  const theme = new Blockly.Theme('omnilight', blockStyles, categoryStyles, {
    workspaceBackgroundColour: token('--room'),
    toolboxBackgroundColour: token('--plate'),
    toolboxForegroundColour: token('--chalk'),
    flyoutBackgroundColour: token('--plate-pressed'),
    flyoutForegroundColour: token('--chalk'),
    flyoutOpacity: 1,
    scrollbarColour: token('--switch-grey'),
    scrollbarOpacity: 0.5,
    insertionMarkerColour: token('--chalk'),
    insertionMarkerOpacity: 0.3,
    cursorColour: token('--chalk'),
  });
  theme.setFontStyle({family: 'Barlow, system-ui, sans-serif', weight: '500', size: 12});
  return theme;
}
