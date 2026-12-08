import assert from 'node:assert';

// Toute l'app (v0.3 à v0.5) : fiche lampe, programmes simples et à blocs, cycles, mode Musique.
// Lancée par tests/ui/run.js sur un hub de démo neuf. BASE : adresse du hub ; OUT : dossier des captures.
export default async function run({base: BASE, out: OUT, chromium}) {
  const getJson = async url => (await fetch(BASE + url)).json();
  const api = async id => (await getJson('/api/lights')).find(l => l.id === id);
  const programs = () => getJson('/api/programs');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const results = [];
  const check = async (label, fn) => {
    try { await fn(); results.push(`OK    ${label}`); }
    catch (e) { results.push(`ÉCHEC ${label} : ${e.message.split('\n')[0]}`); }
  };

  // Un favori pour les tests
  await fetch(BASE + '/api/favorites/colour', {method: 'POST', body: JSON.stringify({h: 200, s: 90, v: 80})});
  await fetch(BASE + '/api/favorites/white', {method: 'POST', body: JSON.stringify({brightness: 40, temperature: 20})});
  const favorites = await getJson('/api/favorites');
  const favColour = favorites.colour[0];
  const favWhite = favorites.white[0];
  const preview = async trigger => (await fetch(BASE + '/api/programs/preview', {method: 'POST', body: JSON.stringify(trigger)})).json();
  const paris = ms => new Date(ms).toLocaleTimeString('fr-FR', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Paris'});
  const norm = text => text.replace(/\s+/g, ' ').trim();
  // Aller ailleurs depuis un formulaire modifié : répondre « Ne pas enregistrer » à la question.
  const goto = async (pg, url) => {
    await pg.goto(url);
    await sleep(150);
    if (await pg.isVisible('#unsaved-confirm')) {
      await pg.click('#unsaved-confirm [data-action="discard"]');
      await sleep(150);
    }
  };

  const browser = await chromium.launch({args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const ctx = await browser.newContext({locale: 'fr-FR', viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, colorScheme: 'dark'});
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });

  await page.goto(BASE + '/');
  await page.waitForSelector('.lamp-row');

  await check('« Système » remplace « Auto »', async () => {
    assert.strictEqual(await page.textContent('label.segment:has(input[value="auto"]) span'), 'Système');
  });

  await check('v0.6.1 Logo OmniLight : l\'ampoule prend la couleur des lampes allumées, éteinte avec elles', async () => {
    const patch = (id, body) => fetch(`${BASE}/api/lights/${id}`, {method: 'PATCH', body: JSON.stringify(body)});
    const initial = await Promise.all(['demo-plafonnier', 'demo-lampe', 'demo-cololight'].map(api));
    assert.strictEqual(await page.title(), 'OmniLight');
    assert.strictEqual(await page.getAttribute('#brand', 'aria-label'), 'OmniLight');
    assert.strictEqual((await page.textContent('#brand')).replace(/\s+/g, ''), 'OmniLight');
    const glass = () => page.evaluate(() => {
      const brand = document.getElementById('brand');
      return {state: brand.dataset.state, fill: getComputedStyle(brand.querySelector('.brand-glass')).fill, filter: getComputedStyle(brand.querySelector('.brand-glass')).filter};
    });
    await patch('demo-plafonnier', {on: false});
    await patch('demo-lampe', {on: false});
    await patch('demo-cololight', {on: false});
    await sleep(500);
    let look = await glass();
    assert.strictEqual(look.state, 'off');
    assert.strictEqual(look.filter, 'none');
    await page.screenshot({path: `${OUT}/a0-logo-off.png`, clip: {x: 0, y: 0, width: 390, height: 160}});
    await patch('demo-lampe', {on: true, mode: 'colour', color: {h: 0, s: 100, v: 100}});
    await sleep(500);
    look = await glass();
    assert.strictEqual(look.state, 'on');
    assert.strictEqual(look.fill, 'rgb(255, 0, 0)');
    await patch('demo-plafonnier', {on: true, mode: 'colour', color: {h: 240, s: 100, v: 100}});
    await sleep(500);
    look = await glass();
    assert.strictEqual(look.fill, 'rgb(255, 0, 255)', 'rouge + bleu → magenta');
    assert.notStrictEqual(look.filter, 'none');
    await page.screenshot({path: `${OUT}/a0-logo-on.png`, fullPage: true});
    for (const l of initial) {
      await patch(l.id, {mode: 'colour', color: l.color});
      await patch(l.id, {on: l.on, mode: l.mode, brightness: l.brightness, temperature: l.temperature});
    }
    await sleep(400);
    const restored = await Promise.all(['demo-plafonnier', 'demo-lampe', 'demo-cololight'].map(api));
    assert.deepStrictEqual(restored.map(l => [l.on, l.mode, l.brightness, l.temperature, l.color]), initial.map(l => [l.on, l.mode, l.brightness, l.temperature, l.color]));
  });

  await check('Réglages : roue crantée en haut à droite, langue et apparence, plus de thème en bas', async () => {
    assert.strictEqual(await page.locator('.list-foot').count(), 0, 'le choix du thème a quitté le bas de la liste');
    const box = await page.locator('#settings-button').boundingBox();
    assert.ok(box.x > 300 && box.y < 60, `en haut à droite : ${JSON.stringify(box)}`);
    assert.strictEqual(await page.isVisible('#settings-panel'), false);
    await page.click('#settings-button');
    assert.strictEqual(await page.isVisible('#settings-panel'), true);
    assert.strictEqual(await page.isChecked('#settings-panel input[name="lang"][value="fr"]'), true);
    assert.strictEqual(await page.isChecked('#settings-panel input[name="theme"][value="auto"]'), true);
    await page.screenshot({path: `${OUT}/a-settings.png`});
    await page.mouse.click(20, 700); // toucher ailleurs referme
    await sleep(100);
    assert.strictEqual(await page.isVisible('#settings-panel'), false);
    for (const hash of ['#/lampe/demo-plafonnier', '#/programmes', '#/programmes/simple/nouveau']) {
      await page.goto(BASE + '/' + hash);
      await sleep(300);
      assert.strictEqual(await page.isVisible('#settings-button'), true, `roue visible sur ${hash}`);
    }
    await page.goto(BASE + '/#/programmes/blocs/nouveau');
    await sleep(800);
    assert.strictEqual(await page.isVisible('#settings-button'), false, 'pas de roue dans l\'éditeur à blocs');
    await page.goto(BASE + '/');
    await page.waitForSelector('.lamp-row');
    await sleep(200);
  });

  await check('Langue : English traduit l\'interface, Français la remet', async () => {
    await page.click('#settings-button');
    await Promise.all([page.waitForNavigation(), page.click('#settings-panel label.segment:has(input[value="en"])')]);
    await page.waitForSelector('.lamp-row');
    await sleep(300);
    assert.strictEqual(await page.getAttribute('html', 'lang'), 'en');
    assert.strictEqual(await page.textContent('.list-title'), 'Lights');
    assert.match(await page.textContent('#list-summary'), /on out of \d/);
    assert.strictEqual(await page.textContent('.nav-row-title'), 'Programs');
    await page.screenshot({path: `${OUT}/a-english-list.png`, fullPage: true});
    await page.goto(BASE + '/#/lampe/demo-lampe');
    await sleep(400);
    assert.strictEqual(norm(await page.innerText('#controls .mode-switch')), 'White Colour Music');
    await page.screenshot({path: `${OUT}/a-english-lamp.png`, fullPage: true});
    await page.goto(BASE + '/#/programmes');
    await sleep(400);
    assert.strictEqual(norm(await page.innerText('#view-programs .list-title')), 'Programs');
    await page.screenshot({path: `${OUT}/a-english-programs.png`, fullPage: true});
    // Un message du hub (français) traduit par modèle.
    assert.strictEqual(await page.evaluate(async () => (await import('/js/core/i18n.js')).tHub('Réveil : Lampe est hors ligne, action ignorée.')),
      'Réveil: Lampe is offline, action skipped.');
    await page.goto(BASE + '/');
    await page.waitForSelector('.lamp-row');
    await page.click('#settings-button');
    await Promise.all([page.waitForNavigation(), page.click('#settings-panel label.segment:has(input[value="fr"])')]);
    await page.waitForSelector('.lamp-row');
    assert.strictEqual(await page.textContent('.list-title'), 'Lumières');
  });

  // Quoi qu'il arrive au test d'avant, la suite continue en français.
  await page.evaluate(() => localStorage.setItem('omnilight-lang', 'fr'));
  await page.goto(BASE + '/');
  await page.reload();
  await page.waitForSelector('.lamp-row');

  await check('Langue : modifications non enregistrées → question avant de recharger', async () => {
    await page.goto(BASE + '/#/programmes/simple/nouveau');
    await sleep(300);
    await page.fill('#simple-name', 'Brouillon');
    await page.click('#settings-button');
    await page.click('#settings-panel label.segment:has(input[value="en"])');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#unsaved-confirm'), true);
    assert.strictEqual(await page.isVisible('#settings-button'), false, 'roue cachée sous la question');
    await page.click('#unsaved-confirm [data-action="cancel"]');
    await sleep(200);
    assert.strictEqual(await page.inputValue('#simple-name'), 'Brouillon', 'rien de perdu');
    assert.strictEqual(await page.getAttribute('html', 'lang'), 'fr');
    assert.strictEqual(await page.isChecked('#settings-panel input[name="lang"][value="fr"]'), true);
    await goto(page, BASE + '/#/programmes');
    await page.goto(BASE + '/');
    await page.waitForSelector('.lamp-row');
    await sleep(200);
  });
  await page.evaluate(() => localStorage.setItem('omnilight-lang', 'fr'));
  await page.reload();
  await page.waitForSelector('.lamp-row');

  await check('Liste : plus d\'interrupteur à droite, l\'ampoule allume / éteint', async () => {
    const row = '.lamp-row[data-id="demo-plafonnier"]';
    assert.strictEqual(await page.locator(`${row} .rocker`).count(), 0);
    const before = (await api('demo-plafonnier')).on;
    assert.strictEqual(await page.getAttribute(`${row} .lamp-power`, 'aria-checked'), String(before));
    await page.click(`${row} .lamp-power`);
    await sleep(300);
    assert.strictEqual((await api('demo-plafonnier')).on, !before);
    assert.strictEqual(await page.getAttribute(`${row} .lamp-power`, 'aria-checked'), String(!before));
    assert.ok(!(await page.evaluate(() => location.hash)).startsWith('#/lampe'), 'on reste sur la liste');
    await page.screenshot({path: `${OUT}/a-list-bulb.png`, fullPage: true});
    await page.click(`${row} .lamp-power`);
    await sleep(300);
    assert.strictEqual((await api('demo-plafonnier')).on, before);
  });

  await check('Lampe injoignable : flèche qui tourne pendant les essais, bouton ↻ après le 5e', async () => {
    const row = '.lamp-row[data-id="demo-hors-ligne"]';
    // La démo essaie vite (1 s puis toutes les 3 s) ; elle a pu finir pendant les tests d'avant.
    if ((await api('demo-hors-ligne')).reconnect.gaveUp) {
      await fetch(`${BASE}/api/lights/demo-hors-ligne/reconnect`, {method: 'POST'});
      await sleep(300);
    }
    assert.strictEqual(await page.isVisible(`${row} .lamp-power`), false, 'pas d\'ampoule-interrupteur');
    assert.strictEqual(await page.isVisible(`${row} .lamp-retry.trying`), true);
    assert.strictEqual(await page.isDisabled(`${row} .lamp-retry`), true, 'pendant les essais : rien à toucher');
    assert.match(await page.textContent(`${row} .lamp-status`), /^Reconnexion… essai [1-5] sur 5$/);
    await page.screenshot({path: `${OUT}/a-list-retrying.png`, fullPage: true});
    const end = Date.now() + 20000;
    while (!(await api('demo-hors-ligne')).reconnect.gaveUp && Date.now() < end) await sleep(500);
    await sleep(300);
    assert.deepStrictEqual((await api('demo-hors-ligne')).reconnect, {attempt: 5, gaveUp: true, tries: 5});
    assert.strictEqual(await page.isVisible(`${row} .lamp-retry.trying`), false);
    assert.strictEqual(await page.isEnabled(`${row} .lamp-retry`), true);
    assert.strictEqual(await page.textContent(`${row} .lamp-status`), 'Injoignable · toucher pour réessayer');
    await page.screenshot({path: `${OUT}/a-list-gave-up.png`, fullPage: true});
    // Fiche : la grande flèche à la place de l'ampoule.
    await page.goto(BASE + '/#/lampe/demo-hors-ligne');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#detail-power'), false);
    assert.strictEqual(await page.isVisible('#detail-retry'), true);
    assert.match(await page.textContent('#detail-status'), /Injoignable après 5 essais/);
    await page.screenshot({path: `${OUT}/b-detail-gave-up.png`, fullPage: true});
    await page.click('#detail-retry');
    await sleep(400);
    assert.deepStrictEqual((await api('demo-hors-ligne')).reconnect, {attempt: 1, gaveUp: false, tries: 5}, 'nouvelle série, premier essai tout de suite');
    assert.strictEqual(await page.isVisible('#detail-retry.trying'), true);
    await page.goto(BASE + '/');
    await page.waitForSelector('.lamp-row');
    await sleep(200);
  });

  await check('Fiche lampe : plus de basculeur en haut, l\'ampoule allume / éteint', async () => {
    await page.click('.lamp-row[data-id="demo-plafonnier"] .lamp-link');
    await sleep(300);
    assert.strictEqual(await page.locator('.detail-top .rocker').count(), 0);
    assert.strictEqual(await page.getAttribute('#detail-power', 'aria-checked'), 'true');
    await page.click('#detail-power');
    await sleep(300);
    assert.strictEqual((await api('demo-plafonnier')).on, false);
    assert.strictEqual(await page.getAttribute('#detail-power', 'aria-checked'), 'false');
    await page.screenshot({path: `${OUT}/a-detail-off.png`, fullPage: true});
    await page.click('#detail-power');
    await sleep(300);
    assert.strictEqual((await api('demo-plafonnier')).on, true);
  });

  await check('Lien Programmes sur la liste → écran vide', async () => {
    await page.goto(BASE + '/');
    await page.waitForSelector('.lamp-row');
    assert.strictEqual(await page.textContent('#programs-link-summary'), 'Aucun programme');
    await page.click('.nav-row');
    await sleep(200);
    assert.strictEqual(await page.isVisible('#programs-empty'), true);
  });

  await check('Simple : minuteur 1 min, éteindre toutes les lampes', async () => {
    await page.click('text=Nouveau programme simple');
    await sleep(200);
    await page.click('label.segment:has(input[value="timer"])');
    await page.fill('#timer-hours', '0');
    await page.fill('#timer-minutes', '1');
    await page.click('label.segment:has(input[name="simple-action"][value="off"])');
    await page.screenshot({path: `${OUT}/b-simple-timer.png`, fullPage: true});
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const list = await programs();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].name, 'Minuteur 1 min');
    assert.deepStrictEqual(list[0].scripts[0].trigger, {type: 'timer', seconds: 60});
    assert.ok(list[0].status.nextRun);
    assert.match(await page.textContent('.program-row .program-status'), /Prochain : dans 1 min/);
    // Désactivé tout de suite : sinon, une minute plus tard, il éteint toutes les lampes au
    // milieu d'un autre test (celui de la musique, selon la durée de la suite).
    await fetch(`${BASE}/api/programs/${list[0].id}`, {method: 'PATCH', body: JSON.stringify({enabled: false})});
    await sleep(300);
  });

  await check('Simple : alarme en semaine à 07:00, couleur d\'un favori sur Lampe, fondu 5 min', async () => {
    await page.click('text=Nouveau programme simple');
    await sleep(200);
    await page.click('label.segment:has(input[value="alarm"])');
    await page.fill('#alarm-hour', '07');
    await page.fill('#alarm-minute', '00');
    for (const day of ['1', '2', '3', '4', '5']) await page.check(`#alarm-repeat input[name="alarm-w1"][value="${day}"]`);
    assert.strictEqual(await page.isHidden('#alarm-date-field'), true);
    await page.click('label.segment:has(input[name="simple-action"][value="look"])');
    await page.click('#simple-look .segment:has(input[value="colour"])');
    await page.click('#simple-look .look-favorites-list .favorite:not(.is-suggestion)');
    await page.uncheck('#simple-lamps input[value="*"]');
    await page.check('#simple-lamps input[value="demo-lampe"]');
    await page.selectOption('#simple-fade', '300');
    await page.fill('#simple-name', 'Réveil semaine');
    await page.screenshot({path: `${OUT}/c-simple-alarm.png`, fullPage: true});
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const p = (await programs()).find(x => x.name === 'Réveil semaine');
    assert.deepStrictEqual(p.scripts[0].trigger, {type: 'every', n: 1, unit: 'weeks', time: '07:00', days: [1, 2, 3, 4, 5]});
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'colour', targets: ['demo-lampe'], h: 200, s: 90, v: 80, fade: 300});
    const summary = await page.textContent(`.program-row[data-id="${p.id}"] .program-summary`);
    assert.strictEqual(summary, 'En semaine à 07:00 : couleur (teinte 200°, 80 %) sur Lamp, fondu de 5 min');
  });

  await check('Simple : soleil, 30 min avant le coucher', async () => {
    await page.click('text=Nouveau programme simple');
    await sleep(200);
    await page.click('label.segment:has(input[value="sun"])');
    await page.click('label.segment:has(input[value="sunset"])');
    await page.fill('#sun-offset', '30');
    await page.click('label.segment:has(input[name="sun-direction"][value="-1"])');
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const p = (await programs()).find(x => x.name === 'Coucher du soleil');
    assert.deepStrictEqual(p.scripts[0].trigger, {type: 'sun', event: 'sunset', offset: -30, days: [1, 2, 3, 4, 5, 6, 7]});
    assert.ok(p.status.nextRun, 'prochaine exécution calculée');
  });

  await check('Simple : erreur claire si aucune lampe', async () => {
    await page.click('text=Nouveau programme simple');
    await sleep(200);
    await page.uncheck('#simple-lamps input[value="*"]');
    await page.click('#simple-form button[type="submit"]');
    await sleep(200);
    assert.strictEqual(await page.textContent('#simple-error'), 'Choisis au moins une lampe.');
    await page.click('#view-simple .back');
    await sleep(200);
    // Formulaire modifié (lampes décochées) : la question des modifications non enregistrées.
    await page.click('#unsaved-confirm [data-action="discard"]');
    await sleep(200);
  });

  await check('Modifier un programme simple : formulaire prérempli', async () => {
    const p = (await programs()).find(x => x.name === 'Réveil semaine');
    await page.click(`.program-row[data-id="${p.id}"] .program-link`);
    await sleep(300);
    assert.strictEqual(await page.inputValue('#simple-name'), 'Réveil semaine');
    assert.strictEqual(await page.isChecked('#alarm-repeat input[name="alarm-w1"][value="3"]'), true);
    assert.strictEqual(await page.isChecked('#alarm-repeat input[name="alarm-w1"][value="6"]'), false);
    assert.strictEqual(await page.isChecked('#simple-lamps input[value="demo-lampe"]'), true);
    await page.fill('#alarm-hour', '06');
    await page.fill('#alarm-minute', '45');
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const updated = (await programs()).find(x => x.id === p.id);
    assert.strictEqual(updated.scripts[0].trigger.time, '06:45');
  });

  await check('Désactiver puis réactiver un programme', async () => {
    const p = (await programs()).find(x => x.name === 'Coucher du soleil');
    await page.click(`.program-row[data-id="${p.id}"] .program-toggle`);
    await sleep(300);
    assert.strictEqual((await programs()).find(x => x.id === p.id).enabled, false);
    assert.strictEqual(await page.textContent(`.program-row[data-id="${p.id}"] .program-status`), 'Désactivé');
    await page.click(`.program-row[data-id="${p.id}"] .program-toggle`);
    await sleep(300);
    assert.strictEqual((await programs()).find(x => x.id === p.id).enabled, true);
  });

  await check('Tester / Arrêter depuis la liste (fondu de 5 min en cours), retour 5 s après', async () => {
    const p = (await programs()).find(x => x.name === 'Réveil semaine');
    const row = `.program-row[data-id="${p.id}"]`;
    assert.strictEqual(await page.locator(`${row} .program-play`).count(), 1, 'un seul bouton à droite');
    assert.strictEqual(await page.getAttribute(`${row} .program-play`, 'title'), 'Tester', 'programme à horaire : Tester, pas Lancer');
    assert.strictEqual(await page.locator(`${row} .rocker`).count(), 0, 'plus d\'interrupteur');
    await page.click(`${row} [data-command="test"]`);
    await sleep(400);
    assert.strictEqual((await programs()).find(x => x.id === p.id).status.running, true);
    assert.strictEqual(await page.isVisible(`${row} [data-command="stop"]`), true);
    assert.match(await page.textContent(`${row} .program-status`), /Essai en cours depuis/);
    await page.screenshot({path: `${OUT}/d-programs-running.png`, fullPage: true});
    await page.click(`${row} [data-command="stop"]`);
    await sleep(400);
    assert.strictEqual((await programs()).find(x => x.id === p.id).status.running, false);
    assert.match(await page.textContent(`${row} .program-status`), /reviennent à leur état d'avant/);
    await sleep(5200);
    assert.strictEqual((await programs()).find(x => x.id === p.id).status.test, false);
  });

  await check('Programme simple : quitter avec des modifications pose la question', async () => {
    const p = (await programs()).find(x => x.name === 'Coucher du soleil');
    const open = async () => {
      await page.click(`.program-row[data-id="${p.id}"] .program-link`);
      await sleep(300);
    };
    // Sans modification : on sort sans question.
    await open();
    await page.click('#view-simple .back');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#unsaved-confirm'), false);
    assert.strictEqual(await page.evaluate(() => location.hash), '#/programmes');
    // Modifié, « Ne pas enregistrer » : on sort, rien n'est changé.
    await open();
    await page.fill('#simple-name', 'Coucher modifié');
    await page.click('#view-simple .back');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#unsaved-confirm'), true);
    assert.match(await page.evaluate(() => location.hash), /^#\/programmes\/simple\//, 'toujours dans l\'éditeur');
    await page.screenshot({path: `${OUT}/d-simple-unsaved.png`, fullPage: true});
    await page.click('#unsaved-confirm [data-action="discard"]');
    await sleep(300);
    assert.strictEqual(await page.evaluate(() => location.hash), '#/programmes');
    assert.strictEqual((await programs()).find(x => x.id === p.id).name, 'Coucher du soleil');
    // Bouton Précédent du navigateur, puis « Enregistrer ».
    await open();
    await page.fill('#simple-name', 'Coucher enregistré');
    await page.goBack();
    await sleep(300);
    assert.strictEqual(await page.isVisible('#unsaved-confirm'), true);
    await page.click('#unsaved-confirm [data-action="save"]');
    await sleep(500);
    assert.strictEqual((await programs()).find(x => x.id === p.id).name, 'Coucher enregistré');
    assert.strictEqual(await page.evaluate(() => location.hash), '#/programmes');
    await fetch(`${BASE}/api/programs/${p.id}`, {method: 'PUT', body: JSON.stringify({...(await programs()).find(x => x.id === p.id), name: 'Coucher du soleil'})});
    await sleep(300);
  });

  await check('Supprimer (confirmation en deux temps)', async () => {
    const p = (await programs()).find(x => x.name === 'Coucher du soleil');
    await page.click(`.program-row[data-id="${p.id}"] .program-link`);
    await sleep(300);
    await page.click('#simple-delete');
    assert.strictEqual(await page.textContent('#simple-delete'), 'Confirmer la suppression');
    assert.ok((await programs()).some(x => x.id === p.id));
    await page.click('#simple-delete');
    await sleep(400);
    assert.ok(!(await programs()).some(x => x.id === p.id));
  });

  // ── Éditeur à blocs ──
  await check('Éditeur à blocs : Blockly se charge, catégories en français', async () => {
    await goto(page, BASE + '/#/programmes/blocs/nouveau');
    await page.waitForSelector('.blocklyToolbox, .blocklyToolboxDiv', {timeout: 10000});
    await sleep(500);
    const text = await page.textContent('#blocks-area');
    for (const name of ['Déclencheurs', 'Actions', 'Contrôle', 'Appareils', 'Temporalités', 'Conditions']) {
      assert.ok(text.includes(name), `catégorie ${name}`);
    }
    await page.screenshot({path: `${OUT}/e-blocks-empty.png`});
  });

  await check('Glisser un bloc depuis la boîte à outils (souris)', async () => {
    const before = await page.evaluate(() => Blockly.getMainWorkspace().getAllBlocks(false).length);
    await page.locator('div.blocklyToolboxCategory', {hasText: 'Actions'}).click();
    await sleep(400);
    const block = page.locator('.blocklyFlyout .blocklyDraggable').first();
    const box = await block.boundingBox();
    await page.mouse.move(box.x + 15, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 260, {steps: 12});
    await page.mouse.move(box.x + 140, box.y + 300, {steps: 6});
    await page.mouse.up();
    await sleep(300);
    const after = await page.evaluate(() => Blockly.getMainWorkspace().getAllBlocks(false).length);
    assert.ok(after > before, `blocs avant ${before}, après ${after}`);
  });

  await check('Erreur guidée : action sans déclencheur ni appareil', async () => {
    await page.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 20, y: 20, next: {block: {type: 'ml_power'}}}, ws);
    });
    await page.click('#blocks-save');
    await sleep(300);
    assert.match(await page.textContent('#blocks-message'), /Branche une lampe/);
  });

  await check('Ton schéma : tous les jours à 07:00, allumer en fondu, attendre 1 h, éteindre', async () => {
    await page.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      Blockly.serialization.blocks.append({
        type: 'ml_when_schedule', x: 20, y: 20,
        fields: {N: 1, TIME: '07:00'},
        next: {block: {
          type: 'ml_power', fields: {ACTION: 'on', FADE: 15, FADE_UNIT: '60'},
          inputs: {TARGETS: {block: {type: 'ml_lamp', fields: {LAMP: 'demo-plafonnier'}}}},
          next: {block: {
            type: 'ml_wait', inputs: {UNTIL: {block: {type: 'ml_duration', fields: {N: 1, UNIT: '3600'}}}},
            next: {block: {type: 'ml_power', fields: {ACTION: 'off'}, inputs: {TARGETS: {block: {type: 'ml_lamp', fields: {LAMP: 'demo-plafonnier'}}}}}},
          }},
        }},
      }, ws);
    });
    await page.fill('#blocks-name', 'Matin');
    await page.screenshot({path: `${OUT}/f-blocks-schema.png`});
    await page.click('#blocks-save');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Matin');
    assert.ok(p, 'programme enregistré');
    assert.deepStrictEqual(p.scripts[0].trigger, {type: 'every', n: 1, unit: 'days', time: '07:00', days: []});
    assert.deepStrictEqual(p.scripts[0].steps.map(s => s.type), ['power', 'wait', 'power']);
    assert.deepStrictEqual([p.scripts[0].steps[0].fade, p.scripts[0].steps[1].until], [900, {type: 'duration', seconds: 3600}]);
    assert.strictEqual(p.editor, 'blocks');
    assert.ok(p.workspace);
  });

  await check('Rouvrir le programme à blocs : blocs restaurés', async () => {
    const p = (await programs()).find(x => x.name === 'Matin');
    await goto(page, `${BASE}/#/programmes/blocs/${p.id}`);
    await page.waitForSelector('.blocklyToolbox, .blocklyToolboxDiv', {timeout: 10000});
    await sleep(500);
    const count = await page.evaluate(() => Blockly.getMainWorkspace().getAllBlocks(false).length);
    assert.strictEqual(count, 7);
    assert.strictEqual(await page.inputValue('#blocks-name'), 'Matin');
  });

  await check('« Pendant » refait en blocs : mémoriser, couleur, attendre signal (max), restaurer, puis exécution', async () => {
    await goto(page, BASE + '/#/programmes/blocs/nouveau');
    await page.waitForSelector('.blocklyToolbox, .blocklyToolboxDiv', {timeout: 10000});
    await sleep(300);
    await page.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      Blockly.serialization.blocks.append({
        type: 'ml_when_manual', x: 20, y: 20,
        next: {block: {
          type: 'ml_save', inputs: {TARGETS: {block: {type: 'ml_all'}}},
          next: {block: {
            type: 'ml_look', fields: {LOOK: {mode: 'colour', h: 0, s: 100, v: 100}}, inputs: {TARGETS: {block: {type: 'ml_all'}}},
            next: {block: {
              type: 'ml_wait_max',
              inputs: {UNTIL: {block: {type: 'ml_signal_received', fields: {NAME: 'fin'}}}, MAX: {block: {type: 'ml_duration', fields: {N: 2, UNIT: '1'}}}},
              next: {block: {type: 'ml_restore'}},
            }},
          }},
        }},
      }, ws);
    });
    await page.fill('#blocks-name', 'Alerte rouge');
    await page.screenshot({path: `${OUT}/g-blocks-pendant.png`});
    await page.click('#blocks-save');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Alerte rouge');
    assert.deepStrictEqual(p.scripts[0].steps[2], {type: 'wait', until: {type: 'cond', cond: {type: 'signal', name: 'fin'}}, timeout: 2});
    const before = await api('demo-lampe');
    await fetch(`${BASE}/api/programs/${p.id}/start`, {method: 'POST'});
    await sleep(500);
    assert.deepStrictEqual([(await api('demo-lampe')).mode, (await api('demo-lampe')).color.h], ['colour', 0]);
    await sleep(2200);
    const after = await api('demo-lampe');
    assert.deepStrictEqual([after.mode, after.on], [before.mode, before.on]);
  });

  await check('Quitter avec des modifications non enregistrées : avertissement', async () => {
    const p = (await programs()).find(x => x.name === 'Matin');
    await goto(page, `${BASE}/#/programmes/blocs/${p.id}`);
    await page.waitForSelector('.blocklyToolbox, .blocklyToolboxDiv', {timeout: 10000});
    await sleep(400);
    await page.fill('#blocks-name', 'Matin modifié');
    await page.click('#blocks-back');
    await sleep(200);
    assert.match(page.url(), /blocs/);
    assert.match(await page.textContent('#blocks-message'), /non enregistrées/);
    await page.click('#blocks-back');
    await sleep(300);
    assert.match(page.url(), /#\/programmes$/);
  });

  // ─── v0.4 (mobile, appareil en UTC, hub en Europe/Paris) ───

  await check('v0.4 Heure sur 24 h : deux cases, « 6 » puis « 45 » → 06:45, ↑ sur 23 → 00, 25 h refusé', async () => {
    await goto(page, BASE + '/#/programmes/simple/nouveau');
    await sleep(500);
    assert.strictEqual(await page.locator('#view-simple input[type="time"]').count(), 0);
    await page.click('#alarm-hour');
    await page.keyboard.type('6');
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'alarm-minute');
    await page.keyboard.type('45');
    assert.deepStrictEqual([await page.inputValue('#alarm-hour'), await page.inputValue('#alarm-minute')], ['06', '45']);
    await page.fill('#alarm-hour', '23');
    await page.focus('#alarm-hour');
    await page.keyboard.press('ArrowUp');
    assert.strictEqual(await page.inputValue('#alarm-hour'), '00');
    await page.fill('#alarm-hour', '25');
    await page.click('#simple-form button[type="submit"]');
    await sleep(200);
    assert.match(await page.textContent('#simple-error'), /heures de 0 à 23/);
  });

  await check('v0.4 Aperçu de l\'alarme à l\'heure du hub (07:00 Paris, même sur un appareil réglé en UTC)', async () => {
    await page.fill('#alarm-hour', '07');
    await page.fill('#alarm-minute', '00');
    await sleep(700);
    const text = norm(await page.textContent('#simple-preview'));
    assert.match(text, /^Prochaine exécution : (aujourd'hui|demain|\S+ \d+ \S+) à 07:00$/, text);
  });

  await check('v0.4 Simple « Mode / couleur » : curseurs Blanc en kelvins (plage 2 700–6 500) → étape blanc', async () => {
    await goto(page, BASE + '/#/programmes/simple/nouveau');
    await sleep(500);
    await page.fill('#alarm-hour', '21');
    await page.fill('#alarm-minute', '30');
    await page.check('#alarm-repeat input[name="alarm-w1"][value="6"]');
    await page.click('label.segment:has(input[name="simple-action"][value="look"])');
    assert.ok(await page.isVisible('#simple-look .look-editor'));
    const kelvin = page.locator('#simple-look .control', {hasText: 'Température'}).locator('input.number');
    assert.deepStrictEqual([await kelvin.getAttribute('min'), await kelvin.getAttribute('max')], ['2700', '6500']);
    await kelvin.fill('2000');
    await kelvin.press('Enter');
    assert.strictEqual(await kelvin.inputValue(), '2700', 'valeur ramenée dans la plage');
    await kelvin.fill('4000');
    await kelvin.press('Enter');
    await page.locator('#simple-look .control', {hasText: 'Intensité'}).first().locator('input.slider').fill('35');
    await page.fill('#simple-name', 'Soirée lecture');
    await page.screenshot({path: `${OUT}/k-simple-look-white.png`, fullPage: true});
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const p = (await programs()).find(x => x.name === 'Soirée lecture');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'white', targets: ['*'], brightness: 35, kelvin: 4000, fade: 0});
    assert.match(norm(await page.textContent(`.program-row[data-id="${p.id}"] .program-summary`)), /^Sam\. à 21:30 : blanc 35 %, 4 000 K sur toutes les lampes$/);
  });

  await check('v0.4 Fondu personnalisé : 2 min → 120 s, rouvert tel quel, plus de 6 h refusé', async () => {
    await goto(page, BASE + '/#/programmes/simple/nouveau');
    await sleep(500);
    await page.click('label.segment:has(input[value="timer"])');
    await page.selectOption('#simple-fade', 'custom');
    assert.ok(await page.isVisible('#simple-fade-custom'));
    assert.deepStrictEqual([await page.inputValue('#simple-fade-value'), await page.inputValue('#simple-fade-unit')], ['2', '60']);
    await page.fill('#simple-name', 'Fondu perso');
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const p = (await programs()).find(x => x.name === 'Fondu perso');
    assert.strictEqual(p.scripts[0].steps[0].fade, 120);
    assert.match(await page.textContent(`.program-row[data-id="${p.id}"] .program-summary`), /fondu de 2 min$/);
    await page.click(`.program-row[data-id="${p.id}"] .program-link`);
    await sleep(300);
    assert.deepStrictEqual([await page.inputValue('#simple-fade'), await page.inputValue('#simple-fade-value'), await page.inputValue('#simple-fade-unit')], ['custom', '2', '60']);
    await page.fill('#simple-fade-value', '7');
    await page.selectOption('#simple-fade-unit', '3600');
    await page.click('#simple-form button[type="submit"]');
    await sleep(200);
    assert.match(await page.textContent('#simple-error'), /6 heures/);
  });

  await check('v0.4 Soleil : heure du coucher et de l\'exécution affichées, calculées par le hub', async () => {
    await goto(page, BASE + '/#/programmes/simple/nouveau');
    await sleep(500);
    await page.click('label.segment:has(input[value="sun"])');
    await page.click('label.segment:has(input[value="sunset"])');
    await page.fill('#sun-offset', '30');
    await page.click('label.segment:has(input[name="sun-direction"][value="-1"])');
    await sleep(700);
    const text = norm(await page.textContent('#simple-preview'));
    const r = await preview({type: 'sun', event: 'sunset', offset: -30, days: [1, 2, 3, 4, 5, 6, 7]});
    assert.ok(text.startsWith('Coucher du soleil ') && text.includes(`à ${paris(r.base)}`) && text.endsWith(`exécution à ${paris(r.nextRun)}`), text);
    assert.strictEqual(await page.locator('#sun-repeat input[name="sun-w1"]:checked').count(), 7, 'tous les jours par défaut');
    assert.ok(await page.isHidden('#sun-date-field'));
  });

  await check('v0.4 Soleil à un jour précis (jj/mm/aaaa), date impossible ou passée refusée', async () => {
    for (const input of await page.$$('#sun-repeat input[name="sun-w1"]:checked')) await input.uncheck();
    assert.ok(await page.isVisible('#sun-date-field'));
    const parts = page.locator('#sun-date .date-part');
    await parts.nth(0).fill('31');
    await parts.nth(1).fill('02');
    await parts.nth(2).fill('2027');
    await sleep(600);
    assert.match(await page.textContent('#simple-preview'), /Date incomplète ou impossible/);
    await parts.nth(0).fill('01');
    await parts.nth(1).fill('01');
    await parts.nth(2).fill('2020');
    await page.click('#simple-form button[type="submit"]');
    await sleep(300);
    assert.match(await page.textContent('#simple-error'), /déjà passée/);
    await parts.nth(0).fill('15');
    await parts.nth(1).fill('06');
    await parts.nth(2).fill('2027');
    await sleep(700);
    assert.match(norm(await page.textContent('#simple-preview')), /^Coucher du soleil \S+ 15 juin à 2\d:\d\d · exécution à 2\d:\d\d$/);
    await page.fill('#simple-name', 'Solstice');
    await page.screenshot({path: `${OUT}/l-simple-sun-date.png`, fullPage: true});
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const p = (await programs()).find(x => x.name === 'Solstice');
    assert.deepStrictEqual(p.scripts[0].trigger, {type: 'sun', event: 'sunset', offset: -30, days: [], date: '2027-06-15'});
    assert.strictEqual(await page.textContent(`.program-row[data-id="${p.id}"] .program-summary`), 'Le 15/06/2027, 30 min avant le coucher du soleil : allumer toutes les lampes');
  });

  await check('v0.4 Soleil sans jour ni date : une seule fois, à la prochaine occurrence', async () => {
    await goto(page, BASE + '/#/programmes/simple/nouveau');
    await sleep(500);
    await page.click('label.segment:has(input[value="sun"])');
    await page.click('label.segment:has(input[value="sunrise"])');
    for (const input of await page.$$('#sun-repeat input[name="sun-w1"]:checked')) await input.uncheck();
    await page.fill('#simple-name', 'Prochain lever');
    await page.click('#simple-form button[type="submit"]');
    await sleep(400);
    const p = (await programs()).find(x => x.name === 'Prochain lever');
    assert.deepStrictEqual(p.scripts[0].trigger, {type: 'sun', event: 'sunrise', offset: 0, days: [], once: true});
    assert.strictEqual(await page.textContent(`.program-row[data-id="${p.id}"] .program-summary`), 'Au prochain lever du soleil : allumer toutes les lampes');
    assert.ok(p.status.nextRun);
  });

  await check('v0.4 Programmes simples de la v0.3 rouverts : favori → réglage prérempli, soleil → tous les jours', async () => {
    const base = {timer: {hours: 0, minutes: 30}, alarm: {time: '08:00', days: [1], date: ''}, lamps: ['*'], fade: 0};
    const old = await (await fetch(BASE + '/api/programs', {method: 'POST', body: JSON.stringify({
      name: 'Ancien favori', editor: 'simple',
      simple: {...base, kind: 'alarm', sun: {event: 'sunset', offset: 0, direction: -1, days: []}, action: 'favorite', favorite: `colour:${favColour.id}`},
      scripts: [{trigger: {type: 'every', n: 1, unit: 'weeks', time: '08:00', days: [1]}, steps: [{type: 'favorite', targets: ['*'], mode: 'colour', id: favColour.id, fade: 0}]}],
    })})).json();
    await goto(page, `${BASE}/#/programmes/simple/${old.id}`);
    await sleep(600);
    assert.ok(await page.isChecked('input[name="simple-action"][value="look"]'));
    assert.ok(await page.isChecked('#simple-look input[value="colour"]'));
    assert.strictEqual(await page.locator('#simple-look .control', {hasText: 'Teinte'}).locator('input.number').inputValue(), '200');
    const sun = await (await fetch(BASE + '/api/programs', {method: 'POST', body: JSON.stringify({
      name: 'Ancien soleil', editor: 'simple',
      simple: {...base, kind: 'sun', sun: {event: 'sunrise', offset: 10, direction: 1, days: []}, action: 'on', favorite: null},
      scripts: [{trigger: {type: 'sun', event: 'sunrise', offset: 10, days: []}, steps: [{type: 'power', on: true, targets: ['*'], fade: 0}]}],
    })})).json();
    await goto(page, `${BASE}/#/programmes/simple/${sun.id}`);
    await sleep(600);
    assert.strictEqual(await page.locator('#sun-repeat input[name="sun-w1"]:checked').count(), 7);
    assert.ok(await page.isHidden('#sun-date-field'));
    await goto(page, BASE + '/#/programmes');
    await sleep(300);
  });

  await page.screenshot({path: `${OUT}/h-programs-list.png`, fullPage: true});

  // Bureau
  const desk = await browser.newContext({locale: 'fr-FR', viewport: {width: 1280, height: 800}, colorScheme: 'dark', permissions: ['microphone']});
  const d = await desk.newPage();
  d.on('pageerror', e => errors.push('pageerror(bureau): ' + e.message));
  const p = (await programs()).find(x => x.name === 'Alerte rouge');
  await goto(d, `${BASE}/#/programmes/blocs/${p.id}`);
  await d.waitForSelector('.blocklyToolbox, .blocklyToolboxDiv', {timeout: 10000});
  await d.locator('div.blocklyToolboxCategory', {hasText: 'Contrôle'}).click();
  await sleep(600);
  await d.screenshot({path: `${OUT}/i-blocks-desktop.png`});
  await d.goto(BASE + '/');
  await d.waitForSelector('.lamp-row');
  await sleep(300);
  await d.screenshot({path: `${OUT}/j-list-desktop.png`, fullPage: true});

  // ─── v0.4 éditeur à blocs (bureau) ───
  const openBlocks = async (path = 'nouveau') => {
    await goto(d, `${BASE}/#/programmes/blocs/${path}`);
    await d.waitForSelector('div.blocklyToolboxCategory', {timeout: 10000});
    await sleep(500);
  };

  await check('v0.4 Blocs : « Mettre … en » blanc et couleur dans Actions, signal « évènement »', async () => {
    await openBlocks();
    await d.locator('div.blocklyToolboxCategory', {hasText: 'Actions'}).click();
    await sleep(500);
    const texts = (await d.locator('.blocklyFlyout .blocklyEditableField').allTextContents()).map(norm);
    assert.ok(texts.includes('blanc 70 % · 3 000 K') && texts.includes('couleur 275° · 100 %'), JSON.stringify(texts));
    assert.ok(texts.includes('évènement'), JSON.stringify(texts));
    assert.ok(!texts.some(t => t.includes('soirée')));
  });

  await check('v0.4 Blocs : ouvrir le menu latéral décale la vue au lieu de cacher les blocs', async () => {
    await openBlocks();
    const leftOf = () => d.evaluate(() => Blockly.getMainWorkspace().getTopBlocks()[0].getSvgRoot().getBoundingClientRect().left);
    const before = await leftOf();
    await d.locator('div.blocklyToolboxCategory', {hasText: 'Contrôle'}).click();
    await sleep(600);
    const covered = await d.evaluate(() => {
      const toolbox = Blockly.getMainWorkspace().getToolbox();
      return document.getElementById('blocks-area').getBoundingClientRect().left + toolbox.getWidth() + toolbox.getFlyout().getWidth();
    });
    const after = await leftOf();
    assert.ok(before < covered, `le bloc (${before}) était sous le menu (${covered})`);
    assert.ok(after >= covered, `bloc à ${after}, menu jusqu'à ${covered}`);
    await d.screenshot({path: `${OUT}/m-blocks-flyout-shift.png`});
  });

  await check('Blocs : la bulle de réglage reste sous la barre du haut et défile à la molette', async () => {
    await openBlocks();
    const height = d.viewportSize().height;
    await d.evaluate(y => {
      const ws = Blockly.getMainWorkspace();
      ws.getToolbox().clearSelection();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 60, y, next: {block: {
        type: 'ml_look', fields: {LOOK: {mode: 'white', brightness: 70, kelvin: 3000}}, inputs: {TARGETS: {block: {type: 'ml_all'}}},
      }}}, ws);
    }, Math.round(height * 0.55));
    await sleep(300);
    await d.locator('svg.blocklySvg .blocklyEditableField', {hasText: 'blanc 70'}).first().click();
    await sleep(400);
    const placed = () => d.evaluate(() => {
      const bar = document.querySelector('.blocks-top').getBoundingClientRect().bottom;
      const popup = document.querySelector('.blocklyDropDownDiv').getBoundingClientRect();
      const modes = document.querySelector('.look-popup .segmented').getBoundingClientRect();
      return {bar, top: popup.top, bottom: popup.bottom, modes: modes.top, height: innerHeight};
    });
    for (const mode of ['Blanc', 'Effets', 'Musique', 'Coloré']) {
      await d.locator('.look-popup .segment', {hasText: mode}).click(); // cliquable : pas sous la barre
      await sleep(350);
      const at = await placed();
      assert.ok(at.top >= at.bar && at.modes >= at.bar, `${mode} : bulle sous la barre ${JSON.stringify(at)}`);
      assert.ok(at.bottom <= at.height, `${mode} : bulle dans la fenêtre ${JSON.stringify(at)}`);
    }
    await d.locator('.look-popup .segment', {hasText: 'Effets'}).click();
    await sleep(350);
    const box = await d.locator('.look-popup').boundingBox();
    await d.mouse.move(box.x + 40, box.y + 120);
    await d.mouse.wheel(0, 240);
    await sleep(200);
    assert.ok(await d.evaluate(() => Blockly.DropDownDiv.getContentDiv().scrollTop) > 0, 'la molette fait défiler la bulle');
    await d.screenshot({path: `${OUT}/n-blocks-look-placed.png`});
    await d.keyboard.press('Escape');
  });

  await check('v0.4 Blocs : bulle de réglage (Blanc/Coloré, favori, curseurs), Échap, un seul « Annuler »', async () => {
    await openBlocks();
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 60, y: 40, next: {block: {
        type: 'ml_look', fields: {LOOK: {mode: 'white', brightness: 70, kelvin: 3000}}, inputs: {TARGETS: {block: {type: 'ml_all'}}},
      }}}, ws);
    });
    await sleep(300);
    await d.locator('.blocklyEditableField', {hasText: 'blanc 70'}).first().click();
    await sleep(400);
    assert.ok(await d.isVisible('.look-popup'));
    await d.screenshot({path: `${OUT}/n-blocks-look-white.png`});
    await d.locator('.look-popup .segment', {hasText: 'Coloré'}).click();
    await d.locator('.look-popup .look-favorites-list .favorite:not(.is-suggestion)').first().click();
    const hue = d.locator('.look-popup .control', {hasText: 'Teinte'}).locator('input.number');
    await hue.fill('120');
    await hue.press('Enter');
    await sleep(200);
    assert.ok(await d.isVisible('.look-popup'), 'la bulle reste ouverte pendant le réglage');
    await d.screenshot({path: `${OUT}/o-blocks-look-colour.png`});
    await d.keyboard.press('Escape');
    await sleep(300);
    assert.ok(!(await d.isVisible('.look-popup')));
    const look = () => d.evaluate(() => Blockly.getMainWorkspace().getAllBlocks().find(b => b.type === 'ml_look').getFieldValue('LOOK'));
    assert.deepStrictEqual(await look(), {mode: 'colour', h: 120, s: 90, v: 80});
    assert.strictEqual(await d.evaluate(() => Blockly.getMainWorkspace().getAllBlocks().length), 3, 'Échap ne supprime rien');
    await d.evaluate(() => Blockly.getMainWorkspace().undo(false));
    assert.deepStrictEqual(await look(), {mode: 'white', brightness: 70, kelvin: 3000});
    await d.evaluate(() => Blockly.getMainWorkspace().undo(true));
    assert.deepStrictEqual(await look(), {mode: 'colour', h: 120, s: 90, v: 80});
    await d.fill('#blocks-name', 'Bulle');
    await d.click('#blocks-save');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Bulle');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'colour', targets: ['*'], fade: 0, h: 120, s: 90, v: 80});
  });

  await check('v0.4 Blocs : favoris blanc et couleur en pastilles → étape favori', async () => {
    await openBlocks();
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 60, y: 40, next: {block: {type: 'ml_favorite', inputs: {TARGETS: {block: {type: 'ml_all'}}}}}}, ws);
    });
    await sleep(300);
    await d.locator('.blocklyEditableField', {hasText: 'choisir un favori'}).first().click();
    await sleep(400);
    const alts = await d.locator('.blocklyDropDownDiv .blocklyMenuItem img').evaluateAll(imgs => imgs.map(img => img.alt));
    assert.ok(alts.some(a => /^Blanc 40 % · \d\s?\d{3} K$/.test(a)) && alts.includes('Couleur 200° · 80 %'), JSON.stringify(alts));
    await d.screenshot({path: `${OUT}/p-blocks-favorites.png`});
    await d.locator('.blocklyDropDownDiv .blocklyMenuItem', {has: d.locator('img[alt="Couleur 200° · 80 %"]')}).click();
    await sleep(200);
    await d.fill('#blocks-name', 'Favori bloc');
    await d.click('#blocks-save');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Favori bloc');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'favorite', targets: ['*'], mode: 'colour', id: favColour.id, fade: 0});
  });

  await check('v0.4 Programme à blocs de la v0.3 : blocs blanc / couleur convertis, scripts identiques', async () => {
    const scripts = [{trigger: {type: 'manual'}, steps: [
      {type: 'white', targets: ['*'], brightness: 55, kelvin: 4200, fade: 3},
      {type: 'colour', targets: ['demo-lampe'], h: 30, s: 80, v: 60, fade: 0},
    ]}];
    const workspace = {blocks: {languageVersion: 0, blocks: [{type: 'ml_when_manual', id: 't1', x: 60, y: 40, next: {block: {
      type: 'ml_white', id: 'w1', fields: {BRIGHTNESS: 55, KELVIN: 4200, FADE: 3, FADE_UNIT: '1'}, inputs: {TARGETS: {block: {type: 'ml_all', id: 'a1'}}},
      next: {block: {type: 'ml_colour', id: 'c1', fields: {H: 30, S: 80, V: 60, FADE: 0, FADE_UNIT: '1'}, inputs: {TARGETS: {block: {type: 'ml_lamp', id: 'l1', fields: {LAMP: 'demo-lampe'}}}}}},
    }}}]}};
    const old = await (await fetch(BASE + '/api/programs', {method: 'POST', body: JSON.stringify({name: 'Ancien blocs', editor: 'blocks', workspace, scripts})})).json();
    await openBlocks(old.id);
    assert.ok(await d.isHidden('#blocks-message'), await d.textContent('#blocks-message'));
    const looks = await d.evaluate(() => Blockly.getMainWorkspace().getAllBlocks(true).filter(b => b.type === 'ml_look').map(b => b.getFieldValue('LOOK')));
    assert.deepStrictEqual(looks, [{mode: 'white', brightness: 55, kelvin: 4200}, {mode: 'colour', h: 30, s: 80, v: 60}]);
    await d.click('#blocks-save');
    await sleep(500);
    const saved = (await programs()).find(x => x.id === old.id);
    assert.deepStrictEqual(saved.scripts, scripts);
  });

  await check('v0.4 Thème clair : formulaire simple et bulle de réglage', async () => {
    const light = await browser.newContext({locale: 'fr-FR', viewport: {width: 390, height: 844}, colorScheme: 'light'});
    const lp = await light.newPage();
    lp.on('pageerror', e => errors.push('pageerror(clair): ' + e.message));
    await goto(lp, BASE + '/#/programmes/simple/nouveau');
    await sleep(600);
    await lp.click('label.segment:has(input[name="simple-action"][value="look"])');
    await lp.click('#simple-look .segment:has(input[value="colour"])');
    await lp.screenshot({path: `${OUT}/q-simple-light.png`, fullPage: true});
    await light.close();
  });

  // ─── v0.5 : mode Musique (bureau, localhost : capture possible) ───
  const light = async id => (await getJson('/api/lights')).find(l => l.id === id);
  const openLamp = async id => {
    await d.goto(`${BASE}/#/lampe/${id}`);
    await d.waitForSelector('#detail-name');
    await sleep(500);
  };

  await check('v0.5 Fiche lampe : Blanc · Coloré · Musique ; onglet Musique → panneau seul, ambiance choisie → Musique', async () => {
    await openLamp('demo-plafonnier');
    // « Effets » n'est proposé que pour la Cololight : caché pour une ampoule classique.
    const segments = await d.locator('#controls .mode-switch .segment:not([hidden]) span').allTextContents();
    assert.deepStrictEqual(segments, ['Blanc', 'Coloré', 'Musique']);
    const before = await light('demo-plafonnier');
    await d.click('#controls .mode-switch .segment:has(input[value="music"])');
    await sleep(500);
    assert.ok(await d.isVisible('#panel-music'));
    // L'onglet ne fait que montrer le panneau : la lampe n'a pas bougé, aucune ambiance cochée.
    assert.deepStrictEqual(await light('demo-plafonnier'), before, 'onglet seul : rien envoyé');
    assert.strictEqual(await d.locator('input[name="ambiance"]:checked').count(), 0);
    await d.click('.ambiance:has(input[value="slow"])');
    await sleep(400);
    assert.strictEqual((await light('demo-plafonnier')).music.ambiance, 'slow');
    assert.match(await d.textContent('#music-status'), /Aucun son capté/);
    assert.ok(await d.isVisible('#capture-toggle'), 'bouton de capture sur localhost');
    assert.strictEqual(norm(await d.textContent('#detail-status')), 'Musique, ambiance lente, en attente du son');
  });

  await check('v0.5 Capture (son de test du navigateur) : la lampe suit, puis retrouve sa lumière à l\'arrêt', async () => {
    const before = await light('demo-plafonnier');
    await d.click('#capture-toggle');
    await sleep(2500);
    assert.match(await d.textContent('#music-status'), /Son capté depuis ce PC/);
    assert.ok(await d.isVisible('#capture-source-field'));
    const seen = new Set();
    for (let i = 0; i < 10; i++) {
      const l = await light('demo-plafonnier');
      if (l.mode === 'colour') seen.add(`${l.color.h}/${l.color.v}`);
      await sleep(200);
    }
    assert.ok(seen.size >= 3, `couleurs : ${[...seen].join(' ')}`);
    assert.strictEqual((await light('demo-plafonnier')).music.playing, true);
    const status = (await getJson('/api/music')).status;
    assert.ok(status.capturing && status.frameRate > 30, JSON.stringify(status).slice(0, 120));
    await d.screenshot({path: `${OUT}/r-music-panel.png`, fullPage: true});
    const stats = await getJson(`/api/music/stats?since=${Date.now() - 3000}`);
    assert.ok(stats.seconds >= 1 && stats.average > 30 && stats.longestGap < 500, JSON.stringify(stats));
    await d.click('#capture-toggle');
    await sleep(2500);
    const after = await light('demo-plafonnier');
    assert.deepStrictEqual([after.mode, after.brightness, after.temperature, after.music.playing], [before.mode, before.brightness, before.temperature, false]);
  });

  await check('v0.5 Éteindre une lampe en Musique la garde en Musique ; un blanc choisi la fait quitter', async () => {
    await d.click('#detail-power');
    await sleep(400);
    let l = await light('demo-plafonnier');
    assert.deepStrictEqual([l.on, l.music?.userOff], [false, true]);
    assert.strictEqual(norm(await d.textContent('#detail-status')), 'Éteinte, en mode Musique');
    await d.click('#detail-power');
    await sleep(400);
    // L'onglet Blanc se parcourt sans quitter la Musique ; un blanc choisi la fait quitter.
    await d.click('#controls .mode-switch .segment:has(input[value="white"])');
    await sleep(400);
    assert.ok(await d.isVisible('#panel-white'));
    assert.ok((await light('demo-plafonnier')).music, 'toujours en Musique');
    await d.click('#favorites-white .favorite.is-suggestion >> nth=2');
    await sleep(400);
    l = await light('demo-plafonnier');
    assert.deepStrictEqual([l.music, l.mode, l.on], [null, 'white', true]);
  });

  await check('Capture : le bouton suit l\'état (« Arrêter la capture » ↔ « Capter le son de ce PC »), lampe hors Musique', async () => {
    assert.strictEqual((await light('demo-plafonnier')).music, null, 'lampe hors Musique');
    await d.click('#controls .mode-switch .segment:has(input[value="music"])');
    await sleep(300);
    assert.strictEqual(norm(await d.textContent('#capture-toggle')), 'Capter le son de ce PC');
    await d.click('#capture-toggle');
    await sleep(2000);
    assert.strictEqual(norm(await d.textContent('#capture-toggle')), 'Arrêter la capture');
    await d.click('#capture-toggle');
    await sleep(600);
    assert.strictEqual(norm(await d.textContent('#capture-toggle')), 'Capter le son de ce PC', 'bouton remis après l\'arrêt');
    assert.strictEqual((await light('demo-plafonnier')).music, null, 'la capture ne fait pas entrer en Musique');
  });

  await check('v0.6.1 Essai de vitesse (DP 24) : 5 paliers de 2 à 10, vitesse en gros, « Ça saccade », résumé à copier', async () => {
    await d.click('#controls .mode-switch .segment:has(input[value="music"])');
    await sleep(300);
    await d.click('.ambiance:has(input[value="pulse"])');
    await sleep(400);
    await d.click('#music-tests > summary');
    assert.ok(await d.isVisible('.music-warning'), 'avertissement photosensibilité');
    // Essai complet sans « Ça saccade » : fluide jusqu'au bout.
    await d.click('#test-start');
    await sleep(500);
    assert.ok(await d.isVisible('#test-live'));
    assert.ok(await d.isHidden('#test-start'));
    assert.strictEqual(await d.textContent('#test-speed'), '2');
    assert.match(norm(await d.textContent('#test-step')), /palier 1 sur 5/);
    await d.screenshot({path: `${OUT}/s-music-test-live.png`, fullPage: true});
    await d.waitForSelector('#test-start:not([hidden])', {timeout: 25000});
    await sleep(300);
    assert.ok(await d.isHidden('#test-live'));
    assert.match(norm(await d.textContent('#test-outcome')), /fluide jusqu'au bout \(10 changements par seconde\)/);
    let summary = await d.inputValue('#music-summary');
    assert.match(summary, /^OmniLight v\d+\.\d+\.\d+(-[\w.]+)? — essais musique/);
    assert.match(summary, /Essai Couleur \(DP 24\) : 2\/s \(envoyé 2\/s, confirmé 2\/s, \d+ ms\)/);
    assert.match(summary, /10\/s \(envoyé/);
    assert.match(summary, /Observation : fluide jusqu'à 10\/s/);
    assert.match(await d.evaluate(() => getComputedStyle(document.getElementById('music-summary')).fontFamily), /monospace/);

    // Nouvel essai, « Ça saccade » au 3e palier (6/s, touché bien après le changement) → 4/s retenu.
    await d.click('#test-start');
    await d.waitForFunction(() => document.getElementById('test-speed').textContent === '6', null, {timeout: 12000});
    await sleep(1200);
    await d.click('#test-stutter');
    await d.waitForSelector('#test-start:not([hidden])', {timeout: 5000});
    await sleep(300);
    assert.match(norm(await d.textContent('#test-outcome')), /fluide jusqu'à 4 changements par seconde/);
    summary = await d.inputValue('#music-summary');
    assert.match(summary, /Essai Couleur \(DP 24\) \(arrêté\)/);
    assert.match(summary, /Observation : fluide jusqu'à 4\/s/);

    const rates = await d.locator('#music-rate option').evaluateAll(options => options.map(option => option.value));
    assert.deepStrictEqual(rates, ['2', '4', '6', '8', '10']);
    await d.selectOption('#music-rate', '8');
    await sleep(300);
    assert.strictEqual((await light('demo-plafonnier')).music.rate, 8);
    assert.match(await d.inputValue('#music-summary'), /envoi Couleur \(DP 24\), 8\/s max/);
    await d.screenshot({path: `${OUT}/s-music-tests.png`, fullPage: true});
    await fetch(`${BASE}/api/music/lamps/demo-plafonnier`, {method: 'DELETE'});
  });

  await check('v0.5 Musique dans les programmes : mode simplifié (sans fondu) et bloc « Mettre … en »', async () => {
    await goto(d, BASE + '/#/programmes/simple/nouveau');
    await sleep(600);
    await d.click('label.segment:has(input[name="simple-action"][value="look"])');
    await d.click('#simple-look .segment:has(input[value="music"])');
    await d.click('#simple-look .ambiance:has(input[value="spectrum"])');
    assert.ok(await d.isHidden('#simple-fade-field'), 'pas de fondu pour la musique');
    await d.fill('#simple-name', 'Musique du soir');
    await d.click('#simple-form button[type="submit"]');
    await sleep(500);
    let p = (await programs()).find(x => x.name === 'Musique du soir');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'music', targets: ['*'], ambiance: 'spectrum'});
    assert.match(await d.textContent(`.program-row[data-id="${p.id}"] .program-summary`), /musique \(couleurs qui suivent le spectre\) sur toutes les lampes$/);

    await openBlocks();
    await d.locator('div.blocklyToolboxCategory', {hasText: 'Actions'}).click();
    await sleep(500);
    const texts = (await d.locator('.blocklyFlyout .blocklyEditableField').allTextContents()).map(norm);
    assert.ok(texts.includes('musique · pulsation sur les basses'), JSON.stringify(texts));
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.getToolbox().clearSelection();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 60, y: 40, next: {block: {
        type: 'ml_look', fields: {LOOK: {mode: 'white', brightness: 70, kelvin: 3000}}, inputs: {TARGETS: {block: {type: 'ml_all'}}},
      }}}, ws);
    });
    await sleep(400);
    await d.locator('svg.blocklySvg .blocklyEditableField', {hasText: 'blanc 70'}).first().click();
    await sleep(300);
    await d.locator('.look-popup .segment', {hasText: 'Musique'}).click();
    await d.locator('.look-popup .ambiance', {hasText: 'Ambiance lente'}).click();
    await sleep(200);
    await d.screenshot({path: `${OUT}/t-blocks-music.png`});
    await d.keyboard.press('Escape');
    await d.fill('#blocks-name', 'Musique blocs');
    await d.click('#blocks-save');
    await sleep(500);
    p = (await programs()).find(x => x.name === 'Musique blocs');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'music', targets: ['*'], ambiance: 'slow'});
  });

  await check('v0.7.2 Programmes et Cololight : effets, dessins et effets musicaux en mode simplifié et en blocs', async () => {
    await goto(d, BASE + '/#/programmes/simple/nouveau');
    await sleep(600);
    await d.click('label.segment:has(input[name="simple-action"][value="look"])');
    assert.deepStrictEqual(await d.locator('#simple-look .look-mode .segment').allTextContents(), ['Blanc', 'Coloré', 'Effets', 'Musique']);
    await d.click('#simple-look .segment:has(input[value="effect"])');
    assert.ok(await d.isHidden('#simple-fade-field'), 'pas de fondu pour un effet');
    assert.deepStrictEqual(await d.locator('#simple-look .look-effects .look-label').allTextContents(), ['Statiques', 'Animés']);
    const names = await d.locator('#simple-look .look-effects .ambiance-name').allTextContents();
    for (const name of ['Soleil couchant', 'My drawing', 'Lever de soleil', 'Tour de piste', 'My animation']) assert.ok(names.includes(name), name);
    // Pas d'édition d'effet ici (seulement le choix).
    assert.strictEqual(await d.locator('#simple-look .creation-edit, #simple-look .ambiance-edit').count(), 0);
    await d.click('#simple-look .look-effects .ambiance:has-text("Lever de soleil")');
    await d.fill('#simple-name', 'Réveil Cololight');
    await d.click('#simple-form button[type="submit"]');
    await sleep(500);
    let p = (await programs()).find(x => x.name === 'Réveil Cololight');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'effect', targets: ['*'], effect: 'sunrise'});
    assert.match(await d.textContent(`.program-row[data-id="${p.id}"] .program-summary`), /effet « Lever de soleil » sur toutes les lampes$/);

    // Effet musical de la Cololight dans la Musique.
    await goto(d, BASE + '/#/programmes/simple/nouveau');
    await sleep(600);
    await d.click('label.segment:has(input[name="simple-action"][value="look"])');
    await d.click('#simple-look .segment:has(input[value="music"])');
    await d.click('#simple-look .ambiance:has(input[value="cl-spread"])');
    await d.fill('#simple-name', 'Spectre Cololight');
    await d.click('#simple-form button[type="submit"]');
    await sleep(500);
    p = (await programs()).find(x => x.name === 'Spectre Cololight');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'music', targets: ['*'], ambiance: 'cl-spread'});

    // Blocs : la bulle « Mettre … en » propose aussi les effets et les dessins.
    await openBlocks();
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.getToolbox().clearSelection();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 60, y: 40, next: {block: {
        type: 'ml_look', fields: {LOOK: {mode: 'white', brightness: 70, kelvin: 3000}}, inputs: {TARGETS: {block: {type: 'ml_all'}}},
      }}}, ws);
    });
    await sleep(400);
    await d.locator('svg.blocklySvg .blocklyEditableField', {hasText: 'blanc 70'}).first().click();
    await sleep(300);
    await d.locator('.look-popup .segment', {hasText: 'Effets'}).click();
    await d.locator('.look-popup .ambiance', {hasText: 'Soleil couchant'}).click();
    await sleep(200);
    const selected = await d.locator('.look-popup .ambiance', {hasText: 'Soleil couchant'}).evaluate(el => getComputedStyle(el).borderColor);
    const other = await d.locator('.look-popup .ambiance', {hasText: 'Forêt'}).evaluate(el => getComputedStyle(el).borderColor);
    assert.notStrictEqual(selected, other, 'le choix est mis en évidence');
    await d.screenshot({path: `${OUT}/v072-blocs-effets.png`});
    await d.keyboard.press('Escape');
    assert.ok((await d.locator('svg.blocklySvg .blocklyEditableField').allTextContents()).map(norm).includes('dessin · Soleil couchant'));
    await d.fill('#blocks-name', 'Dessin blocs');
    await d.click('#blocks-save');
    await sleep(500);
    p = (await programs()).find(x => x.name === 'Dessin blocs');
    assert.deepStrictEqual(p.scripts[0].steps[0], {type: 'drawing', targets: ['*'], id: 'exemple-couchant'});
  });

  await check('v0.7.2 Blocs : « Tester » lance les blocs sans les enregistrer, « Arrêter » les arrête', async () => {
    await openBlocks();
    const count = (await programs()).length;
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.getToolbox().clearSelection();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_manual', x: 60, y: 40, next: {block: {
        type: 'ml_look', fields: {LOOK: {mode: 'colour', h: 33, s: 100, v: 100}}, inputs: {TARGETS: {block: {type: 'ml_lamp', fields: {LAMP: 'demo-lampe'}}}},
        next: {block: {type: 'ml_wait', inputs: {UNTIL: {block: {type: 'ml_duration', fields: {N: 30, UNIT: '1'}}}}}},
      }}}, ws);
    });
    assert.strictEqual(await d.textContent('#blocks-test'), 'Tester');
    await d.click('#blocks-test');
    await sleep(500);
    assert.strictEqual((await api('demo-lampe')).color.h, 33, 'les blocs ont tourné');
    assert.strictEqual(await d.textContent('#blocks-test'), 'Arrêter', 'en cours (attente de 30 s)');
    assert.strictEqual((await programs()).length, count, 'rien d\'enregistré');
    await d.click('#blocks-test');
    await sleep(300);
    assert.strictEqual(await d.textContent('#blocks-test'), 'Tester');
    assert.deepStrictEqual(await getJson('/api/programs/test'), {running: false});
  });

  // ─── v0.5 : retouches des programmes ───
  await check('v0.5 Liste des heures (mode simplifié) : 21 puis 45 → 21:45, liste fermée', async () => {
    await goto(d, BASE + '/#/programmes/simple/nouveau');
    await sleep(600);
    await d.click('#alarm-time-pick');
    assert.ok(await d.isVisible('#alarm-time-list'));
    await d.screenshot({path: `${OUT}/u-time-list.png`, clip: {x: 0, y: 0, width: 1280, height: 700}});
    await d.locator('#alarm-time-list .time-column').nth(0).locator('button', {hasText: /^21$/}).click();
    assert.strictEqual(await d.inputValue('#alarm-hour'), '21');
    await d.locator('#alarm-time-list .time-column').nth(1).locator('button', {hasText: /^45$/}).click();
    assert.deepStrictEqual([await d.inputValue('#alarm-hour'), await d.inputValue('#alarm-minute'), await d.isHidden('#alarm-time-list')], ['21', '45', true]);
  });

  await check('v0.5 Cycle de 2 semaines (alarme) : grille, « cette semaine est la semaine 2 », rouvert tel quel', async () => {
    await d.click('#alarm-repeat .segment:has(input[value="2"])');
    assert.ok(await d.isVisible('#alarm-repeat input[name="alarm-w2"][value="6"]'));
    for (const day of ['1', '2', '3', '4', '5']) await d.check(`#alarm-repeat input[name="alarm-w1"][value="${day}"]`);
    await d.check('#alarm-repeat input[name="alarm-w2"][value="6"]');
    await d.selectOption('#alarm-repeat select', '2');
    assert.ok(await d.isHidden('#alarm-date-field'));
    await sleep(600);
    assert.match(norm(await d.textContent('#simple-preview')), /^Prochaine exécution : /);
    await d.fill('#simple-name', 'Cycle papa');
    await d.screenshot({path: `${OUT}/v-simple-cycle.png`, fullPage: true});
    await d.click('#simple-form button[type="submit"]');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Cycle papa');
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) - 7);
    const iso = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
    assert.deepStrictEqual(p.scripts[0].trigger, {type: 'cycle', time: '21:45', weeks: 2, days: [[1, 2, 3, 4, 5], [6]], anchor: iso});
    assert.strictEqual(await d.textContent(`.program-row[data-id="${p.id}"] .program-summary`), 'Cycle de 2 semaines à 21:45 (S1 : en semaine ; S2 : sam.) : allumer toutes les lampes');
    await d.click(`.program-row[data-id="${p.id}"] .program-link`);
    await sleep(500);
    assert.ok(await d.isChecked('#alarm-repeat input[name="alarm-weeks"][value="2"]'));
    assert.strictEqual(await d.inputValue('#alarm-repeat select'), '2');
    assert.ok(await d.isChecked('#alarm-repeat input[name="alarm-w2"][value="6"]'));
  });

  await check('v0.5 Soleil en cycle de 3 semaines', async () => {
    await goto(d, BASE + '/#/programmes/simple/nouveau');
    await sleep(600);
    await d.click('label.segment:has(input[value="sun"])');
    await d.click('#sun-repeat .segment:has(input[value="3"])');
    await d.uncheck('#sun-repeat input[name="sun-w2"][value="1"]').catch(() => {});
    await d.check('#sun-repeat input[name="sun-w3"][value="7"]');
    await d.fill('#simple-name', 'Soleil cycle');
    await d.click('#simple-form button[type="submit"]');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Soleil cycle');
    assert.strictEqual(p.scripts[0].trigger.cycle.weeks, 3);
    assert.deepStrictEqual(p.scripts[0].trigger.cycle.days, [[1, 2, 3, 4, 5, 6, 7], [], [7]]);
    assert.ok(p.status.nextRun);
  });

  await check('v0.5 Blocs : heure par la liste (18:30) ou au clavier (07:42), date par le calendrier', async () => {
    await openBlocks();
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      Blockly.serialization.blocks.append({type: 'ml_when_at', x: 60, y: 40, fields: {TIME: '20:00', DATE: '24/12/2026'}}, ws);
    });
    await sleep(300);
    await d.locator('.blocklyEditableField', {hasText: '20:00'}).first().click();
    await sleep(300);
    assert.ok(await d.isVisible('.time-popup'));
    await d.screenshot({path: `${OUT}/w-blocks-time.png`});
    await d.locator('.time-popup .time-column').nth(0).locator('button', {hasText: /^18$/}).click();
    await d.locator('.time-popup .time-column').nth(1).locator('button', {hasText: /^30$/}).click();
    await sleep(200);
    const value = () => d.evaluate(() => Blockly.getMainWorkspace().getTopBlocks()[0].getFieldValue('TIME'));
    assert.strictEqual(await value(), '18:30');
    assert.ok(!(await d.isVisible('.time-popup')));
    await d.locator('.blocklyEditableField', {hasText: '18:30'}).first().click();
    await sleep(300);
    await d.fill('.time-popup .time-part >> nth=0', '07');
    await d.fill('.time-popup .time-part >> nth=1', '42');
    await d.press('.time-popup .time-part >> nth=1', 'Enter');
    await sleep(200);
    assert.strictEqual(await value(), '07:42');
    await d.locator('.blocklyEditableField', {hasText: '24/12/2026'}).first().click();
    await sleep(300);
    const native = d.locator('input.date-native-floating');
    assert.strictEqual(await native.inputValue(), '2026-12-24', 'calendrier ouvert sur la date du bloc');
    await native.evaluate(input => {
      input.value = '2027-01-15';
      input.dispatchEvent(new Event('change'));
    });
    assert.strictEqual(await d.evaluate(() => Blockly.getMainWorkspace().getTopBlocks()[0].getFieldValue('DATE')), '15/01/2027');
  });

  await check('v0.5 Blocs : « Cycle de 2 semaine(s) », semaine en cours 2, rouvert à l\'identique', async () => {
    await d.evaluate(() => {
      const ws = Blockly.getMainWorkspace();
      ws.clear();
      const block = Blockly.serialization.blocks.append({type: 'ml_when_cycle', x: 60, y: 40, next: {block: {type: 'ml_power', inputs: {TARGETS: {block: {type: 'ml_all'}}}}}}, ws);
      block.setFieldValue('2', 'WEEKS');
      block.setFieldValue('2', 'CURRENT');
      block.setFieldValue('TRUE', 'W2D6');
    });
    await sleep(300);
    await d.screenshot({path: `${OUT}/x-blocks-cycle.png`});
    await d.fill('#blocks-name', 'Cycle blocs');
    await d.click('#blocks-save');
    await sleep(500);
    const p = (await programs()).find(x => x.name === 'Cycle blocs');
    const t = p.scripts[0].trigger;
    assert.deepStrictEqual([t.type, t.weeks, t.days, t.time], ['cycle', 2, [[1, 2, 3, 4, 5], [6]], '07:00']);
    await openBlocks(p.id);
    const state = await d.evaluate(() => {
      const block = Blockly.getMainWorkspace().getTopBlocks()[0];
      return [block.weeks, block.getFieldValue('CURRENT'), block.getFieldValue('W2D6'), block.anchor];
    });
    assert.deepStrictEqual(state, [2, '2', 'TRUE', t.anchor]);
  });

  await check('v0.5 Blocs v0.4 « Tous les 2 semaines » → « Cycle de 2 semaine(s) », même rythme', async () => {
    const workspace = {blocks: {languageVersion: 0, blocks: [{type: 'ml_when_schedule', id: 's1', x: 60, y: 40,
      fields: {N: 2, UNIT: 'weeks', TIME: '06:30', D1: true, D2: false, D3: true, D4: false, D5: false, D6: false, D7: false},
      next: {block: {type: 'ml_power', id: 'p1', fields: {ACTION: 'on', FADE: 0, FADE_UNIT: '1'}, inputs: {TARGETS: {block: {type: 'ml_all', id: 'a1'}}}}}}]}};
    const old = await (await fetch(BASE + '/api/programs', {method: 'POST', body: JSON.stringify({name: 'Ancien hebdo', editor: 'blocks', workspace,
      scripts: [{trigger: {type: 'every', n: 2, unit: 'weeks', time: '06:30', days: [1, 3]}, steps: [{type: 'power', on: true, targets: ['*'], fade: 0}]}]})})).json();
    await openBlocks(old.id);
    const type = await d.evaluate(() => Blockly.getMainWorkspace().getTopBlocks()[0].type);
    assert.strictEqual(type, 'ml_when_cycle');
    await d.click('#blocks-save');
    await sleep(500);
    const t = (await programs()).find(x => x.id === old.id).scripts[0].trigger;
    assert.deepStrictEqual([t.type, t.weeks, t.days, t.time], ['cycle', 2, [[1, 3], []], '06:30']);
    const [y, m, dd] = t.anchor.split('-').map(Number);
    assert.strictEqual(new Date(y, m - 1, dd).getDay(), 1, 'ancre un lundi');
  });

  await check('v0.5 Blocs : la caméra glisse à l\'ouverture du menu et revient à la fermeture', async () => {
    await openBlocks();
    const scrollX = () => d.evaluate(() => Blockly.getMainWorkspace().scrollX);
    const start = await scrollX();
    await d.locator('div.blocklyToolboxCategory', {hasText: 'Contrôle'}).click();
    await sleep(600);
    const opened = await scrollX();
    assert.ok(opened > start + 50, `ouverture : ${start} → ${opened}`);
    await d.locator('div.blocklyToolboxCategory', {hasText: 'Conditions'}).click();
    await sleep(600);
    await d.mouse.click(1100, 600); // clic dans l'espace de travail : le menu se ferme
    await sleep(600);
    const closed = await scrollX();
    assert.ok(Math.abs(closed - start) <= 2, `fermeture : ${start} → ${opened} → ${closed}`);
    // En glissant un bloc depuis le menu, la caméra revient après le lâcher.
    await d.locator('div.blocklyToolboxCategory', {hasText: 'Actions'}).click();
    await sleep(600);
    const block = d.locator('.blocklyFlyout .blocklyDraggable').first();
    const box = await block.boundingBox();
    await d.mouse.move(box.x + 15, box.y + 12);
    await d.mouse.down();
    await d.mouse.move(box.x + 520, box.y + 250, {steps: 12});
    await sleep(300);
    await d.mouse.move(box.x + 540, box.y + 260, {steps: 4});
    await d.mouse.up();
    await sleep(700);
    assert.ok(Math.abs((await scrollX()) - start) <= 2, 'retour après le lâcher');
    assert.strictEqual(await d.evaluate(() => Blockly.getMainWorkspace().getTopBlocks().length), 2);
  });

  await check('v0.7 Couleurs des ambiances : couleurs rapides, toutes les couleurs, croix, question à la fermeture', async () => {
    await d.goto(BASE + '/#/lampe/demo-lampe');
    await sleep(400);
    if (!(await light('demo-lampe')).music) {
      await d.click('.mode-switch .segment:has(input[value="music"])');
      await sleep(500);
    }
    // Spectre : 3 pastilles dans le texte (une par rôle). Pulsation et lente, d'origine : une
    // pastille arc-en-ciel « Toutes les couleurs » sous la description, rien dans le texte.
    const inText = await d.locator('#ambiances .ambiance').evaluateAll(cards => cards.map(card => card.querySelectorAll('.ambiance-description .colour-dot').length));
    assert.deepStrictEqual(inText, [0, 3, 0]);
    const below = await d.locator('#ambiances .ambiance-palette').evaluateAll(rows => rows.map(row => (row.hidden ? null : row.textContent)));
    assert.deepStrictEqual(below, ['Toutes les couleurs', null, 'Toutes les couleurs']);

    // Pulsation : ouverte, le crayon devient une croix ; « toutes les couleurs » est choisie et
    // verrouille les couleurs rapides.
    await d.click('[data-ambiance="pulse"] .ambiance-edit');
    await sleep(200);
    assert.strictEqual(await d.getAttribute('[data-ambiance="pulse"] .ambiance-edit', 'title'), 'Fermer');
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] .colour-chosen .colour-dot-all').count(), 1);
    // Suggestions (5 couleurs + 5 blancs) et perso verrouillées ; favoris (blanc + couleur) aussi.
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] .palette-pick:disabled').count(), 14, '10 suggestions + perso + arc-en-ciel déjà choisi + 2 favoris');
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] .palette-pick.is-favorite .palette-star').count(), 2, 'favoris blanc et couleur ensemble, avec étoile');
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] [data-action="remove"], [data-ambiance="pulse"] [data-action="close"], [data-ambiance="pulse"] [data-action="reset"]').count(), 0, 'plus de « Retirer », « Fermer », « Par défaut »');
    // La croix retire « toutes les couleurs » ; on ajoute rouge et bleu.
    await d.click('[data-ambiance="pulse"] .colour-chosen');
    assert.match(await d.textContent('[data-ambiance="pulse"] .colour-empty'), /au moins une couleur/);
    assert.strictEqual(await d.isDisabled('[data-ambiance="pulse"] [data-action="lamp"]'), true, 'rien à enregistrer sans couleur');
    await d.click('[data-ambiance="pulse"] .palette-pick[aria-label="Ajouter : rouge"]');
    await d.click('[data-ambiance="pulse"] .palette-pick[aria-label="Ajouter : bleu"]');
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] .colour-chosen').count(), 2);
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] .ambiance-palette .colour-dot').count(), 2, 'aperçu sous la description');
    assert.strictEqual((await light('demo-lampe')).musicColours, null, 'rien envoyé avant d\'appliquer');
    await d.locator('[data-ambiance="pulse"]').screenshot({path: `${OUT}/v07-couleurs-ambiance.png`});
    // Fermer sans enregistrer : la question (3 réponses) ; « Appliquer à cette lampe ».
    await d.click('[data-ambiance="pulse"] .ambiance-edit');
    await sleep(150);
    assert.deepStrictEqual(await d.locator('#unsaved-confirm button').allTextContents(),
      ['Appliquer à cette lampe', 'Appliquer à toutes les lampes', 'Ne pas enregistrer']);
    await d.screenshot({path: `${OUT}/v07-couleurs-question.png`});
    await d.click('#unsaved-confirm [data-action="lamp"]');
    await sleep(400);
    assert.strictEqual(await d.locator('#unsaved-confirm').count(), 0);
    assert.deepStrictEqual((await light('demo-lampe')).musicColours.pulse, [{h: 0, s: 100}, {h: 225, s: 100}], 'réglé pour cette lampe');
    assert.strictEqual((await light('demo-plafonnier')).musicColours, null, 'les autres lampes ne changent pas');
    assert.strictEqual(await d.isHidden('[data-ambiance="pulse"] .ambiance-colours'), true, 'refermé');

    // L'arc-en-ciel remplace les couleurs choisies ; « Appliquer à toutes les lampes ».
    await d.click('[data-ambiance="pulse"] .ambiance-edit');
    await sleep(150);
    await d.click('[data-ambiance="pulse"] .palette-pick[aria-pressed]');
    assert.strictEqual(await d.locator('[data-ambiance="pulse"] .colour-chosen').count(), 1);
    await d.click('[data-ambiance="pulse"] [data-action="all"]');
    await sleep(400);
    assert.strictEqual((await light('demo-lampe')).musicColours.pulse, 'all');
    assert.strictEqual((await light('demo-plafonnier')).musicColours.pulse, 'all');

    // Spectre : on choisit le rôle (médiums) puis sa couleur ; fermer sans enregistrer.
    await d.click('[data-ambiance="spectrum"] .ambiance-edit');
    await sleep(150);
    assert.deepStrictEqual(await d.locator('[data-ambiance="spectrum"] .colour-chip-role').allTextContents(), ['Basses', 'Médiums', 'Aigus']);
    assert.strictEqual(await d.locator('[data-ambiance="spectrum"] .colour-dot-all').count(), 0, 'pas d\'arc-en-ciel pour les rôles');
    await d.click('[data-ambiance="spectrum"] .colour-chip[data-index="1"]');
    await d.click('[data-ambiance="spectrum"] .palette-pick[aria-label="Jaune pour les médiums"]');
    await d.click('[data-ambiance="spectrum"] .ambiance-edit');
    await sleep(150);
    await d.click('#unsaved-confirm [data-action="discard"]');
    await sleep(300);
    assert.ok(!(await light('demo-lampe')).musicColours.spectrum, 'pas enregistré');
    // Couleur personnalisée saisie au clavier, comme l'onglet Coloré (valeur hors plage ramenée).
    await d.click('[data-ambiance="spectrum"] .ambiance-edit');
    await sleep(150);
    await d.click('[data-ambiance="spectrum"] .colour-chip[data-index="2"]');
    const [hueNumber, satNumber] = [d.locator('[data-ambiance="spectrum"] .colour-control .number').nth(0), d.locator('[data-ambiance="spectrum"] .colour-control .number').nth(1)];
    assert.deepStrictEqual(await d.locator('[data-ambiance="spectrum"] .colour-control .control-label').allTextContents(), ['Teinte', 'Saturation']);
    await hueNumber.fill('300');
    await hueNumber.press('Enter');
    await satNumber.fill('150');
    await satNumber.press('Tab');
    assert.strictEqual(await satNumber.inputValue(), '100', 'saturation ramenée à 100');
    assert.deepStrictEqual(await d.locator('[data-ambiance="spectrum"] .colour-control .slider').evaluateAll(list => list.map(el => el.value)), ['300', '100'], 'curseurs suivis');
    await d.locator('[data-ambiance="spectrum"] .ambiance-colours').screenshot({path: `${OUT}/v07-couleurs-saisie.png`});
    await d.click('[data-ambiance="spectrum"] .palette-custom');
    await d.click('[data-ambiance="spectrum"] [data-action="lamp"]');
    await sleep(400);
    assert.deepStrictEqual((await light('demo-lampe')).musicColours.spectrum[2], {h: 300, s: 100}, 'aigus en magenta saisi au clavier');

    // Choisir l'ambiance marche toujours en touchant la carte.
    await d.click('[data-ambiance="slow"] .ambiance-pick');
    await sleep(400);
    assert.strictEqual((await light('demo-lampe')).music.ambiance, 'slow');
  });

  await browser.close();
  return {results, errors};
}
