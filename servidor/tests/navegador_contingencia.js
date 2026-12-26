// Fase 2 (UPA-006): conteo de contingencia. El servidor no responde al abrir la app; se cuenta sin conexión (a ciegas,
// queda en la tablet aunque se recargue) y, al volver el servidor, el auxiliar entra y lo suma a un pedido abierto.
// También (UPA-009/052): aviso del modo sin servidor y la app no se abre dentro de un marco de otro sitio.
// Uso: bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 LOCAL=http://127.0.0.1:8765 node servidor/tests/navegador_contingencia.js
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8780', LOCAL = process.env.LOCAL || 'http://127.0.0.1:8765';
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const errs = [];
  const api = async (p, method, path, body) => {
    const s = await (await p.request.get(BASE + '/api/sesion.php')).json();
    const r = await p.request.fetch(BASE + '/api/' + path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrf || '' }, data: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  const cA = await b.newContext(); const A = await cA.newPage();
  await api(A, 'POST', 'setup.php', { nombre: 'Admin', usuario: 'admin', clave: 'Central2026' });
  await api(A, 'POST', 'usuarios.php', { nombre: 'Pedro Aux', usuario: 'pedro', rol: 'auxiliar', sucursal: 'CL0099 CENTRO', clave: 'Cuenta2026' });
  const items = [{ id: 'p1', producto: 'PRODUCTO UNO', codigo: '7800000000017', cantidad: 5, precio: 100 },
    { id: 'p2', producto: 'PRODUCTO DOS', codigo: '7800000000024', cantidad: 5, precio: 100 }];
  await api(A, 'POST', 'documentos.php', { documento: { id: 'doccont1', tipo: 'pedido', nombre: 'Pedido Contingencia', sucursal: 'CL0099 CENTRO', items } });

  const c = await b.newContext({ viewport: { width: 1024, height: 800 } }); const p = await c.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(BASE + '/'); await p.waitForSelector('#view-login:not([hidden])');   // la tablet ya trabajó con servidor
  // El servidor se cae.
  const caido = (r) => r.abort('connectionrefused');
  await c.route('**/api/**', caido);
  await p.reload();
  await p.waitForSelector('#dlg[open]');
  ok(/Sin conexión con el servidor/.test(await p.textContent('#dlgTitle')), 'sin servidor aparece el aviso');
  await p.click('#dlgActions button[value=cont]');
  await p.waitForSelector('#view-conting:not([hidden])');
  ok(true, 'se puede contar sin conexión');
  await p.fill('#contQuien', 'Pedro Aux');
  const leer = async (v, n) => { if (n) await p.fill('#contQty', String(n)); await p.fill('#contCodigo', v); await p.press('#contCodigo', 'Enter'); await p.waitForTimeout(150); };
  await leer('7800000000017'); await leer('7800000000017', 3); await leer('7800000000024'); await leer('0789999999993'); await leer('7800000000024');
  await p.click('#btnContUndo');
  ok(/4 lecturas · 3 códigos · 6 unidades/.test(await p.textContent('#contResumen')), 'cuenta lecturas y "Deshacer último" quita la última: ' + await p.textContent('#contResumen'));
  // Pistola con el cursor fuera del campo (lector global).
  await p.click('#view-conting .page-title');
  await p.keyboard.type('7800000000024', { delay: 5 }); await p.keyboard.press('Enter'); await p.waitForTimeout(200);
  ok(/5 lecturas/.test(await p.textContent('#contResumen')), 'la pistola funciona aunque el cursor no esté en el buscador');
  const txt = await p.textContent('#view-conting');
  ok(!/PRODUCTO UNO|Debería|Sistema:/.test(txt), 'a ciegas: no muestra nombres ni cantidades del sistema');
  // Se recarga sin servidor: lo contado sigue ahí.
  await p.reload(); await p.waitForSelector('#dlg[open]');
  ok(/Seguir contando/.test(await p.textContent('#dlgActions')), 'al recargar ofrece seguir con el conteo guardado');
  await p.click('#dlgActions button[value=cont]'); await p.waitForSelector('#view-conting:not([hidden])');
  ok(/5 lecturas/.test(await p.textContent('#contResumen')) && await p.inputValue('#contQuien') === 'Pedro Aux', 'lo contado y el nombre siguen guardados en la tablet');
  // Vuelve el servidor.
  await c.unroute('**/api/**', caido);
  await p.click('#btnContRetry');
  await p.waitForSelector('#view-login:not([hidden])');
  await p.fill('#loginUser', 'pedro'); await p.fill('#loginPass', 'Cuenta2026'); await p.click('#btnLogin');
  await p.waitForSelector('#dlg[open]');
  ok(/Conteo de contingencia pendiente/.test(await p.textContent('#dlgTitle')) && /Pedido Contingencia/.test(await p.textContent('#dlgBody')), 'al entrar ofrece sumarlo a un documento abierto de su sucursal');
  // El guardado falla justo al sumar (servidor con error 503): la contingencia no se pierde ni se suma dos veces.
  const falla = (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"Servicio no disponible"}' }) : r.continue());
  await c.route('**/api/documentos.php?id=*', falla);
  await p.click('#dlgActions button[value=sumar]');
  await p.waitForSelector('#view-order:not([hidden])'); await p.waitForTimeout(1200);
  const guardada = JSON.parse(await p.evaluate(() => localStorage.getItem('revision-contingencia')) || '{}');
  ok(guardada.enviadoA === 'doccont1' && guardada.lecturas.length === 5, 'si el guardado falla, la contingencia sigue en la tablet (marcada como enviada)');
  if (process.env.DEBUG) console.log('PEND', (await p.evaluate(() => localStorage.getItem('revision-pendientes') || '')).slice(0, 300));
  await c.unroute('**/api/documentos.php?id=*', falla);
  await p.reload(); await p.waitForTimeout(3500);
  if (process.env.DEBUG) console.log('TRAS RECARGA', await p.isVisible('#dlg[open]') ? await p.textContent('#dlgBody') : 'sin diálogo', (await p.evaluate(() => localStorage.getItem('revision-pendientes') || '')).slice(0, 200), JSON.stringify((await api(A, 'GET', 'documentos.php?id=doccont1')).documento.counts));
  ok(!(await p.isVisible('#dlg[open]')) || !/contingencia pendiente/.test(await p.textContent('#dlgTitle')), 'al volver a entrar no la ofrece de nuevo (el servidor ya la tiene)');
  let d;
  for (let i = 0; i < 20; i++) { d = (await api(A, 'GET', 'documentos.php?id=doccont1')).documento; if (d.counts && d.counts.p1) break; await new Promise((r) => setTimeout(r, 500)); }
  ok(d.counts.p1 === 4 && d.counts.p2 === 2, `las cantidades llegan al servidor una sola vez (p1 = ${d.counts.p1}, p2 = ${d.counts.p2}; esperado 4 y 2)`);
  const ex = (d.extras || []).find((x) => x.codigo === '0789999999993');
  ok(ex && ex.cantidad === 1, 'lo que no está en el pedido queda como agregado, con el código tal como se leyó');
  ok((d.tramos || []).some((t) => t.por === 'Pedro Aux' && t.n === 5), 'el tiempo de la contingencia queda como un tramo de quien entró');
  ok((d.registro || []).some((r) => r.por === 'Pedro Aux'), 'el servidor registra quién subió las cantidades');
  ok(!(await p.evaluate(() => localStorage.getItem('revision-contingencia'))), 'la tablet borra la contingencia ya sumada');
  const log = await api(A, 'GET', 'bitacora.php?limite=50');
  const ev = (log.registros || []).find((r) => r.accion === 'Subió conteo de contingencia');
  ok(ev && /5 lecturas/.test(ev.detalle) && /declarado\): Pedro Aux/.test(ev.detalle) && ev.usuario === 'pedro', 'queda en la bitácora a nombre de quien entró, con el nombre declarado');
  ok(!(await p.isVisible('#avisoDemo')), 'con servidor no aparece el aviso del modo sin servidor');
  // Modo sin servidor: aviso visible de que no es para datos reales.
  const cL = await b.newContext(); const L = await cL.newPage(); L.on('pageerror', (e) => errs.push(e.message));
  await L.goto(LOCAL + '/'); await L.waitForSelector('#view-login:not([hidden])');
  ok(await L.isVisible('#avisoDemo') && /No ingreses el maestro/.test(await L.textContent('#avisoDemo')), 'sin servidor se ve el aviso de que no es para datos reales');
  // Dentro de un marco de otra página (servida aquí mismo en otro puerto), la app no se muestra.
  const srv = require('http').createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(`<iframe src="${LOCAL}/?marco=1" width="800" height="600"></iframe>`); });
  await new Promise((r) => srv.listen(8799, '127.0.0.1', r));
  await L.goto('http://127.0.0.1:8799/'); await L.waitForTimeout(2000);
  srv.close();
  const fr = L.frames().find((f) => /marco=1/.test(f.url()));
  const ftxt = fr ? await fr.evaluate(() => document.body.innerText) : '';
  ok(/no se puede abrir dentro de otra página/.test(ftxt) && !(fr && await fr.$('#loginForm')), 'dentro de un marco la app no se muestra');
  ok(!errs.length, 'sin errores de JavaScript' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `\n${fails} FALLA` : '\n0 FALLA');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
