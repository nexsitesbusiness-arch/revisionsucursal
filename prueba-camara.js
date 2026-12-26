// Prueba de cámara (prueba-camara.html): en archivo aparte porque la CSP no permite scripts en línea.
(() => {
  // Productos de la prueba (EAN-13).
  const PRODUCTOS = [
    { id: 'cef', nombre: 'CEFALMIN COMPRIMIDOS X20', ean: '7800038041210', emoji: '💊' },
    { id: 'nap', nombre: 'NAPROXENO COMPRIMIDOS', ean: '7800007176394', emoji: '💊' },
  ];
  const $ = (id) => document.getElementById(id);
  const OPTS = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'ITF', 'DataBar', 'DataBarExp', 'DataMatrix', 'QRCode'],
    tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 1 };
  const cuenta = {};
  $('targets').innerHTML = PRODUCTOS.map((p) => `<div class="target"><span style="font-size:28px">${p.emoji}</span><div><b>${p.nombre}</b><div class="mono">EAN ${p.ean}</div></div></div>`).join('');
  $('stats').insertAdjacentHTML('afterbegin', PRODUCTOS.map((p) => `<div><span>${p.nombre.split(' ')[0][0]}${p.nombre.split(' ')[0].slice(1).toLowerCase()}</span><b id="n-${p.id}">0</b></div>`).join(''));
  $('stats').style.gridTemplateColumns = `repeat(${PRODUCTOS.length + 2}, 1fr)`;
  let ready = null, stream = null, track = null, timer = 0, t0 = 0, nOtro = 0, last = '', lastT = 0, torch = false;

  function loadZX() {
    if (ready) return ready;
    ready = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'vendor/zxing/zxing-reader.js';
      s.onload = () => ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p, pre) => (p.endsWith('.wasm') ? new URL('vendor/zxing/' + p, location.href).href : pre + p) }, fireImmediately: true }).then(res, rej);
      s.onerror = () => rej(new Error('No se pudo cargar el lector.'));
      document.head.appendChild(s);
    }).catch((e) => { ready = null; throw e; });
    return ready;
  }
  // GTIN del código (EAN directo, o el (01) de un DataMatrix GS1), sin ceros a la izquierda.
  function gtin(text) {
    const t = text.replace(/^\][A-Za-z]\d/, '').replace(/^\x1d/, '');
    const m = t.match(/^01(\d{14})/);
    return (m ? m[1] : t).replace(/^0+/, '');
  }
  function beep(ok) {
    try { navigator.vibrate && navigator.vibrate(ok ? 80 : [40, 60, 40]); } catch (e) { /* sin vibración */ }
    try { const a = new (window.AudioContext || window.webkitAudioContext)(); const o = a.createOscillator(); o.frequency.value = ok ? 1200 : 400; o.connect(a.destination); o.start(); setTimeout(() => { o.stop(); a.close(); }, 120); } catch (e) { /* sin sonido */ }
  }
  function show(r, via) {
    const now = performance.now();
    if (r.text === last && Date.now() - lastT < 1000) { lastT = Date.now(); return; }
    last = r.text; lastT = Date.now();
    const g = gtin(r.text);
    const prod = PRODUCTOS.find((p) => p.ean.replace(/^0+/, '') === g);
    const es = !!prod;
    const box = $('res'); box.hidden = false; box.className = 'res ' + (es ? 'ok' : 'otro');
    const segs = t0 ? ((now - t0) / 1000).toFixed(1) + ' s' : '';
    if (es) { cuenta[prod.id] = (cuenta[prod.id] || 0) + 1; $('n-' + prod.id).textContent = cuenta[prod.id]; if ($('tFirst').textContent === '—' && t0) $('tFirst').textContent = segs; }
    else nOtro++;
    $('nOtro').textContent = nOtro;
    box.innerHTML = es ? `<span class="big">✅ ¡Leyó ${prod.nombre}!</span><span>Código ${prod.ean} · ${r.format} · ${via}</span>`
      : `<span class="big">⚠️ Leyó otro código</span><span class="mono" style="font-size:20px">${r.text.replace(/[<>&\x1d]/g, ' ')}</span><span>${r.format} · no está en la lista de prueba</span>`;
    $('cam').classList.add('hit'); setTimeout(() => $('cam').classList.remove('hit'), 500);
    beep(es);
    const li = document.createElement('li');
    li.textContent = `${new Date().toLocaleTimeString('es-CL', { hour12: false })} · ${es ? prod.nombre + ' ✅' : 'Otro: ' + r.text.replace(/\x1d/g, ' ')} · ${r.format} · ${via}`;
    const log = $('log'); if (log.firstElementChild && !log.firstElementChild.textContent.includes('·')) log.innerHTML = '';
    log.prepend(li);
  }
  async function decode(src) {
    const res = await ZXingWASM.readBarcodes(src, OPTS);
    return res.find((x) => x.isValid && x.text) || null;
  }
  async function start() {
    if (stream) return stop();
    $('estado').textContent = 'Abriendo la cámara…';
    try {
      const [s] = await Promise.all([navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }), loadZX()]);
      stream = s; track = s.getVideoTracks()[0];
      try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) { /* sin enfoque continuo */ }
      const v = document.createElement('video'); v.setAttribute('playsinline', ''); v.muted = true; v.srcObject = s;
      const cam = $('cam'); cam.querySelector('video')?.remove(); cam.prepend(v); cam.hidden = false;
      await v.play();
      try { $('btnTorch').hidden = !(track.getCapabilities && track.getCapabilities().torch); } catch (e) { /* sin linterna */ }
      $('btnStart').textContent = '✖ Detener cámara';
      $('estado').textContent = 'Apunta al código de barras dentro del recuadro…';
      t0 = performance.now();
      const c = document.createElement('canvas'); let busy = false;
      const loop = async () => {
        if (!stream) return;
        if (!busy && v.videoWidth) {
          busy = true;
          try {
            const vw = v.videoWidth, vh = v.videoHeight, cw = Math.round(vw * 0.8), ch = Math.round(vh * 0.6), k = Math.min(1, 1280 / cw);
            c.width = Math.round(cw * k); c.height = Math.round(ch * k);
            const x = c.getContext('2d', { willReadFrequently: true });
            x.drawImage(v, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, c.width, c.height);
            const r = await decode(x.getImageData(0, 0, c.width, c.height));
            if (r) show(r, 'cámara en vivo');
          } catch (e) { /* cuadro ilegible */ }
          busy = false;
        }
        timer = setTimeout(loop, 90);
      };
      loop();
    } catch (e) {
      stop();
      $('estado').textContent = 'No se pudo abrir la cámara: ' + (e.message || e) + '. Revisa el permiso de cámara del navegador, o usa el botón Foto.';
    }
  }
  function stop() {
    clearTimeout(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; track = null; torch = false;
    $('cam').hidden = true; $('btnTorch').hidden = true;
    $('btnStart').textContent = '📷 Iniciar cámara';
    $('estado').textContent = 'Cámara detenida.';
  }
  $('btnStart').onclick = start;
  $('btnTorch').onclick = async () => { try { torch = !torch; await track.applyConstraints({ advanced: [{ torch }] }); } catch (e) { /* no soportado */ } };
  $('foto').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    $('estado').textContent = 'Leyendo la foto…';
    try { await loadZX(); const r = await decode(f); if (r) { show(r, 'foto'); $('estado').textContent = 'Foto leída.'; } else { beep(false); $('estado').textContent = 'No se encontró un código en la foto. Acércate, enfoca y que el código quede derecho.'; } }
    catch (err) { $('estado').textContent = 'No se pudo leer la foto: ' + err.message; }
  };
  window.__prueba = { show };
})();
