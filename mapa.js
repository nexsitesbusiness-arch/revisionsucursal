/* Mapa del rack: la foto de lejos es el mapa; cada cuadro de la cámara (de cerca) se ubica dentro de ese mapa.
 * Así se sabe qué parte del rack ya se pasó (se pinta "ok") y cada caja se cuenta una sola vez por su lugar,
 * aunque haya varias cajas iguales seguidas (mismo código en distinto lugar = distinta caja).
 *
 * Usa OpenCV.js (vendor/opencv): puntos ORB, flujo óptico y homografía con RANSAC. Corre dentro de un Web Worker
 * (mapa-worker.js), aislado de la página. Todo en la tablet, sin internet; las fotos no salen del equipo ni se guardan.
 *
 * API (las imágenes son ImageData): MapaRack.crear(cv, mapa) →
 *   { ubicar(cuadro, t), registrar(codigos, ubicacion), instancias(), todas(), cobertura, reiniciarSeguimiento(), liberar() }
 * El cuadro llega ya achicado (~640 px de ancho) y los puntos de los códigos, en coordenadas de ese cuadro achicado.
 */
(function (global) {
  'use strict';

  const ANCHO_CUADRO = 640;   // el cuadro se achica a este ancho para ubicarlo (más rápido)
  const RATIO = 0.8;          // prueba de Lowe: el mejor parecido debe ser claramente mejor que el segundo
  const MIN_INLIERS = 14;     // puntos que deben coincidir para confiar en la ubicación
  const VISTAS_PARA_CONTAR = 2; // una caja se cuenta cuando se vio en su lugar en al menos 2 cuadros
  const RADIO_GUIA = 36;      // px del mapa: con el movimiento estimado, cada punto se busca solo cerca de donde debería estar
  const MAX_PREDICHOS = 6;    // cuadros seguidos que se pueden ubicar solo por el movimiento antes de exigir el mapa
  const MIN_PARECIDO = Number(global.MAPA_MIN_PARECIDO || 0.8); // correlación mínima entre el cuadro y su zona del mapa

  // Distancia de Hamming entre descriptores ORB (32 bytes).
  const BITS = new Uint8Array(256).map((_, i) => { let n = 0, v = i; while (v) { n += v & 1; v >>= 1; } return n; });
  const hamming = (a, ia, b, ib) => { let d = 0; for (let k = 0; k < 32; k++) d += BITS[a[ia + k] ^ b[ib + k]]; return d; };
  // Multiplica matrices 3x3 (arreglos de 9).
  const mul = (a, b) => [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]));

  function crear(cv, mapa) {
    const W = mapa.width, H = mapa.height;
    const orbMapa = new cv.ORB(5000);
    const orbCuadro = new cv.ORB(1500);
    const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    const mapaRGBA = cv.matFromImageData(mapa);
    const mapaGris = new cv.Mat();
    cv.cvtColor(mapaRGBA, mapaGris, cv.COLOR_RGBA2GRAY);
    mapaRGBA.delete();
    const kpMapa = new cv.KeyPointVector();
    const desMapa = new cv.Mat();
    orbMapa.detectAndCompute(mapaGris, new cv.Mat(), kpMapa, desMapa);
    // Puntos del mapa en una grilla, para buscar rápido los que están cerca de una posición.
    const nMapa = kpMapa.size(), mx = new Float32Array(nMapa), my = new Float32Array(nMapa), dMapa = desMapa.data.slice();
    const CEL = RADIO_GUIA, grilla = new Map();
    for (let i = 0; i < nMapa; i++) {
      const pt = kpMapa.get(i).pt; mx[i] = pt.x; my[i] = pt.y;
      const k = Math.floor(pt.x / CEL) + ',' + Math.floor(pt.y / CEL);
      if (!grilla.has(k)) grilla.set(k, []);
      grilla.get(k).push(i);
    }
    let previo = null; // { gris (Mat chico), h, t, predichos }
    const lienzo = { width: 0, height: 0 }; // tamaño del cuadro actual
    let ultima = null; // última ubicación aceptada { cx, cy, t }
    const insts = [];   // cajas encontradas { clave, nombre, x, y, r, vistas }
    const cobertura = []; // cuadriláteros ya pasados (coordenadas del mapa)

    // Aplica la homografía h (9 números) a un punto.
    const proyectar = (h, x, y) => {
      const w = h[6] * x + h[7] * y + h[8];
      return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
    };
    const area = (q) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
    const convexo = (q) => {
      let signo = 0;
      for (let i = 0; i < q.length; i++) {
        const a = q[i], b = q[(i + 1) % q.length], c = q[(i + 2) % q.length];
        const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        if (z !== 0) { if (signo && Math.sign(z) !== signo) return false; signo = Math.sign(z); }
      }
      return true;
    };

    // Movimiento entre el cuadro anterior y este (flujo óptico): devuelve la matriz que lleva puntos de este cuadro al anterior.
    function movimiento(grisAnt, gris) {
      const p0 = new cv.Mat(), p1 = new cv.Mat(), st = new cv.Mat(), err = new cv.Mat();
      try {
        cv.goodFeaturesToTrack(grisAnt, p0, 300, 0.01, 8);
        if (p0.rows < 12) return null;
        cv.calcOpticalFlowPyrLK(grisAnt, gris, p0, p1, st, err, new cv.Size(21, 21), 3);
        const a = [], b = [];
        for (let i = 0; i < p0.rows; i++) if (st.data[i]) { a.push(p1.data32F[i * 2], p1.data32F[i * 2 + 1]); b.push(p0.data32F[i * 2], p0.data32F[i * 2 + 1]); }
        if (a.length / 2 < 12) return null;
        const ma = cv.matFromArray(a.length / 2, 1, cv.CV_32FC2, a), mb = cv.matFromArray(b.length / 2, 1, cv.CV_32FC2, b), inl = new cv.Mat();
        const A = cv.estimateAffine2D(ma, mb, inl, cv.RANSAC, 3);
        const nInl = A.rows === 2 ? cv.countNonZero(inl) : 0;
        let m = null;
        if (A.rows === 2 && nInl >= 12 && nInl >= 0.5 * (a.length / 2)) {
          const d = A.data64F, esc = Math.hypot(d[0], d[3]);
          // Movimiento creíble entre dos cuadros seguidos: poco desplazamiento, casi sin cambio de tamaño ni giro.
          const desp = Math.hypot(d[2], d[5]), giro = Math.abs(Math.atan2(d[3], d[0]));
          if (desp < gris.cols * 0.3 && esc > 0.85 && esc < 1.18 && giro < 0.15) m = [d[0], d[1], d[2], d[3], d[4], d[5], 0, 0, 1];
        }
        [ma, mb, inl, A].forEach((x) => x.delete());
        return m;
      } finally { [p0, p1, st, err].forEach((x) => x.delete()); }
    }

    // Ubica un cuadro de la cámara dentro del mapa. Devuelve { ok, h, escala, quad } o { ok: false, motivo }.
    // Con el movimiento desde el cuadro anterior se predice dónde está, y cada punto se compara solo con los
    // puntos del mapa cercanos a esa predicción: así una caja igual a la del lado no confunde la ubicación.
    function ubicar(cuadro, t = Date.now()) {
      lienzo.width = cuadro.width; lienzo.height = cuadro.height;
      const rgba = cv.matFromImageData(cuadro), gris = new cv.Mat(), kp = new cv.KeyPointVector(), des = new cv.Mat();
      try {
        cv.cvtColor(rgba, gris, cv.COLOR_RGBA2GRAY);
        grisActual = gris;
        // 1) Predicción por movimiento.
        let hPred = null;
        if (previo && t - previo.t < 1500) {
          const m = movimiento(previo.gris, gris);
          if (m) hPred = mul(previo.h, m);
        }
        orbCuadro.detectAndCompute(gris, new cv.Mat(), kp, des);
        if (des.rows < MIN_INLIERS) return fallo('poco detalle', hPred);
        const src = [], dst = [];
        if (hPred) {
          // 2a) Búsqueda guiada: solo puntos del mapa cerca de donde debería caer cada punto del cuadro.
          const dC = des.data;
          for (let i = 0; i < kp.size(); i++) {
            const pt = kp.get(i).pt; const [qx, qy] = proyectar(hPred, pt.x, pt.y);
            const cx = Math.floor(qx / CEL), cy = Math.floor(qy / CEL);
            let d1 = 999, d2 = 999, j1 = -1;
            for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
              for (const j of grilla.get(gx + ',' + gy) || []) {
                if (Math.hypot(mx[j] - qx, my[j] - qy) > RADIO_GUIA) continue;
                const d = hamming(dC, i * 32, dMapa, j * 32);
                if (d < d1) { d2 = d1; d1 = d; j1 = j; } else if (d < d2) d2 = d;
              }
            }
            if (j1 >= 0 && d1 < 64 && d1 < 0.9 * d2) { src.push(pt.x, pt.y); dst.push(mx[j1], my[j1]); }
          }
        }
        if (src.length / 2 < MIN_INLIERS) {
          // 2b) Sin predicción (o si falló): búsqueda en todo el mapa.
          src.length = 0; dst.length = 0;
          const pares = new cv.DMatchVectorVector();
          matcher.knnMatch(des, desMapa, pares, 2);
          for (let i = 0; i < pares.size(); i++) {
            const m = pares.get(i);
            if (m.size() < 2) continue;
            const a = m.get(0), b = m.get(1);
            if (a.distance < RATIO * b.distance) { const p = kp.get(a.queryIdx).pt; src.push(p.x, p.y); dst.push(mx[a.trainIdx], my[a.trainIdx]); }
          }
          pares.delete();
          hPred = hPred && previo && previo.predichos < MAX_PREDICHOS ? hPred : null;
        }
        const res = estimar(src, dst, t, !!hPred);
        if (!res.ok) return fallo(res.motivo, hPred);
        previo && previo.gris.delete();
        previo = { gris: gris.clone(), h: res.h, t, predichos: 0 };
        return res;
      } finally { [rgba, gris, kp, des].forEach((m) => m.delete()); }

      // Si el mapa no confirma pero el movimiento sí, se sigue la pista por unos pocos cuadros (sin contar cajas en ellos).
      function fallo(motivo, hPred) {
        if (hPred && previo && previo.predichos < MAX_PREDICHOS) {
          previo.gris.delete();
          previo = { gris: gris.clone(), h: hPred, t, predichos: previo.predichos + 1 };
        }
        return { ok: false, motivo };
      }
    }

    // Correlación normalizada entre el cuadro proyectado sobre el mapa y el mapa (1 = idénticos, 0 = nada que ver).
    let grisActual = null;
    function similitud(h, quad) {
      const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
      const x0 = Math.max(0, Math.floor(Math.min(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys)));
      const x1 = Math.min(W, Math.ceil(Math.max(...xs))), y1 = Math.min(H, Math.ceil(Math.max(...ys)));
      const w = x1 - x0, hh = y1 - y0;
      if (w < 20 || hh < 20 || !grisActual) return 0;
      const T = [h[0] - x0 * h[6], h[1] - x0 * h[7], h[2] - x0 * h[8], h[3] - y0 * h[6], h[4] - y0 * h[7], h[5] - y0 * h[8], h[6], h[7], h[8]];
      const Hm = cv.matFromArray(3, 3, cv.CV_64F, T), dst = new cv.Mat(), mask = new cv.Mat(), uno = new cv.Mat(grisActual.rows, grisActual.cols, cv.CV_8U, new cv.Scalar(255));
      const roi = mapaGris.roi(new cv.Rect(x0, y0, w, hh));
      try {
        cv.warpPerspective(grisActual, dst, Hm, new cv.Size(w, hh), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0));
        cv.warpPerspective(uno, mask, Hm, new cv.Size(w, hh), cv.INTER_NEAREST, cv.BORDER_CONSTANT, new cv.Scalar(0));
        // El mapa es una foto de lejos (más borrosa): se suaviza el cuadro igual antes de comparar.
        cv.GaussianBlur(dst, dst, new cv.Size(5, 5), 0);
        // Correlación normalizada (TM_CCOEFF_NORMED) solo dentro de la zona que cubre el cuadro.
        const b = roi.clone(), r = new cv.Mat();
        try {
          if (cv.countNonZero(mask) < 400) return 0;
          cv.matchTemplate(b, dst, r, cv.TM_CCOEFF_NORMED, mask);
          const v = r.data32F[0];
          return Number.isFinite(v) ? v : 0;
        } finally { b.delete(); r.delete(); }
      } finally { [Hm, dst, mask, uno, roi].forEach((x) => x.delete()); }
    }

    // Homografía con RANSAC y validaciones de forma, tamaño y saltos.
    function estimar(src, dst, t, guiada) {
      if (src.length / 2 < MIN_INLIERS) return { ok: false, motivo: 'no reconozco esta parte' };
      const ms = cv.matFromArray(src.length / 2, 1, cv.CV_32FC2, src);
      const md = cv.matFromArray(dst.length / 2, 1, cv.CV_32FC2, dst);
      const mask = new cv.Mat();
      const Hm = cv.findHomography(ms, md, cv.RANSAC, 5, mask);
      const inl = mask.rows ? cv.countNonZero(mask) : 0;
      const h = Hm.rows === 3 ? Array.from(Hm.data64F) : null;
      [ms, md, mask, Hm].forEach((m) => m.delete());
      if (!h || inl < MIN_INLIERS) return { ok: false, motivo: 'no reconozco esta parte' };
      const quad = [[0, 0], [lienzo.width, 0], [lienzo.width, lienzo.height], [0, lienzo.height]].map(([x, y]) => proyectar(h, x, y));
      const a = area(quad);
      if (!convexo(quad) || a < W * H * 0.002 || a > W * H * 0.6) return { ok: false, motivo: 'ubicación dudosa' };
      const ancho = Math.hypot(quad[1][0] - quad[0][0], quad[1][1] - quad[0][1]), alto = Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]);
      const prop = (ancho / alto) / (lienzo.width / lienzo.height);
      if (prop < 0.6 || prop > 1.6) return { ok: false, motivo: 'ubicación dudosa' };
      const cx = quad.reduce((s, p) => s + p[0], 0) / 4, cy = quad.reduce((s, p) => s + p[1], 0) / 4;
      // Sin seguimiento, un salto grande en poco tiempo suele ser una confusión con otra zona parecida.
      if (!guiada && ultima && t - ultima.t < 1500 && Math.hypot(cx - ultima.cx, cy - ultima.cy) > Math.max(W, H) * 0.25) return { ok: false, motivo: 'ubicación dudosa' };
      // Verificación por imagen: el cuadro llevado a la escala del mapa debe parecerse a esa zona del mapa.
      const parecido = similitud(h, quad);
      if (parecido < MIN_PARECIDO) return { ok: false, motivo: 'ubicación dudosa', parecido };
      return { ok: true, h, quad, puntos: inl, guiada, cx, cy, t, parecido };
    }

    // Registra los códigos leídos en un cuadro ya ubicado. Cada código: { clave, nombre, puntos: [[x,y],...] en px del cuadro }.
    // Dos lecturas de la misma clave en el mismo lugar del mapa son la misma caja; en otro lugar, otra caja.
    function registrar(codigos, ub) {
      const leidos = codigos.map((c) => {
        const pts = c.puntos.map(([x, y]) => proyectar(ub.h, x, y));
        const x = pts.reduce((s, p) => s + p[0], 0) / pts.length, y = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        const lado = Math.max(...pts.map((p, i) => Math.hypot(p[0] - pts[(i + 1) % pts.length][0], p[1] - pts[(i + 1) % pts.length][1])));
        return { c, x, y, r: Math.max(10, lado * (c.ancho1d ? 0.6 : 1.2)) };
      });
      // Control con los códigos: si en ese lugar del mapa ya había OTRO producto, la ubicación está mal
      // (por ejemplo, confundió una repisa con otra parecida). Se descarta el cuadro y se reinicia el seguimiento.
      for (const l of leidos) {
        for (const it of insts) {
          // Solo productos de la lista sirven de control (un código desconocido puede ser una lectura falsa).
          if (it.nombre && l.c.nombre && it.clave !== l.c.clave && Math.hypot(it.x - l.x, it.y - l.y) < Math.min(it.r, l.r) && it.vistas >= VISTAS_PARA_CONTAR) {
            reiniciar();
            return { nuevas: [], conflicto: true };
          }
        }
      }
      ultima = { cx: ub.cx, cy: ub.cy, t: ub.t };
      if (cobertura.length < 2000) cobertura.push(ub.quad); // con tope: la app lleva su propia cobertura
      const nuevas = [];
      for (const { c, x, y, r } of leidos) {
        let inst = null, mejor = Infinity;
        for (const it of insts) {
          if (it.clave !== c.clave) continue;
          const d = Math.hypot(it.x - x, it.y - y);
          if (d < Math.max(it.r, r) && d < mejor) { inst = it; mejor = d; }
        }
        if (inst) {
          inst.x = (inst.x * inst.vistas + x) / (inst.vistas + 1);
          inst.y = (inst.y * inst.vistas + y) / (inst.vistas + 1);
          inst.r = Math.max(inst.r, r);
          inst.vistas++;
          if (inst.vistas === VISTAS_PARA_CONTAR) nuevas.push(inst);
        } else {
          insts.push({ n: insts.length + 1, clave: c.clave, nombre: c.nombre, codigo: c.codigo, x, y, r, vistas: 1 });
        }
      }
      return { nuevas, conflicto: false };
    }
    function reiniciar() { ultima = null; if (previo) { previo.gris.delete(); previo = null; } }

    return {
      ubicar, registrar, cobertura, ancho: W, alto: H,
      instancias: () => insts.filter((i) => i.vistas >= VISTAS_PARA_CONTAR),
      todas: () => insts,
      reiniciarSeguimiento: reiniciar,
      liberar: () => { if (previo) previo.gris.delete(); [orbMapa, orbCuadro, matcher, mapaGris, kpMapa, desMapa].forEach((m) => { try { m.delete(); } catch (e) { /* ya liberado */ } }); },
    };
  }

  global.MapaRack = { crear, VISTAS_PARA_CONTAR, ANCHO_CUADRO };
})(typeof self !== 'undefined' ? self : window);
