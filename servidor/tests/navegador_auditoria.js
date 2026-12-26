// Uso (solo base LOCAL de pruebas): bash servidor/tests/reset_db_local.sh, levantar la API en 127.0.0.1:8780 y
// python3 -m http.server 8765 --bind 127.0.0.1; luego: node servidor/tests/navegador_auditoria.js (debe decir 0 FALLA).
// Pruebas de los errores de la auditoría del 24-11-2026 (modo con servidor en 8780 y sin servidor en 8765).
const { chromium } = require('playwright'); const { execSync } = require('child_process');
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
const B = 'http://127.0.0.1:8780/';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 revision -N -e "${q.replace(/"/g, '\\"')}"`).toString().trim();
(async () => {
  const b = await chromium.launch();
  const errs = [];
  const nueva = async (w = 1280) => { const c = await b.newContext({ viewport: { width: w, height: 900 } }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); return p; };
  const entrar = async (p, u, pw) => { await p.goto(B); await p.waitForSelector('#view-login:not([hidden])'); await p.fill('#loginUser', u); await p.fill('#loginPass', pw); await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])'); };
  const api = (p, path, method, body) => p.evaluate(async ([path, method, body]) => {
    const s = await (await fetch('api/sesion.php')).json();
    const r = await fetch('api/' + path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrf }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json() };
  }, [path, method, body]);
  // Preparación: administrador, QF y dos auxiliares de CL0099.
  const adm = await nueva();
  await adm.goto(B); await adm.waitForSelector('#view-login:not([hidden])');
  await adm.fill('#setupNombre', 'Admin Central'); await adm.fill('#loginUser', 'admin'); await adm.fill('#loginPass', 'Central2026'); await adm.fill('#setupPass2', 'Central2026'); await adm.click('#btnLogin'); await adm.waitForSelector('#view-home:not([hidden])');
  for (const [n, u, rol] of [['Carla QF', 'carla', 'qf'], ['Pedro Aux', 'pedro', 'auxiliar'], ['Pía Aux', 'pia', 'auxiliar']])
    await api(adm, 'usuarios.php', 'POST', { nombre: n, usuario: u, rol, sucursal: 'CL0099 CENTRO', clave: 'Cuenta2026' });
  const items = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, codigo: '78012345000' + (10 + i), producto: 'PRODUCTO ' + i, cantidad: 10, precio: 1000 }));
  const mk = (id) => api(adm, 'documentos.php', 'POST', { documento: { id, tipo: 'inventario', nombre: 'Inv ' + id, sucursal: 'CL0099 CENTRO', items } });
  await mk('audit-doc1'); await mk('audit-doc2'); await mk('audit-doc3');

  // 1) Dos tablets cuentan el mismo documento: no se pierde nada.
  const t1 = await nueva(), t2 = await nueva();
  await entrar(t1, 'pedro', 'Cuenta2026'); await entrar(t2, 'pia', 'Cuenta2026');
  for (const t of [t1, t2]) { await t.click('#orderList tr:has-text("Inv audit-doc1")'); await t.click('#btnStartCount'); await t.waitForSelector('#countList li.item'); }
  for (let i = 0; i < 3; i++) { await t1.click('#countList li.item:has-text("PRODUCTO 0") [data-act=inc]'); await t2.click('#countList li.item:has-text("PRODUCTO 0") [data-act=inc]'); }
  await t2.click('#countList li.item:has-text("PRODUCTO 1") [data-act=inc]');
  await t1.waitForTimeout(3500); await t2.waitForTimeout(1500);
  const c1 = JSON.parse(sql("SELECT JSON_EXTRACT(datos,'$.counts') FROM documentos WHERE id='audit-doc1'"));
  ok(c1.p0 === 6 && c1.p1 === 1, `dos tablets: se guardan los registros de ambas (p0=${c1.p0}, esperado 6; p1=${c1.p1}, esperado 1)`);

  // 2) La QF mira un conteo abierto: no lo cierra.
  const qf = await nueva(); await entrar(qf, 'carla', 'Cuenta2026');
  await qf.click('#orderList tr:has-text("Inv audit-doc1")'); await qf.click('#btnShowResults'); await qf.waitForSelector('#dlg[open]');
  ok((await qf.textContent('#dlgTitle')).includes('todavía está abierto'), 'la QF recibe aviso de que el conteo está abierto');
  await qf.click('#dlgActions button[value=avance]'); await qf.waitForSelector('#view-results:not([hidden])');
  ok(await qf.isVisible('.banner-avance'), 'se ve el aviso "Avance del conteo"');
  await qf.waitForTimeout(1200);
  ok(sql("SELECT estado FROM documentos WHERE id='audit-doc1'") === 'abierto', 'el documento sigue abierto en el servidor');
  await t1.click('#countList li.item:has-text("PRODUCTO 2") [data-act=inc]'); await t1.waitForTimeout(1500);
  ok(JSON.parse(sql("SELECT JSON_EXTRACT(datos,'$.counts') FROM documentos WHERE id='audit-doc1'")).p2 === 1, 'el auxiliar sigue contando después de que la QF miró');

  // 3) Cerrar desde otra tablet: el auxiliar recibe aviso y sale del conteo.
  await t2.click('#btnFinish'); await t2.waitForSelector('#dlg[open]'); await t2.click('#dlgActions .primary'); await t2.waitForSelector('#dlgTitle:text("Conteo finalizado")'); await t2.click('#dlgActions .primary');
  await t2.waitForTimeout(800);
  ok(sql("SELECT estado FROM documentos WHERE id='audit-doc1'") === 'finalizado', 'el conteo queda cerrado aunque otra tablet haya guardado justo antes');
  // Lo pone el servidor desde el registro: las dos personas que contaron (primero quien registró más), nunca la QF.
  const contado = sql("SELECT JSON_UNQUOTE(JSON_EXTRACT(datos,'$.contadoPor')) FROM documentos WHERE id='audit-doc1'");
  ok(contado.split(', ').sort().join('|') === 'Pedro Aux|Pía Aux', 'quien contó queda a nombre de los auxiliares que contaron, no de la QF: ' + contado);
  await t1.click('#countList li.item:has-text("PRODUCTO 3") [data-act=inc]'); await t1.waitForSelector('#dlgTitle:text("El conteo ya fue cerrado")', { timeout: 8000 }).catch(() => {});
  ok(await t1.isVisible('#dlgTitle:text("El conteo ya fue cerrado")'), 'la otra tablet recibe aviso de que el conteo se cerró');

  // 4) Sesión vencida en el servidor: lo registrado se guarda al volver a entrar.
  const t3 = await nueva(); await entrar(t3, 'pedro', 'Cuenta2026');
  await t3.click('#orderList tr:has-text("Inv audit-doc2")'); await t3.click('#btnStartCount'); await t3.waitForSelector('#countList li.item');
  sql("DELETE FROM sesiones WHERE datos LIKE '%uid%'"); // simula el cierre por inactividad del servidor
  await t3.click('#countList li.item:has-text("PRODUCTO 4") [data-act=inc]');
  await t3.waitForSelector('#view-login:not([hidden])', { timeout: 8000 }).catch(() => {});
  ok(await t3.isVisible('#view-login'), 'con la sesión vencida se pide entrar de nuevo');
  await t3.fill('#loginUser', 'pedro'); await t3.fill('#loginPass', 'Cuenta2026'); await t3.click('#btnLogin');
  await t3.waitForSelector('#view-home:not([hidden])', { timeout: 8000 }).catch(() => {});
  ok(await t3.isVisible('#view-home'), 'se puede volver a entrar sin recargar la página');
  await t3.waitForTimeout(1500);
  ok(JSON.parse(sql("SELECT JSON_EXTRACT(datos,'$.counts') FROM documentos WHERE id='audit-doc2'")).p4 === 1, 'el registro hecho con la sesión vencida quedó guardado al volver a entrar');

  // 5) Bitácora pendiente de otra persona no se envía a nombre de quien entra.
  const t4 = await nueva(); await t4.goto(B); await t4.waitForSelector('#view-login:not([hidden])');
  await t4.evaluate(() => localStorage.setItem('revision-bitacora-cola', JSON.stringify([{ usuarioId: 'otra-persona', accion: 'EVENTO AJENO DE PRUEBA', ts: Date.now() }])));
  await t4.reload(); await t4.waitForSelector('#view-login:not([hidden])');
  await t4.fill('#loginUser', 'carla'); await t4.fill('#loginPass', 'Cuenta2026'); await t4.click('#btnLogin'); await t4.waitForSelector('#view-home:not([hidden])'); await t4.waitForTimeout(2500);
  ok(sql("SELECT COUNT(*) FROM bitacora WHERE accion='EVENTO AJENO DE PRUEBA'") === '0', 'un evento pendiente de otra persona no se registra a nombre de quien entra');

  // 6) Al cerrar sesión no queda el reporte anterior en la página.
  await qf.click('#btnUser'); await qf.click('#dlgBody button[value=logout]'); await qf.waitForSelector('#view-login:not([hidden])');
  ok(((await qf.innerHTML('#summary')) + (await qf.innerHTML('#resultsTable tbody'))).trim() === '', 'al cerrar sesión se borra de la página el reporte anterior');

  // 7) Con servidor y sin señal al abrir, no se pasa al modo sin servidor.
  const off = await nueva(); await off.goto('http://127.0.0.1:8765/'); await off.evaluate(() => localStorage.setItem('revision-modo', 'servidor')); await off.reload();
  await off.waitForSelector('#dlg[open]', { timeout: 10000 }).catch(() => {});
  ok((await off.textContent('#dlgTitle').catch(() => '')).includes('Sin conexión con el servidor'), 'sin señal, la tablet de servidor avisa en vez de pedir crear otro administrador');

  // 8) Sin servidor: reabrir borra revisiones y aprobación.
  const lo = await nueva(); await lo.goto('http://127.0.0.1:8765/'); await lo.waitForSelector('#view-login:not([hidden])');
  await lo.fill('#setupNombre', 'A'); await lo.fill('#loginUser', 'andrea'); await lo.fill('#loginPass', 'Central2026'); await lo.fill('#setupPass2', 'Central2026'); await lo.click('#btnLogin'); await lo.waitForSelector('#view-home:not([hidden])');
  await lo.click('#btnDemo'); await lo.click('#btnStartCount'); await lo.evaluate(() => window.__app.processCode('7790001000011'));
  await lo.click('#btnFinish'); await lo.waitForSelector('#dlg[open]'); await lo.click('#dlgActions .primary'); await lo.waitForSelector('#view-results:not([hidden])');
  while (await lo.$('#resultsTable button.primary[data-review]')) { await lo.click('#resultsTable button.primary[data-review]'); await lo.waitForSelector('#dlg[open]'); await lo.check('#dlgBody [value=correcta]'); await lo.fill('#dlgBody [name=obs]', 'ok'); await lo.click('#dlgActions .primary'); await lo.waitForTimeout(200); }
  await lo.click('#btnApprove'); await lo.waitForSelector('#dlg[open]'); await lo.fill('#dlgBody [name=obsCierre]', 'Sin observaciones'); await lo.click('#dlgActions .primary'); await lo.waitForTimeout(400);
  await lo.click('#btnBackToCount'); await lo.waitForSelector('#dlg[open]');
  ok((await lo.textContent('#dlgBody')).includes('Al reabrir se borran la aprobación'), 'antes de reabrir un documento aprobado se advierte que se anula la aprobación');
  await lo.click('#dlgActions button[value=open]'); await lo.waitForSelector('#view-count:not([hidden])');
  const st = await lo.evaluate(() => { const d = JSON.parse(localStorage.getItem('revision-pedidos-v1') || localStorage.getItem(Object.keys(localStorage).find((k) => /pedidos/.test(k)))); const o = d.orders[0]; return { v: !!o.verifiedAt, rev: Object.keys(o.review || {}).length, obs: !!o.obsCierre }; });
  ok(!st.v && st.rev === 0 && !st.obs, `al reabrir se borran aprobación (${st.v}), revisiones (${st.rev}) y observación (${st.obs})`);

  // 9) Botón atrás del navegador y recargar en la misma pantalla (sin servidor).
  await lo.goBack(); await lo.waitForTimeout(500);
  ok(!(await lo.isVisible('#view-count')), 'el botón atrás vuelve a la pantalla anterior (no se queda en el conteo)');
  await lo.goForward(); await lo.waitForTimeout(500);
  await lo.reload(); await lo.waitForTimeout(1500);
  ok(await lo.isVisible('#view-count'), 'al recargar se vuelve a la misma pantalla (conteo)');

  // 10) Deshacer devuelve un producto agregado que se había bajado a 0.
  await lo.evaluate(() => { window.__app.processCode('7790009999990'); }); // abre el diálogo: no se espera su respuesta
  await lo.waitForSelector('#dlg[open]'); await lo.fill('#dlgBody [name=producto]', 'PRODUCTO EXTRA DE PRUEBA'); await lo.click('#dlgActions .primary'); await lo.waitForTimeout(300);
  await lo.click('#extrasBox li:has-text("PRODUCTO EXTRA DE PRUEBA") [data-xact=dec]'); await lo.waitForTimeout(300);
  ok(!(await lo.isVisible('#extrasBox li:has-text("PRODUCTO EXTRA DE PRUEBA")')), 'al bajar a 0 el agregado sale de la lista');
  await lo.click('#btnUndo'); await lo.waitForTimeout(300);
  ok(await lo.isVisible('#extrasBox li:has-text("PRODUCTO EXTRA DE PRUEBA")'), 'Deshacer lo devuelve a la lista');

  // 11) ABC con costos incompletos y montos en pesos.
  const abc = await lo.evaluate(() => {
    const rows = [{ id: 'a', difAux: -100, valorAux: 0, precio: 0 }, { id: 'b', difAux: -1, valorAux: -50000, precio: 50000 }, { id: 'c', difAux: -1, valorAux: -100, precio: 100 }];
    const r = window.__app.classifyABC(rows);
    return { a: rows[0].abc, sc: r.sinCosto, neg: window.__app.clp(-76720.4), mitad: window.__app.clp(-2.5) + ' ' + window.__app.clp(2.5) };
  });
  ok(abc.a === 'A' && abc.sc === 1, `una desviación sin costo no queda al final en C (clase ${abc.a}, sin costo ${abc.sc})`);
  ok(abc.neg === '-$ 76.720' && abc.mitad === '-$ 3 $ 3', `montos en pesos: ${abc.neg} · ${abc.mitad}`);

  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
