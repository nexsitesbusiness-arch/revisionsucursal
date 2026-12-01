// Prueba del "Mapa del rack" en la app real (modo sin servidor, http://127.0.0.1:8765/), con cámara simulada.
// Uso:
//   D=$(mktemp -d) && python3 servidor/tests/mapa_escena.py $D 11
//   ffmpeg -loglevel error -framerate 5 -i $D/f%03d.jpg -pix_fmt yuv420p $D/video.y4m
//   D=$D node servidor/tests/navegador_mapa.js      (debe decir 0 FALLA)
// El video se repite en bucle: así también prueba que volver a pasar por el rack no suma de nuevo.
const { chromium } = require('playwright'); const fs = require('fs');
const D = process.env.D; let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
const NOMBRE = { CEF: 'CEFALMIN', NAP: 'NAPROXENO', ATO: 'ATORVASTATINA', LOS: 'LOSARTAN', PAR: 'PARACETAMOL', OME: 'OMEPRAZOL', VIT: 'VITAMINA C' };
(async () => {
  const verdad = JSON.parse(fs.readFileSync(D + '/verdad.json', 'utf8')).truth;
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + D + '/video.y4m'] });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['camera'] });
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
