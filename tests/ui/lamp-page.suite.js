import assert from 'node:assert';

// Fiche lampe (v0.2) : réglages synchronisés entre deux onglets, favoris, balayage, thème.
// Lancée par tests/ui/run.js sur un hub de démo neuf. BASE : adresse du hub ; OUT : dossier des captures.
export default async function run({base: BASE, out: OUT, chromium}) {
  const api = async id => (await (await fetch(`${BASE}/api/lights`)).json()).find(l => l.id === id);
  const favs = async () => (await fetch(`${BASE}/api/favorites`)).json();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const results = [];
  const check = async (label, fn) => {
    try { await fn(); results.push(`OK    ${label}`); }
    catch (e) { results.push(`ÉCHEC ${label} : ${e.message}`); }
  };

  async function swipe(cdp, from, to) {
    const steps = 8;
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: from.x, y: from.y}]});
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x, y}]});
      await sleep(16);
    }
    await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  }

  const browser = await chromium.launch();
  const ctx = await browser.newContext({locale: 'fr-FR', viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, colorScheme: 'dark'});
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Le 409 est attendu : le test « Doublon refusé » ajoute exprès un favori qui existe déjà.
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('409 (Conflict)')) errors.push(m.text()); });

  const other = await ctx.newPage();
  await other.goto(BASE + '/#/lampe/demo-plafonnier');

  await page.goto(BASE + '/#/lampe/demo-plafonnier');
  await page.waitForSelector('#panel-white:not([hidden])');
  await sleep(300);

  await check('Température affichée en kelvins (30,7 → 3 870 K)', async () => {
    assert.strictEqual(await page.inputValue('#white-temperature-number'), '3870');
    assert.strictEqual(await page.textContent('#temperature-unit'), 'K');
    assert.strictEqual(await page.getAttribute('#white-temperature', 'min'), '2700');
    assert.strictEqual(await page.getAttribute('#white-temperature', 'max'), '6500');
    assert.match(await page.textContent('#scale-low'), /Chaud, 2\s700\sK/);
    assert.match(await page.textContent('#detail-status'), /3\s870\sK/);
  });

  await check('Saisie 3000 K : envoyée au dixième près, relue à 3000', async () => {
    await page.fill('#white-temperature-number', '3000');
    await page.press('#white-temperature-number', 'Enter');
    await sleep(400);
    assert.strictEqual((await api('demo-plafonnier')).temperature, 7.9);
    await page.click('#detail-name');
    await sleep(1800); // fin du maintien local : la valeur vient du hub
    assert.strictEqual(await page.inputValue('#white-temperature-number'), '3000');
  });

  await check('Saisie 3004 K : arrondie au pas de 10 K', async () => {
    await page.fill('#white-temperature-number', '3004');
    await page.press('#white-temperature-number', 'Enter');
    await sleep(200);
    assert.strictEqual(await page.inputValue('#white-temperature-number'), '3000');
  });

  await check('Ajouter un favori Blanc : il apparaît et est marqué actif', async () => {
    await page.click('#favorites-white .favorite-add');
    await sleep(400);
    const f = await favs();
    assert.strictEqual(f.white.length, 1);
    assert.deepStrictEqual([f.white[0].brightness, f.white[0].temperature], [51, 7.9]);
    assert.strictEqual(await page.getAttribute('#favorites-white .favorite:not(.favorite-add):not(.is-suggestion)', 'aria-current'), 'true');
  });

  await check('Le 2e onglet reçoit le favori en direct', async () => {
    assert.strictEqual(await other.locator('#favorites-white .favorite:not(.favorite-add):not(.is-suggestion)').count(), 1);
  });

  await check('Doublon refusé avec un message', async () => {
    await page.click('#favorites-white .favorite-add');
    await sleep(300);
    assert.match(await page.textContent('#toasts'), /existe déjà/);
  });

  await check('Modifier l\'intensité puis appliquer le favori : valeurs restaurées', async () => {
    await page.fill('#white-brightness-number', '90');
    await page.press('#white-brightness-number', 'Enter');
    await sleep(300);
    assert.strictEqual(await page.getAttribute('#favorites-white .favorite:not(.favorite-add):not(.is-suggestion)', 'aria-current'), null);
    await page.click('#favorites-white .favorite:not(.favorite-add):not(.is-suggestion) .favorite-caption');
    await sleep(400);
    const l = await api('demo-plafonnier');
    assert.deepStrictEqual([l.brightness, l.temperature, l.mode], [51, 7.9, 'white']);
  });

  await page.fill('#white-brightness-number', '80');
  await page.press('#white-brightness-number', 'Enter');
  await page.fill('#white-temperature-number', '5600');
  await page.press('#white-temperature-number', 'Enter');
  await sleep(300);
  await page.click('#favorites-white .favorite-add');
  await sleep(300);

  await check('Favoris Coloré distincts des favoris Blanc', async () => {
    await page.click('label.segment:has(input[value="colour"])');
    await sleep(300);
    assert.strictEqual(await page.locator('#favorites-colour .favorite:not(.favorite-add):not(.is-suggestion)').count(), 0);
    // Suggestions (rouge, bleu, vert, jaune, rose) avant les favoris, sans étoile ; elles gardent l'intensité.
    assert.deepStrictEqual(await page.locator('#favorites-colour .is-suggestion .favorite-caption').allTextContents(), ['Rouge', 'Bleu', 'Vert', 'Jaune', 'Rose']);
    assert.strictEqual(await page.locator('#favorites-colour .is-suggestion .favorite-star').count(), 0);
    assert.deepStrictEqual(await page.locator('#favorites-white .is-suggestion .favorite-caption').allTextContents(), ['chaud', 'doux', 'neutre', 'clair', 'froid']);
    await page.click('#favorites-colour .favorite-add');
    await sleep(300);
    await page.fill('#colour-h-number', '200');
    await page.press('#colour-h-number', 'Enter');
    await sleep(300);
    await page.click('#favorites-colour .favorite-add');
    await sleep(300);
    const f = await favs();
    assert.strictEqual(f.colour.length, 2);
    assert.strictEqual(f.white.length, 2);
    assert.strictEqual(await page.locator('#favorites-colour .favorite:not(.is-suggestion):not(.favorite-add) .favorite-star').count(), 2, 'étoile sur les favoris');
    // Une suggestion change la teinte et garde l'intensité.
    const before = (await api('demo-plafonnier')).color.v;
    await page.click('#favorites-colour .is-suggestion:has-text("Vert")');
    await sleep(400);
    const after = await api('demo-plafonnier');
    assert.deepStrictEqual([after.color.h, after.color.s, after.color.v], [120, 100, before]);
  });

  await page.screenshot({path: `${OUT}/v2-colour-favs.png`, fullPage: true});

  await check('Appliquer un favori Coloré depuis le mode Blanc d\'une autre lampe', async () => {
    await page.click('#nav-next');
    await sleep(300);
    assert.strictEqual(await page.textContent('#detail-name'), 'Lamp');
    await page.click('#favorites-colour .favorite:not(.favorite-add):not(.is-suggestion) >> nth=1 >> .favorite-caption');
    await sleep(400);
    const l = await api('demo-lampe');
    assert.deepStrictEqual([l.mode, l.color.h], ['colour', 200]);
  });

  await check('Favori : étoile au milieu ; au survol, une croix dans le coin supérieur droit ; le milieu choisit le favori', async () => {
    const item = page.locator('#favorites-colour .favorite-item:has(.favorite-star) >> nth=1');
    const star = item.locator('.favorite-star');
    const cross = item.locator('.favorite-delete');
    const box = await item.locator('.favorite-swatch').boundingBox();
    const starBox = await star.boundingBox();
    assert.ok(Math.abs(starBox.x + starBox.width / 2 - (box.x + box.width / 2)) < 2, 'étoile centrée');
    await page.mouse.move(5, 5);
    await sleep(200);
    assert.strictEqual(await cross.evaluate(el => getComputedStyle(el).opacity), '0');
    await item.hover();
    await sleep(200);
    assert.strictEqual(await cross.evaluate(el => getComputedStyle(el).opacity), '1', 'croix au survol');
    assert.notStrictEqual(await star.evaluate(el => getComputedStyle(el).opacity), '0', 'l\'étoile reste');
    // Croix dans le coin supérieur droit de la pastille, hors du milieu.
    const crossBox = await cross.boundingBox();
    const centre = {x: crossBox.x + crossBox.width / 2, y: crossBox.y + crossBox.height / 2};
    assert.ok(centre.x > box.x + box.width * 0.75 && centre.y < box.y + box.height * 0.25, `croix au coin : ${JSON.stringify(centre)} pour ${JSON.stringify(box)}`);
    // Toucher le milieu de la pastille (survol en cours) choisit le favori, sans le supprimer.
    const before = (await favs()).colour.length;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(400);
    assert.strictEqual((await favs()).colour.length, before, 'pas supprimé');
    assert.strictEqual(await item.locator('.favorite').getAttribute('aria-current'), 'true', 'favori choisi');
    await item.hover();
    await sleep(200);
    await page.screenshot({path: `${OUT}/v072-favori-croix.png`, clip: {x: 0, y: 380, width: 390, height: 160}});
    await cross.click();
    await sleep(400);
    assert.strictEqual((await favs()).colour.length, before - 1, 'favori supprimé');
    // Remis pour la suite.
    await fetch(`${BASE}/api/favorites/colour`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({h: 200, s: 100, v: 100})});
    await sleep(400);
  });

  await check('Supprimer un favori en mode Modifier', async () => {
    await page.click('.favorites-edit[data-mode="colour"]');
    await sleep(150);
    assert.strictEqual(await page.textContent('.favorites-edit[data-mode="colour"]'), 'Terminé');
    assert.strictEqual(await page.isVisible('#favorites-colour .favorite-add'), false);
    await page.screenshot({path: `${OUT}/v2-editing.png`, fullPage: true});
    await page.click('#favorites-colour .favorite:not(.favorite-add):not(.is-suggestion) >> nth=0 >> .favorite-caption');
    await sleep(400);
    assert.strictEqual((await favs()).colour.length, 1);
    await page.click('#favorites-colour .favorite:not(.favorite-add):not(.is-suggestion) >> nth=0 >> .favorite-caption');
    await sleep(400);
    assert.strictEqual((await favs()).colour.length, 0);
    assert.strictEqual(await page.isHidden('.favorites-edit[data-mode="colour"]'), true);
    assert.strictEqual(await page.isVisible('#favorites-colour .favorite-add'), true);
  });

  const cdp = await ctx.newCDPSession(page);

  await check('Balayage vers la gauche : lampe suivante', async () => {
    await swipe(cdp, {x: 320, y: 300}, {x: 80, y: 310});
    await sleep(300);
    assert.strictEqual(await page.textContent('#detail-name'), 'Offline example');
  });

  await check('Lampe sans plage en kelvins : échelle 0–100 (Chaud / Froid)', async () => {
    assert.strictEqual(await page.textContent('#temperature-unit'), '');
    assert.strictEqual(await page.getAttribute('#white-temperature', 'max'), '100');
    assert.strictEqual(await page.textContent('#scale-low'), 'Chaud');
  });

  await check('Balayage vers la droite : lampe précédente', async () => {
    await swipe(cdp, {x: 80, y: 300}, {x: 320, y: 300});
    await sleep(300);
    assert.strictEqual(await page.textContent('#detail-name'), 'Lamp');
  });

  await check('Glisser sur un curseur ne change pas de lampe', async () => {
    await page.click('label.segment:has(input[value="colour"])');
    await sleep(200);
    const box = await page.locator('#colour-h').boundingBox();
    const y = box.y + box.height / 2;
    await swipe(cdp, {x: box.x + box.width - 20, y}, {x: box.x + 30, y});
    await sleep(300);
    assert.strictEqual(await page.textContent('#detail-name'), 'Lamp');
  });

  await check('Balayage vertical (défilement) ne change pas de lampe', async () => {
    await swipe(cdp, {x: 200, y: 500}, {x: 240, y: 200});
    await sleep(300);
    assert.strictEqual(await page.textContent('#detail-name'), 'Lamp');
  });

  await check('Thème Clair choisi (roue crantée) : appliqué, mémorisé après rechargement', async () => {
    await page.goto(BASE + '/');
    await page.click('#settings-button');
    await page.click('#settings-panel label.segment:has(input[value="light"])');
    await sleep(100);
    assert.strictEqual(await page.getAttribute('html', 'data-theme'), 'light');
    await page.reload();
    await page.waitForSelector('.lamp-row');
    assert.strictEqual(await page.getAttribute('html', 'data-theme'), 'light');
    assert.strictEqual(await page.isChecked('input[name="theme"][value="light"]'), true);
    assert.strictEqual(await page.getAttribute('#theme-color', 'content'), '#d5d8dd');
    assert.strictEqual(await page.isVisible('#settings-panel'), false, 'panneau refermé au rechargement');
  });

  await page.screenshot({path: `${OUT}/v2-list-light.png`, fullPage: true});
  await page.goto(BASE + '/#/lampe/demo-plafonnier');
  await page.waitForSelector('#detail-name:has-text("Ceiling light")');
  await page.click('label.segment:has(input[value="white"])');
  await sleep(600);
  await page.screenshot({path: `${OUT}/v2-white-light.png`, fullPage: true});

  await check('Retour en Auto : suit le système (sombre ici)', async () => {
    await page.goto(BASE + '/');
    await page.click('#settings-button');
    await page.click('#settings-panel label.segment:has(input[value="auto"])');
    await sleep(100);
    assert.strictEqual(await page.getAttribute('html', 'data-theme'), null);
    assert.strictEqual(await page.getAttribute('#theme-color', 'content'), '#191c22');
  });

  await page.goto(BASE + '/#/lampe/demo-plafonnier');
  await page.waitForSelector('#detail-name:has-text("Ceiling light")');
  await sleep(600);
  await page.screenshot({path: `${OUT}/v2-white-dark.png`, fullPage: true});

  await browser.close();
  return {results, errors};
}
