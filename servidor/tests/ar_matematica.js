// Prueba de la matemática del modo AR (ar.js) sin cámara: una tablet simulada pasa frente a un rack con
// 8 cajas idénticas seguidas y otras distintas, dos veces, con error de posición tipo ARCore (±4 mm).
// Uso: node servidor/tests/ar_matematica.js   (debe decir 0 FALLA)
require('../../ar.js');
const { planoDesdePose, crearRegistro, codigosAlPlano, zonaVista } = globalThis.RackAR._prueba;
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
let semilla = 7; const azar = () => ((semilla = (semilla * 16807) % 2147483647) / 2147483647);
const W = 1920, H = 1440, fov = 60 * Math.PI / 180, asp = W / H, f = 1 / Math.tan(fov / 2), n = 0.05, fa = 10;
const P = [f / asp, 0, 0, 0, 0, f, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, 2 * fa * n / (n - fa), 0];
// Plano del rack: z = 0, normal +Z (pose de hit-test: eje Y = normal).
const plano = planoDesdePose([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]);
// Cajas: repisa 1 = 8 Cefalmin idénticos cada 6,5 cm; repisa 2 = 4 Losartán + 2 Paracetamol.
const cajas = [];
for (let i = 0; i < 8; i++) cajas.push({ clave: 'CEF', x: 0.04 + i * 0.065, y: 0.20 });
for (let i = 0; i < 6; i++) cajas.push({ clave: i < 4 ? 'LOS' : 'PAR', x: 0.04 + i * 0.065, y: 0.05 });
const proyectar = (p, cam) => { const c = [p[0] - cam[0], p[1] - cam[1], p[2] - cam[2]]; const cl = [P[0] * c[0], P[5] * c[1], P[10] * c[2] + P[14], -c[2]]; return [((cl[0] / cl[3]) + 1) / 2 * W, (1 - cl[1] / cl[3]) / 2 * H]; };
function correr(pasadas, errorPos, deriva = 0, gradual = false, avisa = true) {
  const reg = crearRegistro();
  let paso = 0; const total = pasadas * 2 * 46; let ultimaPasada = 0;
  for (let pasada = 0; pasada < pasadas; pasada++) for (const fy of [0.20, 0.05]) for (let x = 0; x <= 0.55; x += 0.012) {
    paso++; const desv = gradual ? deriva * paso / total : (pasada ? deriva : 0);
    if (!gradual && deriva && pasada !== ultimaPasada && avisa) reg.marcarPerdido(); // el navegador avisa el salto (evento reset)
    ultimaPasada = pasada;
    // La pose que informa ARCore trae un pequeño error (deriva) de hasta ±errorPos.
    const real = [x, fy, 0.22];
    const informada = real.map((k, i) => (i < 2 ? k + (azar() - 0.5) * 2 * errorPos + desv : k));
    const camAMundo = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, informada[0], informada[1], informada[2], 1];
    const cods = [];
    for (const c of cajas) {
      const esq = [[-0.0186, -0.011], [0.0186, -0.011], [0.0186, 0.011], [-0.0186, 0.011]].map(([dx, dy]) => proyectar([c.x + dx, c.y + dy, 0], real));
      if (esq.every(([px, py]) => px > 5 && px < W - 5 && py > 5 && py < H - 5)) cods.push({ clave: c.clave, nombre: c.clave, codigo: c.clave, ancho1d: true, puntos: esq.map(([a, b]) => [a + (azar() - 0.5) * 3, b + (azar() - 0.5) * 3]) });
    }
    reg.registrar(codigosAlPlano(cods, W, H, P, camAMundo, plano), zonaVista(W, H, P, camAMundo, plano));
  }
  const cuenta = {}; reg.contadas().forEach((k) => (cuenta[k.clave] = (cuenta[k.clave] || 0) + 1));
  return cuenta;
}
for (const [pas, err, der, grad] of [[1, 0, 0], [2, 0.004, 0], [2, 0.008, 0], [2, 0.004, 0.015], [2, 0.004, 0.03, true], [2, 0.004, 0.05, true], [3, 0.004, 0.06, true], [2, 0.004, 0.03], [2, 0.004, 0.06], [2, 0.004, 0.15]]) {
  const c = correr(pas, err, der, grad);
  ok(c.CEF === 8 && c.LOS === 4 && c.PAR === 2, `${pas} pasada(s), error ±${err * 1000} mm${der ? (grad ? `, deriva que crece hasta ${der * 1000} mm` : `, la 2ª pasada saltó ${der * 1000} mm (con aviso de pérdida)`) : ''}: CEF ${c.CEF}/8, LOS ${c.LOS}/4, PAR ${c.PAR}/2`);
}
process.exit(fails ? 1 : 0);
