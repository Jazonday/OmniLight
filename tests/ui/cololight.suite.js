import assert from 'node:assert';
import WebSocket from 'ws';

// Cololight (v0.7) : affichage en hexagones (liste + fiche), interrupteur par les hexagones,
// invite quand la forme manque, et l'éditeur de forme (placement + ordre du câblage).
// Lancée par tests/ui/run.js sur un hub de démo neuf. BASE : adresse du hub ; OUT : captures.
export default async function run({base: BASE, out: OUT, chromium}) {
  const getJson = async url => (await fetch(BASE + url)).json();
  // L'API ne sert qu'une seule lampe via la liste (GET /api/lights/:id renvoie 405).
  const api = async id => (await getJson('/api/lights')).find(l => l.id === id);
  // Une création entière (toutes ses LED) : l'état de la lampe n'en garde qu'un résumé.
  const creation = async id => getJson(`/api/cololight/demo-cololight/creations/${id}`);
  const lastCreation = async () => (await api('demo-cololight')).creations.at(-1);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const results = [];
  const check = async (label, fn) => {
    try { await fn(); results.push(`OK    ${label}`); }
    catch (e) { results.push(`ÉCHEC ${label} : ${e.message.split('\n')[0]}`); }
  };
  // Ferme l'éditeur de dessin sans enregistrer (répond « Ne pas enregistrer » s'il le demande).
  const discardDrawing = async () => {
    await page.click('#drawing-cancel');
    await sleep(150);
    if (await page.locator('#unsaved-confirm').count()) {
      await page.click('#unsaved-confirm [data-action="discard"]');
      await sleep(150);
    }
  };

  const browser = await chromium.launch();
  const ctx = await browser.newContext({locale: 'fr-FR', viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, colorScheme: 'dark'});
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });

  await page.goto(BASE + '/');
  await page.waitForSelector('.lamp-row');

  await check('Liste : la Cololight porte la classe hexagone (distincte d\'un rond)', async () => {
    const row = page.locator('.lamp-row[data-id="demo-cololight"]');
    assert.strictEqual(await row.count(), 1, 'la Cololight de démo est dans la liste');
    assert.ok((await row.getAttribute('class')).includes('lamp-cololight'));
    await page.screenshot({path: `${OUT}/colo-list.png`, fullPage: true});
  });

  await check('Fiche : hexagones au lieu de l\'ampoule, l\'hexagone allume et éteint', async () => {
    await page.click('.lamp-row[data-id="demo-cololight"] .lamp-link');
    await sleep(300);
    assert.strictEqual(await page.isHidden('#detail-power'), true, 'pas d\'ampoule ronde');
    assert.strictEqual(await page.isVisible('#cololight-figure'), true, 'les hexagones sont affichés');
    assert.ok((await page.locator('#cololight-svg polygon.figure-hex').count()) >= 1, 'au moins un hexagone dessiné');
    const before = (await api('demo-cololight')).on;
    await page.click('#cololight-figure');
    await sleep(300);
    assert.strictEqual((await api('demo-cololight')).on, !before, 'l\'hexagone bascule l\'état');
    await page.click('#cololight-figure');
    await sleep(300);
    assert.strictEqual((await api('demo-cololight')).on, before, 'rebasculé');
    await page.screenshot({path: `${OUT}/colo-detail.png`, fullPage: true});
  });

  await check('Avec une forme (démo) : bouton « Modifier la forme », pas d\'invite', async () => {
    assert.ok((await api('demo-cololight')).shape, 'la Cololight de démo a une forme');
    assert.strictEqual(await page.textContent('#shape-edit'), 'Modifier la forme');
    assert.strictEqual(await page.isHidden('#shape-hint'), true);
    // La forme complète : 6 hexagones affichés sur la fiche.
    assert.strictEqual(await page.locator('#cololight-svg polygon.figure-hex').count(), 6);
  });

  await check('Sans forme : invite affichée, bouton « Définir la forme », un seul hexagone', async () => {
    const r = await fetch(`${BASE}/api/cololight/demo-cololight/shape`, {method: 'DELETE'});
    assert.ok(r.ok, `forme effacée (statut ${r.status})`);
    await page.reload();
    await page.waitForSelector('#cololight-figure');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#shape-hint'), true, 'invite affichée');
    assert.strictEqual(await page.textContent('#shape-edit'), 'Définir la forme');
    assert.strictEqual(await page.locator('#cololight-svg polygon.figure-hex').count(), 1, 'un seul hexagone sans forme');
    await page.screenshot({path: `${OUT}/colo-noshape.png`, fullPage: true});
  });

  await check('Éditeur — étape 1 : origine au fil, rien sur sa face du fil, ajout de voisins', async () => {
    await page.click('#shape-edit');
    await sleep(300);
    assert.strictEqual(await page.isHidden('#shape-editor'), false, 'l\'éditeur s\'ouvre');
    assert.match(await page.textContent('#shape-editor-title'), /place les hexagones/);
    // Un seul hexagone au départ (l'origine, au fil), non retirable.
    assert.strictEqual(await page.locator('#shape-svg polygon.shape-hex').count(), 1);
    assert.strictEqual(await page.locator('#shape-svg polygon[data-remove]').count(), 0, 'l\'origine ne se retire pas');
    // Rien ne peut s'attacher sur la face du fil (0,1).
    assert.strictEqual(await page.locator('#shape-svg [data-add="0,1"]').count(), 0, 'pas d\'ajout sur la face du fil');
    // On reconstruit la fleur à 6 hexagones (origine + ses 5 voisins hors fil).
    for (const coord of ['1,0', '1,-1', '0,-1', '-1,0', '-1,1']) {
      await page.click(`#shape-svg [data-add="${coord}"]`);
      await sleep(120);
    }
    assert.strictEqual(await page.locator('#shape-svg polygon.shape-hex').count(), 6, '6 hexagones placés');
    await page.screenshot({path: `${OUT}/colo-editor-step1.png`, clip: {x: 0, y: 40, width: 390, height: 640}});
  });

  await check('Éditeur — étape 2 : ordre du câblage, numéros lisibles, finalisation bloquée avant la fin', async () => {
    await page.click('#shape-actions button:has-text("Suivant")');
    await sleep(200);
    assert.match(await page.textContent('#shape-editor-title'), /ordre du câblage/);
    // Au départ, seul l'origine est numérotée (n°1) et « Terminer » est désactivé.
    assert.strictEqual(await page.locator('#shape-svg text.shape-num').count(), 1);
    assert.strictEqual(await page.locator('#shape-svg text.shape-num').textContent(), '1');
    assert.strictEqual(await page.isDisabled('#shape-actions button:has-text("Terminer")'), true, 'pas de fin tant que tout n\'est pas relié');
    // Régression : le numéro doit être peint en sombre (pas blanc sur blanc).
    const fill = await page.locator('#shape-svg text.shape-num').first()
      .evaluate(el => getComputedStyle(el).webkitTextFillColor || getComputedStyle(el).fill);
    assert.strictEqual(fill, 'rgb(25, 28, 34)', 'numéro peint en --room (sombre)');
    // On relie tous les hexagones dans un ordre valide (chemin connexe).
    for (const coord of ['1,0', '1,-1', '0,-1', '-1,0', '-1,1']) {
      await page.click(`#shape-svg .shape-arrow[data-next="${coord}"]`);
      await sleep(120);
    }
    assert.strictEqual(await page.locator('#shape-svg text.shape-num').count(), 6, 'les 6 hexagones numérotés');
    assert.strictEqual(await page.isDisabled('#shape-actions button:has-text("Terminer")'), false);
    await page.screenshot({path: `${OUT}/colo-editor-step2.png`, clip: {x: 0, y: 40, width: 390, height: 640}});
  });

  await check('Éditeur : « Terminer » enregistre la forme et referme', async () => {
    await page.click('#shape-actions button:has-text("Terminer")');
    await sleep(400);
    assert.strictEqual(await page.isHidden('#shape-editor'), true, 'l\'éditeur se referme');
    const shape = (await api('demo-cololight')).shape;
    assert.ok(shape, 'forme enregistrée');
    assert.strictEqual(shape.hexes.length, 6);
    assert.deepStrictEqual(shape.hexes.map(h => `${h.q},${h.r}`),
      ['0,0', '1,0', '1,-1', '0,-1', '-1,0', '-1,1'], 'ordre du câblage conservé');
    // La fiche reflète la nouvelle forme : 6 hexagones, invite disparue.
    assert.strictEqual(await page.isHidden('#shape-hint'), true);
    assert.strictEqual(await page.textContent('#shape-edit'), 'Modifier la forme');
    assert.strictEqual(await page.locator('#cololight-svg polygon.figure-hex').count(), 6);
  });

  await check('Éditeur : « Annuler » et Échap ferment sans toucher à la forme', async () => {
    const before = JSON.stringify((await api('demo-cololight')).shape);
    await page.click('#shape-edit');
    await sleep(250);
    await page.click('#shape-cancel');
    await sleep(200);
    assert.strictEqual(await page.isHidden('#shape-editor'), true);
    await page.click('#shape-edit');
    await sleep(250);
    await page.keyboard.press('Escape');
    await sleep(200);
    assert.strictEqual(await page.isHidden('#shape-editor'), true);
    assert.strictEqual(JSON.stringify((await api('demo-cololight')).shape), before, 'forme inchangée');
  });

  // ─── Effets et dessin ──────────────────────────────────────────────────────

  await check('Effets : le mode « Effets » n\'apparaît que pour la Cololight, la grille applique un effet', async () => {
    await page.goto(BASE + '/#/lampe/demo-plafonnier');
    await sleep(300);
    assert.strictEqual(await page.isHidden('#seg-effects'), true, 'pas d\'Effets sur une ampoule');
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#seg-effects'), true);
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(250);
    assert.strictEqual(await page.isVisible('#panel-effects'), true);
    assert.deepStrictEqual(await page.locator('.effects-title').allTextContents(), ['Statiques', 'Animés']);
    assert.deepStrictEqual(await page.locator('.effects-sub').allTextContents(), ['Natifs', 'Mes créations', 'Natifs', 'Mes créations']);
    assert.strictEqual(await page.locator('.effect-tile[data-effect]').count(), 12, 'les effets intégrés (sans « Dessin de l\'app »)');
    const sections = page.locator('.effects-section');
    assert.strictEqual(await sections.nth(0).locator('[data-effect]').count(), 0, 'plus de « Dessin de l\'app »');
    // Les dessins natifs ne collent pas aux effets de la lampe : même écart qu'entre deux tuiles.
    const gap = await sections.nth(1).locator('.effects-grid').evaluateAll(grids => grids[1].getBoundingClientRect().top - grids[0].getBoundingClientRect().bottom);
    assert.ok(gap >= 7, `écart entre les grilles : ${gap}px`);
    // Dessins natifs d'OmniLight : avec les natifs, sans crayon ; « Mes créations » à part.
    assert.deepStrictEqual(await sections.nth(0).locator('.native-drawings .effect-name').allTextContents(),
      ['Arc-en-ciel', 'Soleil couchant', 'Forêt', 'Bleu nuit'], 'dessins natifs statiques');
    assert.strictEqual(await page.locator('.native-drawings .creation-edit').count(), 0, 'natifs : pas de crayon');
    assert.deepStrictEqual(await sections.nth(0).locator('.creations-grid:not(.native-drawings) [data-creation-show] .effect-name').allTextContents(), ['My drawing']);
    assert.deepStrictEqual(await sections.nth(1).locator('.native-drawings .effect-name').allTextContents(), ['Tour de piste']);
    assert.match(await sections.nth(1).locator('.native-drawings .creation-meta').textContent(), /6 images · 6,7 img\/s/);
    assert.deepStrictEqual(await sections.nth(1).locator('.creations-grid:not(.native-drawings) [data-creation-show] .effect-name').allTextContents(), ['My animation']);
    await page.screenshot({path: `${OUT}/colo-effects.png`, fullPage: true});
    await page.click('.effect-tile[data-effect="sunrise"]');
    await sleep(400);
    const l = await api('demo-cololight');
    assert.deepStrictEqual([l.mode, l.effect], ['effect', 'sunrise']);
    assert.strictEqual(await page.getAttribute('.effect-tile[data-effect="sunrise"]', 'aria-pressed'), 'true');
  });

  await check('Mes créations : toucher une création l\'affiche (mode dessin), une animation est jouée', async () => {
    await page.click('[data-creation-show="exemple-arc"]');
    await sleep(400);
    let l = await api('demo-cololight');
    assert.deepStrictEqual([l.mode, l.drawing.id], ['drawing', 'exemple-arc']);
    assert.strictEqual(await page.getAttribute('[data-creation-show="exemple-arc"]', 'aria-pressed'), 'true');
    await page.click('[data-creation-show="exemple-tour"]');
    await sleep(400);
    l = await api('demo-cololight');
    assert.deepStrictEqual([l.drawing.id, l.drawing.frameCount, l.drawing.interval], ['exemple-tour', 6, 150]);
  });

  await check('Éditeur de dessin : peindre un hexagone, maille fine (114 LED), avertissement de conversion', async () => {
    // Un favori blanc et un favori couleur (créés depuis la fiche d'une lampe).
    await fetch(`${BASE}/api/favorites/white`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({brightness: 60, temperature: 10})});
    await fetch(`${BASE}/api/favorites/colour`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({h: 280, s: 90, v: 80})});
    await page.reload();
    await sleep(500);
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(200);
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(300);
    assert.strictEqual(await page.isHidden('#drawing-editor'), false);
    assert.strictEqual(await page.inputValue('#drawing-name'), 'My drawing');
    assert.strictEqual(await page.locator('#drawing-svg .draw-hex').count(), 6);
    // Palette commune : 5 couleurs + 5 blancs suggérés + « éteindre » ; puis les favoris (blancs et
    // couleurs ensemble) avec une étoile.
    assert.strictEqual(await page.locator('.paint-swatches .palette-pick').count(), 11);
    assert.ok(await page.locator('.paint-favorites .palette-pick.is-favorite .palette-star').count() >= 2, 'favoris avec étoile');
    // Peindre l'hexagone 0 avec la pastille rouge.
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : rouge"]');
    await page.click('#drawing-svg [data-hex="0"]');
    await sleep(120);
    // Passer en maille fine : 114 LED.
    await page.click('#mesh-fine');
    await sleep(200);
    assert.strictEqual(await page.locator('#drawing-svg .draw-led').count(), 114);
    await page.screenshot({path: `${OUT}/colo-draw-led.png`, clip: {x: 0, y: 40, width: 390, height: 760}});
    // Peindre une seule LED de l'hexagone 0 (rouge uni) en blanc, puis revenir en maille hexagone.
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : blanc neutre"]'); // blanc
    await page.click('#drawing-svg [data-led="1"]');
    await sleep(120);
    await page.click('#mesh-fine');
    await sleep(200);
    assert.strictEqual(await page.isVisible('#drawing-warn'), true, 'avertissement affiché');
    assert.deepStrictEqual(await page.locator('#drawing-actions button').allTextContents(), ['Garder la maille fine', 'Continuer']);
  });

  await check('Éditeur de dessin : « Continuer » revient en maille hexagone puis « Enregistrer » enregistre', async () => {
    await page.click('#drawing-actions button:has-text("Continuer")');
    await sleep(200);
    assert.strictEqual(await page.getAttribute('#mesh-fine', 'aria-checked'), 'false');
    assert.strictEqual(await page.locator('#drawing-svg .draw-hex').count(), 6);
    await page.click('#drawing-actions button:has-text("Enregistrer")');
    await sleep(500);
    assert.strictEqual(await page.isHidden('#drawing-editor'), true);
    const l = await api('demo-cololight');
    assert.deepStrictEqual([l.mode, l.drawing.id], ['drawing', 'demo-dessin'], 'affichée');
    const saved = await creation('demo-dessin');
    assert.strictEqual(saved.frames[0].length, 114);
    // L'hexagone 0 (LED 0) est bien rouge (suggestion rouge).
    assert.deepStrictEqual(saved.frames[0][0], [255, 0, 0]);
    assert.strictEqual(saved.mesh, 'large', 'maille retenue avec le dessin');
    assert.strictEqual(saved.name, 'My drawing', 'nom gardé');
  });

  await check('Éditeur de dessin : Annuler ne touche pas au dessin enregistré', async () => {
    const before = JSON.stringify(await creation('demo-dessin'));
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(250);
    await page.click('#drawing-svg [data-hex="2"]'); // une modif non enregistrée
    await sleep(100);
    await page.click('#drawing-cancel');
    await sleep(150);
    await page.click('#unsaved-confirm [data-action="discard"]');
    await sleep(200);
    assert.strictEqual(await page.isHidden('#drawing-editor'), true);
    assert.strictEqual(JSON.stringify(await creation('demo-dessin')), before, 'dessin inchangé');
  });

  await check('Éditeur de dessin : fermer avec des changements pose la question (Enregistrer / Ne pas enregistrer)', async () => {
    // Sans changement : fermeture directe, pas de question.
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(250);
    await page.click('#drawing-cancel');
    await sleep(150);
    assert.strictEqual(await page.locator('#unsaved-confirm').count(), 0, 'pas de question sans changement');
    assert.strictEqual(await page.isHidden('#drawing-editor'), true);

    // Un changement : Annuler, la croix, Échap et le fond posent la question.
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(250);
    const before = JSON.stringify(await creation('demo-dessin'));
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : vert"]');
    await page.click('#drawing-svg [data-hex="3"]');
    await sleep(100);
    for (const how of ['croix', 'Annuler', 'Échap', 'fond']) {
      if (how === 'croix') await page.click('#drawing-cancel');
      if (how === 'Annuler') await page.click('#drawing-actions button:has-text("Annuler")');
      if (how === 'Échap') await page.keyboard.press('Escape');
      if (how === 'fond') await page.mouse.click(5, 5);
      await sleep(150);
      assert.strictEqual(await page.locator('#unsaved-confirm').count(), 1, `question (${how})`);
      assert.match(await page.textContent('#unsaved-confirm-title'), /« My drawing » ne sont pas enregistrées/);
      assert.deepStrictEqual(await page.locator('#unsaved-confirm button').allTextContents(), ['Enregistrer', 'Ne pas enregistrer']);
      if (how === 'croix') await page.screenshot({path: `${OUT}/colo-unsaved.png`, clip: {x: 0, y: 40, width: 390, height: 780}});
      // Échap referme seulement la question : l'éditeur reste ouvert, la modif aussi.
      await page.keyboard.press('Escape');
      await sleep(120);
      assert.strictEqual(await page.locator('#unsaved-confirm').count(), 0, `question refermée (${how})`);
      assert.strictEqual(await page.isHidden('#drawing-editor'), false, `éditeur gardé (${how})`);
      assert.strictEqual(await page.isHidden('#view-detail'), false, `toujours sur la fiche (${how})`);
    }
    // Le fond de la question ramène aussi à l'éditeur.
    await page.click('#drawing-cancel');
    await sleep(150);
    await page.mouse.click(5, 5);
    await sleep(120);
    assert.strictEqual(await page.locator('#unsaved-confirm').count(), 0);
    assert.strictEqual(await page.isHidden('#drawing-editor'), false);
    assert.strictEqual(JSON.stringify(await creation('demo-dessin')), before, 'rien enregistré tant qu\'on n\'a pas répondu');

    // « Enregistrer » enregistre et ferme.
    await page.click('#drawing-cancel');
    await sleep(150);
    await page.click('#unsaved-confirm [data-action="save"]');
    await sleep(500);
    assert.strictEqual(await page.isHidden('#drawing-editor'), true);
    const saved = await creation('demo-dessin');
    assert.deepStrictEqual(saved.frames[0][3 * 19], [0, 255, 0], 'hexagone 3 en vert enregistré');
  });

  // ─── Retours de Jazonday (v0.7, 8 novembre) ───────────────────────────────────

  await check('Éditeur de dessin : interrupteur « Maille » Large / Fine, rouvert dans la dernière maille utilisée', async () => {
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(250);
    assert.strictEqual(await page.textContent('.mesh-title'), 'Maille');
    assert.deepStrictEqual(await page.locator('.mesh-label').allTextContents(), ['Large', 'Fine']);
    assert.strictEqual(await page.getAttribute('#mesh-fine', 'aria-checked'), 'false', 'rouvert en Large (dernier dessin)');
    await page.click('.mesh-label[data-mesh="fine"]'); // toucher « Fine » bascule aussi
    await sleep(150);
    assert.strictEqual(await page.getAttribute('#mesh-fine', 'aria-checked'), 'true');
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : bleu"]');
    await page.click('#drawing-svg [data-led="5"]');
    await page.click('#drawing-actions button:has-text("Enregistrer")');
    await sleep(500);
    assert.strictEqual((await creation('demo-dessin')).mesh, 'fine');
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(250);
    assert.strictEqual(await page.getAttribute('#mesh-fine', 'aria-checked'), 'true', 'rouvert en Fine');
    assert.strictEqual(await page.locator('#drawing-svg .draw-led').count(), 114);
    await page.screenshot({path: `${OUT}/colo-mesh-switch.png`, clip: {x: 0, y: 40, width: 390, height: 780}});
    await discardDrawing();
  });

  await check('Forme : plus de bouton « Effacer » ; la gomme de l\'éditeur efface tout, enregistrable à 1 hexagone', async () => {
    assert.ok((await api('demo-cololight')).shape, 'une forme est définie');
    assert.strictEqual(await page.locator('#shape-clear').count(), 0, 'plus de bouton hors de l\'éditeur');
    assert.strictEqual(await page.locator('#shape-buttons #led-find').count(), 0, 'repérage seulement dans l\'éditeur de dessin');
    await page.click('#shape-edit');
    await sleep(250);
    await page.click('#shape-erase');
    await sleep(120);
    assert.strictEqual(await page.locator('#shape-svg polygon.shape-hex').count(), 1, 'seul l\'hexagone du fil reste');
    assert.strictEqual(await page.isDisabled('#shape-erase'), true);
    await page.click('#shape-actions button:has-text("Suivant")');
    await sleep(200);
    await page.click('#shape-actions button:has-text("Terminer")');
    await sleep(500);
    assert.deepStrictEqual((await api('demo-cololight')).shape.hexes, [{q: 0, r: 0}]);
  });

  await check('Sans forme : dessin et effets restent possibles, sur un seul hexagone', async () => {
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(200);
    assert.strictEqual(await page.isDisabled('[data-new="static"]'), false, 'éditeur accessible sans forme');
    await page.click('[data-new="static"]');
    await sleep(250);
    assert.strictEqual(await page.inputValue('#drawing-name'), '', 'nouvelle création sans nom');
    assert.strictEqual(await page.isHidden('#drawing-editor'), false);
    await page.click('.mesh-label[data-mesh="fine"]');
    await sleep(150);
    assert.strictEqual(await page.locator('#drawing-svg .draw-led').count(), 19, 'les 19 LED d\'un hexagone');
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : vert"]');
    await page.click('#drawing-svg [data-led="9"]');
    await page.fill('#drawing-name', 'Point vert');
    await page.click('#drawing-actions button:has-text("Enregistrer")');
    await sleep(500);
    const made = await lastCreation();
    assert.deepStrictEqual([made.name, made.frameCount], ['Point vert', 1]);
    assert.strictEqual((await api('demo-cololight')).drawing.id, made.id, 'affichée');
    const frame = (await creation(made.id)).frames[0];
    assert.strictEqual(frame.length, 114, 'image complète pour la lampe');
    assert.notDeepStrictEqual(frame[9], [0, 0, 0], 'LED peinte');
    assert.ok(frame.slice(19).every(c => c[0] === 0 && c[1] === 0 && c[2] === 0), 'LED hors forme éteintes');
  });

  await check('Forme plus petite que la lampe (2 hexagones) enregistrée ; la lampe montre l\'hexagone suivant pendant l\'ordre', async () => {
    const previews = [];
    const listen = request => { if (request.url().includes('/preview')) previews.push(request.method()); };
    page.on('request', listen);
    await page.click('#shape-edit');
    await sleep(250);
    assert.match(await page.textContent('#shape-step-text'), /\(1 hexagone\)/);
    await page.click('#shape-svg [data-add="1,0"]');
    await sleep(120);
    await page.click('#shape-actions button:has-text("Suivant")');
    await sleep(250);
    assert.match(await page.textContent('#shape-step-text'), /n°2 est allumé en blanc/);
    await page.click('#shape-svg .shape-arrow[data-next="1,0"]');
    await sleep(200);
    await page.click('#shape-actions button:has-text("Terminer")');
    await sleep(500);
    page.off('request', listen);
    assert.deepStrictEqual((await api('demo-cololight')).shape.hexes, [{q: 0, r: 0}, {q: 1, r: 0}]);
    assert.ok(previews.filter(m => m === 'PUT').length >= 2, `aperçus envoyés : ${previews.join(', ')}`);
    assert.strictEqual(previews.at(-1), 'DELETE', 'aperçu arrêté à la fermeture');
  });

  await check('Navigation : les onglets ne touchent pas la lampe (éteinte, elle le reste)', async () => {
    await page.goto(BASE + '/#/lampe/demo-plafonnier');
    await sleep(300);
    if ((await api('demo-plafonnier')).on) {
      await page.click('#detail-power');
      await sleep(400);
    }
    const before = await api('demo-plafonnier');
    assert.strictEqual(before.on, false);
    for (const mode of ['colour', 'white', 'music', 'colour']) {
      await page.click(`.mode-switch .segment:has(input[value="${mode}"])`);
      await sleep(300);
      assert.strictEqual(await page.isVisible(`#panel-${mode}`), true, `panneau ${mode}`);
      assert.deepStrictEqual(await api('demo-plafonnier'), before, `onglet ${mode} : rien envoyé`);
    }
    // Un réglage choisi dans le panneau, lui, l'allume.
    await page.click('#favorites-colour .favorite.is-suggestion >> nth=1');
    await sleep(400);
    const l = await api('demo-plafonnier');
    assert.deepStrictEqual([l.on, l.mode], [true, 'colour']);
  });

  await check('Repérer les LED : 19 touches sur le premier hexagone, 2 sur les autres, enregistré', async () => {
    const hexes = [{q: 0, r: 0}, {q: 1, r: 0}, {q: 1, r: -1}];
    await fetch(`${BASE}/api/cololight/demo-cololight/shape`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({hexes}),
    });
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(400);
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(200);
    await page.click('[data-creation-edit="demo-dessin"]');
    await sleep(250);
    await page.click('#drawing-actions button:has-text("Tout éteindre")'); // pas de demande en repassant en large
    await page.click('.mesh-label[data-mesh="large"]');
    await sleep(150);
    assert.strictEqual(await page.isVisible('#led-find'), false, 'pas de repérage en maille large');
    await page.click('.mesh-label[data-mesh="fine"]');
    await sleep(150);
    assert.strictEqual(await page.isVisible('#led-find'), true, 'repérage en maille fine');
    assert.strictEqual(await page.textContent('#led-find'), 'Repérer les LED');
    await page.click('#led-find');
    assert.strictEqual(await page.isHidden('#led-editor'), false, 'l\'outil s\'ouvre');
    assert.match(await page.textContent('#led-step-text'), /Hexagone n°1.*\(1\/19\)/);
    assert.strictEqual(await page.locator('#led-svg .led-dot').count(), 19);
    // Premier hexagone : on touche les LED dans l'ordre inverse de nos rangées.
    const order = Array.from({length: 19}, (_, k) => 18 - k);
    for (const position of order.slice(0, 3)) await page.click(`#led-svg [data-position="${position}"]`);
    // « Annuler la dernière » retire une touche.
    await page.click('#led-actions button:has-text("Annuler la dernière")');
    assert.match(await page.textContent('#led-step-text'), /\(3\/19\)/);
    assert.strictEqual(await page.locator('#led-svg .led-dot-found').count(), 2);
    for (const position of order.slice(2)) await page.click(`#led-svg [data-position="${position}"]`);
    // Hexagone 2 : identique au premier (rotation 0) → la LED 0 est à order[0], la 18 à order[18].
    assert.match(await page.textContent('#led-step-text'), /Hexagone n°2.*\(1\/2\)/);
    await page.click(`#led-svg [data-position="${order[0]}"]`);
    assert.strictEqual(await page.locator('#led-svg .led-dot-found').count(), 1, 'la LED touchée se colore aussi ici');
    await page.click(`#led-svg [data-position="${order[18]}"]`);
    // Hexagone 3 : deux touches qui ne collent à aucune rotation → LED par LED.
    assert.match(await page.textContent('#led-step-text'), /Hexagone n°3/);
    await page.click(`#led-svg [data-position="${order[0]}"]`);
    await page.click('#led-svg [data-position="1"]'); // la LED 18 est en 0 : 1 ne colle pas
    assert.match(await page.textContent('#led-step-text'), /Hexagone n°3.*\(1\/19\)/);
    for (const position of order) await page.click(`#led-svg [data-position="${position}"]`);
    await sleep(400);
    assert.strictEqual(await page.isHidden('#led-editor'), true, 'l\'outil se referme');
    assert.strictEqual(await page.isHidden('#drawing-editor'), false, 'l\'éditeur de dessin reste ouvert');
    const l = await api('demo-cololight');
    assert.deepStrictEqual(l.shape.leds, [order, order, order]);
    assert.strictEqual(await page.textContent('#led-find'), 'Repérer de nouveau');
    // L'éditeur suit le repérage : la position 18 à l'écran est la LED 0.
    assert.strictEqual(await page.getAttribute('#drawing-svg .draw-led >> nth=18', 'data-led'), '0');
    await discardDrawing();
  });

  await check('Forme : plus de 6 hexagones permis ; plus de bouton « Miroir »', async () => {
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(400);
    await page.click('#shape-edit');
    await sleep(250);
    await page.click('#shape-erase');
    // 7 hexagones en ligne vers le haut-droite : plus que les 114 LED de la démo.
    for (let i = 1; i <= 6; i++) {
      await page.click(`#shape-svg [data-add="${i},${-i}"]`);
      await sleep(60);
    }
    assert.match(await page.textContent('#shape-step-text'), /\(7 hexagones\)/);
    await page.click('#shape-actions button:has-text("Suivant")');
    await sleep(200);
    assert.strictEqual(await page.locator('#shape-mirror').count(), 0);
    for (let i = 1; i <= 6; i++) {
      await page.click(`#shape-svg .shape-arrow[data-next="${i},${-i}"]`);
      await sleep(60);
    }
    await page.click('#shape-actions button:has-text("Terminer")');
    await sleep(500);
    const expected = Array.from({length: 7}, (_, i) => ({q: i, r: -i || 0}));
    assert.deepStrictEqual((await api('demo-cololight')).shape.hexes, expected);
  });

  await check('Dessin animé : bande d\'images, vitesse, aperçu, enregistré et joué ; la fiche suit l\'animation', async () => {
    await fetch(`${BASE}/api/cololight/demo-cololight/shape`, {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({hexes: [{q: 0, r: 0}, {q: 1, r: -1}]}),
    });
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(400);
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(200);
    await page.click('[data-new="animated"]');
    await sleep(250);
    await page.click('.mesh-label[data-mesh="large"]');
    if (await page.isVisible('#drawing-actions button:has-text("Continuer")')) await page.click('#drawing-actions button:has-text("Continuer")');
    assert.strictEqual(await page.locator('#drawing-film .film-thumb').count(), 2, 'une animation commence avec deux images');
    // Une seule image : pas de vitesse, rien à supprimer.
    await page.click('[data-film="remove"]');
    assert.strictEqual(await page.isVisible('#film-speed'), false, 'pas de vitesse avec une seule image');
    assert.strictEqual(await page.isDisabled('[data-film="remove"]'), true);
    // Image 1 : rouge en bas ; image 2 (nouvelle, noire) : vert en haut ; image 3 : copie de la 2.
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : rouge"]');
    await page.click('#drawing-svg [data-hex="0"]');
    await page.click('[data-film="add"]');
    assert.strictEqual(await page.getAttribute('#drawing-svg [data-hex="0"]', 'fill'), 'rgb(0 0 0)', 'image ajoutée vide');
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : vert"]');
    await page.click('#drawing-svg [data-hex="1"]');
    await page.click('[data-film="duplicate"]');
    assert.strictEqual(await page.locator('#drawing-film .film-thumb').count(), 3);
    assert.strictEqual(await page.getAttribute('.film-thumb[data-frame="2"]', 'aria-pressed'), 'true');
    // Déplacer la 3e à gauche, puis la supprimer.
    await page.click('[data-film="left"]');
    assert.strictEqual(await page.getAttribute('.film-thumb[data-frame="1"]', 'aria-pressed'), 'true');
    await page.click('[data-film="remove"]');
    assert.strictEqual(await page.locator('#drawing-film .film-thumb').count(), 2);
    // Vitesse : 10 img/s.
    assert.strictEqual(await page.isVisible('#film-speed'), true);
    await page.$eval('#film-speed', (el, value) => { el.value = value; el.dispatchEvent(new Event('input', {bubbles: true})); }, '8');
    assert.strictEqual(await page.textContent('#film-speed-value'), '10 img/s');
    // Aperçu : défile à l'écran, sans enregistrer.
    await page.click('#film-play');
    await sleep(80);
    assert.strictEqual(await page.textContent('#film-play'), 'Arrêter');
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      seen.add(await page.getAttribute('#drawing-svg [data-hex="0"]', 'fill'));
      await sleep(60);
    }
    assert.ok(seen.size >= 2, 'les images défilent à l\'écran');
    await page.click('#film-play');
    assert.strictEqual(await page.textContent('#film-play'), 'Aperçu sur la lampe');
    await page.click('#drawing-actions button:has-text("Enregistrer")');
    await sleep(500);
    const made = await lastCreation();
    assert.deepStrictEqual([made.name, made.frameCount, made.interval], ['Animation 1', 2, 100], 'nom proposé');
    const l = await api('demo-cololight');
    assert.strictEqual(l.mode, 'drawing');
    assert.strictEqual(l.drawing.frameCount, 2, 'la lampe joue l\'animation');
    assert.match(await page.locator(`[data-creation-show="${made.id}"]`).textContent(), /Animation 1\s*2 images · 10 img\/s/);
    // La fiche suit l'animation (au plus 10 fois par seconde).
    const fills = new Set();
    for (let i = 0; i < 6; i++) {
      fills.add(await page.getAttribute('#cololight-svg polygon[data-index="0"]', 'fill'));
      await sleep(70);
    }
    assert.ok(fills.size >= 2, 'la figure de la fiche change d\'image');
  });

  await check('Animation qui clignote : vitesse limitée à 3 éclats par seconde, annoncée dans l\'éditeur', async () => {
    await page.click('[data-new="animated"]');
    await sleep(250);
    await page.click('.mesh-label[data-mesh="large"]');
    if (await page.isVisible('#drawing-actions button:has-text("Continuer")')) await page.click('#drawing-actions button:has-text("Continuer")');
    // Vitesse au maximum : tant que rien ne clignote, elle est libre.
    await page.$eval('#film-speed', el => { el.value = el.max; el.dispatchEvent(new Event('input', {bubbles: true})); });
    assert.strictEqual(await page.textContent('#film-speed-value'), '100 img/s');
    assert.strictEqual(await page.isHidden('#film-speed-note'), true);
    // Image 1 noire, image 2 toute blanche : un éclat par tour.
    await page.click('.film-thumb[data-frame="1"]');
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : blanc neutre"]');
    const hexCount = await page.locator('#drawing-svg [data-hex]').count();
    for (let hex = 0; hex < hexCount; hex++) await page.click(`#drawing-svg [data-hex="${hex}"]`);
    await sleep(100);
    assert.strictEqual(await page.isVisible('#film-speed-note'), true);
    assert.match(await page.textContent('#film-speed-note'), /Vitesse limitée à .* img\/s .*3 éclats par seconde/);
    const shown = Number((await page.textContent('#film-speed-value')).replace(' img/s', '').replace(',', '.'));
    assert.ok(shown <= 6.1 && shown >= 5, `vitesse annoncée : ${shown} img/s (2 images, 3 éclats par seconde)`);
    await page.locator('#film-speed-note').scrollIntoViewIfNeeded();
    await page.screenshot({path: `${OUT}/colo-speed-limit.png`, clip: {x: 0, y: 40, width: 390, height: 780}});
    // Enregistrée : le hub garde la vitesse limitée, la vignette l'affiche.
    await page.fill('#drawing-name', 'Clignote');
    await page.click('#drawing-actions button:has-text("Enregistrer")');
    await sleep(500);
    const made = await lastCreation();
    assert.strictEqual(made.name, 'Clignote');
    assert.ok(made.interval >= 163, `intervalle enregistré : ${made.interval} ms`);
    assert.ok((await api('demo-cololight')).drawing.interval >= 163, 'jouée à la vitesse limitée');
    // Rouverte : curseur à la vitesse enregistrée, plus d'avertissement.
    await page.click(`[data-creation-edit="${made.id}"]`);
    await sleep(250);
    assert.strictEqual(await page.isHidden('#film-speed-note'), true);
    await page.click('#drawing-actions .drawing-delete');
    await page.click('#drawing-actions .drawing-delete');
    await sleep(400);
    assert.ok(!(await api('demo-cololight')).creations.some(item => item.id === made.id), 'création d\'essai supprimée');
  });

  await check('Éditeur de dessin : teinte, saturation, intensité saisies au clavier, comme l\'onglet Coloré', async () => {
    await page.click('[data-new="static"]');
    await sleep(250);
    assert.deepStrictEqual(await page.locator('#paint-sliders .control-label').allTextContents(), ['Teinte', 'Saturation', 'Intensité']);
    for (const [id, value] of [['paint-h-number', '120'], ['paint-s-number', '100'], ['paint-v-number', '0']]) {
      await page.fill(`#${id}`, value);
      await page.press(`#${id}`, 'Enter');
    }
    assert.strictEqual(await page.inputValue('#paint-v-number'), '1', 'intensité ramenée à 1 %');
    assert.deepStrictEqual([await page.inputValue('#paint-h'), await page.inputValue('#paint-s'), await page.inputValue('#paint-v')], ['120', '100', '1'], 'curseurs suivis');
    await page.fill('#paint-v-number', '100');
    await page.press('#paint-v-number', 'Enter');
    await page.click('#drawing-svg [data-hex="0"]');
    await sleep(100);
    const fill = await page.locator('#drawing-svg [data-hex="0"]').getAttribute('fill');
    assert.strictEqual(fill, 'rgb(0 255 0)', 'vert saisi au clavier');
    // Le curseur met à jour la valeur affichée.
    await page.$eval('#paint-h', el => { el.value = '240'; el.dispatchEvent(new Event('input', {bubbles: true})); });
    assert.strictEqual(await page.inputValue('#paint-h-number'), '240');
    // Une suggestion aussi.
    await page.click('.paint-swatches .palette-pick[aria-label="Peindre : rouge"]');
    assert.strictEqual(await page.inputValue('#paint-h-number'), '0');
    await page.locator('#paint-sliders').screenshot({path: `${OUT}/colo-paint-saisie.png`});
    await discardDrawing();
  });

  await check('Effets : pendant une capture (changements rapides d\'autres lampes), les tuiles restent en place et les vignettes animées avancent', async () => {
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(400);
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(250);
    // Marque les tuiles : si le panneau est reconstruit, la marque disparaît.
    await page.$$eval('#effects-body .effect-tile', tiles => tiles.forEach(tile => { tile.dataset.mark = '1'; }));
    const tile = page.locator('#effects-body [data-effect]').first();
    await tile.hover();
    await sleep(400); // fin de la transition du fond
    const hovered = await tile.evaluate(el => getComputedStyle(el).backgroundColor);
    // Une vignette animée native (Tour de piste) : ses couleurs, relevées pendant le flot.
    const thumb = '#effects-body .native-drawings [data-creation="exemple-tour"] polygon';
    const seen = new Set();
    // Comme la Musique : l'état d'une autre lampe change 12 fois par seconde pendant 2,5 s.
    for (let i = 0; i < 30; i++) {
      fetch(`${BASE}/api/lights/demo-lampe`, {method: 'PATCH', body: JSON.stringify({on: true, brightness: 20 + (i % 2) * 40})});
      await sleep(80);
      seen.add(await page.locator(thumb).evaluateAll(list => list.map(el => el.getAttribute('fill')).join('|')));
      assert.strictEqual(await tile.evaluate(el => getComputedStyle(el).backgroundColor), hovered, `survol gardé (${i})`);
    }
    assert.strictEqual(await page.locator('#effects-body .effect-tile:not([data-mark])').count(), 0, 'aucune tuile remplacée');
    // Images différentes de « Tour de piste » pour la forme actuelle (elle dépend des tests d'avant).
    const tour = (await api('demo-cololight')).nativeDrawings.find(item => item.id === 'exemple-tour');
    const distinct = new Set(tour.hexColours.map(frame => frame.map(rgb => rgb.join(' ')).join('|'))).size;
    assert.ok(distinct >= 2, `${distinct} images différentes`);
    assert.ok(seen.size >= distinct, `vignette animée : ${seen.size} images vues en 2,5 s sur ${distinct}`);
    // Choisir un effet met toujours à jour la tuile enfoncée, sans reconstruire.
    await page.click('#effects-body [data-effect]:nth-child(1)', {timeout: 2000}).catch(() => tile.click());
    await sleep(400);
    assert.strictEqual(await tile.getAttribute('aria-pressed'), 'true');
    assert.strictEqual(await page.locator('#effects-body .effect-tile:not([data-mark])').count(), 0);
  });

  await check('Mes créations : « Supprimer » demande confirmation puis retire la création', async () => {
    const made = await lastCreation();
    await page.click(`[data-creation-edit="${made.id}"]`);
    await sleep(300);
    // « Supprimer » sur la même ligne qu'« Annuler » et « Enregistrer » (aussi en confirmation).
    const sameRow = async () => {
      const tops = await page.locator('#drawing-actions .drawing-actions-end button').evaluateAll(list =>
        list.map(button => Math.round(button.getBoundingClientRect().top)));
      const right = await page.locator('#drawing-actions .drawing-actions-end button:last-child').evaluate(button =>
        button.getBoundingClientRect().right <= button.closest('.editor-sheet').getBoundingClientRect().right);
      return tops.length === 3 && new Set(tops).size === 1 && right;
    };
    assert.ok(await sameRow(), 'Supprimer, Annuler, Enregistrer sur une ligne');
    await page.click('#drawing-actions button:has-text("Supprimer")');
    assert.ok(await sameRow(), 'toujours sur une ligne en confirmation');
    assert.strictEqual(await page.isHidden('#drawing-editor'), false, 'pas encore supprimée');
    assert.strictEqual(await page.getAttribute('#drawing-actions .drawing-delete', 'aria-label'), 'Confirmer la suppression');
    assert.strictEqual(await page.isVisible('#drawing-actions .drawing-delete .label-short'), true, 'petit écran : « Confirmer »');
    await page.click('#drawing-actions .drawing-delete');
    await sleep(500);
    assert.strictEqual(await page.isHidden('#drawing-editor'), true);
    assert.ok(!(await api('demo-cololight')).creations.some(item => item.id === made.id));
    assert.strictEqual(await page.locator(`[data-creation-show="${made.id}"]`).count(), 0);
  });

  await check('Musique (0.7.1) : groupe « Effets de la Cololight » à part, seulement pour la Cololight', async () => {
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(400);
    await page.click('.mode-switch .segment:has(input[value="music"])');
    await sleep(500);
    assert.strictEqual(await page.isVisible('#cololight-ambiances-block'), true);
    assert.deepStrictEqual(await page.locator('#cololight-ambiances .ambiance-name').allTextContents(),
      ['Spectre réparti', 'Vague sur les coups', 'VU-mètre']);
    assert.strictEqual(await page.locator('#cololight-ambiances .ambiance-edit').count(), 0, 'pas de crayon (couleurs fixes)');
    assert.strictEqual(await page.locator('#ambiances .ambiance').count(), 3, 'ambiances universelles à part');
    await page.click('[data-ambiance="cl-wave"] .ambiance-pick');
    await sleep(400);
    assert.strictEqual((await api('demo-cololight')).music.ambiance, 'cl-wave');
    assert.strictEqual(await page.isChecked('#cololight-ambiances input[value="cl-wave"]'), true);
    assert.strictEqual(await page.locator('input[name="ambiance"]:checked').count(), 1, 'un seul choix en tout');
    // Depuis la Musique, « Effets » s'ouvre (la musique continue tant qu'on ne choisit rien).
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(300);
    assert.strictEqual(await page.isVisible('#panel-effects'), true, 'panneau Effets ouvert depuis Musique');
    assert.strictEqual(await page.isChecked('input[name="mode"][value="effect"]'), true);
    assert.strictEqual((await api('demo-cololight')).music.ambiance, 'cl-wave', 'toujours en Musique');
    await page.click('.effect-tile[data-effect="rainbow"]');
    await sleep(400);
    let l = await api('demo-cololight');
    assert.deepStrictEqual([l.music, l.mode, l.effect], [null, 'effect', 'rainbow'], 'choisir un effet quitte la Musique');
    // Retour à l'onglet Musique : rien ne change tant qu'on ne choisit pas d'ambiance.
    await page.click('.mode-switch .segment:has(input[value="music"])');
    await sleep(400);
    assert.strictEqual(await page.isVisible('#panel-music'), true);
    assert.strictEqual((await api('demo-cololight')).music, null, 'toujours sur l\'effet');
    assert.strictEqual(await page.locator('input[name="ambiance"]:checked').count(), 0, 'aucune ambiance cochée');
    await page.click('[data-ambiance="cl-spread"] .ambiance-pick');
    await sleep(400);
    l = await api('demo-cololight');
    assert.strictEqual(l.music?.ambiance, 'cl-spread', 'de nouveau en Musique');
    // Une ampoule n'a pas ce groupe.
    await page.goto(BASE + '/#/lampe/demo-lampe');
    await sleep(400);
    await page.click('.mode-switch .segment:has(input[value="music"])');
    await sleep(400);
    assert.strictEqual(await page.isHidden('#cololight-ambiances-block'), true);
  });

  await check('Musique avec capture : on parcourt les onglets sans rien changer, choisir applique ; une seule sélection en tout', async () => {
    // Capture simulée : un PC envoie ses mesures du son, 30 fois par seconde.
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/api/music/stream', {headers: {origin: BASE}});
    await new Promise(resolve => ws.on('open', resolve));
    const feed = setInterval(() => ws.send(JSON.stringify({t: 'f', l: 0.6, ba: 0.5, mi: 0.4, tr: 0.3, bt: 0, bs: 0, q: false, b: new Array(16).fill(0.4)})), 33);
    // Clic réaliste : appui, 120 ms, relâchement (pendant que la fiche se redessine).
    const press = async selector => {
      const target = page.locator(selector).first();
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await sleep(120);
      await page.mouse.up();
      await sleep(500);
    };
    const tab = mode => press(`.mode-switch .segment:has(input[value="${mode}"])`);
    // Tout ce qui est coché dans la fiche, panneaux cachés compris.
    const selections = () => page.evaluate(() => [
      ...[...document.querySelectorAll('input[name="ambiance"]:checked')].map(input => `ambiance:${input.value}`),
      ...[...document.querySelectorAll('.favorites-list [aria-current="true"]')].map(button => `favori:${button.closest('.favorites-list').id}`),
      ...[...document.querySelectorAll('#effects-body [aria-pressed="true"]')].map(button => `effet:${button.dataset.effect || button.dataset.creationShow}`),
    ]);
    try {
      await page.goto(BASE + '/#/lampe/demo-cololight');
      await sleep(400);
      await tab('music');
      await press('[data-ambiance="cl-spread"] .ambiance-pick');
      let l = await api('demo-cololight');
      assert.strictEqual(l.music?.ambiance, 'cl-spread');
      assert.deepStrictEqual(await selections(), ['ambiance:cl-spread']);

      // Parcourir Blanc, Coloré, Effets : la musique continue, l'ambiance reste la seule cochée.
      for (const mode of ['white', 'colour', 'effect']) {
        await tab(mode);
        assert.strictEqual(await page.isVisible(`#panel-${mode === 'effect' ? 'effects' : mode}`), true, `panneau ${mode}`);
        assert.strictEqual(await page.isChecked(`input[name="mode"][value="${mode}"]`), true);
        assert.strictEqual((await api('demo-cololight')).music?.ambiance, 'cl-spread', `onglet ${mode} : toujours en Musique`);
        assert.deepStrictEqual(await selections(), ['ambiance:cl-spread'], `onglet ${mode} : une seule sélection`);
      }

      // Une création choisie dans Effets : la Musique s'arrête, seule la création est cochée.
      await press('#effects-body [data-creation-show="exemple-arc"]');
      l = await api('demo-cololight');
      assert.deepStrictEqual([l.music, l.mode, l.drawing?.id], [null, 'drawing', 'exemple-arc'], 'création affichée, Musique quittée');
      assert.deepStrictEqual(await selections(), ['effet:exemple-arc']);

      // Retour en Musique, puis un blanc choisi depuis l'onglet Blanc.
      await tab('music');
      assert.deepStrictEqual(await selections(), ['effet:exemple-arc'], 'onglet Musique seul : rien ne change');
      await press('[data-ambiance="cl-vu"] .ambiance-pick');
      assert.deepStrictEqual(await selections(), ['ambiance:cl-vu']);
      await tab('white');
      await press('#favorites-white .favorite.is-suggestion >> nth=1');
      l = await api('demo-cololight');
      assert.deepStrictEqual([l.music, l.mode], [null, 'white'], 'blanc choisi : Musique quittée');
      assert.deepStrictEqual(await selections(), ['favori:favorites-white']);

      // Musique, puis une couleur depuis Coloré.
      await tab('music');
      await press('[data-ambiance="pulse"] .ambiance-pick');
      assert.strictEqual((await api('demo-cololight')).music?.ambiance, 'pulse');
      await tab('colour');
      await press('#favorites-colour .favorite.is-suggestion >> nth=2');
      l = await api('demo-cololight');
      assert.deepStrictEqual([l.music, l.mode], [null, 'colour'], 'couleur choisie : Musique quittée');
      assert.deepStrictEqual(await selections(), ['favori:favorites-colour']);

      // Musique, puis un curseur bougé dans Blanc.
      await tab('music');
      await press('[data-ambiance="cl-wave"] .ambiance-pick');
      await tab('white');
      await page.$eval('#white-brightness', el => { el.value = '40'; el.dispatchEvent(new Event('input', {bubbles: true})); el.dispatchEvent(new Event('change', {bubbles: true})); });
      await sleep(500);
      l = await api('demo-cololight');
      assert.deepStrictEqual([l.music, l.mode, l.brightness], [null, 'white', 40], 'curseur : Musique quittée');

      // Musique, puis un effet intégré.
      await tab('music');
      await press('[data-ambiance="cl-spread"] .ambiance-pick');
      await tab('effect');
      await press('#effects-body [data-effect="rainbow"]');
      l = await api('demo-cololight');
      assert.deepStrictEqual([l.music, l.mode, l.effect], [null, 'effect', 'rainbow']);
      assert.deepStrictEqual(await selections(), ['effet:rainbow']);

      // En revenant sur la fiche, l'onglet ouvert est celui de ce que fait la lampe.
      await page.goto(BASE + '/#/lampe/demo-lampe');
      await sleep(300);
      await page.goto(BASE + '/#/lampe/demo-cololight');
      await sleep(400);
      assert.strictEqual(await page.isChecked('input[name="mode"][value="effect"]'), true, 'onglet Effets (effet en cours)');
    } finally {
      clearInterval(feed);
      ws.close();
    }
  });

  await check('Musique : l\'aperçu de la fiche suit la lampe en direct (hexagones de la Cololight, couleur d\'une ampoule)', async () => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/api/music/stream', {headers: {origin: BASE}});
    await new Promise(resolve => ws.on('open', resolve));
    let i = 0;
    const feed = setInterval(() => {
      const level = 0.3 + 0.5 * Math.abs(Math.sin(i++ / 4));
      ws.send(JSON.stringify({t: 'f', l: level, ba: level, mi: 0.4, tr: 0.3, bt: 0, bs: 0.5, q: false, b: Array.from({length: 16}, (_, k) => (k % 3 ? level : 0.1))}));
    }, 30);
    try {
      // Cololight en Spectre réparti : chaque hexagone de la figure change de couleur.
      await fetch(`${BASE}/api/music/lamps/demo-cololight`, {method: 'PUT', body: JSON.stringify({ambiance: 'cl-spread'})});
      await page.goto(BASE + '/#/lampe/demo-cololight');
      await sleep(500);
      const seenHexes = new Set();
      for (let k = 0; k < 20; k++) {
        seenHexes.add(await page.$$eval('#cololight-svg .figure-hex', list => list.map(el => el.getAttribute('fill')).join('|')));
        await sleep(100);
      }
      assert.ok(seenHexes.size >= 5, `figure : ${seenHexes.size} aspects différents en 2 s`);
      const hexFills = [...seenHexes].at(-1).split('|');
      assert.ok(new Set(hexFills).size > 1, `hexagones de couleurs différentes : ${hexFills.join(', ')}`);
      await page.locator('#cololight-figure').screenshot({path: `${OUT}/colo-musique-apercu.png`});

      // Ampoule en méthode « Musique » (DP 27, hors état) : la couleur de la fiche suit.
      await fetch(`${BASE}/api/music/lamps/demo-lampe`, {method: 'PUT', body: JSON.stringify({ambiance: 'spectrum', method: 'music', rate: 10})});
      await page.goto(BASE + '/#/lampe/demo-lampe');
      await sleep(500);
      const seenBulb = new Set();
      for (let k = 0; k < 20; k++) {
        seenBulb.add(await page.$eval('#view-detail', el => `${el.style.getPropertyValue('--light')}/${el.style.getPropertyValue('--light-alpha')}`));
        await sleep(100);
      }
      assert.ok(seenBulb.size >= 5, `ampoule : ${seenBulb.size} couleurs en 2 s`);
    } finally {
      clearInterval(feed);
      ws.close();
      for (const id of ['demo-cololight', 'demo-lampe']) await fetch(`${BASE}/api/music/lamps/${id}`, {method: 'DELETE'});
    }
  });

  await check('Éditeurs (forme, dessin, repérage) : la feuille défile quand elle dépasse l\'écran', async () => {
    await page.setViewportSize({width: 390, height: 560});
    await page.goto(BASE + '/#/lampe/demo-cololight');
    await sleep(400);
    // Comme un utilisateur : la molette (ou le doigt) au-dessus de la feuille.
    const scrolls = async selector => {
      const sheet = page.locator(selector);
      const box = await sheet.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const before = await sheet.evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, 600);
      await sleep(250);
      const info = await sheet.evaluate(el => ({
        tall: el.scrollHeight > el.clientHeight + 4, top: el.scrollTop, fits: el.getBoundingClientRect().bottom <= innerHeight + 1,
      }));
      await sheet.evaluate(el => { el.scrollTop = 0; });
      return {tall: info.tall, moved: info.top > before, fits: info.fits};
    };
    // Dessin (animation : bande d'images + palette + favoris).
    await page.click('.mode-switch .segment:has(input[value="effect"])');
    await sleep(200);
    await page.click('[data-new="animated"]');
    await sleep(300);
    let r = await scrolls('#drawing-editor .editor-sheet');
    assert.deepStrictEqual(r, {tall: true, moved: true, fits: true}, 'éditeur de dessin');
    // Le bouton « Enregistrer », tout en bas, est atteignable.
    await page.locator('#drawing-actions button:has-text("Enregistrer")').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('#drawing-actions button:has-text("Enregistrer")').isVisible());
    await page.click('#drawing-cancel');
    await sleep(200);
    // Forme.
    await page.click('#shape-edit');
    await sleep(300);
    r = await scrolls('#shape-editor .editor-sheet');
    assert.ok(r.fits && (!r.tall || r.moved), `éditeur de forme : ${JSON.stringify(r)}`);
    await page.keyboard.press('Escape');
    await page.setViewportSize({width: 390, height: 844});
  });

  await browser.close();
  return {results, errors};
}
