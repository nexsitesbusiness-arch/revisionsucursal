// Prueba del botón "Modo AR (beta)" sin AR real (en el servidor de pruebas no hay ARCore):
// sin soporte no aparece; con soporte aparece; si la tablet rechaza la sesión, avisa y sugiere el mapa con foto.
// Uso: python3 -m http.server 8765 --bind 127.0.0.1 &  y luego  node servidor/tests/navegador_ar.js
const { chromium } = require('playwright'); let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
async function abrirConteo(p) {
  await p.goto('http://127.0.0.1:8765/'); await p.waitForSelector('#view-login:not([hidden])');
  await p.fill('#setupNombre', 'Pedro'); await p.fill('#loginUser', 'pedro'); await p.fill('#loginPass', 'Cuenta2026'); await p.fill('#setupPass2', 'Cuenta2026');
  await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])');
  await p.click('#btnDemoFull'); await p.waitForSelector('#orderList tbody tr'); await p.click('#orderList tr:has-text("Inventario")'); await p.click('#btnStartCount');
  await p.click('#btnRackMap'); await p.waitForSelector('#rackMap:not([hidden])'); await p.waitForTimeout(500);
}
(async () => {
  const b = await chromium.launch(); const errs = [];
  let p = await (await b.newContext()).newPage(); p.on('pageerror', (e) => errs.push(e.message));
  await abrirConteo(p);
  ok(await p.isHidden('#rmAR'), 'sin realidad aumentada en el navegador, el botón Modo AR no aparece');
  // Navegador que dice soportar AR pero la tablet rechaza la sesión (por ejemplo, sin ARCore instalado).
  const c2 = await b.newContext();
  await c2.addInitScript(() => { Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => { throw new Error('NotSupportedError: camera-access'); } } }); });
  p = await c2.newPage(); p.on('pageerror', (e) => errs.push(e.message));
  await abrirConteo(p);
  ok(await p.isVisible('#rmAR'), 'con realidad aumentada, el botón Modo AR (beta) aparece');
  await p.click('#rmAR'); await p.waitForTimeout(1500);
  const t = await p.textContent('#rmStatus');
  ok(/No se pudo abrir el modo AR/.test(t) && /mapa con foto/.test(t), 'si la tablet rechaza el modo AR, avisa y sugiere el mapa con foto');
  ok(await p.isHidden('#arOverlay'), 'la capa del modo AR se oculta al fallar');
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
