// Prueba del modo AR de punta a punta con un ARCore SIMULADO en el navegador (aquí no hay tablet con ARCore).
// Imita WebXR: sesión immersive-ar, pose de la cámara, hit-test del plano y la imagen de la cámara. Las imágenes
// salen de un rack ficticio y la pose de dónde se recortó cada una. La 2ª vuelta trae deriva (se corre 1,2 cm).
// Uso:
//   D=$(mktemp -d) && python3 servidor/tests/mapa_escena.py $D 11 normal ar
//   python3 -m http.server 8765 --bind 127.0.0.1 &   y luego   D=$D node servidor/tests/navegador_ar_simulado.js
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const D = process.env.D; let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
const NOMBRE = { CEF: 'CEFALMIN', NAP: 'NAPROXENO', ATO: 'ATORVASTATINA', LOS: 'LOSARTAN', PAR: 'PARACETAMOL', OME: 'OMEPRAZOL', VIT: 'VITAMINA C' };
(async () => {
  const v = JSON.parse(fs.readFileSync(D + '/verdad.json', 'utf8'));
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route('**/__ar/*', (r) => r.fulfill({ path: path.join(D, path.basename(new URL(r.request().url()).pathname)), contentType: 'image/jpeg' }));
  await ctx.addInitScript(() => { if (!localStorage.getItem('revision-ajustes')) localStorage.setItem('revision-ajustes', JSON.stringify({ pausaMin: 5, usoMapa: 'contar' })); }); // este test prueba "Guía y cuenta"
  await ctx.addInitScript((info) => {
    const FW = 1280, FH = 720, Z = 0.22, PXM = info.px_por_m, HS = info.alto_escena;
    const P = [Z / (FW / 2 / PXM), 0, 0, 0, 0, Z / (FH / 2 / PXM), 0, 0, 0, 0, -1.01, -1, 0, 0, -0.1005, 0];
    const imgs = []; let i = 0, vuelta = 0; window.__arVueltas = 0;
    const cargar = (k) => { if (!imgs[k]) { imgs[k] = new Image(); imgs[k].src = '/__ar/f' + String(k).padStart(3, '0') + '.jpg'; } return imgs[k]; };
    const listeners = {}; let fin = false;
    const pose = () => {
      const [x0, y0] = info.origenes[i], deriva = vuelta ? 0.012 : 0;
      const cx = (x0 + FW / 2) / PXM + deriva, cy = (HS - (y0 + FH / 2)) / PXM;
      const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, cx, cy, Z, 1], inv = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -cy, -Z, 1];
      return { emulatedPosition: false, views: [{ projectionMatrix: Float32Array.from(P), transform: { matrix: Float32Array.from(m), inverse: { matrix: Float32Array.from(inv) } }, camera: { width: FW, height: FH } }] };
    };
    const planoPose = Float32Array.from([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
    const session = {
      renderState: { baseLayer: null },
      updateRenderState(o) { this.renderState.baseLayer = o.baseLayer; },
      async requestReferenceSpace() { return { addEventListener() {} }; },
      async requestHitTestSource() { return {}; },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      async end() { fin = true; (listeners.end || []).forEach((f) => f()); },
      requestAnimationFrame(cb) {
        setTimeout(() => {
          if (fin) return;
          const img = cargar(i); cargar((i + 1) % info.frames); cargar((i + 2) % info.frames);
          if (!img.complete) return session.requestAnimationFrame(cb); // espera la imagen
          window.__arImg = img;
          const frame = { getViewerPose: () => pose(), getHitTestResults: () => [{ getPose: () => ({ transform: { matrix: planoPose } }) }] };
          cb(performance.now(), frame);
          i++; if (i >= info.frames) { i = 0; vuelta++; window.__arVueltas = vuelta; }
        }, 40);
      },
    };
    Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async (m) => m === 'immersive-ar', requestSession: async () => session } });
    window.XRWebGLLayer = class { constructor() { this.framebuffer = null; } getViewport() { return { x: 0, y: 0, width: FW, height: FH }; } };
    window.XRWebGLBinding = class {
      constructor(s, gl) { this.gl = gl; this.tex = gl.createTexture(); }
      getCameraImage() {
        const gl = this.gl, img = window.__arImg; if (!img) return null;
        gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); // como la cámara real: origen abajo
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        return this.tex;
      }
    };
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) if (C && !C.prototype.makeXRCompatible) C.prototype.makeXRCompatible = async () => {};
    else if (C) C.prototype.makeXRCompatible = async () => {};
  }, { origenes: v.origenes, frames: v.frames, px_por_m: v.px_por_m, alto_escena: v.alto_escena });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://127.0.0.1:8765/'); await p.waitForSelector('#view-login:not([hidden])');
  await p.fill('#setupNombre', 'Pedro'); await p.fill('#loginUser', 'pedro'); await p.fill('#loginPass', 'Cuenta2026'); await p.fill('#setupPass2', 'Cuenta2026');
  await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])');
  await p.click('#btnDemoFull'); await p.waitForSelector('#orderList tbody tr'); await p.click('#orderList tr:has-text("Inventario")'); await p.click('#btnStartCount');
  await p.click('#btnRackMap'); await p.waitForSelector('#rmAR:not([hidden])');
  ok(true, 'con AR disponible aparece el botón Modo AR (beta)');
  await p.click('#rmAR'); await p.waitForSelector('#arOverlay:not([hidden])'); await p.waitForTimeout(1500);
  ok(/Fijar rack/.test(await p.textContent('#arStatus')), 'pide fijar el rack: ' + (await p.textContent('#arStatus')));
  await p.click('#arFijar');
  await p.waitForFunction(() => window.__arVueltas >= 2, null, { timeout: 240000 }); // dos vueltas completas (la 2ª con deriva)
  await p.screenshot({ path: D + '/ar-simulado.png' });
  console.log('   ', await p.textContent('#arStatus'), '|', (await p.textContent('#arList')).replace(/\s+/g, ' '));
  await p.click('#arFin'); await p.waitForSelector('#dlg[open]');
  console.log('   ', (await p.textContent('#dlgTitle')).trim());
  await p.click('#dlgActions .primary'); await p.waitForTimeout(1500);
  let total = 0, contados = 0;
  for (const [k, n] of Object.entries(v.truth)) {
    const c = Number(await p.inputValue(`#countList li.item:has-text("${NOMBRE[k]}") .qty`)); total += n; contados += c;
    ok(c <= n, `${NOMBRE[k]}: ${c} (hay ${n}) — nunca cuenta de más`);
  }
  ok(contados >= total * 0.85, `contó ${contados} de ${total} cajas`);
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); process.exit(fails ? 1 : 0);
})();
