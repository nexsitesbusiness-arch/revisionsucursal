// Recepción a ciegas: el admin sube la guía y elige "A ciegas" en Ajustes del conteo. Quien recibe solo escanea
// y ve lo escaneado (sin la lista de la guía, sin avisos de lote ni de "no venía"); al terminar, el detalle completo
// lo ve la QF / el admin. Con "Con lista" todo vuelve a ser como antes.
// Uso: bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 node servidor/tests/navegador_ciego.js
//      (o BASE=http://127.0.0.1:8765 con python3 -m http.server 8765, sin servidor)
const { chromium } = require('playwright'); const path = require('path'); const os = require('os');
const BASE = process.env.BASE || 'http://127.0.0.1:8780', E = path.join(__dirname, '..', '..', 'ejemplos');
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const P = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); P.on('pageerror', (e) => errs.push(e.message));
  const entrar = async (u, c) => { await P.fill('#loginUser', u); await P.fill('#loginPass', c); await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])'); };
  const salir = async () => { await P.click('#btnUser'); await P.click('#dlgBody button[value=logout]'); await P.waitForSelector('#view-login:not([hidden])'); await P.waitForTimeout(200); };
  const escanear = async (v) => { await P.fill('#search', v); await P.press('#search', 'Enter'); await P.waitForTimeout(350); };
  const ajuste = async (rec) => { await P.click('#btnUser'); await P.click('#dlgBody button[value=ajustes]'); await P.check(`#dlgBody input[name=recepcion][value=${rec}]`); await P.click('#dlgActions .primary'); await P.waitForTimeout(400); };
  await P.goto(BASE + '/'); await P.waitForSelector('#view-login:not([hidden])');
  const SERVER = await P.evaluate(() => fetch('api/estado.php').then((r) => r.json()).then((j) => j.modo === 'servidor').catch(() => false));
  console.log('--- ' + (SERVER ? 'con' : 'sin') + ' servidor');
  await P.fill('#setupNombre', 'Admin'); await P.fill('#loginUser', 'admin'); await P.fill('#loginPass', 'Central2026'); await P.fill('#setupPass2', 'Central2026');
  await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])');
  await P.click('#btnHomeUsers'); await P.click('[data-newrole=auxiliar]'); await P.fill('#dlgBody [name=nombre]', 'Aux'); await P.fill('#dlgBody [name=usuario]', 'aux'); await P.fill('#dlgBody [name=pass]', 'Cuenta2026'); await P.fill('#dlgBody [name=sucursal]', 'CL0099 CENTRO'); await P.click('#dlgActions .primary'); await P.waitForTimeout(300);
  await P.click('#btnUser'); await P.click('#dlgBody button[value=catalog]'); await P.setInputFiles('#fileCatalog', E + '/maestro-ejemplo.xlsx'); await P.waitForSelector('#catalogStatus.ok');
  for (const f of ['guia-despacho-ejemplo.xml', 'guia-despacho-ejemplo.pdf']) {
    await P.click('#btnHome'); await P.click('#btnNewOrder'); await P.setInputFiles('#fileExcel', E + '/' + f); await P.waitForSelector('#loadStatus.ok, #loadStatus.warn', { timeout: 60000 });
    await P.click('#btnSaveOrder'); await P.waitForSelector('#view-order:not([hidden])');
  }
  await ajuste('ciega');
  ok(/recepción a ciegas/i.test(await P.textContent('#toast')), 'admin elige "A ciegas" en Ajustes del conteo: ' + (await P.textContent('#toast')).trim());
  if (SERVER) ok((await P.evaluate(() => fetch('api/ajustes.php').then((r) => r.json()))).ajustes.recepcion === 'ciega', 'el ajuste queda guardado en el servidor');
  await salir(); await entrar('aux', 'Cuenta2026');
  const fila = (await P.textContent('#orderList tr:has-text("Guía 999901")')).replace(/\s+/g, ' ');
  ok(/recepción a ciegas/.test(fila) && !/6 productos|de 6/.test(fila), 'en el inicio, el auxiliar no ve cuántos productos trae la guía: ' + fila.trim());
  await P.click('#orderList tr:has-text("Guía 999901")'); await P.click('#btnStartCount'); await P.waitForSelector('#view-count:not([hidden])'); await P.waitForTimeout(300);
  await P.check('#colorOn'); await P.waitForTimeout(600);
  ok(!/INSULINA|ALCOHOL/.test(await P.textContent('#view-count')), 'con "Colores" encendido sigue sin mostrar la guía');
  await P.evaluate(() => {
    window.__colores = [];
    const b = document.querySelector('#colorBanner');
    new MutationObserver(() => { if (!b.hidden && b.textContent.trim()) window.__colores.push(b.textContent.replace(/\s+/g, ' ').trim()); }).observe(b, { childList: true, subtree: true, attributes: true });
  });
  await P.evaluate(() => { window.__avisos = []; new MutationObserver(() => window.__avisos.push(document.querySelector('#toast').textContent)).observe(document.querySelector('#toast'), { childList: true, subtree: true, characterData: true }); });
  let vista = (await P.textContent('#view-count')).replace(/\s+/g, ' ');
  ok(await P.isVisible('#ciegoAviso') && !/INSULINA|CEFALMIN|PARACETAMOL|ALCOHOL/.test(vista), 'al empezar no se ve ningún producto de la guía, solo el aviso de recepción a ciegas');
  ok(/0 productos escaneados/.test(await P.textContent('#progressText')) && !(await P.isVisible('#onlyPending')), 'avance sin total ("0 productos escaneados") y sin "Solo sin contar"');
  const meta = (await P.textContent('#orderMeta')).replace(/\s+/g, ' ');
  ok(/recepción a ciegas/.test(meta) && !/\d+ productos/.test(meta), 'la cabecera del conteo no dice cuántos productos trae la guía: ' + meta.trim());
  ok(!(await P.isVisible('#btnRackMap')), 'a ciegas no se ofrece el mapa del rack (mostraría la guía)');
  await escanear('0107800038041210' + '17270131' + '10CF2411'); // en la guía, lote correcto
  await escanear('0107800007176394' + '17270630' + '10XX999');  // en la guía, lote distinto
  await escanear('7801234500044');                               // Losartan: no viene en la guía
  await escanear('7801234500099');                               // Paracetamol sin lote leído
  ok(!(await P.isVisible('#dlg[open]')), 'nunca aparece un aviso de "no está en la lista"');
  const bandas = await P.evaluate(() => [...new Set(window.__colores)]);
  const COL = /^(VERDE|AMARILLO|MORADO|AZUL|ROJO|NARANJO)/;
  for (const p of ['CEFALMIN', 'NAPROXENO', 'LOSARTAN', 'PARACETAMOL']) ok(bandas.some((t) => COL.test(t) && t.includes(p)), `a ciegas, al escanear ${p} dice a qué color va: ${bandas.find((t) => t.includes(p)) || 'nada'}`);
  ok((await P.$$('#countList li .grp-chip')).length === 4, 'cada producto escaneado (también lo que no venía en la guía) muestra su color en la lista');
  await P.click('#btnColorSum'); await P.waitForSelector('#dlg[open] .grp-sum');
  const resumen = (await P.textContent('#dlgBody')).replace(/\s+/g, ' ');
  ok(/LOSARTAN/.test(resumen) && !/INSULINA|ALCOHOL/.test(resumen), 'el resumen por color muestra solo lo escaneado (incluido lo que no venía)');
  await P.click('#dlgActions .primary'); await P.waitForTimeout(200);
  vista = (await P.textContent('#view-count')).replace(/\s+/g, ' ');
  const flashes = (await P.evaluate(() => window.__avisos.join(' | ')));
  ok(/CEFALMIN[^|]*CF2411 — escaneados 1/.test(flashes) && /XX999 — escaneados 1/.test(flashes) && /LOSARTAN.*escaneados 1/.test(flashes), 'cada lectura confirma lo escaneado: ' + flashes.slice(0, 160));
  ok(/CEFALMIN/.test(vista) && /NAPROXENO/.test(vista) && /LOSARTAN/.test(vista) && /PARACETAMOL/.test(vista), 'la lista muestra lo escaneado (4 productos)');
  ok(!/INSULINA|ALCOHOL|PRODUCTO NUEVO/.test(vista), 'lo no escaneado de la guía sigue oculto');
  const metas = await P.$$eval('#countList li .meta', (els) => els.map((e) => e.textContent.trim()));
  ok(metas.length === 4 && metas.every((t) => !/lote|vence|\$/i.test(t)), 'cada fila muestra lo mismo (sin lote ni datos de la guía): ' + metas.join(' / '));
  ok(!/incorrecto|no estaban|no corresponde|P5521|IG2201|NX7781/i.test(vista + flashes), 'sin avisos de lote distinto ni lotes esperados de la guía');
  ok((await P.$$('#countList li.item')).length === 4 && (await P.innerHTML('#extrasBox')).trim() === '', 'lo que no venía en la guía va en la misma lista, no aparte');
  ok(/4 productos escaneados · 4 unid\./.test(await P.textContent('#progressText')), 'avance: "4 productos escaneados · 4 unid."');
  await P.click('#countList li:has-text("LOSARTAN") [data-xact=inc]'); await P.waitForTimeout(200);
  ok(/LOSARTAN/.test(await P.textContent('#countList')) && (await P.inputValue('#countList li:has-text("LOSARTAN") input.qty')) === '2', 'se puede sumar a mano también a lo que no venía en la guía');
  await P.fill('#search', 'insul'); await P.waitForTimeout(300);
  ok(/No hay productos escaneados que coincidan/.test(await P.textContent('#countList')), 'buscar por nombre no revela lo que trae la guía');
  await P.fill('#search', ''); await P.waitForTimeout(200);
  await P.screenshot({ path: path.join(os.tmpdir(), 'ciego-recepcion.png') });
  await P.click('#btnFinish'); await P.waitForSelector('#dlg[open]');
  const dlg = (await P.textContent('#dlgBody')).replace(/\s+/g, ' ');
  ok(/Escaneaste 4 productos \(5 unid\.\)/.test(dlg) && !/sin contar/.test(dlg), 'al terminar: "Escaneaste 4 productos (5 unid.)", sin decir cuántos faltan');
  await P.click('#dlgActions .primary'); await P.waitForSelector('#dlg[open] .done-ok');
  ok(true, 'el auxiliar ve solo "Conteo finalizado"'); await P.click('#dlgActions .primary'); await P.waitForSelector('#view-home:not([hidden])');
  await salir(); await entrar('admin', 'Central2026');
  await P.click('#orderList tr:has-text("Guía 999901")'); await P.click('#btnShowResults'); await P.waitForSelector('#view-results:not([hidden])'); await P.waitForTimeout(400);
  const rep = (await P.textContent('#view-results')).replace(/\s+/g, ' ');
  ok(/INSULINA/.test(rep) && /ALCOHOL GEL/.test(rep) && /LOSARTAN/.test(rep) && /XX999/.test(rep), 'al terminar, el detalle completo: faltantes (Insulina, Alcohol), sobrante (Losartan) y lote distinto (XX999)');
  await P.screenshot({ path: path.join(os.tmpdir(), 'ciego-detalle.png'), fullPage: true });
  // De vuelta a "Con lista": el siguiente pedido se ve como siempre
  await ajuste('lista');
  await P.click('#btnHome'); await P.click('#orderList tr:has-text("Guía 999902")'); await P.click('#btnStartCount'); await P.waitForSelector('#countList li.item');
  ok((await P.$$('#countList li.item')).length >= 5 && !(await P.isVisible('#ciegoAviso')), 'con "Con lista" se ve la lista de la guía como antes');
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
