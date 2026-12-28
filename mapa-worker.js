/* Hilo aparte (Web Worker) del "Mapa del rack".
 * OpenCV.js necesita evaluar código (eval) y la página no lo permite (Content-Security-Policy). Aquí queda aislado:
 * este hilo no tiene acceso a la página ni a los datos de la app; solo recibe imágenes y códigos y devuelve ubicaciones.
 * Mensajes: { id, tipo: 'mapa', img } | { id, tipo: 'cuadro', img, codigos, t } | { tipo: 'reiniciar' } | { tipo: 'liberar' }
 */
/* global importScripts, MapaRack */
importScripts('vendor/opencv/opencv.js', 'mapa.js');

let cv = null, M = null;
const listo = (async () => {
  let m = self.cv;
  if (m instanceof Promise) m = await m;
  if (!m.Mat) await new Promise((ok) => { m.onRuntimeInitialized = ok; });
  cv = m;
})();

self.onmessage = async (e) => {
  const d = e.data || {};
  try {
    await listo;
    if (d.tipo === 'mapa') {
      if (M) M.liberar();
      M = self.MapaRack.crear(cv, d.img);
      self.postMessage({ id: d.id, ok: true, ancho: M.ancho, alto: M.alto });
    } else if (d.tipo === 'cuadro') {
      if (!M) return self.postMessage({ id: d.id, error: 'Falta la foto del rack.' });
      const ub = M.ubicar(d.img, d.t);
      let r = { nuevas: [], conflicto: false };
      if (ub.ok) r = M.registrar(d.codigos || [], ub);
      self.postMessage({
        id: d.id, ok: ub.ok, motivo: ub.motivo, conflicto: r.conflicto, nuevas: r.nuevas.length,
        quad: ub.ok && !r.conflicto ? ub.quad : null,
        cajas: M.todas().map((i) => ({ clave: i.clave, nombre: i.nombre, codigo: i.codigo, x: i.x, y: i.y, r: i.r, vistas: i.vistas })),
      });
    } else if (d.tipo === 'reiniciar') {
      if (M) M.reiniciarSeguimiento();
    } else if (d.tipo === 'liberar') {
      if (M) { M.liberar(); M = null; }
    }
  } catch (err) {
    self.postMessage({ id: d.id, error: (err && err.message) || String(err) });
  }
};
