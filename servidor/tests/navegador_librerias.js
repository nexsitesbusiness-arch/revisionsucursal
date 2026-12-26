// Librerías incluidas en la app (vendor/) y política de seguridad (CSP): Excel (xlsx 0.20.3), enlaces (lz-string),
// Word (mammoth), PDF (pdf.js 4) y fotos (tesseract, único que viene del CDN). Revisa que cada lector funcione,
// que la CSP no bloquee nada legítimo y que no se pida nada a sitios no previstos.
// Uso: python3 -m http.server 8765 (en la raíz) y  BASE=http://127.0.0.1:8765 node servidor/tests/navegador_librerias.js
//      OCR=0 para saltar la foto (necesita internet para descargar tesseract y el idioma).
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const OCR = process.env.OCR !== '0';
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) fails++; };
(async () => {
  const b = await chromium.launch(); const errs = []; const ext = new Set();
  const P = await (await b.newContext()).newPage();
  P.on('pageerror', (e) => errs.push(e.message));
  P.on('request', (r) => { if (/cdnjs\.cloudflare\.com/.test(r.url())) return; const u = new URL(r.url()); if (!/^(data|blob):/.test(r.url()) && u.origin !== new URL(BASE).origin) ext.add(u.origin + u.pathname.replace(/[^/]*$/, '')); });
  // Los archivos de muestra salen del repositorio (la demo publicada no incluye ejemplos/).
  const raiz = require('path').resolve(__dirname, '../..');
  await P.context().route('**/ejemplos/*', (rt) => rt.fulfill({ status: 200, body: require('fs').readFileSync(raiz + '/ejemplos/' + decodeURIComponent(new URL(rt.request().url()).pathname.split('/').pop())) }));
  await P.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  await P.goto(BASE + '/'); await P.waitForSelector('#view-login:not([hidden])');
  // Con el service worker activo (así se usa en las tablets): los pedidos a otros sitios pasan por él y por la CSP.
  // La app lo registra solo en https o en localhost (usar BASE=http://localhost:… para probarlo).
  const sw = await P.evaluate(async () => {
    if (!navigator.serviceWorker || !(location.protocol === 'https:' || location.hostname === 'localhost')) return 'no se registra en esta dirección';
    await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 10000))]);
    return 'activo';
  });
  if (sw === 'activo') { await P.reload(); await P.waitForSelector('#view-login:not([hidden])'); }
  ok(sw !== 'activo' || await P.evaluate(() => !!navigator.serviceWorker.controller), 'service worker: ' + sw);
  const r = await P.evaluate(async (OCR) => {
    const out = {};
    const archivo = async (ruta, tipo) => new File([await (await fetch(ruta)).blob()], ruta.split('/').pop(), { type: tipo });
    out.xlsxVersion = XLSX.version;
    const wb = XLSX.read(await (await fetch('ejemplos/maestro-ejemplo.xlsx')).arrayBuffer());
    out.xlsxFilas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]).length;
    // Un Excel con "__proto__" como encabezado no debe contaminar los objetos de la app (CVE-2023-30533).
    const ws = XLSX.utils.aoa_to_sheet([['__proto__', 'constructor'], ['{"x":1}', 'y']]);
    const wb2 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb2, ws, 'H');
    const rt = XLSX.read(XLSX.write(wb2, { type: 'array', bookType: 'xlsx' }));
    XLSX.utils.sheet_to_json(rt.Sheets.H);
    out.prototipoLimpio = ({}).x === undefined && typeof ({}).constructor === 'function';
    out.lz = LZString.decompressFromEncodedURIComponent(LZString.compressToEncodedURIComponent('ñandú 123')) === 'ñandú 123';
    const w = await Importar.fromWord(await archivo('ejemplos/inventario-ejemplo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
    out.wordFilas = (w.tables[0] || []).length + w.lines.length;
    const inv = Importar.parseExistencias(await Importar.fromPdf(await archivo('ejemplos/inventario-ejemplo-spos.pdf', 'application/pdf')));
    out.pdfProductos = inv.items.length;
    const pages = await Importar.fromPdfPages(await archivo('ejemplos/guia-despacho-ejemplo.pdf', 'application/pdf'));
    out.guiaEsGuia = Importar.esGuiaPDF(pages);
    out.guiaLineas = Importar.parseGuiaPDF(pages).items.length;
    if (OCR) {
      const c = document.createElement('canvas'); c.width = 900; c.height = 260;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 260); g.fillStyle = '#000'; g.font = '34px sans-serif';
      ['CODIGO PRODUCTO CANTIDAD', '7800000000017 PARACETAMOL 12', '7800000000024 IBUPROFENO 5'].forEach((l, i) => g.fillText(l, 30, 60 + i * 70));
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      const filas = await Importar.fromImage(new File([blob], 'hoja.png', { type: 'image/png' }));
      out.ocr = JSON.stringify(filas);
    }
    // Ataque de la auditoría: HTML inyectado con un iframe que carga una librería de un CDN. Ya no se carga.
    await new Promise((res) => {
      const f = document.createElement('iframe');
      f.srcdoc = '<script src="https://cdnjs.cloudflare.com/ajax/libs/lz-string/1.5.0/lz-string.min.js"><\/script>';
      f.onload = () => setTimeout(res, 800); document.body.appendChild(f);
    });
    out.iframeCdn = typeof document.querySelector('iframe').contentWindow.LZString;
    document.querySelector('iframe').remove();
    out.csp = window.__csp.filter((x) => !/cdnjs/.test(x));
    out.cspCdn = window.__csp.filter((x) => /cdnjs/.test(x)).length;
    return out;
  }, OCR);
  ok(r.xlsxVersion === '0.20.3', 'Excel: xlsx ' + r.xlsxVersion + ' (corregida) desde vendor/');
  ok(r.xlsxFilas > 0, `Excel: lee el maestro de ejemplo (${r.xlsxFilas} filas)`);
  ok(r.prototipoLimpio, 'Excel: un encabezado "__proto__" no contamina los objetos');
  ok(r.lz, 'lz-string comprime y descomprime');
  ok(r.wordFilas > 0, `Word: lee el inventario de ejemplo (${r.wordFilas} filas)`);
  ok(r.pdfProductos > 0, `PDF (pdf.js 4): lee el reporte de SPOS de ejemplo (${r.pdfProductos} productos)`);
  ok(r.guiaEsGuia && r.guiaLineas > 0, `PDF: lee la guía de despacho de ejemplo (${r.guiaLineas} líneas)`);
  if (OCR) ok(/7800000000017/.test(r.ocr) && /PARACETAMOL/i.test(r.ocr), 'Foto: el reconocimiento de texto lee la hoja');
  ok(r.iframeCdn === 'undefined', 'un iframe inyectado no puede cargar librerías de un CDN (la CSP lo bloquea)');
  ok(r.csp.length === 0, 'la CSP no bloqueó nada legítimo ' + r.csp.join(' | '));
  const permitidos = [/^https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js(-core)?@v?5\.1\.\d\//, /^https:\/\/cdn\.jsdelivr\.net\/npm\/@tesseract\.js-data\/spa\//, /^https:\/\/fonts\.(googleapis|gstatic)\.com\//];
  const otros = [...ext].filter((u) => !permitidos.some((re) => re.test(u)));
  ok(otros.length === 0, 'solo se piden afuera tesseract, su idioma y la tipografía: ' + [...ext].join(' '));
  if (process.env.VER) console.log([...ext].join('\n'));
  ok(errs.length === 0, 'sin errores en la página ' + errs.join(' | '));
  await b.close(); console.log(fails ? fails + ' FALLA' : '0 FALLA'); process.exit(fails ? 1 : 0);
})();
