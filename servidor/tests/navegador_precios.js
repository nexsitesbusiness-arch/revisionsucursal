// Consultar precio: el admin carga el maestro y la lista de precios de venta; cualquiera consulta con la pistola,
// la cámara/foto (DataMatrix GS1) o por nombre. El auxiliar ve el precio de venta pero nunca el costo ni el lote.
// Uso: bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 node servidor/tests/navegador_precios.js
//      (o BASE=http://127.0.0.1:8765 con python3 -m http.server 8765, sin servidor)
const { chromium } = require('playwright'); const path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8780', E = path.join(__dirname, '..', '..', 'ejemplos');
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const c = await b.newContext({ viewport: { width: 1280, height: 900 } }); const P = await c.newPage(); P.on('pageerror', (e) => errs.push(e.message));
  const res = () => P.textContent('#precioRes').then((t) => t.replace(/\s+/g, ' '));
  const consulta = async (v) => { await P.fill('#precioBuscar', v); await P.press('#precioBuscar', 'Enter'); await P.waitForTimeout(250); return res(); };
  await P.goto(BASE + '/'); await P.waitForSelector('#view-login:not([hidden])');
  const SERVER = await P.evaluate(() => fetch('api/estado.php').then((r) => r.json()).then((j) => j.modo === 'servidor').catch(() => false));
  console.log('--- ' + (SERVER ? 'con' : 'sin') + ' servidor');
  await P.fill('#setupNombre', 'Admin'); await P.fill('#loginUser', 'admin'); await P.fill('#loginPass', 'Central2026'); await P.fill('#setupPass2', 'Central2026');
  await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])');
  await P.click('#btnHomePrice'); await P.waitForSelector('#view-precio:not([hidden])');
  ok((await consulta('7800038041210')).includes('Todavía no hay maestro'), 'sin maestro avisa que falta cargarlo');
  await P.click('#btnHome');
  await P.click('#btnUser'); await P.click('#dlgBody button[value=catalog]');
  await P.setInputFiles('#fileCatalog', E + '/maestro-ejemplo.xlsx'); await P.waitForSelector('#catalogStatus.ok');
  await P.setInputFiles('#fileSalePrices', E + '/precios-venta-ejemplo.xlsx'); await P.waitForSelector('#catalogStatus.ok:has-text("Precios de venta")');
  ok((await P.textContent('#catalogStatus')).includes('10 productos actualizados'), 'lista de precios de venta: 10 productos actualizados');
  const fila = (await P.textContent('#catalogList tr:has-text("CEFALMIN")')).replace(/\s+/g, ' ');
  ok(fila.includes('$ 3.990') && fila.includes('$ 5.990'), 'el maestro guarda costo ($ 3.990) y precio de venta ($ 5.990) por separado: ' + fila.trim());
  await P.waitForTimeout(400);
  await P.click('#btnHome'); await P.click('#btnHomePrice'); await P.waitForSelector('#view-precio:not([hidden])'); await P.waitForTimeout(200);
  ok(await P.evaluate(() => document.activeElement && document.activeElement.id === 'precioBuscar'), 'el cursor queda en el buscador (la pistola escribe ahí)');
  let t = await consulta('7800038041210');
  ok(t.includes('CEFALMIN') && t.includes('$ 5.990') && t.includes('Costo $ 3.990'), 'código EAN + Enter: precio de venta (y costo para el admin)');
  ok((await P.inputValue('#precioBuscar')) === '', 'el buscador queda limpio para la siguiente lectura');
  t = await consulta('0107800007176394' + '17270131' + '10NX7781');
  ok(t.includes('NAPROXENO') && t.includes('$ 3.790') && t.includes('NX7781'), 'DataMatrix GS1: precio, y lote para el admin');
  t = await consulta('7809999999999');
  ok(t.includes('No encontramos el código') && t.includes('7809999999999'), 'código que no está en el maestro: lo avisa');
  await P.fill('#precioBuscar', 'parace'); await P.waitForTimeout(500);
  t = await res();
  ok(t.includes('PARACETAMOL') && t.includes('$ 1.490'), 'búsqueda por nombre mientras se escribe');
  await P.click('#precioRes .precio-item'); t = await res();
  ok(t.includes('PARACETAMOL') && /\$ 1\.490/.test(t) && (await P.$('#precioRes .precio-valor')), 'al tocar el resultado, muestra la ficha con el precio');
  ok((await P.textContent('#precioRecientes')).includes('NAPROXENO'), 'lista de consultados recién');
  // Pistola con el cursor fuera del buscador
  await P.click('#view-precio .page-title'); await P.keyboard.type('7801234500167', { delay: 5 }); await P.keyboard.press('Enter'); await P.waitForTimeout(300);
  ok((await res()).includes('ALCOHOL GEL'), 'pistola con el cursor fuera del buscador: igual consulta');
  await P.goBack(); await P.waitForTimeout(300);
  ok(await P.isVisible('#view-home'), 'el botón atrás vuelve al inicio');
  if (SERVER) await P.reload(); // sin servidor se mantiene la sesión en la misma página
  // Auxiliar
  await P.click('#btnHomeUsers'); await P.click('[data-newrole=auxiliar]'); await P.fill('#dlgBody [name=nombre]', 'Aux'); await P.fill('#dlgBody [name=usuario]', 'aux'); await P.fill('#dlgBody [name=pass]', 'Cuenta2026'); await P.fill('#dlgBody [name=sucursal]', 'CL0099 CENTRO'); await P.click('#dlgActions .primary'); await P.waitForTimeout(300);
  await P.click('#btnUser'); await P.click('#dlgBody button[value=logout]'); await P.waitForSelector('#view-login:not([hidden])'); await P.waitForTimeout(200);
  await P.fill('#loginUser', 'aux'); await P.fill('#loginPass', 'Cuenta2026'); await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])');
  ok(await P.isVisible('#btnHomePrice'), 'el auxiliar también tiene "Consultar precio"');
  await P.click('#btnHomePrice'); await P.waitForSelector('#view-precio:not([hidden])');
  t = await consulta('7800038041210');
  ok(t.includes('$ 5.990') && !/Costo|3\.990/.test(t), 'el auxiliar ve el precio de venta, no el costo');
  t = await consulta('0107800007176394' + '17270131' + '10NX7781');
  ok(t.includes('$ 3.790') && !t.includes('NX7781') && !/vence/i.test(t), 'el auxiliar no ve lote ni vencimiento');
  if (SERVER) {
    const cat = await P.evaluate(() => fetch('api/catalogo.php').then((r) => r.json()));
    const p = cat.catalogo.items.find((x) => x.ean === '7800038041210');
    ok(p.venta === 5990 && !('precio' in p), 'al auxiliar el servidor le manda el precio de venta y nunca el costo');
  }
  await P.setViewportSize({ width: 390, height: 844 }); await P.waitForTimeout(200);
  ok(await P.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'en celular (390 px) no se desborda hacia el lado');
  await P.screenshot({ path: path.join(require('os').tmpdir(), 'precio-celular.png') });
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  // Maestro con costo y precio de venta en la misma planilla: cada uno a su campo
  const c2 = await b.newContext({ viewport: { width: 1280, height: 900 } }); const Q = await c2.newPage(); Q.on('pageerror', (e) => errs.push(e.message));
  await Q.goto(BASE + '/'); await Q.waitForSelector('#view-login:not([hidden])');
  if (SERVER) { await Q.fill('#loginUser', 'admin'); await Q.fill('#loginPass', 'Central2026'); }
  else { await Q.fill('#setupNombre', 'Admin'); await Q.fill('#loginUser', 'admin'); await Q.fill('#loginPass', 'Central2026'); await Q.fill('#setupPass2', 'Central2026'); }
  await Q.click('#btnLogin'); await Q.waitForSelector('#view-home:not([hidden])');
  await Q.click('#btnUser'); await Q.click('#dlgBody button[value=catalog]');
  const csv = 'Material,Texto breve de material,Código EAN/UPC,Precio venta,Costo\n100990,CEFALMIN COMPRIMIDOS X20,7800038041210,6490,4100\n';
  await Q.setInputFiles('#fileCatalog', { name: 'maestro-con-venta.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }); await Q.waitForSelector('#catalogStatus.ok');
  const f2 = (await Q.textContent('#catalogList tr:has-text("CEFALMIN")')).replace(/\s+/g, ' ');
  ok(f2.includes('$ 4.100') && f2.includes('$ 6.490'), 'maestro con "Precio venta" y "Costo": cada columna a su campo');
  ok(errs.length === 0, 'sin errores en la página (segunda tablet)');
  await b.close(); process.exit(fails ? 1 : 0);
})();
