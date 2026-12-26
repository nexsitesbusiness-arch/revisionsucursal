// Lectura de pedidos desde Word (.docx), PDF y fotos de la hoja (reconocimiento de texto).
// Las librerías se descargan solo cuando se usan, para que la app abra rápido.
(function (global) {
  'use strict';

  // Word, PDF y Excel se leen con librerías incluidas en la app (vendor/, ver vendor/LEEME.md): no dependen de un CDN.
  // Solo el lector de fotos (tesseract, ~15 MB con su idioma) se descarga del CDN, con huella SRI y ruta exacta en la CSP.
  const LIBS = {
    mammoth: 'vendor/mammoth/mammoth.browser.min.js',
    pdfjs: 'vendor/pdfjs/pdf.min.mjs',
    pdfWorker: 'vendor/pdfjs/pdf.worker.min.mjs',
    tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  };
  const loaded = {};
  // Huella (SRI) de lo que viene de afuera: si el CDN entregara un archivo alterado, el navegador no lo ejecuta.
  const SRI = {
    [LIBS.tesseract]: 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F',
  };
  // pdf.js 4 es un módulo: se importa una vez y se usa sin evaluar código (isEvalSupported: false).
  let pdfMod = null;
  async function pdfjsLib() {
    if (!pdfMod) {
      pdfMod = import(new URL(LIBS.pdfjs, document.baseURI).href).then((m) => {
        m.GlobalWorkerOptions.workerSrc = new URL(LIBS.pdfWorker, document.baseURI).href;
        return m;
      }).catch((e) => { pdfMod = null; throw new Error('No se pudo cargar el lector de PDF. Recarga la página.'); });
    }
    return pdfMod;
  }
  const abrirPdf = async (file) => (await pdfjsLib()).getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  function loadScript(url) {
    if (!loaded[url]) {
      loaded[url] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = url;
        if (SRI[url]) { s.integrity = SRI[url]; s.crossOrigin = 'anonymous'; }
        s.onload = resolve;
        s.onerror = () => { delete loaded[url]; reject(new Error('No se pudo descargar el lector. Revisa la conexión a internet.')); };
        document.head.appendChild(s);
      });
    }
    return loaded[url];
  }

  // ---------- Word ----------
  async function fromWord(file) {
    if (/\.doc$/i.test(file.name)) throw new Error('Este es un Word antiguo (.doc). Ábrelo en Word y guárdalo como .docx.');
    await loadScript(LIBS.mammoth);
    const buf = await file.arrayBuffer();
    const { value: html } = await global.mammoth.convertToHtml({ arrayBuffer: buf });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tables = [...doc.querySelectorAll('table')].map((t) =>
      [...t.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('td,th')].map((c) => c.textContent.replace(/\s+/g, ' ').trim())));
    const lines = [...doc.querySelectorAll('p, li')].map((p) => p.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    return { tables, lines };
  }

  // ---------- PDF ----------
  // Por página (lista de páginas, cada una con sus filas): para documentos que traen una copia repetida (guía "cedible").
  async function fromPdfPages(file) {
    const pdf = await abrirPdf(file);
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const { items } = await page.getTextContent();
      const words = items.filter((it) => it.str && it.str.trim()).map((it) => ({
        t: it.str, x0: it.transform[4], x1: it.transform[4] + (it.width || 0), y: it.transform[5], h: Math.abs(it.transform[3]) || 10,
      }));
      words.sort((a, b) => b.y - a.y || a.x0 - b.x0);
      const lines = []; let cur = null;
      for (const w of words) {
        if (!cur || Math.abs(cur.y - w.y) > Math.max(3, w.h * 0.4)) { cur = { y: w.y, words: [] }; lines.push(cur); }
        cur.words.push(w);
      }
      pages.push(toCells(lines.map((l) => l.words.sort((a, b) => a.x0 - b.x0))));
    }
    return pages;
  }
  async function fromPdf(file) {
    const pdf = await abrirPdf(file);
    const lines = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const { items } = await page.getTextContent();
      const words = items.filter((it) => it.str && it.str.trim()).map((it) => ({
        t: it.str, x0: it.transform[4], x1: it.transform[4] + (it.width || 0), y: it.transform[5], h: Math.abs(it.transform[3]) || 10,
      }));
      // Agrupa por altura (misma fila) y ordena de arriba hacia abajo.
      words.sort((a, b) => b.y - a.y || a.x0 - b.x0);
      let cur = null;
      for (const w of words) {
        if (!cur || Math.abs(cur.y - w.y) > Math.max(3, w.h * 0.4)) { cur = { y: w.y, words: [] }; lines.push(cur); }
        cur.words.push(w);
      }
    }
    return toCells(lines.map((l) => l.words.sort((a, b) => a.x0 - b.x0)));
  }

  // ---------- Foto (reconocimiento de texto) ----------
  async function fromImage(file, onProgress) {
    await loadScript(LIBS.tesseract);
    const img = await prepareImage(file);
    const worker = await global.Tesseract.createWorker('spa', 1, {
      logger: (m) => { if (m.status === 'recognizing text' && onProgress) onProgress(Math.round(m.progress * 100)); },
    });
    try {
      // Modo "texto disperso": lee cada celda por separado; las filas se arman por posición.
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      const { data } = await worker.recognize(img);
      const words = (data.words || []).filter((w) => w.text && w.text.trim() && w.confidence > 20).map((w) => ({
        t: w.text.trim(), x0: w.bbox.x0, x1: w.bbox.x1, yc: (w.bbox.y0 + w.bbox.y1) / 2, h: w.bbox.y1 - w.bbox.y0,
      }));
      return toCells(groupRows(words));
    } finally {
      await worker.terminate();
    }
  }

  // Agrupa palabras en filas según su altura en la imagen.
  function groupRows(words) {
    if (!words.length) return [];
    const hs = words.map((w) => w.h).sort((a, b) => a - b);
    const tol = hs[Math.floor(hs.length / 2)] * 0.6;
    words.sort((a, b) => a.yc - b.yc);
    const rows = [];
    for (const w of words) {
      const r = rows[rows.length - 1];
      if (r && Math.abs(w.yc - r.yc) <= tol) { r.ws.push(w); r.yc = (r.yc * (r.ws.length - 1) + w.yc) / r.ws.length; }
      else rows.push({ yc: w.yc, ws: [w] });
    }
    return rows.map((r) => r.ws.sort((a, b) => a.x0 - b.x0));
  }

  // Prepara la foto: la agranda si es chica, la endereza si está torcida
  // y borra las líneas de la cuadrícula (confunden al lector).
  async function prepareImage(file) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(3, Math.max(1, 2200 / Math.max(bmp.width, bmp.height)));
    let c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);

    let { gray, ink } = analyze(c);
    const angle = estimateSkew(ink, c.width, c.height);
    if (Math.abs(angle) >= 0.2) {
      const r = document.createElement('canvas');
      r.width = c.width; r.height = c.height;
      const rc = r.getContext('2d');
      rc.fillStyle = '#fff';
      rc.fillRect(0, 0, r.width, r.height);
      rc.translate(r.width / 2, r.height / 2);
      rc.rotate(-angle * Math.PI / 180);
      rc.drawImage(c, -c.width / 2, -c.height / 2);
      c = r;
      ({ gray, ink } = analyze(c));
    }
    const W = c.width, H = c.height;
    // Borra tramos largos horizontales y verticales (líneas de tabla).
    const minH = Math.round(W * 0.12), minV = Math.round(H * 0.12);
    const clear = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      let run = 0;
      for (let x = 0; x <= W; x++) {
        if (x < W && ink[y * W + x]) run++;
        else {
          if (run >= minH) for (let k = x - run; k < x; k++) for (let dy = -2; dy <= 2; dy++) { const yy = y + dy; if (yy >= 0 && yy < H) clear[yy * W + k] = 1; }
          run = 0;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      let run = 0;
      for (let y = 0; y <= H; y++) {
        if (y < H && ink[y * W + x]) run++;
        else {
          if (run >= minV) for (let k = y - run; k < y; k++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx; if (xx >= 0 && xx < W) clear[k * W + xx] = 1; }
          run = 0;
        }
      }
    }
    // Gris con contraste estirado (mejor que blanco y negro puro para las letras).
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    let lo = 255, hi = 0;
    for (let p = 0; p < gray.length; p += 7) { if (gray[p] < lo) lo = gray[p]; if (gray[p] > hi) hi = gray[p]; }
    const k = 255 / Math.max(40, hi - lo);
    for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
      const v = clear[p] ? 255 : Math.max(0, Math.min(255, (gray[p] - lo) * k));
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  // Escala de grises + tinta (umbral de Otsu).
  function analyze(c) {
    const W = c.width, H = c.height;
    const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const gray = new Uint8Array(W * H);
    const hist = new Array(256).fill(0);
    for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
      const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      gray[p] = g; hist[g]++;
    }
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = gray.length - wB; if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    const ink = new Uint8Array(W * H);
    for (let p = 0; p < ink.length; p++) ink[p] = gray[p] < thr ? 1 : 0;
    return { gray, ink };
  }

  // Busca el ángulo (−5° a 5°) en que las filas de texto quedan más "nítidas".
  function estimateSkew(ink, W, H) {
    const pts = [];
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) if (ink[y * W + x]) pts.push(x, y);
    if (pts.length < 200) return 0;
    let bestA = 0, bestS = -1;
    for (let a = -5; a <= 5.001; a += 0.25) {
      const t = Math.tan(a * Math.PI / 180);
      const hist = new Float64Array(H + W);
      for (let i = 0; i < pts.length; i += 2) {
        const yy = Math.round(pts[i + 1] - pts[i] * t + W * 0.1);
        if (yy >= 0 && yy < hist.length) hist[yy]++;
      }
      let s = 0; for (let k = 0; k < hist.length; k++) s += hist[k] * hist[k];
      if (s > bestS) { bestS = s; bestA = a; }
    }
    return bestA;
  }

  // Une palabras cercanas en celdas; un espacio grande separa columnas.
  function toCells(lines) {
    return lines.filter((ws) => ws.length).map((ws) => {
      const cells = [];
      let cell = null;
      for (const w of ws) {
        const gap = cell ? w.x0 - cell.x1 : Infinity;
        if (cell && gap < Math.max(6, (w.h || 10) * 0.9)) { cell.t += ' ' + w.t; cell.x1 = w.x1; }
        else { cell = { t: w.t, x0: w.x0, x1: w.x1 }; cells.push(cell); }
      }
      cells.forEach((c) => { c.t = c.t.replace(/\s+/g, ' ').trim(); });
      return cells;
    });
  }

  // Con la fila de encabezados, ubica cada celda en la columna más cercana (por posición).
  function alignToHeader(cellLines, isHeader) {
    const hIdx = cellLines.findIndex((cells) => isHeader(cells.map((c) => c.t)));
    if (hIdx < 0) return null;
    const head = cellLines[hIdx];
    const centers = head.map((c) => (c.x0 + c.x1) / 2);
    const rows = [head.map((c) => c.t)];
    for (const cells of cellLines.slice(hIdx + 1)) {
      const row = head.map(() => '');
      for (const c of cells) {
        // Columna cuyo rango se superpone más, o la de centro más cercano.
        let best = 0, bestScore = -Infinity;
        head.forEach((h, k) => {
          const overlap = Math.min(c.x1, h.x1) - Math.max(c.x0, h.x0);
          const score = overlap > 0 ? overlap : -Math.abs((c.x0 + c.x1) / 2 - centers[k]);
          if (score > bestScore) { bestScore = score; best = k; }
        });
        row[best] = row[best] ? row[best] + ' ' + c.t : c.t;
      }
      rows.push(row);
    }
    return rows;
  }

  // ---------- Líneas sueltas (sin tabla) ----------
  // Ej: "7790001000011 Paracetamol 500 mg x 20 comp L2405A 2,50 30 und"
  const RE_CODE = /^\d{8,14}$/;
  const RE_DATE = /^(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{2}\/\d{4})$/;
  const RE_NUM = /^\$?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?$|^\$?\d+(?:[.,]\d{1,2})?$/;
  const RE_LOTE = /^(?=.*[a-z])(?=.*\d)[a-z0-9\-\/]{4,}$/i;
  const RE_DOSE = /\d(mg|ml|g|gr|mcg|ui|%|cm|mm|kg|l)$/i;
  const RE_UNIT = /^(und|unds|unid|unidades|uds|u|cj|caja|cajas)\.?$/i;

  function looseItems(lines) {
    const items = [];
    for (const raw of lines) {
      const text = String(raw).replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim();
      if (text.length < 4) continue;
      let tokens = text.split(' ');
      let codigo = '', lote = '', venc = '';
      const nums = [];
      // Cola de la línea: números, lote, fecha y unidad.
      while (tokens.length > 1) {
        const t = tokens[tokens.length - 1];
        const prev = tokens[tokens.length - 2];
        if (RE_UNIT.test(t)) { tokens.pop(); continue; }
        if (RE_DATE.test(t) && !venc) { venc = t; tokens.pop(); continue; }
        if (RE_CODE.test(t) && !codigo) { codigo = t; tokens.pop(); continue; }
        if (RE_NUM.test(t)) { nums.unshift(t); tokens.pop(); continue; }
        if (/^(lote|lot|l)[:.]?$/i.test(prev) && !lote) { lote = t; tokens.splice(-2, 2); continue; }
        if (RE_LOTE.test(t) && !RE_DOSE.test(t) && !lote) { lote = t; tokens.pop(); continue; }
        break;
      }
      if (RE_CODE.test(tokens[0])) codigo = codigo || tokens.shift();
      const producto = tokens.join(' ').replace(/^[\-•*·\d.)\s]+(?=[a-z])/i, '').trim();
      if (!nums.length || producto.length < 3 || !/[a-z]{3}/i.test(producto)) continue;
      if (/^(producto|descrip|codigo|código|total|subtotal)/i.test(producto)) continue;
      // Cantidad = último entero; precio = número con decimales.
      let cantidad = 0, precio = 0;
      for (let k = nums.length - 1; k >= 0; k--) {
        if (!cantidad && /^\d+$/.test(nums[k])) { cantidad = +nums[k]; nums.splice(k, 1); }
      }
      const dec = nums.find((n) => /[.,]\d{1,2}$/.test(n));
      if (dec) precio = parseFloat(dec.replace('$', '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) || 0;
      if (!cantidad) continue;
      items.push({ codigo, producto, lote, precio, cantidad, vencimiento: venc });
    }
    return items;
  }

  // ---------- Reporte de existencias (inventario) ----------
  // Formato: encabezado con "SUCURSAL <código> <nombre>" y fecha; luego bloques por categoría
  // ("1  DISPOSITIVOS MEDICOS") con filas Código | Nombre | Cantidad.
  function parseExistencias(cellLines) {
    let sucursal = '', fecha = '', categoria = '';
    const items = [];
    const RE_QTY = /^-?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?$|^-?\d+(?:[.,]\d+)?$/;
    for (const cells of cellLines) {
      const texts = cells.map((c) => c.t.trim()).filter(Boolean);
      if (!texts.length) continue;
      const line = texts.join(' ');
      if (!sucursal) {
        const m = line.match(/SUCURSAL\s*:?\s*(.+?)(?:\s+P[AÁ]GINA\b.*)?$/i);
        if (m) { sucursal = m[1].trim(); continue; }
      }
      if (!fecha) {
        const m = line.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})\b/);
        if (m) fecha = m[1].replace(/[/.]/g, '-'); // dd-mm-aaaa, como en el resto de la app
      }
      if (/^c[oó]digo\b/i.test(texts[0]) || /productos fuera de cat/i.test(line) || /informaci[oó]n confidencial/i.test(line) ||
          /^reporte\b/i.test(line) || /^p[aá]gina\b/i.test(line) || /farmacias|s\.a\.$/i.test(line) && texts.length < 3) continue;
      // Categoría: número corto + texto en mayúsculas, sin cantidad al final.
      if (texts.length <= 2 && /^\d{1,2}$/.test(texts[0]) && texts[1] && !RE_QTY.test(texts[1]) && texts[1] === texts[1].toUpperCase()) {
        categoria = texts[1].replace(/\s+/g, ' ').trim();
        continue;
      }
      const last = texts[texts.length - 1];
      if (texts.length >= 3 && RE_QTY.test(last)) {
        let code = texts[0];
        const fuera = /^\*/.test(code);
        code = code.replace(/^\*\s*/, '');
        if (!/^[A-Z0-9][A-Z0-9\-\/.]{0,19}$/i.test(code)) continue;
        const nombre = texts.slice(1, -1).join(' ').replace(/\s+/g, ' ').trim();
        if (!nombre) continue;
        const cantidad = parseFloat(last.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) || 0;
        items.push({ sku: code, producto: nombre, cantidad, categoria, fueraCatalogo: fuera });
      }
    }
    return { sucursal, fecha, items };
  }

  // ---------- Guía de despacho electrónica (DTE tipo 52 del SII) ----------
  // El XML trae el encabezado (folio, fecha, sucursal de destino en CdgIntRecep) y una línea <Detalle> por producto:
  // código interno (CdgItem/VlrCodigo = material del maestro), nombre, cantidad, precio y, en DscItem,
  // "<nro>*<lote>*<vencimiento dd.mm.aaaa>". Un vencimiento con año > 2100 significa "sin vencimiento".
  function parseGuiaDTE(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('El archivo no es un XML válido.');
    const dte = doc.getElementsByTagName('Documento')[0] || doc.getElementsByTagName('DTE')[0];
    const one = (root, tag) => { const e = root && root.getElementsByTagName(tag)[0]; return e ? e.textContent.trim() : ''; };
    if (!dte || one(dte, 'TipoDTE') !== '52') throw new Error('El XML no es una guía de despacho electrónica (DTE tipo 52).');
    const iso = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '');
    const items = [...dte.getElementsByTagName('Detalle')].map((d) => {
      const desc = one(d, 'DscItem').split('*').map((x) => x.trim());
      let venc = '';
      const m = (desc[2] || '').match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
      if (m && +m[3] <= 2100) venc = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      const num = (t) => { const n = parseFloat(String(t).replace(',', '.')); return Number.isFinite(n) ? n : 0; };
      return {
        sku: one(d, 'VlrCodigo'), producto: one(d, 'NmbItem'), lote: desc.length >= 3 ? desc[1] : '', vencimiento: venc,
        cantidad: num(one(d, 'QtyItem')), precio: num(one(d, 'PrcItem')), unidad: one(d, 'UnmdItem'),
      };
    }).filter((i) => i.producto && i.cantidad > 0);
    const ref = dte.getElementsByTagName('Referencia')[0];
    const fch = iso(one(dte, 'FchEmis'));
    return {
      folio: one(dte, 'Folio'), fecha: fch ? fch.split('-').reverse().join('-') : '', sucursal: one(dte, 'CdgIntRecep'),
      origen: one(dte.getElementsByTagName('Emisor')[0], 'Sucursal'), referencia: ref ? one(ref, 'FolioRef') : '',
      montoTotal: num0(one(dte, 'MntTotal')), items,
    };
  }
  const num0 = (t) => +t || 0;
  // Guía de despacho en PDF (la que entrega Acepta): mismas columnas que el XML. La segunda copia ("CEDIBLE")
  // repite las filas: se ignora para no contar dos veces.
  const esGuiaPDF = (pages) => pages.some((pg) => pg.some((cs) => /GU[IÍ]A\s+DE\s+DESPACHO/i.test(cs.map((c) => c.t).join(' '))));
  function parseGuiaPDF(pages) {
    const txt = (cs) => cs.map((c) => c.t.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
    let folio = '', sucursal = '', fecha = '', origen = '', referencia = '', montoTotal = 0;
    const items = []; let primera = null;
    const RE = /^(\d{6,12})\s+([A-Z0-9]{2,15})\s+(.+?)\s+(\d{1,3}(?:\.\d{3})*|\d+)(?:,\d+)?\s+(\S+)\s+(\d{2})\.(\d{2})\.(\d{4})\s+([\d.]+)(?:\s+[\d.,]+%?)?\s+([\d.]+)$/;
    const n = (t) => +String(t).replace(/\./g, '').replace(',', '.') || 0;
    for (const pg of pages) {
      const lines = pg.map(txt);
      if (lines.some((l) => /CEDIBLE/i.test(l))) continue; // copia para el transportista
      const filas = [];
      for (const l of lines) {
        let m;
        if (!folio && (m = l.match(/N[º°o]\.?\s*(\d{3,12})\b/))) folio = m[1];
        if (!sucursal && (m = l.match(/CLIENTE\s*N[º°o]?\s*:?\s*([A-Z]{2}\d{3,})/i))) sucursal = m[1].toUpperCase();
        if (!origen && (m = l.match(/Sucursal:\s*([A-Z0-9]+)/i))) origen = m[1];
        if (!referencia && (m = l.match(/Entrega:\s*(\d+)/i))) referencia = m[1];
        if (!fecha && (m = l.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/))) fecha = `${m[1]}-${m[2]}-${m[3]}`;
        if ((m = l.match(/^TOTAL\s*:?\s*([\d.]+)$/i))) montoTotal = n(m[1]);
        if ((m = l.match(RE))) filas.push(m);
      }
      if (!filas.length) continue;
      if (primera !== null && filas[0][0] === primera) break; // empezó otra copia del documento
      if (primera === null) primera = filas[0][0];
      for (const m of filas) {
        items.push({ sku: m[2], producto: m[3].trim(), cantidad: n(m[4]), lote: m[5], precio: n(m[9]), unidad: '',
          vencimiento: +m[8] <= 2100 ? `${m[8]}-${m[7]}-${m[6]}` : '' });
      }
    }
    return { folio, fecha, sucursal, origen, referencia, montoTotal, items };
  }
  // Lista de guías copiada del portal (una fila por documento, separada por tabuladores, con encabezados
  // folio, uri y cdgintrecep), o enlaces sueltos, uno por línea. Devuelve [{folio, url, sucursal, fecha, monto}].
  function parseListaGuias(text) {
    const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return [];
    const head = lines[0].split('\t').map((h) => h.trim().toLowerCase());
    const col = (n) => head.indexOf(n);
    if (col('uri') >= 0 && col('folio') >= 0) {
      return lines.slice(1).map((l) => l.split('\t')).filter((c) => /acepta\.com/i.test(c[col('uri')] || '') && (col('tipo') < 0 || c[col('tipo')].trim() === '52'))
        .map((c) => ({ folio: (c[col('folio')] || '').trim(), url: c[col('uri')].trim(), sucursal: col('cdgintrecep') >= 0 ? (c[col('cdgintrecep')] || '').trim() : '',
          fecha: col('emision') >= 0 ? (c[col('emision')] || '').trim() : '', monto: col('monto_total') >= 0 ? +c[col('monto_total')] || 0 : 0 }));
    }
    return lines.map((l) => (l.match(/https?:\/\/[^\s"']+/) || [])[0]).filter(Boolean).map((url) => ({ folio: '', url, sucursal: '', fecha: '', monto: 0 }));
  }

  // ---------- Tabla desde un XML cualquiera (inventario exportado por otro sistema) ----------
  // Sirve para la "Hoja de cálculo XML 2003" de Excel (Workbook/Worksheet/Table/Row/Cell) y para XML con una
  // etiqueta que se repite por producto (<Producto><Codigo>…</Codigo><Nombre>…</Nombre><Cantidad>…</Cantidad></Producto>).
  // Devuelve { rows } con la primera fila de encabezados (nombres de etiqueta o atributo) y { sucursal, fecha } si vienen.
  function rowsFromXml(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('El archivo no es un XML válido.');
    if (doc.getElementsByTagName('TipoDTE').length) throw new Error('Este XML es una guía de despacho: se carga en "Nuevo pedido", no como inventario.');
    const local = (e) => (e.localName || e.nodeName).toLowerCase();
    const all = [...doc.getElementsByTagName('*')];
    // Excel XML 2003
    const xRows = all.filter((e) => local(e) === 'row' && e.parentNode && local(e.parentNode) === 'table');
    if (xRows.length) {
      const rows = xRows.map((r) => {
        const out = []; let k = 0;
        for (const c of [...r.children].filter((x) => local(x) === 'cell')) {
          const idx = c.getAttribute('ss:Index') || c.getAttributeNS('urn:schemas-microsoft-com:office:spreadsheet', 'Index');
          if (idx) k = +idx - 1;
          out[k++] = c.textContent.trim();
        }
        return [...out].map((v) => v ?? '');
      });
      return { rows, sucursal: '', fecha: '' };
    }
    // Etiqueta que más se repite con hijos de texto o atributos = una fila por producto.
    const cand = new Map();
    for (const e of all) {
      const hijos = [...e.children];
      const simple = hijos.length >= 2 && hijos.every((h) => !h.children.length);
      if (!simple && e.attributes.length < 2) continue;
      const k = local(e) + '|' + (e.parentNode ? local(e.parentNode) : '');
      cand.set(k, (cand.get(k) || []).concat([e]));
    }
    let filas = [];
    for (const v of cand.values()) if (v.length > filas.length) filas = v;
    if (filas.length < 1) throw new Error('No encontré una lista de productos en el XML.');
    const cols = [];
    const campos = (e) => [...[...e.attributes].map((a) => [a.name, a.value]), ...[...e.children].map((h) => [local(h), h.textContent.trim()])];
    for (const e of filas) for (const [k] of campos(e)) if (!cols.includes(k)) cols.push(k);
    const rows = [cols, ...filas.map((e) => { const m = new Map(campos(e)); return cols.map((c) => m.get(c) ?? ''); })];
    // Sucursal y fecha: atributos o etiquetas con ese nombre fuera de las filas.
    const meta = (re) => {
      for (const e of all) {
        if (filas.includes(e) || filas.some((f) => f.contains(e))) continue;
        for (const a of e.attributes) if (re.test(a.name)) return a.value.trim();
        if (re.test(local(e)) && !e.children.length) return e.textContent.trim();
      }
      return '';
    };
    const f = meta(/^fecha|^date/i).match(/(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
    const fecha = !f ? '' : f[1] ? `${f[3]}-${f[2]}-${f[1]}` : `${f[4].padStart(2, '0')}-${f[5].padStart(2, '0')}-${f[6]}`;
    return { rows, sucursal: meta(/^sucursal|^local$|^tienda/i), fecha };
  }

  global.Importar = { fromWord, fromPdf, fromImage, alignToHeader, looseItems, loadScript, prepareImage, parseExistencias, parseGuiaDTE, parseListaGuias, fromPdfPages, esGuiaPDF, parseGuiaPDF, rowsFromXml };
})(window);
