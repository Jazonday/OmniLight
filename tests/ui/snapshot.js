import fs from 'node:fs';
import path from 'node:path';
import {loadPlaywright, startHub} from './hub.js';

/*
 * Relevé de l'interface pour vérifier qu'une réorganisation du code ne change rien à l'écran :
 * pour chaque écran (téléphone et PC, thèmes sombre et clair), chaque élément avec son style
 * calculé, sa position et son texte.
 *
 *   node tests/ui/snapshot.js save avant.json [dossier-captures]
 *   … modification du code …
 *   node tests/ui/snapshot.js save apres.json
 *   node tests/ui/snapshot.js compare avant.json apres.json
 */

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pad = value => String(value).padStart(2, '0');

function mondayIso() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
}

async function setup(api) {
  const call = async (method, url, body) => {
    const response = await fetch(api + url, {method, headers: {'Content-Type': 'application/json'}, body: body && JSON.stringify(body)});
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error(`${method} ${url} : ${data?.error}`);
    return data;
  };
  await call('POST', '/api/favorites/white', {brightness: 40, temperature: 20});
  await call('POST', '/api/favorites/colour', {h: 200, s: 90, v: 80});
  const anchor = mondayIso();
  const alarm = await call('POST', '/api/programs', {
    name: 'Réveil', editor: 'simple', enabled: true,
    simple: {
      kind: 'alarm', timer: {hours: 0, minutes: 30}, alarm: {time: '07:00', repeat: {weeks: 1, days: [[1, 2, 3, 4, 5]]}, date: ''},
      sun: {event: 'sunset', offset: 0, direction: -1, repeat: {weeks: 1, days: [[1, 2, 3, 4, 5, 6, 7]]}, date: ''},
      action: 'look', look: {mode: 'white', brightness: 70, kelvin: 3000}, lamps: ['*'], fade: 300,
    },
    scripts: [{trigger: {type: 'every', n: 1, unit: 'weeks', time: '07:00', days: [1, 2, 3, 4, 5]}, steps: [{type: 'white', targets: ['*'], brightness: 70, kelvin: 3000, fade: 300}]}],
  });
  await call('POST', '/api/programs', {
    name: 'Soirée', editor: 'simple', enabled: false,
    simple: {
      kind: 'sun', timer: {hours: 0, minutes: 30}, alarm: {time: '07:00', repeat: {weeks: 1, days: [[]]}, date: ''},
      sun: {event: 'sunset', offset: 15, direction: -1, repeat: {weeks: 2, days: [[1, 2], [3]], anchor}, date: ''},
      action: 'on', look: null, lamps: ['demo-lampe'], fade: 0,
    },
    scripts: [{trigger: {type: 'sun', event: 'sunset', offset: -15, days: [], cycle: {weeks: 2, days: [[1, 2], [3]], anchor}}, steps: [{type: 'power', on: true, targets: ['demo-lampe'], fade: 0}]}],
  });
  const days = {};
  for (let w = 1; w <= 2; w++) for (let d = 1; d <= 7; d++) days[`W${w}D${d}`] = w === 1 ? d <= 5 : d === 6;
  const blocks = await call('POST', '/api/programs', {
    name: 'Équipe', editor: 'blocks', enabled: true,
    workspace: {blocks: {languageVersion: 0, blocks: [
      {type: 'ml_when_cycle', x: 40, y: 40, extraState: {weeks: 2, anchor}, fields: {WEEKS: '2', TIME: '06:30', ...days}, next: {block: {
        type: 'ml_look', inputs: {TARGETS: {block: {type: 'ml_all'}}}, fields: {LOOK: {mode: 'colour', h: 120, s: 100, v: 80}, FADE: 2, FADE_UNIT: '60'}, next: {block: {
          type: 'ml_wait', inputs: {UNTIL: {block: {type: 'ml_duration', fields: {N: 10, UNIT: '60'}}}}, next: {block: {
            type: 'ml_power', fields: {ACTION: 'off', FADE: 0, FADE_UNIT: '1'}, inputs: {TARGETS: {block: {type: 'ml_lamp', fields: {LAMP: 'demo-plafonnier'}}}},
          }},
        }},
      }}},
      {type: 'ml_when_manual', x: 40, y: 420, next: {block: {
        type: 'ml_look', inputs: {TARGETS: {block: {type: 'ml_all'}}}, fields: {LOOK: {mode: 'music', ambiance: 'slow'}, FADE: 0, FADE_UNIT: '1'},
      }}},
    ]}},
    scripts: [
      {trigger: {type: 'cycle', time: '06:30', weeks: 2, days: [[1, 2, 3, 4, 5], [6]], anchor}, steps: [
        {type: 'colour', targets: ['*'], h: 120, s: 100, v: 80, fade: 120},
        {type: 'wait', until: {type: 'duration', seconds: 600}},
        {type: 'power', on: false, targets: ['demo-plafonnier'], fade: 0},
      ]},
      {trigger: {type: 'manual'}, steps: [{type: 'music', targets: ['*'], ambiance: 'slow'}]},
    ],
  });
  return {call, alarm, blocks};
}

// Écrans relevés : [nom, préparation].
function states({call, alarm, blocks}) {
  const go = async (page, hash, selector) => {
    await page.evaluate(target => {
      location.hash = target;
    }, hash);
    if (selector) await page.waitForSelector(selector, {state: 'attached'});
    await sleep(700);
  };
  const blockly = (page, code) => page.evaluate(code);
  return [
    ['liste', page => go(page, '#/', '.lamp-row')],
    ['lampe-blanc', async page => {
      await call('PATCH', '/api/lights/demo-plafonnier', {on: true, brightness: 40, temperature: 20});
      await go(page, '#/lampe/demo-plafonnier');
    }],
    ['lampe-couleur', async page => {
      await call('PATCH', '/api/lights/demo-lampe', {on: true, color: {h: 200, s: 90, v: 80}});
      await go(page, '#/lampe/demo-lampe');
    }],
    ['lampe-favoris-modifier', async page => {
      await page.click('.favorites-edit[data-mode="colour"]');
      await sleep(400);
    }],
    ['lampe-musique', async page => {
      await page.click('.favorites-edit[data-mode="colour"]');
      await call('PUT', '/api/music/lamps/demo-lampe', {ambiance: 'spectrum'});
      await go(page, '#/lampe/demo-plafonnier');
      await go(page, '#/lampe/demo-lampe');
    }],
    ['lampe-hors-ligne', async page => {
      await call('DELETE', '/api/music/lamps/demo-lampe');
      await go(page, '#/lampe/demo-hors-ligne');
    }],
    ['liste-apres', page => go(page, '#/', '.lamp-row')],
    ['programmes', page => go(page, '#/programmes', '.program-row')],
    ['simple-nouveau', page => go(page, '#/programmes/simple/nouveau')],
    ['simple-liste-heures', async page => {
      await page.click('#alarm-time-pick');
      await sleep(400);
    }],
    ['simple-cycle', async page => {
      await page.click('#alarm-time-pick');
      await page.click('#alarm-repeat .repeat-cycle label:nth-child(2)');
      await sleep(400);
    }],
    ['simple-reglage', async page => {
      await page.click('input[name="simple-action"][value="look"] + span, label:has(input[name="simple-action"][value="look"])');
      await page.click('#simple-look .look-mode label:nth-child(2)');
      await page.selectOption('#simple-fade', 'custom');
      await sleep(400);
    }],
    ['simple-musique', async page => {
      await page.click('#simple-look .look-mode label:nth-child(3)');
      await sleep(400);
    }],
    ['simple-soleil', async page => {
      await page.click('label:has(input[name="simple-kind"][value="sun"])');
      await sleep(700);
    }],
    ['simple-minuteur', async page => {
      await page.click('label:has(input[name="simple-kind"][value="timer"])');
      await sleep(700);
    }],
    ['simple-modifier', page => go(page, `#/programmes/simple/${encodeURIComponent(alarm.id)}`, '#simple-form')],
    ['blocs-nouveau', async page => {
      await go(page, '#/programmes/blocs/nouveau', '#blocks-area .blocklySvg');
    }],
    ['blocs-modifier', async page => {
      await page.evaluate(() => {
        location.hash = '#/programmes';
      });
      await sleep(300);
      await go(page, `#/programmes/blocs/${encodeURIComponent(blocks.id)}`, '#blocks-area .blocklySvg');
      await sleep(500);
    }],
    ['blocs-menu', async page => {
      await page.click('.blocklyToolboxCategory >> nth=0');
      await sleep(900);
    }],
    ['blocs-reglage', async page => {
      await page.click('.blocklyToolboxCategory >> nth=0');
      await sleep(900);
      await blockly(page, () => Blockly.getMainWorkspace().getAllBlocks(true).find(block => block.type === 'ml_look').getField('LOOK').showEditor());
      await sleep(500);
    }],
    ['blocs-heure', async page => {
      await page.keyboard.press('Escape');
      await blockly(page, () => Blockly.DropDownDiv.hideWithoutAnimation());
      await blockly(page, () => Blockly.getMainWorkspace().getAllBlocks(true).find(block => block.type === 'ml_when_cycle').getField('TIME').showEditor());
      await sleep(500);
    }],
    ['retour-programmes', async page => {
      await blockly(page, () => Blockly.DropDownDiv.hideWithoutAnimation());
      await go(page, '#/programmes', '.program-row');
    }],
  ];
}

// Dans la page : chaque élément du corps, son style calculé (et celui de ::before / ::after),
// sa position et son propre texte.
function dump() {
  const styleOf = (el, pseudo) => {
    const cs = getComputedStyle(el, pseudo);
    if (pseudo && (cs.content === 'none' || cs.content === 'normal')) return '';
    let text = '';
    for (let i = 0; i < cs.length; i++) text += `${cs[i]}:${cs.getPropertyValue(cs[i])};`;
    return text;
  };
  const rows = [];
  const walk = (el, p) => {
    const r = el.getBoundingClientRect();
    const own = [...el.childNodes].filter(node => node.nodeType === 3).map(node => node.data).join('').replace(/\s+/g, ' ').trim();
    const cls = el.getAttribute('class') || '';
    let style = styleOf(el);
    const before = styleOf(el, '::before');
    const after = styleOf(el, '::after');
    if (before) style += `|before|${before}`;
    if (after) style += `|after|${after}`;
    const value = 'value' in el && el.tagName !== 'BUTTON' && el.tagName !== 'LI' ? String(el.value) : undefined;
    rows.push([p, el.tagName.toLowerCase(), cls, style, [r.x, r.y, r.width, r.height].map(n => Math.round(n * 10) / 10).join(','), own.slice(0, 160), value, el.hidden ? 1 : 0]);
    let i = 0;
    for (const child of el.children) walk(child, `${p}/${i++}`);
  };
  walk(document.body, 'body');
  return {title: document.title, theme: document.documentElement.dataset.theme || '', rows};
}

async function save(file, shotsDir) {
  const {chromium} = loadPlaywright();
  const hub = await startHub();
  const result = {styles: [], dumps: {}};
  const index = new Map();
  const errors = [];
  try {
    const context = await setup(hub.api);
    const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
    const devices = [
      ['telephone', {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true}],
      ['pc', {viewport: {width: 1280, height: 900}}],
    ];
    for (const [device, options] of devices) {
      for (const scheme of ['dark', 'light']) {
        const browserContext = await browser.newContext({locale: 'fr-FR', ...options, colorScheme: scheme});
        const page = await browserContext.newPage();
        page.on('pageerror', error => errors.push(`${device}/${scheme} : ${error.message}`));
        page.on('console', message => {
          if (message.type() === 'error' || message.type() === 'warning') errors.push(`${device}/${scheme} console : ${message.text()}`);
        });
        await page.goto(`${hub.base}/`);
        await page.waitForSelector('.lamp-row');
        for (const [name, prepare] of states(context)) {
          await prepare(page);
          const data = await page.evaluate(dump);
          for (const row of data.rows) {
            // Adresse du hub (port différent à chaque fois) et identifiants tirés au hasard par Blockly.
            const style = row[3].replaceAll(hub.base, '').replaceAll(hub.api, '');
            let id = index.get(style);
            if (id === undefined) {
              id = result.styles.length;
              result.styles.push(style);
              index.set(style, id);
            }
            row[3] = id;
          }
          result.dumps[`${device}/${scheme}/${name}`] = data;
          if (shotsDir && scheme === 'dark') {
            fs.mkdirSync(shotsDir, {recursive: true});
            await page.screenshot({path: path.join(shotsDir, `${device}-${name}.png`), fullPage: device === 'telephone'});
          }
        }
        await browserContext.close();
      }
    }
    await browser.close();
  } finally {
    await hub.stop();
  }
  result.errors = errors;
  fs.writeFileSync(file, JSON.stringify(result));
  console.log(`${Object.keys(result.dumps).length} écrans relevés, ${result.styles.length} styles différents → ${file}`);
  if (errors.length) console.log(`Messages de la page :\n  ${errors.join('\n  ')}`);
}

// Identifiants tirés au hasard par Blockly (motifs, filtres, découpes) : sans intérêt pour la comparaison.
const BLOCKLY_ID = /url\("?#([A-Za-z]+?)\d{6,}"?\)/g;
const normalize = style => style.replace(BLOCKLY_ID, 'url(#$1)');

function styleDiff(a, b) {
  const parse = text => {
    const map = new Map();
    let part = 'element';
    for (const piece of text.split('|')) {
      if (piece === 'before' || piece === 'after') {
        part = piece;
        continue;
      }
      for (const declaration of piece.split(';')) {
        const colon = declaration.indexOf(':');
        if (colon > 0) map.set(`${part} ${declaration.slice(0, colon)}`, declaration.slice(colon + 1));
      }
    }
    return map;
  };
  const left = parse(a);
  const right = parse(b);
  const changes = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    if (left.get(key) !== right.get(key)) changes.push(`${key}: ${left.get(key)} → ${right.get(key)}`);
  }
  return changes;
}

function compare(fileA, fileB) {
  const a = JSON.parse(fs.readFileSync(fileA, 'utf8'));
  const b = JSON.parse(fs.readFileSync(fileB, 'utf8'));
  // Une même différence sur plusieurs éléments ou écrans n'est affichée qu'une fois.
  const groups = new Map();
  const report = (screen, text, where = '') => {
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(`${screen} ${where}`.trim());
  };
  for (const screen of new Set([...Object.keys(a.dumps), ...Object.keys(b.dumps)])) {
    const left = a.dumps[screen];
    const right = b.dumps[screen];
    if (!left || !right) {
      report(screen, 'écran absent d\'un des relevés');
      continue;
    }
    if (left.title !== right.title) report(screen, `titre « ${left.title} » → « ${right.title} »`);
    const rightRows = new Map(right.rows.map(row => [row[0], row]));
    for (const row of left.rows) {
      const other = rightRows.get(row[0]);
      rightRows.delete(row[0]);
      const element = `<${row[1]} class="${row[2]}">`;
      const where = row[0];
      if (!other) {
        report(screen, `${element} disparu`, where);
        continue;
      }
      if (row[1] !== other[1] || row[2] !== other[2]) report(screen, `${element} → <${other[1]} class="${other[2]}">`, where);
      const styleA = normalize(a.styles[row[3]]);
      const styleB = normalize(b.styles[other[3]]);
      // (les variables CSS ne sortent pas toujours dans le même ordre)
      const changes = styleA === styleB ? [] : styleDiff(styleA, styleB);
      if (changes.length) report(screen, `${element} style : ${changes.join(' ; ')}`, where);
      if (row[4] !== other[4]) report(screen, `${element} position ${row[4]} → ${other[4]}`, where);
      if (row[5] !== other[5]) report(screen, `${element} texte « ${row[5]} » → « ${other[5]} »`, where);
      if (row[6] !== other[6]) report(screen, `${element} valeur « ${row[6]} » → « ${other[6]} »`, where);
      if (row[7] !== other[7]) report(screen, `${element} caché ${row[7]} → ${other[7]}`, where);
    }
    for (const row of rightRows.values()) report(screen, `<${row[1]} class="${row[2]}"> apparu`, row[0]);
  }
  let shown = 0;
  for (const [text, places] of groups) {
    if (++shown > 150) break;
    console.log(`${places.length > 1 ? `[${places.length}×] ` : ''}${text}\n    ${places[0]}${places.length > 1 ? ` …${places[places.length - 1]}` : ''}`);
  }
  const newErrors = b.errors.filter(error => !a.errors.includes(error));
  for (const error of newErrors) console.log(`Nouveau message de la page : ${error}`);
  const count = [...groups.values()].reduce((sum, places) => sum + places.length, 0);
  console.log(count === 0 && newErrors.length === 0
    ? `Identiques : ${Object.keys(a.dumps).length} écrans.`
    : `${count} différence(s), ${groups.size} sorte(s)${groups.size > 150 ? ' (150 premières affichées)' : ''}.`);
  process.exitCode = count === 0 && newErrors.length === 0 ? 0 : 1;
}

const [command, first, second] = process.argv.slice(2);
if (command === 'save' && first) await save(first, second);
else if (command === 'compare' && first && second) compare(first, second);
else console.log('Utilisation :\n  node tests/ui/snapshot.js save releve.json [dossier-captures]\n  node tests/ui/snapshot.js compare avant.json apres.json');
