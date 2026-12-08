import {DAY_LETTER as DAYS} from '../core/format.js';
import {cycleAnchor, cycleCurrent} from '../core/hub-time.js';
import {normalizeLook} from '../components/look-editor.js';
import {defineFields} from './fields.js';
import {favoriteOptions, lampOptions, lookSwatchUri} from './options.js';
import {t} from '../core/i18n.js';

// Les blocs du mode avancé. Le bloc doit rester compatible avec ce qu'enregistrent les
// versions précédentes (sinon, ajouter une étape dans hub/programs/migrations.js).

function dayArgs(checked) {
  return DAYS.map((_, i) => ({type: 'field_checkbox', name: `D${i + 1}`, checked}));
}

const FADE_ROW = {
  message: t('fondu %1 %2'),
  args: [
    {type: 'field_number', name: 'FADE', value: 0, min: 0, max: 360, precision: 1},
    {type: 'field_dropdown', name: 'FADE_UNIT', options: [['s', '1'], ['min', '60']]},
  ],
};

function statement(json) {
  return {previousStatement: null, nextStatement: null, inputsInline: true, ...json};
}

function define(type, build, after) {
  Blockly.Blocks[type] = {
    init() {
      this.jsonInit(build());
      after?.call(this);
    },
  };
}

// Cycle de 1 à 4 semaines : une rangée de jours par semaine, et « cette semaine est la semaine X ».
// La forme du bloc dépend du nombre de semaines (enregistré avec l'ancre dans extraState).
function defineCycleBlock(FieldTime) {
  Blockly.Blocks.ml_when_cycle = {
    init() {
      this.setStyle('ml_trigger');
      this.setNextStatement(true);
      this.setTooltip(t('Cycle de 1 à 4 semaines (travail en équipes, garde alternée…) : coche les jours de chaque semaine et indique où en est le cycle cette semaine.'));
      this.appendDummyInput('HEAD')
        .appendField(t('Cycle de'))
        .appendField(new Blockly.FieldDropdown([['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], value => {
          this.updateShape_(Number(value));
          return value;
        }), 'WEEKS')
        .appendField(t('semaine(s) à'))
        .appendField(new FieldTime('07:00'), 'TIME');
      this.weeks = 0;
      this.anchor = cycleAnchor(1);
      this.updateShape_(1, true);
    },

    saveExtraState() {
      return {weeks: this.weeks, anchor: this.anchor};
    },

    loadExtraState(state) {
      if (state?.anchor) this.anchor = state.anchor;
      this.updateShape_(Math.min(4, Math.max(1, Number(state?.weeks) || 1)));
    },

    updateShape_(weeks, fresh = false) {
      if (weeks === this.weeks) {
        this.syncCurrent_();
        return;
      }
      const values = {};
      for (let w = 1; w <= 4; w++) {
        for (let d = 1; d <= 7; d++) {
          const field = this.getField(`W${w}D${d}`);
          if (field) values[`W${w}D${d}`] = field.getValue();
        }
        if (this.getInput(`W${w}`)) this.removeInput(`W${w}`);
      }
      if (this.getInput('CURRENT')) this.removeInput('CURRENT');

      this.weeks = weeks;
      for (let w = 1; w <= weeks; w++) {
        const input = this.appendDummyInput(`W${w}`);
        if (weeks > 1) input.appendField(t('S{n}', {n: w}));
        for (let d = 1; d <= 7; d++) {
          const key = `W${w}D${d}`;
          const checked = values[key] ?? (fresh && w === 1 && d <= 5 ? 'TRUE' : 'FALSE');
          input.appendField(DAYS[d - 1]).appendField(new Blockly.FieldCheckbox(checked), key);
        }
      }
      if (weeks > 1) {
        const block = this;
        const current = new Blockly.FieldDropdown(
          () => Array.from({length: block.weeks}, (_, i) => [String(i + 1), String(i + 1)]),
          value => {
            if (!block.syncing) block.anchor = cycleAnchor(Number(value));
            return value;
          },
        );
        // Pas enregistrée : retrouvée à partir de l'ancre, donc toujours à jour.
        current.isSerializable = () => false;
        this.appendDummyInput('CURRENT').appendField(t('Cette semaine est la semaine')).appendField(current, 'CURRENT');
      }
      this.syncCurrent_();
    },

    syncCurrent_() {
      const field = this.getField('CURRENT');
      if (!field) return;
      this.syncing = true;
      field.setValue(String(cycleCurrent(this.anchor, this.weeks)));
      this.syncing = false;
    },
  };
}

export function defineBlocks() {
  const {FieldTime} = defineFields();
  defineCycleBlock(FieldTime);

  // Déclencheurs
  define('ml_when_manual', () => ({message0: t('Quand je lance le programme'), nextStatement: null, style: 'ml_trigger', tooltip: t('Démarre avec le bouton « Lancer ».')}));
  define('ml_when_at', () => ({
    message0: t('À %1 le %2'),
    args0: [{type: 'field_time', name: 'TIME', value: '20:00'}, {type: 'field_date', name: 'DATE'}],
    nextStatement: null, style: 'ml_trigger', tooltip: t('Une seule fois, à la date et l\'heure indiquées. Touche l\'heure pour la liste, la date pour le calendrier.'),
  }));
  define('ml_when_interval', () => ({
    message0: t('Toutes les %1 %2'),
    args0: [
      {type: 'field_number', name: 'N', value: 15, min: 1, max: 365, precision: 1},
      {type: 'field_dropdown', name: 'UNIT', options: [[t('minutes'), 'minutes'], [t('heures'), 'hours']]},
    ],
    nextStatement: null, style: 'ml_trigger', tooltip: t('Se répète en continu, à partir de l\'enregistrement.'),
  }));
  define('ml_when_schedule', () => ({
    message0: t('Tous les %1 jours à %2 %3'),
    args0: [
      {type: 'field_number', name: 'N', value: 1, min: 1, max: 365, precision: 1},
      {type: 'field_time', name: 'TIME', value: '07:00'},
      {type: 'input_end_row'},
    ],
    message1: `${DAYS.map((d, i) => `${d} %${i + 1}`).join(' ')}`,
    args1: dayArgs(true),
    nextStatement: null, style: 'ml_trigger', tooltip: t('Jours cochés uniquement. Pour un rythme par semaines, utilise « Cycle de … semaine(s) ».'),
  }));
  define('ml_when_sun', () => ({
    message0: t('Au %1 du soleil, décalage %2 min'),
    args0: [
      {type: 'field_dropdown', name: 'EVENT', options: [[t('coucher'), 'sunset'], [t('lever'), 'sunrise']]},
      {type: 'field_number', name: 'OFFSET', value: 0, min: -180, max: 180, precision: 1},
    ],
    nextStatement: null, style: 'ml_trigger', tooltip: t('Décalage négatif = avant, positif = après.'),
  }));
  define('ml_when_lamp', () => ({
    message0: t('Quand %1 %2'),
    args0: [
      {type: 'field_dropdown', name: 'LAMP', options: lampOptions()},
      {type: 'field_dropdown', name: 'EVENT', options: [[t('s\'allume'), 'on'], [t('s\'éteint'), 'off'], [t('passe hors ligne'), 'offline'], [t('revient en ligne'), 'online']]},
    ],
    nextStatement: null, style: 'ml_trigger',
  }));
  define('ml_when_signal', () => ({
    message0: t('Quand le signal %1 est reçu'),
    args0: [{type: 'field_input', name: 'NAME', text: t('évènement')}],
    nextStatement: null, style: 'ml_trigger', tooltip: t('Nom libre. Démarre quand un autre programme utilise « Envoyer le signal » avec le même nom.'),
  }));

  // Actions
  define('ml_power', () => statement({
    message0: '%1 %2 %3',
    args0: [
      {type: 'field_dropdown', name: 'ACTION', options: [[t('Allumer'), 'on'], [t('Éteindre'), 'off'], [t('Inverser'), 'toggle']]},
      {type: 'input_value', name: 'TARGETS', check: 'Appareils'},
      {type: 'input_end_row'},
    ],
    message1: FADE_ROW.message, args1: FADE_ROW.args, style: 'ml_action',
  }));
  define('ml_look', () => statement({
    message0: t('Mettre %1 %2'),
    args0: [{type: 'input_value', name: 'TARGETS', check: 'Appareils'}, {type: 'input_end_row'}],
    message1: t('en %1 %2 %3'),
    args1: [
      {type: 'field_image', name: 'SWATCH', src: lookSwatchUri(normalizeLook(null)), width: 22, height: 22, alt: t('aperçu')},
      {type: 'field_look', name: 'LOOK'},
      {type: 'input_end_row'},
    ],
    message2: FADE_ROW.message, args2: FADE_ROW.args, style: 'ml_action',
    tooltip: t('Touche le réglage pour choisir Blanc ou Coloré, un favori, et régler les curseurs.'),
  }), function () {
    const swatch = this.getField('SWATCH');
    const look = this.getField('LOOK');
    // L'aperçu suit le réglage ; il n'entre pas dans l'historique « Annuler ».
    const update = value => {
      Blockly.Events.disable();
      try {
        swatch.setValue(lookSwatchUri(value));
      } finally {
        Blockly.Events.enable();
      }
      return value;
    };
    look.setValidator(update);
    update(look.getValue());
    swatch.setOnClickHandler(() => look.showEditor());
  });
  define('ml_favorite', () => statement({
    message0: t('Appliquer le favori %1 à %2 %3'),
    args0: [
      {type: 'field_dropdown', name: 'FAV', options: favoriteOptions},
      {type: 'input_value', name: 'TARGETS', check: 'Appareils'},
      {type: 'input_end_row'},
    ],
    message1: FADE_ROW.message, args1: FADE_ROW.args, style: 'ml_action',
  }));
  define('ml_save', () => statement({
    message0: t('Mémoriser l\'état de %1'),
    args0: [{type: 'input_value', name: 'TARGETS', check: 'Appareils'}],
    style: 'ml_action', tooltip: t('À utiliser avec « Restaurer l\'état mémorisé ».'),
  }));
  define('ml_restore', () => statement({message0: t('Restaurer l\'état mémorisé'), style: 'ml_action'}));
  define('ml_send_signal', () => statement({
    message0: t('Envoyer le signal %1'),
    args0: [{type: 'field_input', name: 'NAME', text: t('évènement')}],
    style: 'ml_action', tooltip: t('Démarre les programmes « Quand le signal … est reçu » qui portent le même nom.'),
  }));

  // Contrôle
  define('ml_wait', () => statement({
    message0: t('Attendre %1'),
    args0: [{type: 'input_value', name: 'UNTIL', check: ['Temporalite', 'Condition']}],
    style: 'ml_control', tooltip: t('Une durée, une heure, le soleil, ou une condition.'),
  }));
  define('ml_wait_max', () => statement({
    message0: t('Attendre %1 au maximum %2'),
    args0: [
      {type: 'input_value', name: 'UNTIL', check: ['Temporalite', 'Condition']},
      {type: 'input_value', name: 'MAX', check: 'Duree'},
    ],
    style: 'ml_control', tooltip: t('Continue au plus tard après la durée maximale.'),
  }));
  define('ml_if', () => ({
    message0: t('Si %1 alors'),
    args0: [{type: 'input_value', name: 'COND', check: 'Condition'}],
    message1: '%1', args1: [{type: 'input_statement', name: 'DO'}],
    message2: 'sinon',
    message3: '%1', args3: [{type: 'input_statement', name: 'ELSE'}],
    previousStatement: null, nextStatement: null, style: 'ml_control',
  }));
  define('ml_repeat', () => ({
    message0: t('Répéter %1 fois'),
    args0: [{type: 'field_number', name: 'N', value: 3, min: 1, max: 10000, precision: 1}],
    message1: '%1', args1: [{type: 'input_statement', name: 'DO'}],
    previousStatement: null, nextStatement: null, style: 'ml_control',
  }));
  define('ml_forever', () => ({
    message0: t('Répéter indéfiniment'),
    message1: '%1', args1: [{type: 'input_statement', name: 'DO'}],
    previousStatement: null, style: 'ml_control', tooltip: t('Une seconde minimum par tour, pour ne pas saturer les ampoules.'),
  }));
  define('ml_stop', () => ({message0: t('Arrêter ce programme'), previousStatement: null, style: 'ml_control'}));
  define('ml_restart', () => ({message0: t('Redémarrer ce programme'), previousStatement: null, style: 'ml_control'}));

  // Appareils
  define('ml_lamp', () => ({
    message0: '%1', args0: [{type: 'field_dropdown', name: 'LAMP', options: lampOptions()}],
    output: 'Appareils', style: 'ml_device',
  }));
  define('ml_all', () => ({message0: t('toutes les lampes'), output: 'Appareils', style: 'ml_device'}));
  define('ml_devices_and', () => ({
    message0: t('%1 et %2'),
    args0: [{type: 'input_value', name: 'A', check: 'Appareils'}, {type: 'input_value', name: 'B', check: 'Appareils'}],
    inputsInline: true, output: 'Appareils', style: 'ml_device',
  }));

  // Temporalités
  define('ml_duration', () => ({
    message0: '%1 %2',
    args0: [
      {type: 'field_number', name: 'N', value: 10, min: 1, max: 100000, precision: 1},
      {type: 'field_dropdown', name: 'UNIT', options: [[t('minutes'), '60'], [t('secondes'), '1'], [t('heures'), '3600'], [t('jours'), '86400']]},
    ],
    output: ['Duree', 'Temporalite'], style: 'ml_time',
  }));
  define('ml_until_time', () => ({
    message0: t('jusqu\'à %1'), args0: [{type: 'field_time', name: 'TIME', value: '23:00'}],
    output: 'Temporalite', style: 'ml_time',
  }));
  define('ml_until_sun', () => ({
    message0: t('jusqu\'au %1 du soleil %2 min'),
    args0: [
      {type: 'field_dropdown', name: 'EVENT', options: [[t('coucher'), 'sunset'], [t('lever'), 'sunrise']]},
      {type: 'field_number', name: 'OFFSET', value: 0, min: -180, max: 180, precision: 1},
    ],
    output: 'Temporalite', style: 'ml_time',
  }));

  // Conditions et événements
  define('ml_lamp_is', () => ({
    message0: t('%1 est %2'),
    args0: [
      {type: 'field_dropdown', name: 'LAMP', options: lampOptions()},
      {type: 'field_dropdown', name: 'STATE', options: [[t('allumée'), 'on'], [t('éteinte'), 'off'], [t('hors ligne'), 'offline']]},
    ],
    output: 'Condition', style: 'ml_cond',
  }));
  define('ml_lamp_changes', () => ({
    message0: t('%1 change d\'état'), args0: [{type: 'field_dropdown', name: 'LAMP', options: lampOptions()}],
    output: 'Condition', style: 'ml_cond', tooltip: t('Allumée, éteinte, hors ligne ou revenue en ligne, depuis le début de l\'attente.'),
  }));
  define('ml_signal_received', () => ({
    message0: t('le signal %1 est reçu'), args0: [{type: 'field_input', name: 'NAME', text: t('évènement')}],
    output: 'Condition', style: 'ml_cond',
  }));
  define('ml_daylight', () => ({
    message0: t('il fait %1'), args0: [{type: 'field_dropdown', name: 'VALUE', options: [[t('jour'), 'day'], [t('nuit'), 'night']]}],
    output: 'Condition', style: 'ml_cond',
  }));
  define('ml_between', () => ({
    message0: t('l\'heure est entre %1 et %2'),
    args0: [{type: 'field_time', name: 'FROM', value: '22:00'}, {type: 'field_time', name: 'TO', value: '06:00'}],
    output: 'Condition', style: 'ml_cond',
  }));
  define('ml_weekday', () => ({
    message0: `${t('on est')} ${DAYS.map((d, i) => `${d} %${i + 1}`).join(' ')}`,
    args0: dayArgs(false),
    output: 'Condition', style: 'ml_cond',
  }));
  define('ml_and', () => ({
    message0: t('%1 et %2'),
    args0: [{type: 'input_value', name: 'A', check: 'Condition'}, {type: 'input_value', name: 'B', check: 'Condition'}],
    inputsInline: true, output: 'Condition', style: 'ml_cond',
  }));
  define('ml_or', () => ({
    message0: t('%1 ou %2'),
    args0: [{type: 'input_value', name: 'A', check: 'Condition'}, {type: 'input_value', name: 'B', check: 'Condition'}],
    inputsInline: true, output: 'Condition', style: 'ml_cond',
  }));
  define('ml_not', () => ({
    message0: t('non %1'), args0: [{type: 'input_value', name: 'A', check: 'Condition'}],
    inputsInline: true, output: 'Condition', style: 'ml_cond',
  }));
}
