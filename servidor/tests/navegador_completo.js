// Prueba completa de punta a punta en la app real, como la usarían en una farmacia.
//   Usuarios (administrador, QF de dos sucursales, auxiliar) desde la sección Usuarios,
//   inventario subido en PDF de SPOS, Excel, Word y XML, conteo a ciegas, revisión de la QF, aprobación y Excel,
//   recepción de pedido desde la guía de despacho (XML y PDF) y desde Excel, con lotes, conteo, revisión y aprobación,
//   y permisos: la QF de otra sucursal no ve nada y el auxiliar no recibe cantidades del sistema.
// Uso (con servidor):   bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 node servidor/tests/navegador_completo.js
// Uso (sin servidor):   python3 -m http.server 8765 (en la raíz) && BASE=http://127.0.0.1:8765 node servidor/tests/navegador_completo.js
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path'); const os = require('os');
const BASE = process.env.BASE || 'http://127.0.0.1:8780'; const E = path.join(__dirname, '..', '..', 'ejemplos');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'completo-'));
let fails = 0, n = 0; const ok = (c, m) => { n++; console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
let P, SERVER = false; const W = (ms) => P.waitForTimeout(ms);
const pick = async (scope, text) => { await P.click(`${scope} .dd-btn`); await P.click(`.dd-pop li:has-text("${text}")`); };
async function login(u, pw) {
  await P.fill('#loginUser', u); await P.fill('#loginPass', pw); await P.click('#btnLogin');
  try { await P.waitForSelector('#view-home:not([hidden])', { timeout: 20000 }); } catch (e) {
    console.log('    login falló:', u, await P.textContent('#loginError').catch(() => ''), await P.evaluate(() => [document.querySelector('#dlg').open && document.querySelector('#dlgTitle').textContent, [...document.querySelectorAll('.view')].filter((v) => !v.hidden).map((v) => v.id)]));
    await P.screenshot({ path: OUT + '/login-falla.png' }); throw e;
  }
  await W(300);
}
async function logout() { await P.click('#btnUser'); await P.click('#dlgBody button[value=logout]'); await P.waitForSelector('#view-login:not([hidden])'); await W(150); }
const dlgOpen = () => P.$('#dlg[open]');
async function closeDlg() { if (await dlgOpen()) { await P.click('#dlgActions .primary'); await W(300); } }
const homeRows = () => P.$$eval('#orderList tbody tr', (r) => r.map((t) => t.textContent.replace(/\s+/g, ' ').trim()));
async function openDoc(text) { await P.click('#btnHome'); await P.waitForSelector('#view-home:not([hidden])'); await P.click(`#orderList tr:has-text("${text}")`); await P.waitForSelector('#view-order:not([hidden])'); }
async function setQty(name, q) { const s = `#countList li.item:has-text("${name}") .qty`; await P.fill(s, String(q)); await P.press(s, 'Tab'); await W(150); }
async function scan(code) { await P.fill('#search', code); await P.press('#search', 'Enter'); await W(500); }
async function finishCount() { await P.click('#btnFinish'); await P.waitForSelector('#dlg[open]'); await P.click('#dlgActions .primary'); await W(800); }
async function reviewAll(obs) {
  let k = 0;
  for (; k < 40; k++) {
    const b = await P.$('#resultsTable button.primary[data-review]'); if (!b) break;
    await b.click(); await P.waitForSelector('#dlg[open]'); await P.check('#dlgBody [value=correcta]'); await P.fill('#dlgBody [name=obs]', obs); await P.click('#dlgActions .primary'); await W(300);
  }
  return k;
}
async function newUser(rol, nombre, usuario, pass, sucursal) {
  await P.click(`[data-newrole=${rol}]`); await P.waitForSelector('#dlg[open]');
  const titulo = await P.textContent('#dlgTitle');
  await P.fill('#dlgBody [name=nombre]', nombre); await P.fill('#dlgBody [name=usuario]', usuario); await P.fill('#dlgBody [name=pass]', pass);
  if (sucursal !== null) await P.fill('#dlgBody [name=sucursal]', sucursal);
  const rolMostrado = await P.textContent('#dlgBody label:has(select[name=rol]) .dd-btn');
  await P.click('#dlgActions .primary'); await W(500);
  let error = '';
  if (await dlgOpen() && /No se guardó/.test(await P.textContent('#dlgTitle'))) { error = (await P.textContent('#dlgBody')).trim(); await closeDlg(); }
  return { titulo, rolMostrado, error };
}

(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, locale: 'es-CL', timezoneId: 'America/Santiago', acceptDownloads: true });
  P = await ctx.newPage(); const errs = []; P.on('pageerror', (e) => errs.push(e.message));
  // Cantidades del sistema que llegan al navegador del auxiliar (no debería recibir ninguna).
  let auxRecibio = []; let comoAux = false;
  P.on('response', async (r) => { if (comoAux && /documentos\.php/.test(r.url()) && r.request().method() === 'GET') { try { const t = await r.text(); const m = t.match(/.{0,80}"(cantidad"\s*:\s*(?!null)[\d"]|precio"\s*:\s*(?!0[,}])[\d"]).{0,40}/); if (m) auxRecibio.push(r.url() + ' :: ' + m[0]); } catch (e) { /* sin cuerpo */ } } });
  await P.goto(BASE + '/'); await P.waitForSelector('#view-login:not([hidden])');
  SERVER = await P.evaluate(() => fetch('api/estado.php').then((r) => r.json()).then((j) => j.modo === 'servidor').catch(() => false));
  console.log(`--- Modo ${SERVER ? 'con servidor' : 'sin servidor'} (${BASE})`);

  // ================= 1. USUARIOS =================
  await P.fill('#setupNombre', 'Andrea Muñoz'); await P.fill('#loginUser', 'andrea'); await P.fill('#loginPass', 'Central2026'); await P.fill('#setupPass2', 'Central2026');
  await P.click('#btnLogin'); await P.waitForSelector('#view-home:not([hidden])');
  ok(await P.isVisible('#btnHomeUsers'), 'el administrador ve el botón Usuarios en el inicio');
  await P.click('#btnHomeUsers'); await P.waitForSelector('#view-users:not([hidden])');
  ok((await P.$$('[data-newrole]')).length === 3, 'sección Usuarios con 3 botones: QF, auxiliar y administrador');
  let r = await newUser('qf', 'Carla Rojas', 'carla', '123456', 'CL0099 CENTRO');
  ok(/al menos|com[uú]n|segura|insegura|f[aá]cil/i.test(r.error), 'contraseña común rechazada: ' + r.error.slice(0, 60));
  if (SERVER) { r = await newUser('qf', 'Sin Sucursal', 'sinsuc', 'Revisa2026', ''); ok(/sucursal/i.test(r.error), 'QF sin sucursal rechazada (con servidor)'); }
  r = await newUser('qf', 'Carla Rojas', 'carla', 'Revisa2026', 'CL0099 CENTRO');
  ok(/QF/.test(r.titulo) && /QF/.test(r.rolMostrado) && !r.error, `QF creada desde "Nueva QF" con el rol ya elegido (${r.rolMostrado.trim()})`);
  r = await newUser('auxiliar', 'Pedro Díaz', 'pedro', 'Cuenta2026', 'CL0099 CENTRO');
  ok(/Auxiliar/.test(r.rolMostrado) && !r.error, 'auxiliar de farmacia creado');
  r = await newUser('qf', 'Rosa Vera', 'rosa', 'Revisa2026', 'CL0244 PUDAHUEL');
  ok(!r.error, 'QF de otra sucursal (CL0244) creada');
  r = await newUser('admin', 'Bruno Soto', 'bruno', 'Central2027', null);
  ok(/Administrador/.test(r.rolMostrado) && !r.error, 'segundo administrador creado');
  r = await newUser('auxiliar', 'Otro Pedro', 'pedro', 'Cuenta2026', 'CL0099 CENTRO');
  ok(/existe|ya/i.test(r.error), 'usuario repetido rechazado');
  const cuenta = async (rol) => Number(await P.textContent(`[data-rolecount=${rol}]`));
  ok(await cuenta('qf') === 2 && await cuenta('auxiliar') === 1 && await cuenta('admin') === 2, 'contadores por rol: 2 QF, 1 auxiliar, 2 administradores');
  await P.screenshot({ path: OUT + '/usuarios.png' });
  // Maestro
  await P.click('#btnUser'); await P.click('#dlgBody button[value=catalog]');
  await P.setInputFiles('#fileCatalog', E + '/maestro-ejemplo.xlsx'); await P.waitForSelector('#catalogStatus.ok');
  ok(true, 'maestro de productos cargado');

  // ================= 2. PEDIDOS (administrador) =================
  await P.click('#btnHome'); await P.click('#btnNewOrder'); await P.waitForSelector('#view-load:not([hidden])');
  await P.setInputFiles('#fileExcel', E + '/guia-despacho-ejemplo.xml'); await P.waitForSelector('#loadStatus.ok, #loadStatus.warn');
  let filas = await P.$$eval('#loadPreview tbody tr', (rs) => rs.map((t) => [...t.querySelectorAll('input')].map((i) => i.value)));
  ok(filas.length === 6 && await P.inputValue('#orderName') === 'Guía 999901' && await P.inputValue('#orderBranch') === 'CL0099', 'pedido desde XML de la guía: 6 productos, folio y sucursal');
  ok(filas.find((f) => f[2] === 'CF2411' && f[0] === '7800038041210'), 'XML: lote CF2411 y código de barras del maestro');
  await P.click('#btnSaveOrder'); await P.waitForSelector('#view-order:not([hidden])');
  await P.click('#btnHome'); await P.click('#btnNewOrder');
  await P.setInputFiles('#fileExcel', E + '/guia-despacho-ejemplo.pdf'); await P.waitForSelector('#loadStatus.ok, #loadStatus.warn', { timeout: 60000 });
  filas = await P.$$eval('#loadPreview tbody tr', (rs) => rs.map((t) => [...t.querySelectorAll('input')].map((i) => i.value)));
  ok(filas.length === 6 && await P.inputValue('#orderName') === 'Guía 999902' && await P.inputValue('#orderBranch') === 'CL0099', 'pedido desde PDF de la guía (sin duplicar la copia cedible): 6 productos, folio y sucursal');
  ok(filas.find((f) => f[2] === 'IG2201' && Number(String(f[4]).replace(/\D/g, '')) === 6), 'PDF: Insulina lote IG2201, 6 unidades');
  await P.click('#btnSaveOrder'); await P.waitForSelector('#view-order:not([hidden])');
  await P.click('#btnHome'); await P.click('#btnNewOrder');
  await P.setInputFiles('#fileExcel', E + '/guia-despacho-ejemplo.xml'); await P.waitForSelector('#loadStatus.warn');
  ok(/ya existe un pedido con esta guía/.test(await P.textContent('#loadStatus')), 'la misma guía no se carga dos veces sin aviso');
  await P.fill('#orderName', ''); await P.fill('#orderBranch', '');
  await P.click('#btnHome'); await P.click('#btnNewOrder');
  await P.fill('#orderName', 'Pedido Excel 4512'); await P.fill('#orderBranch', 'CL0099 CENTRO');
  await P.setInputFiles('#fileExcel', E + '/pedido-ejemplo.xlsx'); await P.waitForSelector('#loadStatus.ok');
  ok((await P.$$('#loadPreview tbody tr')).length >= 5, 'pedido desde Excel');
  await P.click('#btnSaveOrder'); await P.waitForSelector('#view-order:not([hidden])');
  await logout();

  // ================= 3. INVENTARIO: carga en 4 formatos (QF) =================
  await login('carla', 'Revisa2026');
  ok(!(await P.isVisible('#btnHomeUsers')), 'la QF no ve la sección Usuarios');
  const formatos = [['PDF de SPOS', 'inventario-ejemplo-spos.pdf'], ['Excel', 'inventario-ejemplo.xlsx'], ['Word', 'inventario-ejemplo.docx'], ['XML', 'inventario-ejemplo.xml']];
  for (const [nom, file] of formatos) {
    await P.click('#btnHome'); await P.click('#btnNewInventory');
    await P.setInputFiles('#fileInventory', E + '/' + file); await P.waitForSelector('#invStatus.ok, #invStatus.err', { timeout: 90000 });
    const st = await P.textContent('#invStatus'); const suc = await P.inputValue('#invSucursal').catch(() => ''); const fch = await P.inputValue('#invFecha').catch(() => '');
    const cobertura = await P.textContent('#invPreview').catch(() => '');
    ok(/10 productos/.test(st), `inventario en ${nom}: ${st.trim()}`);
    ok(/100\s*%/.test(cobertura), `inventario en ${nom}: todos con código de barras del maestro`);
    if (file !== 'inventario-ejemplo.xlsx') ok(/CL0099/.test(suc) && /\d{2}-\d{2}-\d{4}/.test(fch), `inventario en ${nom}: sucursal "${suc}" y fecha "${fch}" leídas del archivo`);
    if (!suc) await P.fill('#invSucursal', 'CL0099 CENTRO');
    if (!fch) await P.fill('#invFecha', '17-11-2026');
    await P.click('#btnSaveInventory'); await P.waitForSelector('#view-order:not([hidden])');
    if (file !== 'inventario-ejemplo-spos.pdf') { // se deja solo el del PDF; los otros se eliminan (la QF puede, nadie contó)
      await P.click('#btnDeleteOrder'); await P.waitForSelector('#dlg[open]'); await P.click('#dlgActions .danger'); await P.waitForSelector('#view-home:not([hidden])'); await W(300);
    }
  }
  let rows = await homeRows();
  ok(rows.filter((t) => /Inventario/.test(t)).length === 1, 'la QF elimina los inventarios sin contar (queda 1)');
  ok(rows.some((t) => /Guía 999901/.test(t)) && rows.some((t) => /Guía 999902/.test(t)), 'la QF de CL0099 ve las guías de su sucursal');
  await logout();
  if (SERVER) {
    await login('rosa', 'Revisa2026');
    rows = await homeRows();
    ok(!rows.some((t) => /Guía|Inventario|Pedido/.test(t)), 'la QF de otra sucursal (CL0244) no ve nada de CL0099');
    await P.click('#btnNewInventory'); await P.setInputFiles('#fileInventory', E + '/inventario-ejemplo-spos.pdf'); await P.waitForSelector('#invStatus.ok', { timeout: 90000 });
    await P.click('#btnSaveInventory'); await W(500);
    ok(await dlgOpen() && /otra sucursal/i.test(await P.textContent('#dlgTitle')), 'la QF de CL0244 no puede crear un inventario de CL0099');
    await closeDlg(); await logout();
  }

  // ================= 4. INVENTARIO: conteo a ciegas, revisión y aprobación =================
  await login('pedro', 'Cuenta2026'); comoAux = true;
  ok(!(await P.isVisible('#btnNewInventory')) && !(await P.isVisible('#btnNewOrder')), 'el auxiliar no puede cargar inventarios ni pedidos');
  await openDoc('Inventario'); await P.click('#btnStartCount'); await P.waitForSelector('#countList li.item');
  const pantalla = await P.textContent('#countList');
  ok(!/\$\s?\d/.test(pantalla), 'el auxiliar no ve precios ni costos');
  // cuenta: 3 con diferencia (Insulina -2, Atorvastatina -3, Naproxeno +1); el resto igual
  const conteo = { CEFALMIN: 24, NAPROXENO: 16, ATORVASTATINA: 9, LOSARTAN: 25, PARACETAMOL: 30, ENOXAPARINA: 8, INSULINA: 4, OMEPRAZOL: 10, 'VITAMINA C': 22, 'ALCOHOL GEL': 35 };
  await scan('7800038041210'); // pistola o escáner: suma 1
  ok(Number(await P.inputValue('#countList li.item:has-text("CEFALMIN") .qty')) === 1, 'escanear el código suma 1');
  for (const [k, q] of Object.entries(conteo)) await setQty(k, q);
  await finishCount();
  ok(/Conteo finalizado/.test(await P.textContent('#dlgTitle')) && !/\d+\s*(diferencia|faltan|sobran)/i.test(await P.textContent('#dlgBody')), 'al terminar, el auxiliar solo ve "Conteo finalizado"');
  await closeDlg();
  if (SERVER) { ok(auxRecibio.length === 0, 'el navegador del auxiliar nunca recibió cantidades ni precios del sistema'); if (auxRecibio.length) console.log('   ', auxRecibio.slice(0, 3)); }
  comoAux = false; await logout();
  await login('carla', 'Revisa2026');
  await openDoc('Inventario'); await P.click('#btnShowResults'); await P.waitForSelector('#view-results:not([hidden])');
  const kpis = await P.textContent('#summary');
  ok(/70\s*%/.test(kpis), 'reporte de la QF: exactitud 70 % (7 de 10 sin diferencia)');
  ok(/A\s*\d/.test(kpis), 'reporte de la QF: diferencias clasificadas ABC');
  await P.click('#btnApprove'); await W(400);
  ok(await dlgOpen() && /pendiente|falta/i.test(await P.textContent('#dlgBody')), 'no deja aprobar con diferencias sin revisar');
  await closeDlg();
  // una corregida, el resto correctas
  await P.click('#resultsTable tr:has-text("ATORVASTATINA") button[data-review]'); await P.waitForSelector('#dlg[open]');
  await P.check('#dlgBody [value=corregida]'); await P.fill('#dlgBody [name=cantidad]', '12'); await P.fill('#dlgBody [name=obs]', 'Había 3 cajas en bodega.'); await P.click('#dlgActions .primary'); await W(400);
  ok(await reviewAll('Diferencia confirmada al recontar.') === 2, 'la QF revisa las otras 2 diferencias');
  await P.click('#btnRandom'); await P.waitForSelector('#dlg[open]'); await P.fill('#dlgBody [name=cantidad]', '2'); await P.click('#dlgActions .primary'); await W(500);
  ok(await reviewAll('Muestra al azar: recontado, correcto.') === 2, 'revisión aleatoria de 2 productos');
  await P.click('#btnApprove'); await P.waitForSelector('#dlg[open]'); await P.fill('#dlgBody [name=obsCierre]', 'Conteo completo. Insulina -2 y Naproxeno +1 confirmados; Atorvastatina corregida.'); await P.click('#dlgActions .primary'); await W(800);
  ok(/Aprobado por Carla/.test(await P.textContent('#view-results')), 'inventario aprobado por la QF');
  let [dl] = await Promise.all([P.waitForEvent('download'), P.click('#btnExportXlsx')]); await dl.saveAs(OUT + '/inventario.xlsx');
  ok(fs.statSync(OUT + '/inventario.xlsx').size > 3000, 'Excel del inventario descargado');
  await logout();

  // ================= 5. RECEPCIÓN DE PEDIDO (guía XML): conteo, lotes, revisión y aprobación =================
  await login('pedro', 'Cuenta2026');
  await openDoc('Guía 999901'); await P.click('#btnStartCount'); await P.waitForSelector('#countList li.item');
  await scan('0107800038041210' + '17270131' + '10CF2411'); await closeDlg(); // DataMatrix con el lote de la guía
  ok(Number(await P.inputValue('#countList li.item:has-text("CEFALMIN") .qty')) === 1, 'DataMatrix con el lote de la guía suma 1 a Cefalmin');
  await P.fill('#scanQty', '40'); await scan('0107801234500167' + '17280131' + '10AG0999'); await closeDlg(); await P.fill('#scanQty', '1'); // alcohol gel con otro lote
  await setQty('CEFALMIN', 12); await setQty('NAPROXENO', 10); await setQty('PARACETAMOL', 20); await setQty('INSULINA', 6); await setQty('PRODUCTO NUEVO', 5);
  await finishCount(); await closeDlg(); await logout();
  await login('carla', 'Revisa2026');
  await openDoc('Guía 999901'); await P.click('#btnShowResults'); await P.waitForSelector('#view-results:not([hidden])');
  const res = (await P.textContent('#resultsTable')).replace(/\s+/g, ' ');
  ok(/PARACETAMOL/.test(res) && /-10|−10/.test(res), 'recepción: faltan 10 Paracetamol');
  ok(/AG0999/.test(res), 'recepción: el lote distinto del alcohol gel (AG0999) aparece para la QF');
  const nrev = await reviewAll('Se informa a la central.');
  ok(nrev >= 2, `la QF revisa las ${nrev} diferencias de la recepción`);
  await P.click('#btnApprove'); await P.waitForSelector('#dlg[open]'); await P.fill('#dlgBody [name=obsCierre]', 'Faltaron 10 Paracetamol y el alcohol gel llegó con otro lote.'); await P.click('#dlgActions .primary'); await W(800);
  ok(/Aprobado por Carla/.test(await P.textContent('#view-results')), 'recepción aprobada por la QF');
  [dl] = await Promise.all([P.waitForEvent('download'), P.click('#btnExportXlsx')]); await dl.saveAs(OUT + '/recepcion.xlsx');
  ok(fs.statSync(OUT + '/recepcion.xlsx').size > 3000, 'Excel de la recepción descargado');
  await logout();

  // ================= 6. BITÁCORA =================
  await login('andrea', 'Central2026');
  await P.click('#btnUser'); await P.click('#dlgBody button[value=log]'); await P.waitForSelector('#view-log:not([hidden])'); await W(1200);
  const acciones = await P.evaluate(() => [...document.querySelectorAll('#logList, #view-log')].map((e) => e.textContent).join(' '));
  for (const a of ['Creó usuario', 'Creó pedido', 'Leyó guía de despacho', 'Finalizó conteo', 'Aprobó']) ok(acciones.includes(a), `bitácora registra "${a}"`);
  await P.click('#btnLogVerify'); await W(1500);
  ok(/correct|íntegr|integr|ok/i.test(await P.textContent('#logStatus')), 'bitácora íntegra: ' + (await P.textContent('#logStatus')).trim().slice(0, 60));
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  console.log(`\n${n - fails} de ${n} OK${fails ? `, ${fails} FALLA` : ''} · capturas y Excel en ${OUT}`);
  await b.close(); process.exit(fails ? 1 : 0);
})();
