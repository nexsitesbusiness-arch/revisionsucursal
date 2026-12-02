// Prueba del "Mapa del rack" en la app real (modo sin servidor, http://127.0.0.1:8765/), con cámara simulada.
// Uso:
//   D=$(mktemp -d) && python3 servidor/tests/mapa_escena.py $D 11
//   ffmpeg -loglevel error -framerate 5 -i $D/f%03d.jpg -pix_fmt yuv420p $D/video.y4m
//   D=$D node servidor/tests/navegador_mapa.js            (modo "Guía y cuenta": debe decir 0 FALLA)
//   D=$D MODO=guia node servidor/tests/navegador_mapa.js  (modo "Solo guía": marca lo revisado y no suma nada)
// El video se repite en bucle: así también prueba que volver a pasar por el rack no suma de nuevo.
const { chromium } = require('playwright'); const fs = require('fs');
const D = process.env.D, GUIA = process.env.MODO === 'guia'; let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
const NOMBRE = { CEF: 'CEFALMIN', NAP: 'NAPROXENO', ATO: 'ATORVASTATINA', LOS: 'LOSARTAN', PAR: 'PARACETAMOL', OME: 'OMEPRAZOL', VIT: 'VITAMINA C' };
(async () => {
  const verdad = JSON.parse(fs.readFileSync(D + '/verdad.json', 'utf8')).truth;
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + D + '/video.y4m'] });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['camera'] });
  // Ajuste del administrador: uso del mapa del rack.
  await ctx.addInitScript((uso) => { if (!localStorage.getItem('revision-ajustes')) localStorage.setItem('revision-ajustes', JSON.stringify({ pausaMin: 5, usoMapa: uso })); }, GUIA ? 'guia' : 'contar');
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://127.0.0.1:8765/'); await p.waitForSelector('#view-login:not([hidden])');
  await p.fill('#setupNombre', 'Pedro Díaz'); await p.fill('#loginUser', 'pedro'); await p.fill('#loginPass', 'Cuenta2026'); await p.fill('#setupPass2', 'Cuenta2026');
  await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])');
  await p.click('#btnDemoFull'); await p.waitForSelector('#orderList tbody tr');
  await p.click('#orderList tr:has-text("Inventario")'); await p.click('#btnStartCount'); await p.waitForSelector('#countList li.item');
  await p.click('#btnRackMap'); await p.waitForSelector('#rackMap:not([hidden])');
  ok(await p.isDisabled('#rmStart'), 'sin foto del rack no se puede pasar la cámara');
  await p.setInputFiles('#rmFoto', D + '/mapa.jpg');
  await p.waitForFunction(() => !document.querySelector('#rmStart').disabled, null, { timeout: 120000 });
  ok(true, 'con la foto de lejos, el mapa queda listo');
  await p.click('#rmStart');
  const t0 = Date.now();
  // El video dura ~36 s a 5 cuadros por segundo; se deja correr una vuelta y media (la segunda pasada no debe sumar).
  await p.waitForTimeout(55000);
  await p.screenshot({ path: D + '/mapa-app.png' });
  const estado = await p.evaluate(() => ({ status: document.querySelector('#rmStatus').textContent, lista: document.querySelector('#rmList').textContent }));
  console.log('   ', estado.status, '|', estado.lista);
  if (GUIA) {
    const paso = await p.textContent('#rmPaso'); console.log('   ', paso);
    ok(/lo que falta está en gris/.test(paso), 'en modo guía explica que lo revisado queda en verde y lo que falta en gris');
    ok(await p.evaluate(() => { const c = document.querySelector('#rmCanvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let v = 0, n = 0; for (let i = 0; i < d.length; i += 400) { n++; if (d[i + 1] > d[i] + 15) v++; } return v / n > 0.2; }), 'lo revisado se pinta de verde en el mapa');
    ok(await p.isHidden('#rmList'), 'en modo guía no muestra cantidades');
    ok((await p.textContent('#rmFinish')).trim() === 'Terminar', 'el botón dice "Terminar" (no "sumar")');
    // Con el mapa abierto (cursor en el mapa), la pistola Bluetooth sigue contando.
    await p.click('#rmCanvas', { force: true });
    for (let i = 0; i < 2; i++) { await p.keyboard.type('7800038041210', { delay: 8 }); await p.keyboard.press('Enter'); await p.waitForTimeout(300); }
    ok(Number(await p.inputValue('#countList li.item:has-text("CEFALMIN") .qty')) === 2, 'con el mapa abierto, la pistola sigue contando (2 lecturas = 2)');
    await p.click('#rmFinish'); await p.waitForTimeout(800);
    ok(!(await p.$('#dlg[open]')), 'no pide confirmar ninguna suma');
    const suma = await p.evaluate(() => [...document.querySelectorAll('#countList li.item .qty')].reduce((s, i) => s + Number(i.value || 0), 0));
    ok(suma === 2, `el mapa no sumó nada: solo quedan las 2 de la pistola (${suma})`);
    ok(await p.isHidden('#rackMap'), 'al terminar se cierra el mapa');
    ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
    await b.close(); process.exit(fails ? 1 : 0);
  }
  await p.click('#rmFinish'); await p.waitForSelector('#dlg[open]');
  console.log('   ', (await p.textContent('#dlgTitle')).trim());
  await p.click('#dlgActions .primary'); await p.waitForTimeout(1500);
  for (const [k, n] of Object.entries(verdad)) {
    const v = Number(await p.inputValue(`#countList li.item:has-text("${NOMBRE[k]}") .qty`));
    ok(v <= n, `${NOMBRE[k]}: ${v} (hay ${n}) — nunca cuenta de más`);
    if (v !== n) console.log(`      faltó contar ${n - v}`);
  }
  const total = Object.values(verdad).reduce((s, x) => s + x, 0);
  const contados = await p.evaluate(() => [...document.querySelectorAll('#countList li.item .qty')].reduce((s, i) => s + Number(i.value || 0), 0));
  ok(contados >= total * 0.85, `contó ${contados} de ${total} cajas (mínimo esperado 85 %)`);
  ok(await p.isHidden('#rackMap'), 'al sumar se cierra el mapa');
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  console.log(`    (${Math.round((Date.now() - t0) / 1000)} s)`);
  await b.close(); process.exit(fails ? 1 : 0);
})();
