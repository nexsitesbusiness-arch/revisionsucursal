// Fase 0 de la auditoría (tablet): lo pendiente no se pierde si el servidor falla (500/503) ni si otra persona entra
// en la misma tablet; el nombre de un producto con HTML se muestra como texto en "Deshecho"; un enlace #p= armado
// con HTML (modo sin servidor) no inyecta nada. Fase 1: un cierre sobre una copia de antes de una reapertura avisa.
// Uso: bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 LOCAL=http://127.0.0.1:8765 node servidor/tests/navegador_fase0.js
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8780', LOCAL = process.env.LOCAL || 'http://127.0.0.1:8765';
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const nueva = async () => { const c = await b.newContext({ viewport: { width: 1280, height: 900 } }); const p = await c.newPage(); p.on('pageerror', (e) => errs.push(e.message)); return [c, p]; };
  const api = async (p, method, path, body) => {
    const s = await (await p.request.get(BASE + '/api/sesion.php')).json();
    const r = await p.request.fetch(BASE + '/api/' + path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrf || '' }, data: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  const entrar = async (p, u, c) => { await p.fill('#loginUser', u); await p.fill('#loginPass', c); await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])'); };
  const salir = async (p) => { await p.click('#btnUser'); await p.click('#dlgBody button[value=logout]'); await p.waitForSelector('#view-login:not([hidden])'); await p.waitForTimeout(200); };
  const abrirConteo = async (p, nombre) => { await p.click(`#orderList tr:has-text("${nombre}")`); await p.click('#btnStartCount'); await p.waitForSelector('#view-count:not([hidden])'); await p.waitForTimeout(300); };
  const escanear = async (p, v) => { await p.fill('#search', v); await p.press('#search', 'Enter'); await p.waitForTimeout(400); };

  // Preparación con la API: admin, dos auxiliares de la misma sucursal y un pedido.
  const [cA, A] = await nueva();
  await api(A, 'POST', 'setup.php', { nombre: 'Admin', usuario: 'admin', clave: 'Central2026' });
  for (const [n, us] of [['Pedro Aux', 'pedro'], ['Pía Aux', 'pia']]) await api(A, 'POST', 'usuarios.php', { nombre: n, usuario: us, rol: 'auxiliar', sucursal: 'CL0099 CENTRO', clave: 'Cuenta2026' });
  const items = [{ id: 'p1', producto: 'PRODUCTO UNO', codigo: '7800000000017', cantidad: 5, precio: 100 },
    { id: 'p2', producto: 'PRODUCTO DOS', codigo: '7800000000024', cantidad: 5, precio: 100 },
    { id: 'p3', producto: '<img src=x id=xssundo>', codigo: '7800000000031', cantidad: 5, precio: 100 }];
  await api(A, 'POST', 'documentos.php', { documento: { id: 'docfase01', tipo: 'pedido', nombre: 'Pedido Fase0', sucursal: 'CL0099 CENTRO', items } });
  const conteo = async () => (await api(A, 'GET', 'documentos.php?id=docfase01')).documento.counts;
  const esperar = async (cond) => { let c; for (let i = 0; i < 20; i++) { c = await conteo(); if (cond(c)) break; await new Promise((r) => setTimeout(r, 500)); } return c; };

  // 1. Error 500/503 al guardar: lo registrado queda en la tablet y llega al servidor al recargar.
  const [cX, X] = await nueva();
  await X.goto(BASE + '/'); await X.waitForSelector('#view-login:not([hidden])');
  await entrar(X, 'pedro', 'Cuenta2026'); await abrirConteo(X, 'Pedido Fase0');
  await X.route('**/api/documentos.php?id=*', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"Servicio no disponible"}' }) : r.continue()));
  await escanear(X, '7800000000017'); await X.waitForTimeout(1500);
  const pend = await X.evaluate(() => localStorage.getItem('revision-pendientes') || '');
  ok(/porUsuario/.test(pend) && /docfase01/.test(pend), 'con un error 503 lo contado sigue guardado en la tablet');
  ok(!(await X.isVisible('#dlg[open]')), 'no aparece "No se guardó" (se reintenta solo)');
  await X.unroute('**/api/documentos.php?id=*');
  await X.reload(); await X.waitForSelector('#view-home:not([hidden]), #view-count:not([hidden]), #view-order:not([hidden])'); await X.waitForTimeout(1500);
  const c1 = await esperar((c) => c.p1 === 1);
  ok(c1.p1 === 1, `al recargar, el conteo llega al servidor (p1 = ${c1.p1})`);
  // 1b. El servidor guarda pero la respuesta se pierde (503); el siguiente envío choca (409) y no debe sumar dos veces.
  if (await X.isVisible('#view-count:not([hidden])') === false) await abrirConteo(X, 'Pedido Fase0');
  let primera = true;
  await X.route('**/api/documentos.php?id=*', async (r) => {
    if (r.request().method() !== 'PUT' || !primera) return r.continue();
    primera = false; await r.fetch(); return r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"Servicio no disponible"}' });
  });
  await escanear(X, '7800000000017'); await X.waitForTimeout(1500);
  await escanear(X, '7800000000017');
  const c1b = await esperar((c) => c.p1 >= 3);
  await X.waitForTimeout(1500);
  const c1c = await conteo();
  ok(c1c.p1 === 3, `guardado sin respuesta y luego choque 409: se cuenta una sola vez (p1 = ${c1c.p1}, esperado 3)`);
  await X.unroute('**/api/documentos.php?id=*');
  await cX.close();

  // 2. Tablet compartida: Pedro deja algo pendiente, se le termina la sesión, entra Pía y guarda; lo de Pedro no se pierde.
  const [cY, Y] = await nueva();
  await Y.goto(BASE + '/'); await Y.waitForSelector('#view-login:not([hidden])');
  await entrar(Y, 'pedro', 'Cuenta2026'); await abrirConteo(Y, 'Pedido Fase0');
  await Y.route('**/api/documentos.php?id=*', (r) => (r.request().method() === 'PUT' ? r.abort('internetdisconnected') : r.continue()));
  await escanear(Y, '7800000000024'); await Y.waitForTimeout(800);
  await cY.clearCookies(); await Y.unroute('**/api/documentos.php?id=*');
  await Y.waitForSelector('#view-login:not([hidden])', { timeout: 30000 });
  ok(true, 'la sesión de Pedro terminó con su registro sin enviar');
  await entrar(Y, 'pia', 'Cuenta2026'); await abrirConteo(Y, 'Pedido Fase0');
  await escanear(Y, '7800000000017'); await Y.waitForTimeout(1500);
  if (process.env.DEBUG) console.log('DEBUG tras Pía', JSON.stringify(await conteo()), (await api(A, 'GET', 'documentos.php?id=docfase01')).documento.version);
  const guardado = await Y.evaluate(() => localStorage.getItem('revision-pendientes') || '');
  ok(/docfase01/.test(guardado), 'lo pendiente de Pedro sigue en la tablet después de que Pía guardó');
  await salir(Y);
  if (process.env.DEBUG) console.log('DEBUG antes de Pedro', JSON.stringify(await conteo()), await Y.evaluate(() => localStorage.getItem('revision-pendientes').replace(/"items":\[[^\]]*\]/g, '')));
  await entrar(Y, 'pedro', 'Cuenta2026'); await Y.waitForTimeout(2000);
  const c2 = await esperar((c) => c.p2 === 1);
  ok(c2.p2 === 1 && c2.p1 === 4, `al volver Pedro, su registro llega al servidor (p2 = ${c2.p2}, p1 = ${c2.p1}; esperado 1 y 4)`);

  // 3. "Deshecho" con un nombre que trae HTML: se muestra como texto.
  await abrirConteo(Y, 'Pedido Fase0');
  await escanear(Y, '7800000000031'); await Y.click('#btnUndo'); await Y.waitForTimeout(300);
  const t = await Y.evaluate(() => ({ html: document.querySelector('#toast').innerHTML, txt: document.querySelector('#toast').textContent, img: !!document.querySelector('#xssundo') }));
  ok(!t.img && /<img src=x id=xssundo>/.test(t.txt), 'el aviso "Deshecho" muestra el nombre como texto: ' + t.txt.trim());

  // 4. Sin servidor: un enlace #p= con HTML en el id no inyecta nada en el inicio.
  const [cL, L] = await nueva();
  await L.goto(LOCAL + '/'); await L.waitForSelector('#view-login:not([hidden])');
  await L.fill('#setupNombre', 'Admin'); await L.fill('#loginUser', 'admin'); await L.fill('#loginPass', 'Central2026'); await L.fill('#setupPass2', 'Central2026');
  await L.click('#btnLogin'); await L.waitForSelector('#view-home:not([hidden])');
  const payload = await L.evaluate(() => LZString.compressToEncodedURIComponent(JSON.stringify({ v: 1, id: '"><img id=xsslink src=x>', n: '<b id=xssnombre>Pedido</b>', s: 'CL0099', c: Date.now(), t: 'pedido', i: [['7800000000017', 'PRODUCTO UNO', '', 0, 1]] })));
  await L.goto('about:blank'); await L.goto(LOCAL + '/#p=' + payload); await L.waitForTimeout(1500);
  await L.click('#btnHome').catch(() => {}); await L.waitForTimeout(500);
  if (process.env.DEBUG) console.log('DEBUG', await L.evaluate(() => [...document.querySelectorAll('section:not([hidden])')].map((x) => x.id).join(',') + ' | ' + ((document.querySelector('#orderList') || {}).innerHTML || '').slice(0, 600)));
  const inj = await L.evaluate(() => ({ img: !!document.querySelector('#xsslink'), b: !!document.querySelector('#xssnombre'), fila: (document.querySelector('#orderList') || {}).textContent || '' }));
  ok(!inj.img && !inj.b && /<b id=xssnombre>Pedido<\/b>/.test(inj.fila), 'el enlace #p= con HTML se muestra como texto y no inyecta elementos');

  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  // 5. (Fase 1) Cerrar con una copia de antes de una reapertura: el cierre no se aplica y la persona recibe aviso.
  await api(A, 'POST', 'documentos.php', { documento: { id: 'docfase05', tipo: 'pedido', nombre: 'Pedido Reabierto', sucursal: 'CL0099 CENTRO', items } });
  const [cR, R] = await nueva();
  await R.goto(BASE + '/'); await R.waitForSelector('#view-login:not([hidden])');
  await entrar(R, 'pedro', 'Cuenta2026'); await abrirConteo(R, 'Pedido Reabierto');
  await escanear(R, '7800000000017'); await R.waitForTimeout(1500);
  let dz = (await api(A, 'GET', 'documentos.php?id=docfase05')).documento;
  dz = (await api(A, 'PUT', 'documentos.php?id=docfase05', { version: dz._version, documento: { finishedAt: 1 } })).documento;
  dz = (await api(A, 'PUT', 'documentos.php?id=docfase05', { version: dz._version, documento: { finishedAt: null } })).documento;
  ok(dz && !dz.finishedAt && dz.reopened === 1, 'el admin cerró y reabrió el documento mientras Pedro contaba');
  const titulos = [];
  R.on('console', () => {});
  await R.exposeFunction('__titulo', (t) => titulos.push(t));
  await R.evaluate(() => { const d = document.getElementById('dlg'); new MutationObserver(() => { if (d.open) window.__titulo(document.getElementById('dlgTitle').textContent); }).observe(d, { attributes: true, attributeFilter: ['open'] }); });
  await R.click('#btnFinish'); await R.waitForSelector('#dlg[open]'); await R.click('#dlgActions .primary');
  for (let i = 0; i < 20 && !titulos.some((t) => /reabierto/i.test(t)); i++) {
    await R.waitForTimeout(400);
    if (await R.isVisible('#dlg[open]') && !/reabierto/i.test(await R.textContent('#dlgTitle'))) await R.click('#dlgActions .primary').catch(() => {});
  }
  ok(titulos.some((t) => /reabierto/i.test(t)), 'Pedro recibe el aviso "El documento fue reabierto" (vio: ' + titulos.join(' / ') + ')');
  dz = (await api(A, 'GET', 'documentos.php?id=docfase05')).documento;
  ok(!dz.finishedAt && dz.counts.p1 === 1, 'el documento sigue abierto y lo contado quedó guardado (p1=' + dz.counts.p1 + ')');
  await cR.close();
  ok(errs.length === 0, 'sin errores en la página (incluido el aviso de reapertura) ' + errs.join(' | '));

  await b.close(); console.log(fails ? fails + ' FALLA' : '0 FALLA'); process.exit(fails ? 1 : 0);
})();
