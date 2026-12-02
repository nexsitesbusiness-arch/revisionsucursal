// Guía de despacho electrónica (DTE 52) en modo sin servidor: leer el XML, sucursal, lotes, vencimientos, guardar,
// contar con DataMatrix y aviso de guía repetida. Uso: python3 -m http.server 8765 (en la raíz) y node servidor/tests/navegador_guia.js
const { chromium } = require('playwright');
const path = require('path'); const E = path.join(__dirname, '..', '..', 'ejemplos'), S = process.env.OUT || require('os').tmpdir();
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://127.0.0.1:8765/'); await p.waitForSelector('#view-login:not([hidden])');
  await p.fill('#setupNombre', 'Andrea'); await p.fill('#loginUser', 'andrea'); await p.fill('#loginPass', 'Central2026'); await p.fill('#setupPass2', 'Central2026');
  await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])');
  await p.click('#btnUser'); await p.click('#dlgBody button[value=catalog]');
  await p.setInputFiles('#fileCatalog', E + '/maestro-ejemplo.xlsx'); await p.waitForSelector('#catalogStatus.ok');
  await p.click('#btnHome'); await p.click('#btnNewOrder'); await p.waitForSelector('#view-load:not([hidden])');
  // 1) Guía de ejemplo (UTF-8)
  await p.setInputFiles('#fileExcel', E + '/guia-despacho-ejemplo.xml'); await p.waitForSelector('#loadStatus.warn, #loadStatus.ok');
  const st = await p.textContent('#loadStatus'); console.log('   ', st);
  ok(await p.inputValue('#orderName') === 'Guía 999901', 'nombre del pedido = Guía + folio');
  ok(await p.inputValue('#orderBranch') === 'CL0099', 'sucursal tomada de la guía (CdgIntRecep)');
  const filas = await p.$$eval('#loadPreview tbody tr', (r) => r.map((t) => [...t.querySelectorAll('input')].map((i) => i.value)));
  ok(filas.length === 6, `6 productos (${filas.length})`);
  ok(filas[0][0] === '7800038041210' && filas[0][2] === 'CF2411', 'Cefalmin con EAN del maestro y lote de la guía');
  ok(/1 producto no está en el maestro/.test(st), 'avisa el producto que no está en el maestro');
  await p.screenshot({ path: S + '/guia-preview.png' });
  await p.click('#btnSaveOrder'); await p.waitForSelector('#view-order:not([hidden])');
  const doc = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('revision-pedidos-v1')); return d.orders[d.orders.length - 1]; });
  ok(doc.guia === '999901' && doc.fechaSistema === '17-11-2026', 'guarda folio y fecha de la guía');
  ok(doc.items.find((i) => i.sku === '100990').vencimiento === '2027-01-31', 'vencimiento de la guía (31.01.2027 → 2027-01-31)');
  ok(!doc.items.find((i) => i.sku === '999001').vencimiento, 'vencimiento 30.12.3000 = sin vencimiento');
  // Contar con DataMatrix: lote correcto y lote distinto
  await p.click('#btnStartCount'); await p.waitForSelector('#countList li.item');
  await p.fill('#search', '0107800038041210' + '17270131' + '10CF2411'); await p.press('#search', 'Enter'); await p.waitForTimeout(600);
  if (await p.isVisible('#dlg[open]')) { console.log('    diálogo:', await p.textContent('#dlgTitle')); await p.click('#dlgActions .primary'); }
  ok(Number(await p.inputValue('#countList li.item:has-text("CEFALMIN") .qty')) === 1, 'DataMatrix con el lote de la guía suma 1');
  // 2) Repetir la misma guía avisa
  await p.click('#btnHome'); await p.click('#btnNewOrder');
  await p.setInputFiles('#fileExcel', E + '/guia-despacho-ejemplo.xml'); await p.waitForSelector('#loadStatus.warn');
  ok(/ya existe un pedido con esta guía/.test(await p.textContent('#loadStatus')), 'avisa si la guía ya estaba cargada');
  // 4) Sin servidor, el botón de enlace explica cómo hacerlo
  await p.click('#btnGuia'); await p.fill('#dlgBody textarea[name=txt]', 'https://webdte2612.acepta.com/v01/ABC?k=1'); await p.click('#dlgActions .primary'); await p.waitForTimeout(500);
  ok(/Sin servidor/.test(await p.textContent('#loadStatus')), 'sin servidor: explica que se sube el XML');
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
