/* Modo AR del "Mapa del rack" (beta): realidad aumentada con WebXR, como el seguimiento de un visor VR.
 * La tablet sabe en todo momento dónde está en el espacio (ARCore). Se fija el plano del rack, y cada código
 * leído se ubica en ese plano en centímetros: la misma caja en el mismo lugar no se cuenta dos veces, y lo
 * ya revisado se pinta de verde sobre el rack real.
 *
 * Requiere Chrome en Android con ARCore y las funciones WebXR "immersive-ar", "hit-test" y "camera-access".
 * En iPad (Safari) no existe: allí se usa el mapa con foto (mapa.js).
 * Las imágenes de la cámara no se guardan ni salen de la tablet.
 */
(function (global) {
  'use strict';

  const VISTAS_PARA_CONTAR = 2;
  const MS_ENTRE_LECTURAS = 300;

  // ---------- Matemática (funciones puras: se prueban sin cámara) ----------
  // Matrices 4x4 en orden de columnas (como WebXR).
  function invertir(m) {
    const a = m, inv = new Array(16);
    inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
    inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
    inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
    inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
    inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
    inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
    inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
    inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
    inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
    inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
    inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
    inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
    inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
    inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
    inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
    inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
    let det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
    if (!det) return null;
    det = 1 / det;
    return inv.map((v) => v * det);
  }
  const mulVec = (m, v) => [0, 1, 2, 3].map((i) => m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i] * v[3]);
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  // Plano del rack a partir de la pose de un hit-test (en WebXR, el eje +Y de esa pose es la normal del plano).
  function planoDesdePose(m) {
    const origen = [m[12], m[13], m[14]];
    const n = norm([m[4], m[5], m[6]]);
    // Ejes del plano: u horizontal (perpendicular a "arriba" y a la normal) y v hacia arriba sobre el plano.
    let u = cross([0, 1, 0], n);
    if (Math.hypot(...u) < 1e-3) u = [1, 0, 0]; // plano horizontal (raro en un rack): se usa X
    u = norm(u);
    const v = norm(cross(n, u));
    return { origen, n, u, v };
  }

  // Rayo desde la cámara por un pixel (px, py con origen arriba a la izquierda) de una imagen ancho × alto.
  function rayo(px, py, ancho, alto, proyeccion, camAMundo) {
    const x = (px / ancho) * 2 - 1, y = 1 - (py / alto) * 2;
    const inv = invertir(proyeccion);
    if (!inv) return null;
    const cerca = mulVec(inv, [x, y, -1, 1]), lejos = mulVec(inv, [x, y, 1, 1]);
    const c = cerca.slice(0, 3).map((k) => k / cerca[3]), l = lejos.slice(0, 3).map((k) => k / lejos[3]);
    const o = mulVec(camAMundo, [c[0], c[1], c[2], 1]).slice(0, 3);
    const d = norm(mulVec(camAMundo, [l[0] - c[0], l[1] - c[1], l[2] - c[2], 0]).slice(0, 3));
    return { o, d };
  }
  // Punto del plano (en metros, coordenadas u/v del plano) donde cae un rayo; null si no lo cruza de frente.
  function aPlano(r, plano) {
    if (!r) return null;
    const den = dot(r.d, plano.n);
    if (Math.abs(den) < 1e-4) return null;
    const t = dot(sub(plano.origen, r.o), plano.n) / den;
    if (t <= 0) return null;
    const p = [r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t, r.o[2] + r.d[2] * t];
    const q = sub(p, plano.origen);
    return { u: dot(q, plano.u), v: dot(q, plano.v), dist: t };
  }
  const desdePlano = (plano, u, v) => [0, 1, 2].map((i) => plano.origen[i] + plano.u[i] * u + plano.v[i] * v);

  // Registro de cajas sobre el plano (posiciones en metros). Igual criterio que el mapa con foto.
  function crearRegistro() {
    const cajas = [];
    const cobertura = [];
    // Corrección de deriva: si al volver a pasar se reconocen cajas ya registradas, se calcula cuánto se
    // corrió la posición que informa la tablet y se compensa (como un visor VR al reconocer un lugar conocido).
    const corr = { u: 0, v: 0 };
    const mediana = (a) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
    let perdido = false;
    // Reubicarse tras perder el seguimiento: se busca el desplazamiento que explica a la vez varias cajas ya
    // contadas de al menos 2 productos distintos (un patrón único; una fila de cajas iguales no basta).
    function realinear(codigos) {
      const cand = [];
      for (const c of codigos) for (const k of cajas) {
        if (k.clave !== c.clave || k.vistas < VISTAS_PARA_CONTAR) continue;
        const du = c.u - corr.u - k.u, dv = c.v - corr.v - k.v;
        if (Math.hypot(du, dv) < 0.25) cand.push({ du, dv, clave: c.clave, c });
      }
      let mejor = null;
      for (const a of cand) {
        const apoyo = cand.filter((b) => Math.hypot(b.du - a.du, b.dv - a.dv) < 0.008);
        const lecturas = new Set(apoyo.map((b) => b.c)), productos = new Set(apoyo.map((b) => b.clave));
        if (lecturas.size >= 3 && productos.size >= 2 && (!mejor || lecturas.size > mejor.n)) mejor = { du: a.du, dv: a.dv, n: lecturas.size };
      }
      if (!mejor) return false;
      corr.u += mejor.du; corr.v += mejor.dv;
      return true;
    }
    function registrar(codigos, zona) {
      // Tras perder el seguimiento no se cuenta nada hasta reubicarse sobre algo ya contado (si no, duplicaría).
      if (perdido) { if (!realinear(codigos)) return []; perdido = false; }
      const BUSQUEDA = 0.03; // una deriva mayor a 3 cm se confundiría con la caja igual del lado
      const res = [];
      for (const c of codigos) {
        const u = c.u - corr.u, v = c.v - corr.v;
        let k = null, dmin = BUSQUEDA;
        for (const x of cajas) if (x.clave === c.clave && x.vistas >= VISTAS_PARA_CONTAR) { const d = Math.hypot(x.u - u, x.v - v); if (d < dmin) { dmin = d; k = x; } }
        if (k) res.push([u - k.u, v - k.v]);
      }
      if (res.length >= 2) {
        const mu = mediana(res.map((r) => r[0])), mv = mediana(res.map((r) => r[1]));
        const disp = mediana(res.map((r) => Math.hypot(r[0] - mu, r[1] - mv)));
        if (disp < 0.008) { corr.u += mu; corr.v += mv; } // solo si las cajas reconocidas coinciden entre sí
      }
      if (zona) cobertura.push(zona.map(([u, v]) => [u - corr.u, v - corr.v]));
      const nuevas = [];
      for (const c0 of codigos) {
        const c = { ...c0, u: c0.u - corr.u, v: c0.v - corr.v };
        let mejor = null, dmin = Infinity;
        for (const k of cajas) {
          if (k.clave !== c.clave) continue;
          const d = Math.hypot(k.u - c.u, k.v - c.v);
          if (d < Math.max(k.r, c.r) && d < dmin) { mejor = k; dmin = d; }
        }
        if (mejor) {
          mejor.u = (mejor.u * mejor.vistas + c.u) / (mejor.vistas + 1);
          mejor.v = (mejor.v * mejor.vistas + c.v) / (mejor.vistas + 1);
          mejor.vistas++;
          if (mejor.vistas === VISTAS_PARA_CONTAR) nuevas.push(mejor);
        } else cajas.push({ clave: c.clave, nombre: c.nombre, codigo: c.codigo, u: c.u, v: c.v, r: c.r, vistas: 1 });
      }
      return nuevas;
    }
    return { cajas, cobertura, corr, registrar, marcarPerdido: () => { if (cajas.length) perdido = true; }, perdido: () => perdido, contadas: () => cajas.filter((k) => k.vistas >= VISTAS_PARA_CONTAR) };
  }

  // Pasa los códigos leídos en una imagen de la cámara al plano del rack.
  // codigos: [{ clave, nombre, codigo, ancho1d, puntos: [[x,y]x4] en px }]
  function codigosAlPlano(codigos, ancho, alto, proyeccion, camAMundo, plano) {
    const out = [];
    for (const c of codigos) {
      const pts = c.puntos.map(([x, y]) => aPlano(rayo(x, y, ancho, alto, proyeccion, camAMundo), plano));
      if (pts.some((p) => !p)) continue;
      const u = pts.reduce((s, p) => s + p.u, 0) / 4, v = pts.reduce((s, p) => s + p.v, 0) / 4;
      const lado = Math.max(...pts.map((p, i) => Math.hypot(p.u - pts[(i + 1) % 4].u, p.v - pts[(i + 1) % 4].v)));
      if (lado < 0.005 || lado > 0.2) continue; // un código mide entre 0,5 y 20 cm: si no, la ubicación está mal
      out.push({ ...c, u, v, r: Math.max(0.012, lado * (c.ancho1d ? 0.6 : 1.2)) });
    }
    return out;
  }
  // Zona del rack que cubre la imagen (las 4 esquinas proyectadas al plano).
  function zonaVista(ancho, alto, proyeccion, camAMundo, plano) {
    const q = [[0, 0], [ancho, 0], [ancho, alto], [0, alto]].map(([x, y]) => aPlano(rayo(x, y, ancho, alto, proyeccion, camAMundo), plano));
    return q.some((p) => !p || p.dist > 3) ? null : q.map((p) => [p.u, p.v]);
  }

  // ---------- Sesión AR (solo en tablets con soporte) ----------
  async function soportado() {
    try { return !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar'))); } catch (e) { return false; }
  }

  // opciones: { overlay (elemento DOM), leer(imageData) → Promise<[{text, format, puntos}]>, aCodigo(text) → {clave,nombre,codigo,ancho1d}|null,
  //             alEstado(texto, tipo), alCambio(registro), alTerminar(registro) }
  async function iniciar(op) {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true }) || canvas.getContext('webgl', { xrCompatible: true, alpha: true });
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test', 'camera-access'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: op.overlay },
    });
    await gl.makeXRCompatible?.();
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
    const ref = await session.requestReferenceSpace('local');
    const viewer = await session.requestReferenceSpace('viewer');
    const hitSrc = await session.requestHitTestSource({ space: viewer });
    const binding = new XRWebGLBinding(session, gl);
    const reg = crearRegistro();
    const st = { plano: null, ultimaPose: null, leyendo: false, ultima: 0, fin: false };
    // Si la tablet pierde el seguimiento y se reubica, su posición puede saltar: se deja de contar hasta reubicarse.
    ref.addEventListener('reset', () => reg.marcarPerdido());

    // Dibujo: triángulos de un color sobre el mundo (zonas revisadas y marcas de cajas).
    const vs = 'attribute vec3 p; uniform mat4 m; void main(){ gl_Position = m * vec4(p,1.0); }';
    const fs = 'precision mediump float; uniform vec4 c; void main(){ gl_FragColor = c; }';
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
    const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
    const buf = gl.createBuffer(), locP = gl.getAttribLocation(prog, 'p'), locM = gl.getUniformLocation(prog, 'm'), locC = gl.getUniformLocation(prog, 'c');
    const fb = gl.createFramebuffer();
    const mul4 = (a, b) => { const r = new Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; r[i * 4 + j] = s; } return r; };
    function dibujarTriangulos(pts, color, mvp) {
      if (!pts.length) return;
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts.flat()), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(locP);
      gl.vertexAttribPointer(locP, 3, gl.FLOAT, false, 0, 0);
      gl.uniformMatrix4fv(locM, false, new Float32Array(mvp));
      gl.uniform4fv(locC, color);
      gl.drawArrays(gl.TRIANGLES, 0, pts.length);
    }
    const quadEnPlano = (q) => { const w = q.map(([u, v]) => desdePlano(st.plano, u, v)); return [w[0], w[1], w[2], w[0], w[2], w[3]]; };

    // Copia la imagen de la cámara (textura) a un ImageData para leer los códigos.
    function imagenCamara(cam) {
      const tex = binding.getCameraImage(cam);
      if (!tex) return null;
      const w = cam.width, h = cam.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const px = new Uint8ClampedArray(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, session.renderState.baseLayer.framebuffer);
      // readPixels entrega las filas de abajo hacia arriba: se dan vuelta.
      const fila = w * 4, out = new Uint8ClampedArray(px.length);
      for (let y = 0; y < h; y++) out.set(px.subarray((h - 1 - y) * fila, (h - y) * fila), y * fila);
      return new ImageData(out, w, h);
    }

    function cuadro(t, frame) {
      if (st.fin) return;
      session.requestAnimationFrame(cuadro);
      const pose = frame.getViewerPose(ref);
      const layer = session.renderState.baseLayer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (!pose) return op.alEstado('Buscando el espacio: mueve la tablet despacio.', 'warn');
      if (pose.emulatedPosition) reg.marcarPerdido(); // sin seguimiento real en este momento
      const view = pose.views[0];
      const vp = layer.getViewport(view); gl.viewport(vp.x, vp.y, vp.width, vp.height);
      const mvp = mul4(view.projectionMatrix, view.transform.inverse.matrix);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const hits = frame.getHitTestResults(hitSrc);
      st.ultimaPose = hits.length ? hits[0].getPose(ref).transform.matrix : null;
      if (!st.plano) {
        op.alEstado(st.ultimaPose ? 'Apunta al centro del rack y toca "Fijar rack".' : 'Mueve la tablet despacio frente al rack para que lo reconozca.', st.ultimaPose ? 'ok' : 'warn');
        if (st.ultimaPose) { // retícula donde se fijaría el plano
          const p = planoDesdePose(st.ultimaPose); const s = 0.03;
          const w = [[-s, -s], [s, -s], [s, s], [-s, s]].map(([u, v]) => [0, 1, 2].map((i) => p.origen[i] + p.u[i] * u + p.v[i] * v));
          dibujarTriangulos([w[0], w[1], w[2], w[0], w[2], w[3]], [0.12, 0.31, 0.75, 0.6], mvp);
        }
        return;
      }
      // Zonas ya revisadas (verde) y cajas contadas (cuadros verdes) sobre el rack real.
      // (lo registrado está corregido por deriva; para dibujarlo sobre lo que ve la tablet ahora, se le vuelve a sumar)
      const cu = reg.corr.u, cv = reg.corr.v;
      dibujarTriangulos(reg.cobertura.flatMap((q) => quadEnPlano(q.map(([u, v]) => [u + cu, v + cv]))), [0.08, 0.48, 0.27, 0.18], mvp);
      const marcas = reg.cajas.flatMap((k) => { const s = k.vistas >= VISTAS_PARA_CONTAR ? 0.012 : 0.007, u = k.u + cu, v = k.v + cv; return quadEnPlano([[u - s, v - s], [u + s, v - s], [u + s, v + s], [u - s, v + s]]); });
      dibujarTriangulos(marcas, [0.08, 0.6, 0.3, 0.95], mvp);
      // Lectura de códigos cada ~300 ms (sin bloquear el dibujo).
      if (!st.leyendo && t - st.ultima > MS_ENTRE_LECTURAS && view.camera) {
        const img = imagenCamara(view.camera);
        if (!img) return;
        st.leyendo = true; st.ultima = t;
        const proy = Array.from(view.projectionMatrix), cam = Array.from(view.transform.matrix);
        const zona = zonaVista(img.width, img.height, proy, cam, st.plano);
        op.leer(img).then((leidos) => {
          const cods = leidos.map((l) => { const k = op.aCodigo(l.text); return k && l.puntos ? { ...k, puntos: l.puntos, ancho1d: !/DataMatrix|QR/i.test(l.format || '') } : null; }).filter(Boolean);
          const enPlano = codigosAlPlano(cods, img.width, img.height, proy, cam, st.plano);
          const nuevas = reg.registrar(enPlano, zona);
          op.alCambio(reg, nuevas);
          if (reg.perdido()) op.alEstado('Se perdió el seguimiento: vuelve a pasar por una zona verde (ya contada) con productos distintos para reubicarte.', 'warn');
          else op.alEstado(`Siguiendo el rack · ${reg.contadas().length} cajas`, 'ok');
        }).catch(() => {}).finally(() => { st.leyendo = false; });
      }
    }
    session.requestAnimationFrame(cuadro);
    session.addEventListener('end', () => { st.fin = true; op.alTerminar(reg); });

    return {
      fijarRack() { if (!st.ultimaPose) return false; st.plano = planoDesdePose(st.ultimaPose); return true; },
      terminar() { st.fin = true; return session.end(); },
      registro: reg,
    };
  }

  global.RackAR = { soportado, iniciar, VISTAS_PARA_CONTAR,
    _prueba: { invertir, planoDesdePose, rayo, aPlano, crearRegistro, codigosAlPlano, zonaVista } };
})(typeof self !== 'undefined' ? self : globalThis);
