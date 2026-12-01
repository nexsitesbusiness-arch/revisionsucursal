// Simulación completa del inventario en la app real (modo sin servidor, una tablet compartida, reloj simulado).
// Mundo ficticio: stock físico, ventas que siguen ocurriendo durante el conteo y pérdidas ocultas.
// Agentes: QF (carga el reporte de SPOS, revisa y aprueba) y auxiliar (cuenta con pausas).
const { chromium } = require('playwright'); const fs = require('fs'); const { execFileSync } = require('child_process');
// Uso: python3 -m http.server 8765 (en la raíz)  y luego  node servidor/tests/simulacion_inventario.js
// Requiere python3 con reportlab (para el PDF de SPOS). Salida en $OUT (por defecto /tmp/simulacion-inventario).
const path = require('path');
const SIM = __dirname, OUT = process.env.OUT || '/tmp/simulacion-inventario', E = path.join(__dirname, '..', '..', 'ejemplos');
fs.mkdirSync(OUT, { recursive: true });
let semilla = 20261207; const azar = () => ((semilla = (semilla * 16807) % 2147483647) / 2147483647);
const entre = (a, b) => a + azar() * (b - a);
const log = []; const anota = (t, quien, que) => { log.push({ t, quien, que }); console.log(hhmm(t), quien.padEnd(9), que); };
const ventasTxt = (n) => `${n} venta${n === 1 ? '' : 's'}`;
const hhmm = (t) => new Date(t).toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// Productos (los mismos del ejemplo; cantidades del sistema según SPOS). venta = ventas por hora con la farmacia abierta.
const P = [
  { k: 'CEF', sku: '100990', nom: 'CEFALMIN COMPRIMIDOS X20', cat: 'MEDICAMENTOS', ean: '7800038041210', costo: 3990, sis: 24, venta: 2.5 },
  { k: 'NAP', sku: '100995', nom: 'NAPROXENO COMPRIMIDOS', cat: 'MEDICAMENTOS', ean: '7800007176394', costo: 2490, sis: 15, venta: 1.5 },
  { k: 'ATO', sku: '100871', nom: 'ATORVASTATINA 20 MG X30 COMP', cat: 'MEDICAMENTOS', ean: '7801234500037', costo: 8990, sis: 12, venta: 0.5 },
  { k: 'LOS', sku: '100872', nom: 'LOSARTAN 50 MG X30 COMP', cat: 'MEDICAMENTOS', ean: '7801234500044', costo: 3290, sis: 25, venta: 1.2 },
  { k: 'PAR', sku: '101302', nom: 'PARACETAMOL 500 MG X16 COMP', cat: 'MEDICAMENTOS', ean: '7801234500099', costo: 990, sis: 30, venta: 5 },
  { k: 'ENO', sku: '100246', nom: 'ENOXAPARINA 40 MG JERINGA X2', cat: 'REFRIGERADOS', ean: '7801234500020', costo: 21500, sis: 8, venta: 0.2 },
  { k: 'INS', sku: '100245', nom: 'INSULINA GLARGINA 100 UI/ML LAPICERA', cat: 'REFRIGERADOS', ean: '7801234500013', costo: 38900, sis: 6, venta: 0.3 },
  { k: 'OME', sku: '101455', nom: 'OMEPRAZOL 20 MG X28 CAPS', cat: 'DIGESTIVO', ean: '7801234500112', costo: 1890, sis: 10, venta: 1 },
  { k: 'VIT', sku: '102010', nom: 'VITAMINA C 1 G X10 EFERV', cat: 'SUPLEMENTOS', ean: '7801234500136', costo: 2290, sis: 22, venta: 2.5 },
  { k: 'ALC', sku: '103001', nom: 'ALCOHOL GEL 250 ML', cat: 'CUIDADO PERSONAL', ean: '7801234500167', costo: 1290, sis: 35, venta: 2 },
];
const CATS = ['MEDICAMENTOS', 'REFRIGERADOS', 'DIGESTIVO', 'SUPLEMENTOS', 'CUIDADO PERSONAL'];
const T = (fecha, h) => new Date(`${fecha}T${h}:00-03:00`).getTime();

// Rondas: R1 con la farmacia abierta (hay ventas durante el conteo); R2 antes de abrir (sin ventas).
const RONDAS = [
  { id: 'R1', titulo: 'Lunes 07-12-2026 · conteo con la farmacia abierta', fecha: '2026-12-07', pdfFecha: '07/12/2026', corte: '08:55', carga: '09:05', inicio: '09:20', abierta: true, revision: '11:40',
    ocultas: { INS: [-2, 'posible robo: 2 lapiceras menos; se informa a la central'], ATO: [-3, '3 cajas vencidas retiradas sin ajustar en SPOS'], NAP: [+1, 'devolución de un cliente no ingresada en SPOS'], OME: [-1, 'caja dañada descartada sin ajuste'] },
    errorAux: { VIT: +2 }, pausas: { 3: [12, 'atiende a clientes en el mesón'], 7: [15, 'ayuda a recibir un despacho'] } },
  { id: 'R2', titulo: 'Jueves 10-12-2026 · conteo antes de abrir', fecha: '2026-12-10', pdfFecha: '10/12/2026', corte: '07:30', carga: '07:35', inicio: '07:40', abierta: false, revision: '08:45',
    ocultas: { PAR: [-2, 'posible robo: 2 cajas menos; se revisan cámaras'], CEF: [+1, 'el pedido 4512 trajo 1 caja más de lo facturado'] },
    errorAux: {}, pausas: { 5: [7, 'contesta el teléfono'] } },
];

(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-CL', timezoneId: 'America/Santiago', acceptDownloads: true });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  let ahora = T('2026-12-07', '08:30');
  await p.clock.install({ time: ahora });
  const ff = async (min) => { ahora += min * 60000; await p.clock.fastForward(Math.round(min * 60000)); };
  const irA = async (t) => { if (t > ahora) await ff((t - ahora) / 60000); };
  const foto = async (n) => { await p.waitForTimeout(300); await p.screenshot({ path: `${OUT}/${n}.jpg`, type: 'jpeg', quality: 72 }); };
  const entrar = async (u, pw) => { await p.fill('#loginUser', u); await p.fill('#loginPass', pw); await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])'); };
  const salir = async () => { await p.click('#btnUser'); await p.click('#dlgBody button[value=logout]'); await p.waitForSelector('#view-login:not([hidden])'); };
  const pick = async (scope, text) => { await p.click(`${scope} .dd-btn`); await p.click(`.dd-pop li:has-text("${text}")`); };

  // ---------- Configuración inicial (administrador) ----------
  await p.goto('http://127.0.0.1:8765/'); await p.waitForSelector('#view-login:not([hidden])');
  await p.fill('#setupNombre', 'Andrea Central'); await p.fill('#loginUser', 'andrea'); await p.fill('#loginPass', 'Central2026'); await p.fill('#setupPass2', 'Central2026');
  await p.click('#btnLogin'); await p.waitForSelector('#view-home:not([hidden])');
  await p.click('#btnUser'); await p.click('#dlgBody button[value=users]');
  for (const [nom, usu, rol, pass] of [['Carla Rojas', 'carla', 'QF', 'Revisa2026'], ['Pedro Díaz', 'pedro', 'Auxiliar', 'Cuenta2026']]) {
    await p.click('#btnNewUser'); await p.fill('#dlgBody [name=nombre]', nom); await p.fill('#dlgBody [name=usuario]', usu);
    await pick('#dlgBody label:has(select[name=rol])', rol); await p.fill('#dlgBody [name=pass]', pass); await p.fill('#dlgBody [name=sucursal]', 'CL0099 CENTRO');
    await p.click('#dlgActions .primary'); await p.waitForTimeout(300);
  }
  await p.click('#btnUser'); await p.click('#dlgBody button[value=catalog]');
  await p.setInputFiles('#fileCatalog', E + '/maestro-ejemplo.xlsx'); await p.waitForSelector('#catalogStatus.ok');
  anota(ahora, 'Admin', 'Crea usuarios (QF Carla, auxiliar Pedro) y carga el maestro con costos');
  if (process.env.PAUSA) { // Ajustes del conteo: minutos sin registrar para considerar pausa
    await p.click('#btnUser'); await p.click('#dlgBody button[value=ajustes]');
    await p.fill('#dlgBody [name=pausaMin]', '0'); await p.click('#dlgActions .primary');
    await p.waitForTimeout(200); if (!(await p.$('#dlg[open] [name=pausaMin]'))) throw new Error('Aceptó 0 minutos de pausa'); // 0 no es válido
    await p.fill('#dlgBody [name=pausaMin]', process.env.PAUSA); await p.click('#dlgActions .primary'); await p.waitForTimeout(300);
    anota(ahora, 'Admin', `Ajusta: pausa desde ${process.env.PAUSA} min sin registrar`);
  }
  await salir();

  const mundo = {}; // stock físico por producto
  P.forEach((x) => { mundo[x.k] = x.sis; x.orig = x.sis; });
  const resultados = [];

  for (const R of RONDAS) {
    anota(ahora, '—', `===== ${R.titulo} =====`);
    await irA(T(R.fecha, R.corte));
    // Sistema (SPOS) al corte; físico = sistema + diferencias ocultas.
    const sis = {}; P.forEach((x) => { sis[x.k] = x.sis; });
    const fis = {}; P.forEach((x) => { fis[x.k] = sis[x.k] + ((R.ocultas[x.k] || [0])[0]); });
    // Ventas del día (solo con la farmacia abierta): tiempos de cada venta por producto.
    const ventas = {}; const corte = T(R.fecha, R.corte);
    P.forEach((x) => { ventas[x.k] = []; if (!R.abierta) return; let t = corte; for (;;) { t += -Math.log(1 - azar()) / x.venta * 3600000; if (t > corte + 4 * 3600000) break; ventas[x.k].push(t); } });
    const vendidasHasta = (k, t) => ventas[k].filter((v) => v <= t).length;
    // SPOS: el reporte se descarga al corte.
    const datos = { fecha: R.pdfFecha, sucursal: 'CL0099   CENTRO', cats: CATS.map((c, i) => [String(i + 1), c, P.filter((x) => x.cat === c).map((x) => [x.sku, x.nom, sis[x.k]])]) };
    fs.writeFileSync(`${OUT}/${R.id}-datos.json`, JSON.stringify(datos)); execFileSync('python3', [SIM + '/spos_pdf.py', `${OUT}/${R.id}-datos.json`, `${OUT}/${R.id}-spos.pdf`]);
    anota(ahora, 'QF', `Descarga de SPOS el reporte de inventario (corte ${R.corte})`);

    // ---------- QF: carga el inventario ----------
    await irA(T(R.fecha, R.carga));
    await entrar('carla', 'Revisa2026');
    await p.click('#btnNewInventory'); await p.setInputFiles('#fileInventory', `${OUT}/${R.id}-spos.pdf`);
    await p.waitForSelector('#invStatus.ok', { timeout: 90000 }); await foto(`${R.id}-1-qf-carga-pdf`);
    await p.click('#btnSaveInventory'); await p.waitForTimeout(500);
    anota(ahora, 'QF', `Sube el PDF a la app: inventario de ${P.length} productos creado`);
    await salir();

    // ---------- Auxiliar: cuenta (a ciegas) con pausas; las ventas siguen ocurriendo ----------
    await irA(T(R.fecha, R.inicio));
    await entrar('pedro', 'Cuenta2026');
    await p.click(`#orderList tr:has-text("${R.pdfFecha.replace(/\//g, '-')}")`); await p.click('#btnStartCount'); await p.waitForSelector('#countList li.item');
    anota(ahora, 'Auxiliar', 'Abre el inventario y empieza a contar');
    const conteo = {};
    for (let i = 0; i < P.length; i++) {
      const x = P[i];
      if (R.pausas[i]) { const [m, por] = R.pausas[i]; anota(ahora, 'Auxiliar', `Pausa de ${m} min: ${por}`); await ff(m); }
      if (i) await ff(entre(1.5, 3) + Math.min(4, fis[x.k] / 8)); // cuenta el producto (a mano si son muchas cajas)
      const fisico = fis[x.k] - vendidasHasta(x.k, ahora);
      const cuenta = fisico + (R.errorAux[x.k] || 0);
      if (cuenta <= 8) for (let j = 0; j < cuenta; j++) await p.evaluate((c) => window.__app.processCode(c), x.ean); // escaneo con la cámara: no toca la pantalla
      else { const s = `#countList li.item:has-text("${x.nom}") .qty`; try { await p.fill(s, String(cuenta), { timeout: 5000 }); } catch (e) { await foto("ERR"); console.log(await p.evaluate(() => [document.querySelector("#search").value, document.querySelector("#onlyPending").checked, document.querySelector("#dlg")?.open, [...document.querySelectorAll("#countList li")].map((l) => l.textContent.trim().slice(0, 40))])); throw e; } await p.press(s, "Tab"); } // digita el total
      conteo[x.k] = { cuenta, fisico, t: ahora, vendidas: vendidasHasta(x.k, ahora) };
      anota(ahora, 'Auxiliar', `Cuenta ${x.nom}: ${cuenta}${R.errorAux[x.k] ? ` (se equivoca: había ${fisico})` : ''}${conteo[x.k].vendidas ? ` · ya ${conteo[x.k].vendidas === 1 ? 'se vendió 1' : 'se vendieron ' + conteo[x.k].vendidas} desde el corte` : ''}`);
      if (i === 4) await foto(`${R.id}-2-aux-contando`);
    }
    await p.click('#btnFinish'); await p.waitForSelector('#dlg[open]'); await p.click('#dlgActions .primary');
    await p.waitForSelector('#dlgTitle:text("Conteo finalizado")'); await foto(`${R.id}-3-aux-finalizado`); await p.click('#dlgActions .primary');
    anota(ahora, 'Auxiliar', 'Termina el conteo: solo ve "Conteo finalizado"');
    await salir();

    // ---------- QF: revisa todas las diferencias, revisión aleatoria y aprobación ----------
    await irA(T(R.fecha, R.revision));
    await entrar('carla', 'Revisa2026');
    await p.click(`#orderList tr:has-text("${R.pdfFecha.replace(/\//g, '-')}")`); await p.click('#btnShowResults'); await p.waitForSelector('#view-results:not([hidden])');
    anota(ahora, 'QF', 'Abre el reporte de desviaciones');
    await p.evaluate(() => scrollTo(0, 0)); await foto(`${R.id}-4-qf-reporte`);
    await p.evaluate(() => document.querySelector('.tiempo').scrollIntoView({ block: 'center' })); await foto(`${R.id}-5-qf-tiempo-del-conteo`);
    const decisiones = [];
    let primera = true;
    for (let guard = 0; guard < 30; guard++) {
      const btn = await p.$('#resultsTable button.primary[data-review]');
      if (!btn) break;
      const fila = await btn.evaluate((b) => b.closest('tr').textContent);
      const x = P.find((y) => fila.includes(y.nom)); const c = conteo[x.k];
      await btn.click(); await p.waitForSelector('#dlg[open]');
      const oculta = R.ocultas[x.k], err = R.errorAux[x.k] || 0;
      const vend = c.vendidas, dif = c.cuenta - sis[x.k];
      let decision = 'correcta', cantidad = null, obs;
      if (err) { decision = 'corregida'; cantidad = c.fisico; obs = `Recontado: había ${c.fisico + vend - vendidasHasta(x.k, ahora)} ahora + ${vendidasHasta(x.k, ahora) - vend} vendidas después del conteo = ${c.fisico}. El conteo tenía ${err > 0 ? '+' : ''}${err}.${vend ? ` Además ${ventasTxt(vend)} en SPOS entre ${R.corte} y ${hhmm(c.t)}.` : ''}`; }
      else if (oculta) obs = `${oculta[1]}.${vend ? ` Además ${ventasTxt(vend)} en SPOS entre ${R.corte} y ${hhmm(c.t)} (no son pérdida).` : ''}`;
      else if (vend) obs = `Diferencia explicada por ${ventasTxt(vend)} registrada${vend === 1 ? '' : 's'} en SPOS entre ${R.corte} y ${hhmm(c.t)}: no es pérdida.`;
      else obs = 'Recontado: correcto.';
      if (decision === 'corregida') { await p.check('#dlgBody [value=corregida]'); await p.fill('#dlgBody [name=cantidad]', String(cantidad)); }
      else await p.check('#dlgBody [value=correcta]');
      await p.fill('#dlgBody [name=obs]', obs);
      await ff(entre(1, 3)); // tiempo que la QF tiene abierta la revisión
      if (primera) { await foto(`${R.id}-6-qf-revisa-producto`); primera = false; }
      await p.click('#dlgActions .primary'); await p.waitForTimeout(250);
      decisiones.push({ prod: x.nom, k: x.k, sistema: sis[x.k], contado: c.cuenta, dif, ventas: vend, oculta: oculta ? oculta[0] : 0, error: err, decision, cantidad, obs });
      anota(ahora, 'QF', `Revisa ${x.nom}: ${decision}${cantidad !== null ? ' → ' + cantidad : ''} · ${obs}`);
    }
    // Revisión aleatoria: 2 productos caros, aunque no tengan diferencia.
    await p.click('#btnRandom'); await p.waitForSelector('#dlg[open]');
    if (await p.$('#dlgBody [name=estrato][value=alto]:not([disabled])')) await p.check('#dlgBody [name=estrato][value=alto]');
    await p.fill('#dlgBody [name=cantidad]', '2'); await p.click('#dlgActions .primary'); await p.waitForTimeout(400);
    for (let guard = 0; guard < 5; guard++) {
      const btn = await p.$('#resultsTable button.primary[data-review]'); if (!btn) break;
      const fila = await btn.evaluate((b) => b.closest('tr').textContent); const x = P.find((y) => fila.includes(y.nom));
      await btn.click(); await p.waitForSelector('#dlg[open]'); await p.check('#dlgBody [value=correcta]');
      const desp = vendidasHasta(x.k, ahora) - conteo[x.k].vendidas;
      const obs = `Muestra aleatoria: recontado ${conteo[x.k].fisico - desp}${desp ? ` (+${desp} vendidas después del conteo)` : ''}, coincide con lo contado.`;
      await p.fill('#dlgBody [name=obs]', obs); await ff(entre(1, 2)); await p.click('#dlgActions .primary'); await p.waitForTimeout(250);
      anota(ahora, 'QF', `Revisión aleatoria de ${x.nom}: ${obs}`);
    }
    // Cierre.
    const porVentas = decisiones.reduce((s, d) => s + d.ventas, 0), reales = decisiones.filter((d) => d.oculta);
    const obsCierre = R.abierta
      ? `Conteo con la farmacia abierta: ${porVentas} unidades de diferencia se explican por ventas durante el conteo (no son pérdida). Diferencias reales: ${reales.map((d) => `${d.prod.split(' ')[0]} ${d.oculta > 0 ? '+' : ''}${d.oculta}`).join(', ')}. Se ajusta SPOS y se informa a la central. Próximo inventario: antes de abrir.`
      : `Conteo antes de abrir, sin ventas durante el conteo. Diferencias reales: ${reales.map((d) => `${d.prod.split(' ')[0]} ${d.oculta > 0 ? '+' : ''}${d.oculta}`).join(', ')}. Se ajusta SPOS y se informa a la central.`;
    await ff(3);
    await p.click('#btnApprove'); await p.waitForSelector('#dlg[open]'); await p.fill('#dlgBody [name=obsCierre]', obsCierre);
    await p.click('#dlgActions .primary'); await p.waitForTimeout(800);
    anota(ahora, 'QF', 'Aprueba el inventario con la observación general del cierre');
    await p.evaluate(() => scrollTo(0, 0)); await foto(`${R.id}-7-qf-aprobado`);
    await p.evaluate(() => document.querySelector('.proceso').scrollIntoView({ block: 'start' })); await foto(`${R.id}-8-tiempos-proceso`);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#btnExportXlsx')]); await dl.saveAs(`${OUT}/${R.id}-reporte.xlsx`);
    anota(ahora, 'QF', 'Exporta el reporte a Excel');
    // Datos del documento para el informe.
    const doc = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('revision-pedidos-v1')); const o = d.orders[d.orders.length - 1]; const rows = window.__app.computeResults(o); return { o, rows }; });
    await salir();
    resultados.push({ entre: P.map((x) => ({ k: x.k, ...(x.entre || {}) })), R, decisiones, conteo, sis, fis, ventas: Object.fromEntries(P.map((x) => [x.k, ventas[x.k].map(hhmm)])), doc });
    // Entre rondas: la QF ajusta SPOS a lo físico; ventas de lunes a miércoles; llega el pedido 4512 (martes).
    if (R.id === 'R1') {
      P.forEach((x) => { const fin = fis[x.k] - ventas[x.k].length; const venta3d = Math.round(x.venta * 26 * entre(0.8, 1.2)); const queda = fin - venta3d; const llega = queda < x.orig * 0.8 ? Math.ceil((x.orig - queda) / 6) * 6 : 0; x.sis = queda + llega; x.entre = { fin, venta3d, llega }; });
      anota(ahora, '—', 'Entre rondas: se ajusta SPOS a lo contado, hay 3 días de ventas y llega el pedido 4512');
    }
  }
  fs.writeFileSync(`${OUT}/resultado.json`, JSON.stringify({ log, resultados, errs }, null, 1));
  console.log('errores en la página:', errs.length ? errs : 'ninguno');
  await b.close();
})();
