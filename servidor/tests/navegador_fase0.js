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

  // 6. (Fase 3) Dos tablets escriben el total del mismo producto: queda el último total escrito (no la suma de las dos
  // diferencias) y la segunda recibe aviso. Las lecturas (+1) de las dos sí se suman.
  await api(A, 'POST', 'documentos.php', { documento: { id: 'docfase06', tipo: 'pedido', nombre: 'Pedido Dos Tablets', sucursal: 'CL0099 CENTRO', items: items.slice(0, 2) } });
  const [cP, P] = await nueva(), [cQ, Q] = await nueva();
  for (const [pg, us] of [[P, 'pedro'], [Q, 'pia']]) { await pg.goto(BASE + '/'); await pg.waitForSelector('#view-login:not([hidden])'); await entrar(pg, us, 'Cuenta2026'); await abrirConteo(pg, 'Pedido Dos Tablets'); }
  const total = async (pg, v) => { await pg.fill('#countList li[data-id="p1"] .qty', String(v)); await pg.press('#countList li[data-id="p1"] .qty', 'Tab'); };
  const c6 = async () => (await api(A, 'GET', 'documentos.php?id=docfase06')).documento.counts;
  await total(P, 5); await escanear(P, '7800000000024'); await P.waitForTimeout(2500);
  ok((await c6()).p1 === 5, 'la primera tablet guarda su total (5)');
  let aviso = '';
  await Q.evaluate(() => { window.__avisos = []; new MutationObserver(() => window.__avisos.push(document.querySelector('#toast').textContent)).observe(document.querySelector('#toast'), { childList: true, subtree: true, characterData: true }); });
  await total(Q, 3); await escanear(Q, '7800000000024');
  for (let i = 0; i < 12 && !aviso; i++) { await Q.waitForTimeout(500); aviso = (await Q.evaluate(() => window.__avisos)).find((t) => /Otra tablet también cambió/.test(t)) || ''; }
  await Q.waitForTimeout(2000);
  const f6 = await c6();
  ok(f6.p1 === 3, `dos totales escritos: queda el último (p1 = ${f6.p1}, esperado 3; antes quedaba 8)`);
  ok(f6.p2 === 2, `las lecturas de las dos tablets se suman (p2 = ${f6.p2}, esperado 2)`);
  ok(/PRODUCTO UNO/.test(aviso), 'la segunda tablet recibe aviso de que otra cambió ese producto');
  // 6b. Un agregado que una tablet deja en 0 (escribiendo 0) no vuelve al unir con lo de otra tablet.
  const d6 = (await api(A, 'GET', 'documentos.php?id=docfase06')).documento;
  await api(A, 'PUT', 'documentos.php?id=docfase06', { version: d6._version, documento: { extras: [{ id: 'xagr0001', codigo: '7809999999993', producto: 'AGREGADO PRUEBA', motivo: 'No estaba', cantidad: 5 }] } });
  for (const pg of [P, Q]) { await pg.reload(); await pg.waitForTimeout(1500); if (!(await pg.isVisible('#view-count:not([hidden])'))) await abrirConteo(pg, 'Pedido Dos Tablets'); }
  await escanear(P, '7800000000017'); await P.waitForTimeout(2500);
  await Q.fill('li[data-xid="xagr0001"] .qty', '0'); await Q.press('li[data-xid="xagr0001"] .qty', 'Tab');
  let ex6;
  for (let i = 0; i < 12; i++) { await Q.waitForTimeout(500); ex6 = (await api(A, 'GET', 'documentos.php?id=docfase06')).documento; if (!(ex6.extras || []).length) break; }
  ok(!(ex6.extras || []).length && ex6.counts.p1 === 4, `un agregado puesto en 0 no vuelve al unir con otra tablet (agregados: ${(ex6.extras || []).length}, p1 = ${ex6.counts.p1})`);
  await cP.close(); await cQ.close();

  // 7. Choque (409, conflicto) sin el documento en la respuesta: lo contado no se descarta, se reintenta y llega.
  await api(A, 'POST', 'documentos.php', { documento: { id: 'docfase07', tipo: 'pedido', nombre: 'Pedido Choque', sucursal: 'CL0099 CENTRO', items } });
  const [c7, S7] = await nueva();
  await S7.goto(BASE + '/'); await entrar(S7, 'pedro', 'Cuenta2026'); await abrirConteo(S7, 'Pedido Choque');
  let choques = 0;
  await S7.route('**/api/documentos.php?id=docfase07', (r) => (r.request().method() === 'PUT' && choques++ === 0
    ? r.fulfill({ status: 409, contentType: 'application/json', body: '{"ok":false,"error":"Otro equipo modificó este documento.","conflicto":true}' }) : r.continue()));
  await escanear(S7, '7800000000017');
  let d7; for (let i = 0; i < 16; i++) { await S7.waitForTimeout(500); d7 = (await api(A, 'GET', 'documentos.php?id=docfase07')).documento; if (d7.counts.p1 === 1) break; }
  ok(choques >= 1 && d7.counts.p1 === 1, `un choque sin documento no descarta lo contado: se reintenta (p1 = ${d7.counts.p1}, choques = ${choques})`);
  ok(!(await S7.isVisible('#dlg[open]')), '…sin el aviso "No se guardó"');

  // 8. Quitar una foto que el servidor no deja borrar: vuelve a su producto y se avisa (antes desaparecía sin aviso).
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
  await S7.click('#countList li.item:has-text("PRODUCTO DOS") [data-act=evid]'); await S7.waitForSelector('#dlg[open] #evPhotos');
  await S7.setInputFiles('#evGal', { name: 'f.jpg', mimeType: 'image/jpeg', buffer: jpg }); await S7.waitForSelector('#evPhotos [data-fdel]');
  await S7.click('#dlgActions .primary'); await S7.waitForTimeout(1500);
  const fotos = async () => ((await api(A, 'GET', 'documentos.php?id=docfase07')).documento.evid?.p2?.fotos || []);
  let f0; for (let i = 0; i < 10 && !(f0 = await fotos()).length; i++) await S7.waitForTimeout(400);
  await S7.route('**/api/evidencia.php?id=*', (r) => (r.request().method() === 'DELETE'
    ? r.fulfill({ status: 403, contentType: 'application/json', body: '{"ok":false,"error":"Esta foto ya no se puede borrar."}' }) : r.continue()));
  await S7.click('#countList li.item:has-text("PRODUCTO DOS") [data-act=evid]'); await S7.waitForSelector('#dlg[open] #evPhotos [data-fdel]');
  await S7.click('#evPhotos [data-fdel]'); await S7.click('#dlgActions .primary');
  await S7.waitForTimeout(2500);
  const avisoFoto = await S7.evaluate(() => document.body.innerText.includes('Esta foto ya no se puede borrar'));
  const f1 = await fotos();
  ok(f0.length === 1 && f1.length === 1 && f1[0] === f0[0], `una foto que el servidor no deja borrar sigue en su producto (antes ${f0.length}, después ${f1.length})`);
  ok(avisoFoto, '…y la tablet avisa por qué');
  await c7.close();

  await b.close(); console.log(fails ? fails + ' FALLA' : '0 FALLA'); process.exit(fails ? 1 : 0);
})();
