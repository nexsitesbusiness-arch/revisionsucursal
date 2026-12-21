// Colores para la caja dividida (recepción): reparto parejo automático, franja grande al escanear, resumen por color,
// memoria entre pedidos y, con servidor, dos tablets con los mismos colores.
// Uso: bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 node servidor/tests/navegador_colores.js
//      (o BASE=http://127.0.0.1:8765 con python3 -m http.server 8765, sin servidor)
const { chromium } = require('playwright'); const path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8780', E = path.join(__dirname, '..', '..', 'ejemplos');
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const tablet = async () => { const c = await b.newContext({ viewport: { width: 1280, height: 900 } }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); return p; };
  const P = await tablet();
  const pick = async (s, t) => { await P.click(`${s} .dd-btn`); await P.click(`.dd-pop li:has-text("${t}")`); };
  await P.goto(BASE + '/'); await P.waitForSelector('#view-login:not([hidden])');
  const SERVER = await P.evaluate(() => fetch('api/estado.php').then((r) => r.json()).then((j) => j.modo === 'servidor').catch(() => false));
  await P.fill('#setupNombre', 'Admin'); await P.fill('#loginUser', 'admin'); await P.fill('#loginPass', 'Central2026'); await P.fill('#setupPass2', 'Central2026');
  await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])');
  await P.click('#btnHomeUsers'); await P.click('[data-newrole=auxiliar]'); await P.fill('#dlgBody [name=nombre]', 'Aux'); await P.fill('#dlgBody [name=usuario]', 'aux'); await P.fill('#dlgBody [name=pass]', 'Cuenta2026'); await P.fill('#dlgBody [name=sucursal]', 'CL0099 CENTRO'); await P.click('#dlgActions .primary'); await P.waitForTimeout(300);
  await P.click('#btnUser'); await P.click('#dlgBody button[value=catalog]'); await P.setInputFiles('#fileCatalog', E + '/maestro-ejemplo.xlsx'); await P.waitForSelector('#catalogStatus.ok');
  for (const f of ['guia-despacho-ejemplo.xml', 'guia-despacho-ejemplo.pdf']) {
    await P.click('#btnHome'); await P.click('#btnNewOrder'); await P.setInputFiles('#fileExcel', E + '/' + f); await P.waitForSelector('#loadStatus.ok, #loadStatus.warn', { timeout: 60000 });
    await P.click('#btnSaveOrder'); await P.waitForSelector('#view-order:not([hidden])');
  }
  await P.click('#btnUser'); await P.click('#dlgBody button[value=logout]'); await P.waitForSelector('#view-login:not([hidden])'); await P.waitForTimeout(200);
  await P.fill('#loginUser', 'aux'); await P.fill('#loginPass', 'Cuenta2026'); await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])');
  await P.click('#orderList tr:has-text("Guía 999901")'); await P.click('#btnStartCount'); await P.waitForSelector('#countList li.item');
  ok(!(await P.$('.grp-chip')), 'con "Colores" apagado no aparecen colores');
  await P.check('#colorOn'); await P.waitForTimeout(800);
  const chips = await P.$$eval('#countList li.item', (l) => l.map((li) => [li.querySelector('.name').textContent.trim(), (li.querySelector('.grp-chip') || {}).textContent]));
  ok(chips.every((c) => c[1]), 'con "Colores" encendido, cada producto tiene su color');
  const porColor = {}; chips.forEach((c) => { porColor[c[1]] = (porColor[c[1]] || 0) + 1; });
  ok(Object.keys(porColor).length === 6 && Object.values(porColor).every((n) => n === 1), 'reparto parejo automático: 6 productos en 6 colores ' + JSON.stringify(porColor));
  await P.fill('#search', '0107800038041210' + '17270131' + '10CF2411'); await P.press('#search', 'Enter'); await P.waitForTimeout(400);
  const colCef = chips.find((c) => /CEFALMIN/.test(c[0]))[1];
  ok(await P.isVisible('#colorBanner') && (await P.textContent('#colorBanner')).toUpperCase().includes(colCef.toUpperCase()) && /CEFALMIN/.test(await P.textContent('#colorBanner')), `al escanear, franja grande "${colCef.toUpperCase()} · CEFALMIN"`);
  await P.screenshot({ path: path.join(require('os').tmpdir(), 'colores-banner.png') });
  await P.click('#btnColorSum'); await P.waitForSelector('#dlg[open] .grp-sum');
  const sum = (await P.textContent('#dlgBody')).replace(/\s+/g, ' ');
  ok((await P.$$('#dlgBody .grp-sum')).length === 6 && sum.includes('CEFALMIN') && /1 unid/.test(sum), 'resumen por color con lo contado');
  await P.click('#dlgActions .primary');
  // Otro pedido con los mismos productos: mismos colores
  await P.click('#btnHome'); await P.click('#orderList tr:has-text("Guía 999902")'); await P.click('#btnStartCount'); await P.waitForSelector('#countList li.item'); await P.waitForTimeout(600);
  const chips2 = await P.$$eval('#countList li.item', (l) => l.map((li) => [li.querySelector('.name').textContent.trim(), (li.querySelector('.grp-chip') || {}).textContent]));
  const comunes = chips2.filter((c) => chips.find((x) => x[0] === c[0]));
  ok(comunes.length >= 3 && comunes.every((c) => chips.find((x) => x[0] === c[0])[1] === c[1]) && chips2.every((c) => c[1]), `el siguiente pedido repite los mismos colores (${comunes.length} productos en común) y da color a los nuevos`);
  // Agregado a mano ("No está en la lista"): también recibe color y entra al resumen
  await P.click('#btnAddExtra'); await P.waitForSelector('#dlg[open]');
  await P.fill('#dlgBody [name=producto]', 'CAJA MANUAL PRUEBA'); await P.fill('#dlgBody [name=cantidad]', '3'); await P.click('#dlgActions .primary'); await P.waitForTimeout(400);
  ok(await P.isVisible('#colorBanner') && /^(VERDE|AMARILLO|MORADO|AZUL|ROJO|NARANJO).*CAJA MANUAL PRUEBA/.test((await P.textContent('#colorBanner')).trim().toUpperCase()), 'un producto agregado a mano también dice a qué color va: ' + (await P.textContent('#colorBanner')).trim());
  await P.click('#btnColorSum'); await P.waitForSelector('#dlg[open] .grp-sum');
  ok(/CAJA MANUAL PRUEBA/.test(await P.textContent('#dlgBody')), 'el agregado a mano aparece en el resumen por color');
  await P.click('#dlgActions .primary'); await P.waitForTimeout(200);
  // Pistola mientras hay un diálogo abierto: el código no se escribe en el diálogo, queda en fila y se cuenta después
  const codigo = await P.$$eval('#countList li.item .meta', (l) => (l.map((x) => (x.textContent.match(/\b\d{8,14}\b/) || [])[0]).find(Boolean)) || '');
  const nombreCod = await P.$$eval('#countList li.item', (l, c) => { const li = l.find((x) => x.querySelector('.meta').textContent.includes(c)); return li ? li.querySelector('.name').textContent.trim() : ''; }, codigo);
  const antes = Number(await P.inputValue(`#countList li.item:has-text("${nombreCod}") input.qty`)) || 0;
  await P.fill('#search', '7809999999993'); await P.press('#search', 'Enter'); await P.waitForSelector('#dlg[open] [name=producto]'); await P.waitForTimeout(150);
  await P.keyboard.type(codigo, { delay: 8 }); await P.keyboard.press('Enter'); await P.waitForTimeout(200);
  const enDlg = await P.inputValue('#dlgBody [name=producto]').catch(() => 'cerrado');
  ok(codigo && enDlg === '' && (await P.isVisible('#dlg[open]')), `la pistola con un diálogo abierto no escribe el código en el diálogo ni lo confirma (${codigo})`);
  await P.click('#dlgActions button[value=""]'); await P.waitForTimeout(700);
  ok(Number(await P.inputValue(`#countList li.item:has-text("${nombreCod}") input.qty`)) === antes + 1, `al cerrar el diálogo, la lectura que llegó se cuenta (${nombreCod}: ${antes} → ${antes + 1})`);
  if (SERVER) { // otra tablet ve los mismos colores
    const Q = await tablet(); await Q.goto(BASE + '/'); await Q.waitForSelector('#view-login:not([hidden])');
    await Q.fill('#loginUser', 'aux'); await Q.fill('#loginPass', 'Cuenta2026'); await Q.click('#btnLogin'); await Q.waitForSelector('#view-home:not([hidden])');
    await Q.click('#orderList tr:has-text("Guía 999901")'); await Q.click('#btnStartCount'); await Q.waitForSelector('#countList li.item');
    if (!(await Q.isChecked('#colorOn'))) await Q.check('#colorOn');
    await Q.waitForTimeout(800);
    const chips3 = await Q.$$eval('#countList li.item', (l) => l.map((li) => [li.querySelector('.name').textContent.trim(), (li.querySelector('.grp-chip') || {}).textContent]));
    ok(chips3.length === chips.length && chips3.every((c) => chips.find((x) => x[0] === c[0])[1] === c[1]), 'otra tablet (con servidor) ve los mismos colores');
  }
  await P.setViewportSize({ width: 390, height: 844 }); await P.waitForTimeout(300);
  ok(await P.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'en celular (390 px) no se desborda hacia el lado');
  await P.click('#btnColorSum'); await P.waitForSelector('#dlg[open] .grp-sum');
  await P.screenshot({ path: path.join(require('os').tmpdir(), 'colores-resumen.png') }); await P.click('#dlgActions .primary');
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
