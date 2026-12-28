/* Revisión de pedidos en sucursal
 * - La central carga el pedido (producto, código, lote, precio, cantidad).
 * - La sucursal cuenta a ciegas (sin ver la cantidad enviada), buscando o escaneando.
 * - Al terminar se muestran las diferencias: contado vs. lo que debería ser.
 * Con servidor (api/), los datos viven allá; sin servidor (demo), en el navegador.
 */
(function () {
  'use strict';
  // La app no se muestra dentro de un marco de otro sitio (clickjacking). Con servidor lo impide la cabecera
  // frame-ancestors; GitHub Pages no permite cabeceras, así que aquí se corta también desde la página.
  if (window.top !== window.self) {
    document.documentElement.innerHTML = '<body style="font:16px sans-serif;padding:24px">Esta app no se puede abrir dentro de otra página. <a href="' + location.href.replace(/"/g, '%22') + '" target="_top" rel="noopener">Abrirla aparte</a></body>';
    return;
  }

  const STORE_KEY = 'revision-pedidos-v1';
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ic = (n) => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // Montos en pesos chilenos: separador de miles y sin decimales salvo que los tenga.
  // CLP sin decimales; el redondeo es igual para faltantes y sobrantes (-2,5 → -3, 2,5 → 3).
  const roundCLP = (n) => { const v = Number(n) || 0; return Math.sign(v) * Math.round(Math.abs(v)); };
  const fmtMoney = (n) => roundCLP(n).toLocaleString('es-CL');
  // Monto con signo adelante: -$ 76.720 (no $ -76.720).
  const clp = (n) => { const v = roundCLP(n); return (v < 0 ? '-$ ' : '$ ') + Math.abs(v).toLocaleString('es-CL'); };
  const hoy = () => fmtDate(Date.now()).slice(0, 10); // dd-mm-aaaa en hora de Santiago
  // Fechas en hora de Santiago, formato dd-mm-aaaa HH:MM.
  const TZ = 'America/Santiago';
  function fmtDate(ts, withSec = false) {
    if (!ts || !Number.isFinite(new Date(ts).getTime())) return '—';
    const p = {};
    new Intl.DateTimeFormat('es-CL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: withSec ? '2-digit' : undefined, hour12: false })
      .formatToParts(new Date(ts)).forEach((x) => { p[x.type] = x.value; });
    return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}${withSec ? ':' + p.second : ''}`;
  }
  const fmtSecs = (s) => (s == null ? '' : s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);

  // ---------- Normalización ----------
  const stripAccents = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const normText = (s) => stripAccents(s).toLowerCase().trim();
  // Códigos: sin espacios; si es numérico, sin ceros a la izquierda (GTIN-14 == EAN-13).
  function normCode(c) {
    const s = String(c ?? '').replace(/\s+/g, '').toUpperCase();
    return /^\d+$/.test(s) ? s.replace(/^0+/, '') : s;
  }
  const normLote = (l) => String(l ?? '').replace(/[\s\-_.]/g, '').toUpperCase();

  function parseNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    const raw = String(v ?? '').trim();
    // Notación científica (Excel muestra así los números largos): 7,8E+12 o 1.5e3.
    if (/^-?\d+([.,]\d+)?e[+-]?\d+$/i.test(raw)) return Number(raw.replace(',', '.')) || 0;
    // Negativo contable: (1.234) = -1234.
    const neg = /^\(.*\)$/.test(raw) || /^-/.test(raw.replace(/^[^\d\-(]*/, ''));
    let s = raw.replace(/[^\d.,]/g, '');
    if (!s) return 0;
    const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
    if (lc > -1 && ld > -1) {
      s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    } else {
      // Un solo tipo de separador: si se repite o le siguen exactamente 3 dígitos, es de miles
      // ("3.990", "3,990", "1.250.000"); si no, es decimal ("2,5", "3.99").
      const sep = lc > -1 ? ',' : ld > -1 ? '.' : '';
      if (sep) {
        const parts = s.split(sep);
        // "0,125" o "0.250" son decimales (nadie escribe miles después de un cero).
        const miles = parts.length > 2 || (/^\d{3}$/.test(parts[1]) && !/^0+$/.test(parts[0]));
        s = miles ? parts.join('') : parts.join('.');
      }
    }
    const n = parseFloat(s);
    return isNaN(n) ? 0 : neg ? -n : n;
  }

  // Textos según el tipo de documento: pedido (recepción) o inventario (existencias).
  const T = (o) => (o && o.tipo === 'inventario'
    ? { doc: 'inventario', Doc: 'Inventario', llego: 'Contado', debia: 'Sistema', noLlego: 'No encontrado', extra: 'No figura en sistema', contar: 'Contar inventario', ok: 'el conteo coincide con el sistema', cero: 'no encontrados (0)' }
    : { doc: 'pedido', Doc: 'Pedido', llego: 'Llegó', debia: 'Debería ser', noLlego: 'No llegó', extra: 'No estaba en pedido', contar: 'Contar pedido', ok: 'el pedido llegó completo', cero: 'no recibidos (0)' });

  // ---------- Almacenamiento ----------
  let db = load();
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY));
      if (d && Array.isArray(d.orders)) return d;
    } catch (e) { /* vacío */ }
    return { orders: [] };
  }
  function save() {
    // Con servidor, los documentos se guardan allá (no en el equipo).
    if (SERVER) { if (current) scheduleSync(current); return; }
    try { localStorage.setItem(STORE_KEY, JSON.stringify(db, (k, v) => (k === '_hay' ? undefined : v))); }
    catch (e) { alert('No se pudo guardar en este dispositivo: ' + e.message); }
  }
  const getOrder = (id) => db.orders.find((o) => o.id === id);

  // =========================================================
  // MODO SERVIDOR (PHP + MySQL). Si la app encuentra la API, la usa;
  // si no (demo, sin servidor), funciona sola en el equipo como antes.
  // =========================================================
  let SERVER = false;
  let serverInfo = null;
  let csrf = '';
  async function detectServer() {
    if (window.REVISION_DEMO) return null;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch('api/estado.php', { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
      clearTimeout(t);
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
      const d = await r.json();
      return d && d.modo === 'servidor' ? d : null;
    } catch (e) { return null; }
  }
  async function api(path, { method = 'GET', body, raw, _retry } = {}) {
    const opt = { method, credentials: 'same-origin', cache: 'no-store', headers: {} };
    if (method !== 'GET') opt.headers['X-CSRF-Token'] = csrf;
    if (raw) opt.body = raw;
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body, (k, v) => (k === '_hay' || k === '_base' || k === '_baseRev' || k === '_rev' || k === '_enviado' || k === '_envio' ? undefined : v)); }
    let res;
    try { res = await fetch('api/' + path, opt); }
    catch (e) { throw Object.assign(new Error('No hay conexión con el servidor. Revisa la señal e intenta de nuevo.'), { offline: true }); }
    const isJson = (res.headers.get('content-type') || '').includes('json');
    const data = isJson ? await res.json() : await res.blob();
    if (isJson && data && data.csrf) csrf = data.csrf;
    // Token CSRF vencido (por ejemplo, tras cerrar sesión): el servidor manda uno nuevo y se reintenta una vez.
    if (res.status === 403 && isJson && data && data.csrf_invalido && !_retry) return api(path, { method, body, raw, _retry: true });
    if (res.status === 401 && me && !/login|setup/.test(path)) sessionExpired();
    if (!res.ok) throw Object.assign(new Error((isJson && data && data.error) || 'Error del servidor.'), { status: res.status, data });
    return data;
  }
  async function refreshCsrf() { const s = await api('sesion.php'); csrf = s.csrf || csrf; return s; }
  function sessionExpired() {
    keepPending(); // lo registrado y aún no guardado se conserva para cuando vuelva a entrar
    showLogin();
    loginError('Tu sesión terminó. Vuelve a entrar.');
  }

  // Sincronización de documentos con el servidor (guardado diferido y control de versión).
  // Cada documento guarda una "base": lo último que el servidor confirmó. Si otra tablet guardó antes
  // (choque de versión), se toma la versión del servidor y se le vuelven a aplicar los cambios propios
  // (diferencias respecto de la base), así no se pierden registros de ninguna de las dos.
  const syncTimers = new Map();
  const pendingSync = new Set();
  const PEND_KEY = 'revision-pendientes';
  // Campos que decide el servidor: después de guardar se toman siempre de su respuesta.
  const SRV_FIELDS = ['_version', 'finishedAt', 'contadoPor', 'cerradoPor', 'verifiedAt', 'verifiedBy', 'reopened', 'revisionIni', 'obsCierre', 'creado', 'creadoPor', 'aproboQuienConto', 'registro'];
  const snapshot = (o) => JSON.parse(JSON.stringify({ counts: o.counts || {}, extras: o.extras || [] }));
  // Revisiones tal como estaban en el último guardado: en un choque (409) solo gana lo que esta tablet cambió desde entonces.
  const snapRev = (o) => JSON.parse(JSON.stringify({ review: o.review || {}, recount: o.recount || {} }));
  function setBase(o) { o._base = snapshot(o); o._baseRev = snapRev(o); }
  // El servidor devuelve los últimos números de envío de esta persona que guardó (de cualquier tablet).
  // Envíos sin respuesta (o._enviado): si alguno sí quedó guardado, la base pasa a ser lo que se envió en el último
  // de ellos; así mergeLocal solo agrega lo registrado después y nada se suma dos veces.
  function usarEnviado(o, srv) {
    const lista = Array.isArray(o._enviado) ? o._enviado : o._enviado ? [o._enviado] : [];
    const llego = Array.isArray(srv._envio) ? lista.filter((x) => srv._envio.includes(x.id)).pop() : null;
    if (llego) o._base = llego.snap;
    delete o._enviado;
  }
  function scheduleSync(o, delay = 500) {
    pendingSync.add(o.id);
    o._rev = (o._rev || 0) + 1;
    keepPending();
    clearTimeout(syncTimers.get(o.id));
    syncTimers.set(o.id, setTimeout(() => syncDoc(o.id), delay));
  }
  // Une los cambios propios (respecto de la base) con la versión más nueva del servidor.
  function mergeLocal(srv, mine) {
    const d = normDoc(JSON.parse(JSON.stringify(srv)));
    const base = mine._base || { counts: {}, extras: [] };
    const lc = mine.counts || {}, bc = base.counts || {}, fij = mine._fijado || {};
    const pisados = [];
    for (const id of new Set([...Object.keys(lc), ...Object.keys(bc)])) {
      const delta = (lc[id] || 0) - (bc[id] || 0);
      if (!delta) continue;
      // Total escrito a mano: queda ese total. Si otra tablet también lo cambió, se avisa (no se suman las dos).
      if (fij[id]) { if ((d.counts[id] || 0) !== (bc[id] || 0)) pisados.push(id); if (lc[id]) d.counts[id] = lc[id]; else delete d.counts[id]; continue; }
      const n = Math.max(0, (d.counts[id] || 0) + delta); if (n) d.counts[id] = n; else delete d.counts[id];
    }
    const bx = new Map((base.extras || []).map((x) => [x.id, x.cantidad || 0]));
    d.extras = d.extras || [];
    for (const x of mine.extras || []) {
      const delta = (x.cantidad || 0) - (bx.get(x.id) || 0);
      const sx = d.extras.find((y) => y.id === x.id);
      if (sx) {
        if (delta && fij['x:' + x.id]) { if ((sx.cantidad || 0) !== (bx.get(x.id) || 0)) pisados.push('x:' + x.id); sx.cantidad = x.cantidad || 0; }
        else if (delta) sx.cantidad = Math.max(0, (sx.cantidad || 0) + delta);
      } else if (!bx.has(x.id)) d.extras.push(x);
    }
    // Agregados que esta tablet dejó en 0 (se quitan de su lista): se descuenta lo que tenía; si fue un total escrito, se quita.
    const mios = new Set((mine.extras || []).map((x) => x.id));
    for (const [xid, antes] of bx) {
      if (mios.has(xid) || !antes) continue;
      const sx = d.extras.find((y) => y.id === xid);
      if (!sx) continue;
      if (fij['x:' + xid]) { if ((sx.cantidad || 0) !== antes) pisados.push('x:' + xid); sx.cantidad = 0; }
      else sx.cantidad = Math.max(0, (sx.cantidad || 0) - antes);
    }
    d.extras = d.extras.filter((x) => (x.cantidad || 0) > 0);
    if (pisados.length) {
      d._fijado = { ...fij };
      const nom = (id) => (id.startsWith('x:') ? ((d.extras.find((x) => 'x:' + x.id === id) || {}).producto || 'un agregado') : ((d.items || []).find((i) => i.id === id) || {}).producto || 'un producto');
      setTimeout(() => flash(`${ic('alert')}<span>Otra tablet también cambió ${esc(pisados.slice(0, 3).map(nom).join(', '))}${pisados.length > 3 ? ` y ${pisados.length - 3} más` : ''}: quedó el total que escribiste aquí.</span>`, 'warn'), 0);
    } else if (Object.keys(fij).length) d._fijado = { ...fij };
    d.evid = { ...(mine.evid || {}), ...(d.evid || {}) };
    if (mine.venc) d.venc = { ...(d.venc || {}), ...mine.venc };
    const tr = new Map([...(d.tramos || []), ...(mine.tramos || [])].map((t) => [(t.iniT || t.ini) + '|' + (t.por || ''), t]));
    d.tramos = [...tr.values()].sort((a, b) => a.ini - b.ini);
    // Las revisiones de una copia anterior a la reapertura ya no valen (el servidor las guardó como revisiones anteriores).
    if (!d.verifiedAt && (mine.reopened || 0) >= (srv.reopened || 0)) {
      for (const k of ['review', 'recount']) {
        const br = mine._baseRev ? mine._baseRev[k] || {} : null;
        d[k] = d[k] || {};
        // Una revisión que esta tablet no tocó desde el último guardado no pisa la del servidor (quizás otra QF la cambió).
        for (const [id, v] of Object.entries(mine[k] || {})) if (!br || !d[k][id] || JSON.stringify(v) !== JSON.stringify(br[id])) d[k][id] = v;
      }
    }
    if (!d.verifiedAt && mine.samples) { const ids = new Set((d.samples || []).map((x) => x.id)); d.samples = [...(d.samples || []), ...mine.samples.filter((x) => !ids.has(x.id))]; }
    d.log = mine.log || [];
    // Lo que esta tablet pidió y el servidor aún no tiene: finalizar, aprobar, reabrir o iniciar la revisión.
    // Si el servidor reabrió después de la copia de esta tablet, gana la reapertura: no se vuelve a cerrar ni a aprobar.
    const copiaVieja = (mine.reopened || 0) < (srv.reopened || 0);
    if (mine.finishedAt && !srv.finishedAt && !copiaVieja) d.finishedAt = mine.finishedAt;
    if (!mine.finishedAt && srv.finishedAt && (mine.reopened || 0) > (srv.reopened || 0)) {
      d.finishedAt = null; d.reopened = mine.reopened;
      ['verifiedAt', 'verifiedBy', 'obsCierre', 'revisionIni'].forEach((k) => delete d[k]);
      d.review = {}; d.recount = {};
    }
    if (mine.verifiedAt && !srv.verifiedAt && !copiaVieja) { d.verifiedAt = mine.verifiedAt; d.obsCierre = mine.obsCierre; }
    if (mine.revisionIni && !srv.revisionIni) d.revisionIni = mine.revisionIni;
    d._base = snapshot(srv); d._baseRev = snapRev(srv);
    return d;
  }
  function avisoReabierto() {
    info('El documento fue reabierto', 'Mientras contabas, este documento se reabrió en otro equipo, así que tu cierre no se aplicó. Lo que registraste sí quedó guardado. Ábrelo de nuevo y vuelve a finalizar cuando termines.');
  }
  const hayCambiosDeConteo = (o) => JSON.stringify(snapshot(o)) !== JSON.stringify(o._base || snapshot({}));
  // Devuelve true si el servidor guardó el documento.
  async function syncDoc(id) {
    const o = getOrder(id);
    if (!o || !SERVER || !me) return false;
    clearTimeout(syncTimers.get(id));
    const sentRev = o._rev || 0;
    const sent = snapshot(o), sentRev2 = snapRev(o);
    try {
      // Cada envío lleva un número; la copia del equipo lo recuerda junto con lo enviado (ver restorePending).
      const envio = uid() + uid();
      o._enviado = [...(o._enviado || []), { id: envio, snap: sent }].slice(-10);
      keepPending();
      // Lo que solo escribe el servidor (registro de quién contó, revisiones anteriores) no se reenvía: el envío no crece.
      const { registro, revisionesAnteriores, _envio, _envios, _fijado, ...cuerpo } = o; // eslint-disable-line no-unused-vars
      const r = await api('documentos.php?id=' + encodeURIComponent(id), { method: 'PUT', body: { version: o._version, documento: cuerpo, envio } });
      const d = r.documento;
      if (r.aviso === 'reabierto') avisoReabierto();
      // El servidor manda en estos campos (quién finalizó, aprobó, cuándo, etc.).
      SRV_FIELDS.forEach((k) => { if (k in d) o[k] = d[k]; else delete o[k]; });
      // Al reabrir, el servidor borra las revisiones: la tablet las borra igual.
      if (!d.review || !Object.keys(d.review).length) { if (o.review && Object.keys(o.review).length && !o.finishedAt) { o.review = {}; o.recount = {}; } }
      o._base = sent; o._baseRev = sentRev2;
      // Los totales escritos ya llegaron: se olvidan (salvo los que cambiaron mientras se guardaba).
      if (o._fijado) {
        for (const k of Object.keys(o._fijado)) {
          const ahora = k.startsWith('x:') ? ((o.extras || []).find((x) => 'x:' + x.id === k) || {}).cantidad : (o.counts || {})[k];
          const env = k.startsWith('x:') ? ((sent.extras || []).find((x) => 'x:' + x.id === k) || {}).cantidad : sent.counts[k];
          if ((ahora || 0) === (env || 0)) delete o._fijado[k];
        }
        if (!Object.keys(o._fijado).length) delete o._fijado;
      }
      delete o._enviado;
      if ((o._rev || 0) === sentRev) { pendingSync.delete(id); keepPending(); }
      else scheduleSync(o, 300); // hubo cambios mientras se guardaba
      return true;
    } catch (e) {
      if (e.status === 409 && e.data && e.data.documento) {
        const srv = e.data.documento;
        pendingSync.delete(id);
        if (srv.finishedAt && !o.finishedAt && hayCambiosDeConteo(o)) {
          // El conteo se cerró en otro equipo: lo último registrado aquí ya no se puede guardar.
          replaceDoc(srv);
          keepPending();
          if (!$('#view-count').hidden) { $('#view-count').hidden = true; openOrder(id); }
          info('El conteo ya fue cerrado', 'Otro equipo finalizó este conteo. Lo último que registraste aquí no se pudo guardar; si faltaba algo, avísale a la QF para que lo revise.');
          return false;
        }
        // Otro equipo guardó antes: se une lo de ambos y se vuelve a guardar.
        // Si nuestro envío anterior sí quedó guardado (la respuesta se perdió), se parte desde lo enviado.
        // Si esta tablet cerró sobre una copia de antes de una reapertura, el cierre no vale: se avisa.
        if (o.finishedAt && !srv.finishedAt && (o.reopened || 0) < (srv.reopened || 0)) avisoReabierto();
        usarEnviado(o, srv);
        const merged = mergeLocal(srv, o);
        replaceDoc(merged);
        const n = getOrder(id);
        if (n && (hayCambiosDeConteo(n) || !n.finishedAt !== !srv.finishedAt || !n.verifiedAt !== !srv.verifiedAt || n.revisionIni !== srv.revisionIni || JSON.stringify(n.review || {}) !== JSON.stringify(srv.review || {}))) return syncDoc(id);
        keepPending();
        return true;
      } else if (e.status === 409 && e.data && e.data.conflicto) {
        // Choque sin el documento actual: se conserva y se reintenta; la respuesta siguiente trae el documento y se
        // unen los cambios. Nunca se descarta lo contado por un choque.
        keepPending();
        syncTimers.set(id, setTimeout(() => syncDoc(id), 2000));
      } else if (e.offline) {
        setSyncState('Sin conexión: los cambios quedan guardados en este equipo y se enviarán al volver la señal.');
        syncTimers.set(id, setTimeout(() => syncDoc(id), 15000));
      } else if (!e.status || e.status >= 500 || e.status === 429) {
        // Falla del servidor (500/503, sobrecarga, reinicio) o tope de frecuencia (429): igual que sin señal, lo registrado se conserva y se reintenta.
        keepPending();
        setSyncState('El servidor no respondió bien: los cambios quedan guardados en este equipo y se reintentará en un momento.');
        syncTimers.set(id, setTimeout(() => syncDoc(id), 15000));
      } else if (e.status === 413) {
        // Demasiado grande para el servidor: no se descarta lo contado (queda en el equipo); hay que avisar al administrador.
        keepPending();
        setSyncState('El documento es demasiado grande para guardarlo: lo contado queda en este equipo.');
        info('No se pudo guardar', 'El documento quedó demasiado grande para el servidor. Lo que contaste sigue guardado en este equipo; avísale al administrador.');
      } else if (e.status !== 401) {
        pendingSync.delete(id);
        keepPending();
        info('No se guardó', esc(e.message));
      }
      return false;
    }
  }
  // Guarda ya (sin esperar) y dice si el servidor lo aceptó. Sin servidor, guarda en el equipo.
  async function commitNow() {
    if (!SERVER) { save(); return true; }
    pendingSync.add(current.id);
    current._rev = (current._rev || 0) + 1;
    return syncDoc(current.id);
  }
  // Lo pendiente de guardar se copia en el equipo: sobrevive a una recarga, a la sesión vencida o a la falta de señal.
  // Cada persona tiene su propio espacio (por usuario y documento): si otra entra en la misma tablet, no borra lo del anterior.
  let pendUid = null; // dueño de lo que hay en pendingSync
  const pendRetenidos = new Map(); // pendientes que no se pudieron recuperar todavía (se conservan tal cual)
  function leerPendientes() {
    let p = null;
    try { p = JSON.parse(localStorage.getItem(PEND_KEY)); } catch (e) { /* nada */ }
    if (!p || typeof p !== 'object') return {};
    if (p.uid && Array.isArray(p.docs)) return { [p.uid]: Object.fromEntries(p.docs.filter((d) => d && d.id).map((d) => [d.id, d])) }; // formato anterior
    return p.porUsuario && typeof p.porUsuario === 'object' ? p.porUsuario : {};
  }
  function keepPending() {
    if (!SERVER) return;
    const uid = pendUid || (me && me.id);
    if (!uid) return;
    try {
      const todos = leerPendientes();
      const docs = Object.fromEntries([...pendRetenidos.values(), ...[...pendingSync].map(getOrder).filter(Boolean)].map((d) => [d.id, d]));
      if (Object.keys(docs).length) todos[uid] = docs; else delete todos[uid];
      if (Object.keys(todos).length) localStorage.setItem(PEND_KEY, JSON.stringify({ porUsuario: todos }, (k, v) => (k === '_hay' ? undefined : v)));
      else localStorage.removeItem(PEND_KEY);
    } catch (e) { /* sin almacenamiento */ }
  }
  // Al entrar otra persona, lo pendiente del anterior ya quedó en su espacio: aquí se empieza de cero.
  function cambiarDuenoPendientes(uid) {
    if (pendUid && pendUid !== uid) { syncTimers.forEach((t) => clearTimeout(t)); syncTimers.clear(); pendingSync.clear(); pendRetenidos.clear(); }
    pendUid = uid;
  }
  // Al volver a entrar (el mismo usuario), se recuperan y se guardan los cambios pendientes.
  async function restorePending() {
    const mios = me ? leerPendientes()[me.id] : null;
    if (!mios || !Object.keys(mios).length) return;
    for (const mine of Object.values(mios)) {
      try {
        const srv = (await api('documentos.php?id=' + encodeURIComponent(mine.id))).documento;
        const i = db.orders.findIndex((x) => x.id === mine.id);
        // Si el último envío sí llegó (la tablet se recargó antes de la respuesta), se parte desde lo enviado: no se suma dos veces.
        usarEnviado(mine, srv);
        const merged = mergeLocal(srv, mine);
        if (i >= 0) db.orders[i] = merged; else db.orders.unshift(merged);
        pendRetenidos.delete(mine.id);
        pendingSync.add(merged.id);
        await syncDoc(merged.id);
      } catch (e) {
        // Si no se pudo, se conserva tal cual para la próxima vez (salvo que el documento ya no exista o no sea visible).
        if (e.status === 404 || e.status === 403) pendRetenidos.delete(mine.id); else pendRetenidos.set(mine.id, mine);
      }
    }
    keepPending();
  }
  async function flushSyncs() { await Promise.all([...pendingSync].map((id) => syncDoc(id))); }
  function setSyncState(msg) {
    if (msg) flash(`${ic('alert')}<span>${esc(msg)}</span>`, 'warn');
  }
  function replaceDoc(d) {
    d = normDoc(d);
    if (!d._base) setBase(d);
    const i = db.orders.findIndex((x) => x.id === d.id);
    if (i >= 0) db.orders[i] = d; else db.orders.unshift(d);
    if (current && current.id === d.id) {
      current = d;
      if (!$('#view-count').hidden) renderCount();
      else if (!$('#view-results').hidden) { renderSummary(); renderResultsTable(); }
      else if (!$('#view-order').hidden) openOrder(d.id);
    }
  }
  // Crea un documento nuevo (en el servidor o en el equipo).
  async function persistNewDoc(o) {
    if (!SERVER) { db.orders.push(o); save(); return o; }
    const r = await api('documentos.php', { method: 'POST', body: { documento: o } });
    const d = normDoc(r.documento);
    setBase(d);
    db.orders.unshift(d);
    return d;
  }
  // Defensa extra: los mapas por producto siempre como objetos.
  function normDoc(d) {
    ['counts', 'evid', 'review', 'recount', 'venc'].forEach((k) => { if (Array.isArray(d[k]) || (k in d && !d[k])) d[k] = {}; });
    ['extras', 'log', 'samples', 'tramos'].forEach((k) => { if (k in d && !Array.isArray(d[k])) d[k] = []; });
    // Cantidades siempre como número y fechas de vencimiento solo con forma aaaa-mm-dd (lo que se muestra en pantalla).
    const num = (v) => (Number.isFinite(+v) ? +v : 0);
    if (d.counts) for (const k of Object.keys(d.counts)) d.counts[k] = num(d.counts[k]);
    if (d.extras) d.extras = d.extras.filter((x) => x && typeof x === 'object').map((x) => ({ ...x, id: String(x.id ?? ''), cantidad: num(x.cantidad) }));
    if (d.venc) for (const k of Object.keys(d.venc)) if (!/^\d{4}-\d{2}-\d{2}$/.test(d.venc[k])) delete d.venc[k];
    if (d.tramos) d.tramos = d.tramos.filter((t) => t && typeof t === 'object').map((t) => ({ ...t, n: num(t.n), ...(t.pausaMin !== undefined ? { pausaMin: Math.min(30, Math.max(1, Math.round(num(t.pausaMin)) || 5)) } : {}) }));
    return d;
  }
  async function loadServerData() {
    const [c, d, a] = await Promise.all([api('catalogo.php'), api('documentos.php'), api('ajustes.php').catch(() => null)]);
    catalog = c.catalogo || { items: [] };
    if (a && a.ajustes) { setAjustes(a.ajustes, false); aplicarUsoMapa(); }
    // Colores: manda los que esta tablet asignó sin conexión (el servidor conserva el primero que llegó) y usa el mapa común.
    try {
      const cm = await api('colores.php');
      if (cm && cm.colores) {
        const pend = Object.entries(colorMap).filter(([k, v]) => !(k in cm.colores) && Number.isInteger(v)).slice(0, 2000);
        colorMap = cm.colores;
        if (pend.length) { try { colorMap = (await api('colores.php', { method: 'POST', body: { nuevos: Object.fromEntries(pend) } })).colores || colorMap; } catch (e) { pend.forEach(([k, v]) => { colorMap[k] = v; }); } }
        guardarColores();
      }
    } catch (e) { /* sin colores guardados */ }
    catIdx = null;
    db.orders = (d.documentos || []).map(normDoc);
  }

  // ---------- Navegación ----------
  let current = null; // pedido o inventario abierto
  let me = null; // usuario con sesión iniciada
  // Roles: admin (todo), qf (revisa y verifica desviaciones), auxiliar (solo cuenta, a ciegas).
  const role = () => (me ? (me.rol === 'sucursal' ? 'auxiliar' : me.rol) : null);
  const isAdmin = () => role() === 'admin';
  const isStaff = () => role() === 'admin' || role() === 'qf';
  const views = ['login', 'home', 'load', 'order', 'count', 'results', 'users', 'catalog', 'inv', 'log', 'precio', 'conting'];
  function show(view, title) {
    const prev = views.find((v) => !$('#view-' + v).hidden);
    if (prev !== view || (viewTimer && current && viewTimer.docId !== current.id)) {
      closeViewTimer();
      if (TIMED[view] && me) viewTimer = { view, t: Date.now(), docId: current ? current.id : null, doc: current ? current.nombre : null, sucursal: current ? current.sucursal : null };
    }
    views.forEach((v) => { $('#view-' + v).hidden = v !== view; });
    $('#title').textContent = title || '';
    if (view !== 'count') { stopScanner(); cerrarMapa(); }
    if (camPrecio && camPrecio.cfg.vista !== view) cerrarCamPrecio();
    window.scrollTo(0, 0);
    // Historial: el botón atrás del navegador (o el gesto de Android) vuelve a la pantalla anterior,
    // y al recargar se vuelve a la misma pantalla.
    if (me && view !== 'login') {
      const st = { view, docId: current ? current.id : null };
      const h = history.state || {};
      if (!navegando && (h.view !== st.view || h.docId !== st.docId)) history.pushState(st, '', location.pathname + location.search);
      try { sessionStorage.setItem(VISTA_KEY, JSON.stringify(st)); } catch (e) { /* sin almacenamiento */ }
    }
  }
  const VISTA_KEY = 'revision-vista';
  let navegando = false;
  // Abre una pantalla guardada en el historial (solo si la persona tiene permiso para verla).
  async function irA(st) {
    if (!me || !st || !st.view) return renderHome();
    navegando = true;
    try {
      const doc = st.docId && getOrder(st.docId);
      if (['order', 'count', 'results'].includes(st.view) && doc) {
        await openOrder(st.docId);
        if (!current) return;
        if (st.view === 'count' && !current.finishedAt) startCount();
        else if (st.view === 'results' && isStaff()) renderResults();
      } else if (st.view === 'log' && isStaff()) renderLog();
      else if (st.view === 'users' && isAdmin()) renderUsers();
      else if (st.view === 'catalog' && isAdmin()) renderCatalog();
      else if (st.view === 'precio') renderPrecio();
      else renderHome();
    } finally { navegando = false; }
  }
  window.addEventListener('popstate', (e) => {
    if (!me) return;
    if ($('#dlg').open) $('#dlg').close('');
    irA(e.state);
  });
  $('#btnHome').onclick = () => { if (me) renderHome(); };
  // Botones de subir archivo (label con input oculto): también se activan con Enter o Espacio.
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('label.btn[role=button]')) {
      const inp = e.target.querySelector('input[type=file]');
      if (inp) { e.preventDefault(); inp.click(); }
    }
  });

  // ---------- Bitácora ----------
  // Registra una acción del usuario actual. Nunca incluye contraseñas.
  // Con servidor, estas acciones las registra el propio servidor (no se duplican).
  const SERVER_LOGGED = new Set(['Inicio de sesión', 'Cierre de sesión', 'Inicio de sesión fallido', 'Inicio de sesión bloqueado', 'Configuró la app y creó el administrador',
    'Creó usuario', 'Editó usuario', 'Eliminó usuario', 'Cambió su contraseña', 'Cambió la contraseña de otro usuario', 'Vio la bitácora', 'Sesión cerrada por inactividad', 'Cambió los ajustes',
    'Intento de ver la bitácora']);
  const QUEUE_KEY = 'revision-bitacora-cola';
  let auditQueue = (() => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY)) || []; } catch (e) { return []; } })();
  let flushTimer = null;
  let auditLote = 200; // eventos por envío (baja a la mitad si el servidor responde 413)
  function audit(accion, extra = {}) {
    const o = extra.doc === undefined && current ? current : null;
    const e = Object.assign({
      usuarioId: me ? me.id : null, usuario: me ? me.usuario : (extra.usuario || null), nombre: me ? me.nombre : null, rol: me ? role() : null,
      accion, docId: o ? o.id : null, doc: o ? o.nombre : null, sucursal: o ? o.sucursal || null : null,
    }, extra);
    if (SERVER) {
      if (SERVER_LOGGED.has(accion) || !me) return;
      auditQueue.push({ ...e, ts: Date.now() });
      try { localStorage.setItem(QUEUE_KEY, JSON.stringify(auditQueue)); } catch (x) { /* sin almacenamiento */ }
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flushAudit, 1500);
      return;
    }
    if (window.Bitacora) Bitacora.log(e);
  }
  // Envía la bitácora pendiente; si no hay señal, queda en cola y se reintenta.
  async function flushAudit() {
    clearTimeout(flushTimer);
    if (!SERVER || !me || !auditQueue.length) return;
    // El servidor registra cada evento a nombre de quien tiene la sesión: por eso solo se envían
    // los eventos propios. Los de otra persona esperan a que ella vuelva a entrar en este equipo.
    const batch = auditQueue.filter((e) => e.usuarioId === me.id).slice(0, auditLote);
    if (!batch.length) return;
    try {
      await api('bitacora.php', { method: 'POST', body: { eventos: batch } });
      auditLote = 200;
      const sent = new Set(batch);
      auditQueue = auditQueue.filter((e) => !sent.has(e));
      try { localStorage.setItem(QUEUE_KEY, JSON.stringify(auditQueue)); } catch (x) { /* sin almacenamiento */ }
      if (auditQueue.some((e) => e.usuarioId === me.id)) flushTimer = setTimeout(flushAudit, 300);
    } catch (err) {
      if (err.status === 413 && batch.length > 1) {
        // Lote demasiado grande: se reintenta con la mitad (no se pierde nada).
        auditLote = Math.max(1, Math.floor(batch.length / 2));
        flushTimer = setTimeout(flushAudit, 300);
      } else if (err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status)) {
        // El servidor rechazó el lote (400, o un solo evento de más de 2 MB): reenviarlo para siempre trancaría lo que
        // viene detrás. Se descarta.
        const sent = new Set(batch);
        auditQueue = auditQueue.filter((e) => !sent.has(e));
        try { localStorage.setItem(QUEUE_KEY, JSON.stringify(auditQueue)); } catch (x) { /* sin almacenamiento */ }
        if (auditQueue.some((e) => e.usuarioId === me.id)) flushTimer = setTimeout(flushAudit, 300);
      } else if (err.status !== 401) flushTimer = setTimeout(flushAudit, 20000);
    }
  }
  // Tiempo en pantallas de trabajo (conteo y reporte): se registra al salir.
  let viewTimer = null;
  const TIMED = { count: 'Tiempo en conteo', results: 'Tiempo en reporte de desviaciones', log: 'Tiempo en bitácora' };
  function closeViewTimer() {
    if (!viewTimer) return;
    const seg = Math.round((Date.now() - viewTimer.t) / 1000);
    if (seg >= 2) audit(TIMED[viewTimer.view], { docId: viewTimer.docId, doc: viewTimer.doc, sucursal: viewTimer.sucursal, duracionSeg: seg });
    viewTimer = null;
  }
  window.addEventListener('pagehide', closeViewTimer);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      const v = viewTimer; closeViewTimer(); if (v) viewTimer = { ...v, t: Date.now(), paused: true };
      // Al minimizar o cerrar, se guarda lo pendiente de inmediato (y queda copia en el equipo).
      if (SERVER && pendingSync.size) { keepPending(); flushSyncs(); }
      if (SERVER) flushAudit();
    }
    else if (viewTimer && viewTimer.paused) viewTimer = { ...viewTimer, t: Date.now(), paused: false };
  });

  // ---------- Diálogo ----------
  function ask({ title, html = '', buttons = [{ label: 'Aceptar', value: 'ok', cls: 'primary' }] }) {
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = title;
    $('#dlgBody').innerHTML = html;
    $('#dlgActions').innerHTML = buttons.map((b) =>
      `<button class="btn ${b.cls || ''}" value="${esc(b.value)}">${esc(b.label)}</button>`).join('');
    return new Promise((resolve) => {
      // Pistola con el aviso abierto: escribe muy rápido (menos de ~35 ms por tecla) y termina con Enter.
      // Esa lectura no debe ir al campo del aviso ni aceptarlo: se saca del campo y queda en fila para contarse
      // al cerrar el aviso. Los campos marcados con data-scan="ok" (por ejemplo "Código de barras") sí la reciben.
      const pist = { buf: '', t0: 0, t: 0 };
      const onPistola = (e) => {
        if ($('#view-count').hidden || !current || current.finishedAt) return;
        const el = e.target;
        if (el && el.dataset && el.dataset.scan === 'ok') return;
        const ahora = e.timeStamp;
        if (e.key === 'Enter') {
          const v = pist.buf; pist.buf = '';
          if (!(v.length >= 6 && /\d{6,}/.test(v) && ahora - pist.t0 <= v.length * 35 + 80)) return;
          e.preventDefault(); e.stopImmediatePropagation();
          if (el && el.tagName === 'INPUT' && el.value.endsWith(v)) el.value = el.value.slice(0, -v.length);
          colaCodigos.push(v);
          beep(true);
          return;
        }
        if (e.key.length !== 1) return;
        if (ahora - pist.t > 60) { pist.buf = ''; pist.t0 = ahora; }
        pist.buf += e.key; pist.t = ahora;
      };
      document.addEventListener('keydown', onPistola, true);
      dlg.onclose = () => {
        document.removeEventListener('keydown', onPistola, true);
        const fields = {};
        dlg.querySelectorAll('#dlgBody [name]').forEach((el) => { if ((el.type === 'radio' || el.type === 'checkbox') && !el.checked) return; fields[el.name] = el.value; });
        resolve({ value: dlg.returnValue, fields });
        // Lecturas que llegaron con el aviso abierto y que nadie está procesando: se cuentan ahora.
        setTimeout(() => { if (!busy && colaCodigos.length && !$('#dlg').open) handleCode(colaCodigos.shift(), { enCola: true }); }, 0);
      };
      // Enter en un campo = botón principal (no el primer botón del formulario).
      const main = buttons.find((b) => b.cls === 'primary') || buttons[buttons.length - 1];
      dlg.onkeydown = (e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); dlg.close(main.value); }
      };
      dlg.returnValue = '';
      dlg.showModal();
      const first = dlg.querySelector('#dlgBody input');
      // Foco al primer campo, salvo que la persona ya esté escribiendo en otro campo del aviso.
      if (first) setTimeout(() => { const a = document.activeElement; if (!(dlg.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) first.focus(); }, 50);
    });
  }

  // =========================================================
  // INICIO
  // =========================================================
  // Con servidor, la lista trae solo un resumen (o._resumen): se usan sus totales.
  const nItems = (o) => (o._resumen ? o.n_items || 0 : o.items.length);
  function orderStatus(o) {
    const counted = o._resumen ? o.contados || 0 : o.items.filter((i) => (o.counts[i.id] || 0) > 0).length;
    if (o.finishedAt) {
      if (!isStaff()) return { counted, key: 'done', tag: '<span class="pill ok">Finalizado</span>', diffs: 0 };
      const d = o._resumen ? o.desviaciones || 0 : computeResults(o).filter((r) => r.dif !== 0).length;
      const tag = o.verifiedAt ? `<span class="pill ok">Aprobado${d ? ' · ' + d + ' dif.' : ''}</span>`
        : d ? `<span class="pill bad">${d} ${d === 1 ? 'desviación' : 'desviaciones'} · por verificar</span>` : '<span class="pill ok">Sin desviaciones</span>';
      return { counted, key: 'done', tag, diffs: d };
    }
    return { counted, key: counted ? 'counting' : 'new', tag: counted ? '<span class="pill warn">En conteo</span>' : '<span class="pill">Sin contar</span>', diffs: 0 };
  }

  let homeFetch = 0;
  function renderHome(refresh = true) {
    current = null;
    show('home');
    // Con servidor, se trae el estado actualizado (por ejemplo, conteos que terminó otro equipo).
    if (SERVER && refresh && me) {
      const k = ++homeFetch;
      flushSyncs().then(() => api('documentos.php')).then((d) => {
        if (k !== homeFetch || $('#view-home').hidden) return;
        db.orders = (d.documentos || []).map(normDoc);
        renderHome(false);
      }).catch(() => {});
    }
    $('#homeKicker').textContent = me ? rolName(role()) + ' · ' + me.nombre : 'Inicio';
    const st = db.orders.map(orderStatus);
    const open = st.filter((x) => x.key !== 'done').length;
    const done = st.filter((x) => x.key === 'done').length;
    const withDiffs = st.filter((x) => x.diffs > 0).length;
    const nInv = db.orders.filter((o) => o.tipo === 'inventario').length;
    $('#homeStats').innerHTML = !isStaff() ? `
      <div class="kpi"><div class="l">Por contar</div><div class="v">${st.filter((x) => x.key === 'new').length}</div><div class="s">sin empezar</div></div>
      <div class="kpi"><div class="l">En conteo</div><div class="v">${st.filter((x) => x.key === 'counting').length}</div><div class="s">empezados</div></div>
      <div class="kpi ok"><div class="l">Finalizados</div><div class="v">${done}</div><div class="s">entregados a la QF</div></div>` : `
      <div class="kpi"><div class="l">Documentos</div><div class="v">${db.orders.length}</div><div class="s">${db.orders.length - nInv} pedidos · ${nInv} inventarios</div></div>
      <div class="kpi"><div class="l">En revisión</div><div class="v">${open}</div><div class="s">abiertos</div></div>
      <div class="kpi ok"><div class="l">Cerrados</div><div class="v">${done}</div><div class="s">conteos terminados</div></div>
      <div class="kpi ${withDiffs ? 'bad' : ''}"><div class="l">Por verificar</div><div class="v">${db.orders.filter((o) => o.finishedAt && !o.verifiedAt && orderStatus(o).diffs).length}</div><div class="s">${withDiffs} con desviaciones</div></div>`;

    const list = $('#orderList');
    if (!db.orders.length) {
      list.innerHTML = `<div class="empty">Todavía no hay pedidos ni inventarios. ${isAdmin() ? 'Usa <b>Nuevo pedido</b> o <b>Nuevo inventario</b>, o abre el enlace o archivo que te enviaron.' : isStaff() ? 'Para tomar inventario, descarga de SPOS el reporte de inventario en PDF y usa <b>Nuevo inventario</b>.' : 'Cuando la QF cargue un inventario o llegue un pedido, aparecerá aquí.'}
        ${isAdmin() ? `<div class="actions" style="justify-content:center;margin-top:14px;flex-wrap:wrap"><button class="btn primary" id="btnDemoFull">${ic('box')} Cargar ejemplo (Cefalmin y Naproxeno)</button><button class="btn" id="btnDemo">${ic('box')} Cargar pedido de ejemplo</button></div>
          <p class="small muted center" style="margin-top:8px">El ejemplo con Cefalmin y Naproxeno carga el maestro con costos, un inventario de CL0099 CENTRO y un pedido, listos para escanear.</p>` : ''}</div>`;
      // Con servidor, los ejemplos quedan en la base real: se pide confirmar.
      const okDemo = async () => !SERVER || window.REVISION_DEMO || (await ask({ title: '¿Cargar datos de ejemplo?',
        html: '<p>Se crearán documentos <b>ficticios</b> en el sistema real (sucursal CL0099 CENTRO), visibles para el administrador y para esa sucursal. Úsalo solo para probar; después puedes eliminarlos.</p>',
        buttons: [{ label: 'Cancelar', value: '' }, { label: 'Sí, cargar ejemplo', value: 'ok', cls: 'primary' }] })).value === 'ok';
      if ($('#btnDemoFull')) $('#btnDemoFull').onclick = async () => {
        if (!(await okDemo())) return;
        const before = db.orders.length;
        createDemo();
        const nuevos = db.orders.slice(before);
        if (SERVER) {
          db.orders = db.orders.slice(0, before);
          try { for (const o of nuevos) await persistNewDoc(o); } catch (e) { return info('No se pudo crear', esc(e.message)); }
        }
        audit('Cargó datos de ejemplo', { detalle: 'maestro, inventario y pedido con Cefalmin y Naproxeno' });
        renderHome(true);
      };
      if ($('#btnDemo')) $('#btnDemo').onclick = async () => {
        if (!(await okDemo())) return;
        let o = createSamplePedido();
        if (SERVER) {
          db.orders = db.orders.filter((x) => x !== o);
          try { o = await persistNewDoc(o); } catch (e) { return info('No se pudo crear', esc(e.message)); }
        }
        openOrder(o.id);
      };
      return;
    }
    list.innerHTML = `<div class="table-wrap"><table class="orders">
      <thead><tr><th>Documento</th><th>Sucursal</th><th>Avance</th><th>Estado</th><th class="num">Fecha</th></tr></thead>
      <tbody>${db.orders.slice().sort((a, b) => b.creado - a.creado).map((o) => {
        const x = orderStatus(o);
        // A ciegas, el auxiliar no ve cuántos productos trae la guía.
        const oculto = !isStaff() && ciegoDoc(o);
        const pct = o.finishedAt ? 100 : oculto ? 0 : (nItems(o) ? Math.round((x.counted / nItems(o)) * 100) : 0);
        return `<tr class="click" data-id="${esc(o.id)}">
          <td><b>${esc(o.nombre || T(o).Doc)}</b><div class="sub"><span class="pill type">${T(o).Doc}</span> ${oculto ? 'recepción a ciegas' : nItems(o).toLocaleString('es-CL') + ' productos'}${o.contadoPor ? ' · contó ' + esc(o.contadoPor) : ''}</div></td>
          <td class="c-branch">${esc(o.sucursal || '—')}</td>
          <td class="c-progress"><span class="sub">${o.finishedAt ? 'Cerrado' : oculto ? (x.counted ? 'en curso' : 'sin empezar') : `${x.counted.toLocaleString('es-CL')} de ${nItems(o).toLocaleString('es-CL')}`}</span><div class="mini-bar"><span style="width:${pct}%"></span></div></td>
          <td class="c-state">${x.tag}</td>
          <td class="num c-date sub">${fmtDate(o.finishedAt || o.creado)}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    list.querySelectorAll('tr[data-id]').forEach((r) => { r.onclick = () => openOrder(r.dataset.id); });
  }

  // Pedido de ejemplo para probar la app sin preparar archivos.
  // Demo: maestro con costos, un inventario de la sucursal (como el reporte de SPOS) y un pedido que llega.
  // Productos y códigos ficticios (EAN-13 válidos, para poder imprimirlos y escanearlos).
  const DEMO_SUC = 'CL0099 CENTRO';
  const DEMO_PROD = [
    // material, nombre, categoría, EAN, costo, existencia según sistema
    ['100990', 'CEFALMIN COMPRIMIDOS X20', 'MEDICAMENTOS', '7800038041210', 3990, 24],
    ['100995', 'NAPROXENO COMPRIMIDOS', 'MEDICAMENTOS', '7800007176394', 2490, 15],
    ['100871', 'ATORVASTATINA 20 MG X30 COMP', 'MEDICAMENTOS', '7801234500037', 8990, 12],
    ['100872', 'LOSARTAN 50 MG X30 COMP', 'MEDICAMENTOS', '7801234500044', 3290, 25],
    ['101302', 'PARACETAMOL 500 MG X16 COMP', 'MEDICAMENTOS', '7801234500099', 990, 30],
    ['100246', 'ENOXAPARINA 40 MG JERINGA X2', 'REFRIGERADOS', '7801234500020', 21500, 8],
    ['100245', 'INSULINA GLARGINA 100 UI/ML LAPICERA', 'REFRIGERADOS', '7801234500013', 38900, 6],
    ['101455', 'OMEPRAZOL 20 MG X28 CAPS', 'DIGESTIVO', '7801234500112', 1890, 10],
    ['102010', 'VITAMINA C 1 G X10 EFERV', 'SUPLEMENTOS', '7801234500136', 2290, 22],
    ['103001', 'ALCOHOL GEL 250 ML', 'CUIDADO PERSONAL', '7801234500167', 1290, 35],
  ];
  // Pedido de ejemplo del botón "Cargar pedido de ejemplo" (app normal).
  function createSamplePedido() {
    const items = [
      ['7790001000011', 'Paracetamol 500 mg x 20 comp', 'L2405A', 2.5, 30, '2027-05-31'],
      ['7790001000028', 'Ibuprofeno 400 mg x 10 comp', 'IB7781', 3.1, 24, '2027-02-28'],
      ['7790001000028', 'Ibuprofeno 400 mg x 10 comp', 'IB7790', 3.1, 12, '2027-08-31'],
      ['7790001000035', 'Amoxicilina 500 mg x 12 caps', 'AMX330', 6.8, 15, '2026-12-31'],
      ['7790001000042', 'Omeprazol 20 mg x 14 caps', 'OM1120', 4.25, 20, '2027-03-31'],
      ['7790001000059', 'Alcohol en gel 250 ml', 'AG0915', 1.9, 40, '2028-01-31'],
    ].map(([codigo, producto, lote, precio, cantidad, vencimiento]) => ({ id: uid(), codigo, producto, lote, precio, cantidad, vencimiento }));
    const o = newOrder({ nombre: 'Pedido de ejemplo', sucursal: SERVER ? DEMO_SUC : 'Sucursal Centro', items });
    db.orders.push(o);
    if (!SERVER) save();
    return o;
  }
  function createDemo() {
    if (!(catalog.items || []).length) {
      setCatalog({ items: DEMO_PROD.map(([sku, nombre, grupo, ean, precio]) => ({ sku, nombre, ean, unidad: 'UN', grupo, precio, venta: Math.round(precio * 1.5 / 10) * 10 })), actualizado: Date.now(), archivo: 'maestro de ejemplo' });
    }
    const inv = newOrder({ tipo: 'inventario', nombre: `Inventario ${DEMO_SUC} (ejemplo)`, sucursal: DEMO_SUC, fechaSistema: new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago' }).format(Date.now()),
      items: DEMO_PROD.map(([sku, producto, categoria, codigo, precio, cantidad]) => ({ id: uid(), sku, codigo, producto, categoria, cantidad, lote: '', precio, vencimiento: '' })) });
    const ped = newOrder({ nombre: 'Pedido 4512 (ejemplo)', sucursal: DEMO_SUC, items: [
      ['7801234500099', 'PARACETAMOL 500 MG X16 COMP', 'P5521', 990, 30, '2027-05-31'],
      ['7800007176394', 'NAPROXENO COMPRIMIDOS', 'NX2501', 2490, 10, '2027-06-30'],
      ['7800038041210', 'CEFALMIN COMPRIMIDOS X20', 'CF2411', 3990, 12, '2027-01-31'],
      ['7801234500013', 'INSULINA GLARGINA 100 UI/ML LAPICERA', 'IN2409', 38900, 6, '2027-03-31'],
      ['7801234500112', 'OMEPRAZOL 20 MG X28 CAPS', 'O3302', 1890, 20, '2027-02-28'],
      ['7801234500167', 'ALCOHOL GEL 250 ML', 'AG0915', 1290, 40, '2028-01-31'],
    ].map(([codigo, producto, lote, precio, cantidad, vencimiento]) => ({ id: uid(), codigo, producto, lote, precio, cantidad, vencimiento })) });
    db.orders.push(inv, ped);
    if (!SERVER) save();
    return ped;
  }

  // Solo tema claro (estándar del proyecto). Se limpia la preferencia antigua de modo oscuro.
  try { localStorage.removeItem('revision-tema'); } catch (e) { /* sin almacenamiento */ }

  $('#btnNewOrder').onclick = () => { if (me) startLoad(); };
  $('#fileOpenOrder').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { importPayload(JSON.parse(await f.text()).pedido); }
    catch (err) { alert('El archivo no es un pedido válido.'); }
  };

  // =========================================================
  // CARGA (CENTRAL)
  // =========================================================
  let draft = [];
  let guiaInfo = null; // datos de la guía de despacho cargada (folio, fecha, referencia)
  function startLoad() {
    draft = []; guiaInfo = null;
    $('#orderName').value = '';
    $('#orderBranch').value = '';
    setLoadStatus('');
    renderPreview();
    show('load', 'Cargar pedido');
  }

  const HEADER_RULES = [
    ['vencimiento', /venc|expir|caduc|^f\.?v/],
    ['lote', /lote|batch/],
    ['cantidad', /cant|unidades|^und|qty|^uds/],
    ['precio', /precio|p\.?\s?unit|valor|costo|importe/],
    ['codigo', /cod|barra|ean|gtin|upc|sku/],
    ['producto', /producto|descrip|nombre|articulo|item|detalle/],
  ];
  function mapHeaders(row) {
    const map = {};
    row.forEach((h, idx) => {
      const n = normText(h);
      if (!n) return;
      for (const [key, re] of HEADER_RULES) {
        if (map[key] === undefined && re.test(n)) { map[key] = idx; break; }
      }
    });
    return map;
  }

  function rowsToItems(rows) {
    let hIdx = -1, map = null;
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const m = mapHeaders(rows[i]);
      if (m.producto !== undefined) { hIdx = i; map = m; break; }
    }
    if (!map) throw new Error('No encontré la columna "Producto". Revisa que la primera fila tenga los encabezados.');
    if (map.cantidad === undefined) throw new Error('No encontré la columna "Cantidad".');
    const items = [];
    for (const r of rows.slice(hIdx + 1)) {
      const producto = String(r[map.producto] ?? '').trim();
      if (!producto) continue;
      let venc = map.vencimiento !== undefined ? r[map.vencimiento] : '';
      if (venc instanceof Date) venc = venc.toISOString().slice(0, 10);
      items.push({
        codigo: map.codigo !== undefined ? String(r[map.codigo] ?? '').trim() : '',
        producto,
        lote: map.lote !== undefined ? String(r[map.lote] ?? '').trim() : '',
        precio: map.precio !== undefined ? parseNum(r[map.precio]) : 0,
        cantidad: parseNum(r[map.cantidad]),
        vencimiento: String(venc ?? '').trim(),
      });
    }
    return items;
  }

  // CSV / texto pegado (detecta ; , o tabulación)
  function parseDelimited(text) {
    const first = text.split(/\r?\n/).find((l) => l.trim()) || '';
    const counts = { '\t': first.split('\t').length, ';': first.split(';').length, ',': first.split(',').length };
    const d = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === d) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function addToDraft(items) {
    // Une filas repetidas (mismo código + lote + producto) sumando cantidades.
    for (const it of items) {
      const key = normCode(it.codigo) + '|' + normLote(it.lote) + '|' + normText(it.producto);
      const ex = !it.revisar && draft.find((d) => !d.revisar && normCode(d.codigo) + '|' + normLote(d.lote) + '|' + normText(d.producto) === key);
      if (ex) ex.cantidad += it.cantidad;
      else draft.push({ id: uid(), ...it });
    }
    renderPreview();
  }

  const isHeaderRow = (texts) => { const m = mapHeaders(texts); return m.producto !== undefined && m.cantidad !== undefined; };
  function bestFromTables(tables) {
    let best = [];
    for (const t of tables) { try { const it = rowsToItems(t); if (it.length > best.length) best = it; } catch (e) { /* tabla sin encabezados */ } }
    return best;
  }
  // Filas con posición (PDF o foto): primero intenta por encabezados; si no, lee línea por línea.
  function fromCellLines(cellLines) {
    const rows = Importar.alignToHeader(cellLines, isHeaderRow);
    let items = [];
    if (rows) { try { items = rowsToItems(rows); } catch (e) { /* sigue con lectura libre */ } }
    if (items.length) return { items, exact: true };
    return { items: Importar.looseItems(cellLines.map((cs) => cs.map((c) => c.t).join(' '))), exact: false };
  }

  function setLoadStatus(msg, kind = 'info') {
    const el = $('#loadStatus');
    el.className = 'load-status ' + kind;
    el.innerHTML = msg ? (kind === 'busy' ? '<span class="spinner"></span>' : ic(kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : kind === 'warn' ? 'alert' : 'file')) + `<span>${msg}</span>` : '';
    el.hidden = !msg;
  }

  const MAX_MB = 25;
  const tooBig = (f) => f.size > MAX_MB * 1024 * 1024;
  async function importFile(f, isPhoto = false) {
    if (tooBig(f)) throw new Error(`El archivo pesa más de ${MAX_MB} MB. Revisa que sea el correcto.`);
    const name = f.name.toLowerCase();
    let items = [], exact = true;
    setLoadStatus(`Leyendo ${esc(f.name)}…`, 'busy');
    if (/\.xml$/.test(name) || f.type === 'text/xml') {
      // El XML de Acepta viene en ISO-8859-1: se decodifica según lo que declara.
      const buf = await f.arrayBuffer();
      const head = new TextDecoder('latin1').decode(buf.slice(0, 200));
      const enc = /encoding="ISO-8859-1"/i.test(head) ? 'latin1' : 'utf-8';
      return cargarGuia(new TextDecoder(enc).decode(buf), f.name);
    } else if (/\.(csv|txt)$/.test(name)) {
      items = rowsToItems(parseDelimited(await f.text()));
    } else if (/\.(xlsx|xls)$/.test(name)) {
      const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true });
      items = rowsToItems(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }));
    } else if (/\.docx?$/.test(name)) {
      const w = await Importar.fromWord(f);
      items = bestFromTables(w.tables);
      if (!items.length) { items = Importar.looseItems(w.lines); exact = false; }
    } else if (/\.pdf$/.test(name)) {
      const pages = await Importar.fromPdfPages(f);
      if (Importar.esGuiaPDF(pages)) return cargarGuia(Importar.parseGuiaPDF(pages), f.name);
      ({ items, exact } = fromCellLines(pages.flat()));
    } else if (isPhoto || (f.type || '').startsWith('image/')) {
      setLoadStatus('Preparando el lector de fotos (la primera vez tarda un poco)…', 'busy');
      const lines = await Importar.fromImage(f, (p) => setLoadStatus(`Leyendo la foto… ${p}%`, 'busy'));
      ({ items } = fromCellLines(lines));
      exact = false;
    } else {
      throw new Error('Formato no reconocido. Usa Excel, CSV, Word (.docx), PDF o una foto.');
    }
    if (!items.length) throw new Error('No encontré productos. Revisa que el documento tenga una tabla con columnas Producto y Cantidad, o agrégalos a mano.');
    if (!exact) items.forEach((i) => {
      i.revisar = true;
      // Limpia lo típico de una lectura automática: códigos partidos o metidos en el nombre.
      if (/^[\d\s.,]{8,}$/.test(i.codigo)) i.codigo = i.codigo.replace(/\D/g, '');
      const m = !i.codigo && i.producto.match(/^\|?\s*(\d[\d\s]{7,17}\d)[\s,.;:|]+(.+)$/);
      if (m) { i.codigo = m[1].replace(/\s/g, ''); i.producto = m[2]; }
      i.producto = i.producto.replace(/^[\s|,.;:\-]+|[\s|,.;:\-]+$/g, '');
      i.lote = String(i.lote || '').replace(/[|,;]/g, '').trim();
    });
    addToDraft(items);
    if (!$('#orderName').value && !isPhoto) $('#orderName').value = f.name.replace(/\.[^.]+$/, '');
    setLoadStatus(exact ? `${items.length} productos cargados de ${esc(f.name)}.`
      : `${items.length} productos leídos de ${isPhoto ? 'la foto' : esc(f.name)}. Revisa las filas marcadas en amarillo y corrige lo que haga falta antes de guardar.`, exact ? 'ok' : 'warn');
  }

  // ---------- Guía de despacho electrónica (DTE 52) ----------
  const guiaYaCargada = (folio) => folio && db.orders.find((o) => o.tipo !== 'inventario' && (o.guia === folio || o.nombre === 'Guía ' + folio));
  // Productos de la guía con el código de barras del maestro (la guía trae el material, no el EAN).
  function itemsDeGuia(g) {
    return g.items.map((i) => {
      const cat = catalogFind(normCode(i.sku));
      return { sku: i.sku, codigo: cat && cat.ean ? cat.ean : '', producto: i.producto, lote: i.lote, vencimiento: i.vencimiento,
        cantidad: i.cantidad, precio: i.precio, ...(cat && cat.grupo ? { categoria: cat.grupo } : {}), ...(cat ? {} : { fueraCatalogo: true }) };
    });
  }
  // `fuente` = el XML (texto) o la guía ya leída desde su PDF.
  function cargarGuia(fuente, origen) {
    const g = typeof fuente === 'string' ? Importar.parseGuiaDTE(fuente) : fuente;
    if (!g.folio) throw new Error('No encontré el número (folio) de la guía de despacho.');
    if (!g.items.length) throw new Error('La guía no trae productos.');
    const dup = guiaYaCargada(g.folio);
    draft = []; guiaInfo = { folio: g.folio, fecha: g.fecha, referencia: g.referencia };
    const items = itemsDeGuia(g);
    addToDraft(items);
    $('#orderName').value = 'Guía ' + g.folio;
    if (g.sucursal) $('#orderBranch').value = g.sucursal;
    const sinEan = items.filter((i) => !i.codigo).length;
    setLoadStatus(`Guía de despacho <b>${esc(g.folio)}</b> del ${esc(g.fecha)} para <b>${esc(g.sucursal || 'sucursal sin código')}</b>: ${items.length} productos con lote y vencimiento.`
      + (sinEan ? ` ${sinEan === 1 ? '1 producto no está en el maestro (sin código de barras): se cuenta buscándolo' : sinEan + ' productos no están en el maestro (sin código de barras): se cuentan buscándolos'} por nombre.` : ' Todos tienen código de barras del maestro.')
      + (dup ? ` <b>Ojo:</b> ya existe un pedido con esta guía (${esc(dup.nombre)}).` : ''), dup || sinEan ? 'warn' : 'ok');
    audit('Leyó guía de despacho', { doc: null, detalle: `folio ${g.folio} · ${g.sucursal} · ${items.length} productos · ${origen}` });
  }
  async function descargarGuia(url) {
    if (!SERVER) throw new Error('Sin servidor la app no puede descargar desde Acepta. Abre el enlace, toca "XML", guarda el archivo y súbelo con "Subir archivo".');
    return (await api('guia.php', { method: 'POST', body: { url } })).xml;
  }
  $('#btnGuia').onclick = async () => {
    const r = await ask({ title: 'Guía de despacho',
      html: `<p class="small muted">Pega el <b>enlace</b> de la guía (el de Acepta) o la <b>lista de guías</b> copiada del portal, con sus encabezados. Con una lista se crea un pedido por guía, cada uno para su sucursal.</p>
        <label>Enlace o lista<textarea name="txt" rows="6" placeholder="https://….acepta.com/v01/…"></textarea></label>
        ${SERVER ? '' : '<p class="small muted">Sin servidor no se puede descargar desde Acepta: abre la guía, toca "XML", guarda el archivo y súbelo con "Subir archivo".</p>'}`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Cargar', value: 'ok', cls: 'primary' }] });
    if (r.value !== 'ok') return;
    const lista = Importar.parseListaGuias(r.fields.txt || '');
    if (!lista.length) return setLoadStatus('No encontré enlaces de Acepta en lo que pegaste.', 'err');
    if (lista.length === 1) {
      setLoadStatus('Descargando la guía desde Acepta…', 'busy');
      try { cargarGuia(await descargarGuia(lista[0].url), 'enlace'); } catch (e) { setLoadStatus(esc(e.message), 'err'); }
      return;
    }
    await crearPedidosDesdeGuias(lista);
  };
  // Varias guías: un pedido por guía, para la sucursal que dice cada una. Las ya cargadas se saltan.
  async function crearPedidosDesdeGuias(lista) {
    const ok = [], saltadas = [], errores = [];
    for (let k = 0; k < lista.length; k++) {
      const x = lista[k];
      setLoadStatus(`Cargando guías: ${k + 1} de ${lista.length}${x.folio ? ' (folio ' + esc(x.folio) + ')' : ''}…`, 'busy');
      if (x.folio && guiaYaCargada(x.folio)) { saltadas.push(x.folio); continue; }
      try {
        const g = Importar.parseGuiaDTE(await descargarGuia(x.url));
        if (guiaYaCargada(g.folio)) { saltadas.push(g.folio); continue; }
        const o = newOrder({ nombre: 'Guía ' + g.folio, sucursal: g.sucursal || x.sucursal, fechaSistema: g.fecha, items: itemsDeGuia(g).map((i) => ({ id: uid(), ...i })) });
        o.guia = g.folio;
        const saved = await persistNewDoc(o);
        audit('Creó pedido', { docId: saved.id, doc: saved.nombre, sucursal: saved.sucursal || null, detalle: `guía de despacho ${g.folio} · ${saved.items.length} productos` });
        ok.push(`${g.folio} → ${g.sucursal}`);
      } catch (e) { errores.push(`${x.folio || x.url.slice(0, 40)}: ${e.message}`); }
    }
    setLoadStatus(`${ok.length} pedidos creados desde guías de despacho${saltadas.length ? `, ${saltadas.length} ya estaban cargadas` : ''}${errores.length ? `, ${errores.length} con error` : ''}.`, errores.length ? 'warn' : 'ok');
    await ask({ title: 'Guías de despacho cargadas', buttons: [{ label: 'Aceptar', value: 'ok', cls: 'primary' }], html: `<p><b>${ok.length}</b> pedidos creados, cada uno para su sucursal.</p>
      ${ok.length ? `<ul class="small">${ok.map((t) => `<li>Guía ${esc(t)}</li>`).join('')}</ul>` : ''}
      ${saltadas.length ? `<p class="small muted">Ya cargadas antes (no se repiten): ${saltadas.map(esc).join(', ')}.</p>` : ''}
      ${errores.length ? `<p class="small">Con error:</p><ul class="small">${errores.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}` });
    if (ok.length) renderHome();
  }

  $('#fileExcel').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await importFile(f); } catch (err) { setLoadStatus(esc(err.message), 'err'); }
  };
  $('#fileFoto').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await importFile(f, true); } catch (err) { setLoadStatus(esc(err.message), 'err'); }
  };

  // Plantilla en Excel con los encabezados y dos filas de ejemplo.
  $('#btnTemplate').onclick = () => {
    const rows = [
      ['Código', 'Producto', 'Lote', 'Precio', 'Cantidad', 'Vencimiento'],
      ['7790001000011', 'Paracetamol 500 mg x 20 comp', 'L2405A', 2.5, 30, '2027-05-31'],
      ['7790001000028', 'Ibuprofeno 400 mg x 10 comp', 'IB7781', 3.1, 24, '2027-02-28'],
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 16 }, { wch: 34 }, { wch: 10 }, { wch: 9 }, { wch: 10 }, { wch: 13 }];
    // Código como texto, para que Excel no lo convierta a 7,79E+12.
    for (let r = 1; r < rows.length; r++) { const cell = ws[XLSX.utils.encode_cell({ r, c: 0 })]; cell.t = 's'; cell.z = '@'; }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Pedido');
    XLSX.writeFile(wb, 'plantilla-pedido.xlsx');
  };

  $('#btnPaste').onclick = () => { $('#pasteBox').hidden = !$('#pasteBox').hidden; };
  $('#btnPasteApply').onclick = () => {
    try {
      const items = rowsToItems(parseDelimited($('#pasteArea').value));
      addToDraft(items);
      $('#pasteArea').value = '';
      $('#pasteBox').hidden = true;
      setLoadStatus(`${items.length} productos agregados.`, 'ok');
    } catch (err) { setLoadStatus(esc(err.message), 'err'); }
  };

  $('#manualForm').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    addToDraft([{
      codigo: f.get('codigo').trim(), producto: f.get('producto').trim(), lote: f.get('lote').trim(),
      precio: parseNum(f.get('precio')), cantidad: parseNum(f.get('cantidad')), vencimiento: f.get('vencimiento').trim(),
    }]);
    e.target.reset();
    e.target.querySelector('[name=codigo]').focus();
  };

  function renderPreview() {
    const el = $('#loadPreview');
    if (!draft.length) { el.innerHTML = '<p class="muted center">Aún no hay productos.</p>'; return; }
    const total = draft.reduce((s, i) => s + i.cantidad * i.precio, 0);
    const units = draft.reduce((s, i) => s + i.cantidad, 0);
    const toCheck = draft.filter((i) => i.revisar).length;
    const inp = (i, f, cls = '', mode = 'text') => `<input class="cell-in ${cls}" data-id="${esc(i.id)}" data-f="${f}" inputmode="${mode}" value="${esc(f === 'precio' ? (i.precio ? fmtMoney(i.precio) : '') : i[f])}" aria-label="${f}">`;
    el.innerHTML = `
      <div class="row-between"><p><b>${draft.length}</b> productos · <b>${units}</b> unidades · Total $ ${fmtMoney(total)}</p>
        ${toCheck ? `<span class="pill warn">${toCheck} por revisar</span>` : ''}</div>
      <p class="small muted">Puedes corregir cualquier dato tocándolo.</p>
      <div class="table-wrap"><table class="preview">
        <thead><tr><th>Código</th><th>Producto</th><th>Lote</th><th class="num">Precio</th><th class="num">Cant.</th><th></th></tr></thead>
        <tbody>${draft.map((i) => `<tr class="${i.revisar ? 'revisar' : ''}">
          <td>${inp(i, 'codigo', 'mono', 'numeric')}</td><td>${inp(i, 'producto', 'wide')}</td><td>${inp(i, 'lote', 'mono')}</td>
          <td>${inp(i, 'precio', 'num', 'decimal')}</td><td>${inp(i, 'cantidad', 'num', 'numeric')}</td>
          <td><button class="icon-btn row-del" data-del="${i.id}" title="Quitar" aria-label="Quitar">${ic('x')}</button></td></tr>`).join('')}
        </tbody></table></div>`;
    el.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = () => { draft = draft.filter((d) => d.id !== b.dataset.del); renderPreview(); };
    });
  }
  $('#loadPreview').addEventListener('change', (e) => {
    const t = e.target;
    if (!t.classList.contains('cell-in')) return;
    const it = draft.find((d) => d.id === t.dataset.id);
    if (!it) return;
    const f = t.dataset.f;
    it[f] = (f === 'precio' || f === 'cantidad') ? parseNum(t.value) : t.value.trim();
    delete it.revisar;
    renderPreview();
  });

  let guardando = false; // evita crear dos documentos con un doble clic
  $('#btnSaveOrder').onclick = async () => {
    if (guardando) return;
    if (!draft.length) return setLoadStatus('Agrega al menos un producto antes de guardar.', 'err');
    if (draft.some((i) => !i.producto || !(i.cantidad > 0))) return setLoadStatus('Hay productos sin nombre o sin cantidad. Corrígelos o quítalos antes de guardar.', 'err');
    const o = newOrder({
      nombre: $('#orderName').value.trim() || 'Pedido ' + hoy(),
      sucursal: $('#orderBranch').value.trim(),
      fechaSistema: guiaInfo ? guiaInfo.fecha : '',
      items: draft.map(({ revisar, ...i }) => i),
    });
    if (guiaInfo) o.guia = guiaInfo.folio;
    if (SERVER && !o.sucursal) { $('#orderBranch').focus(); return setLoadStatus('Escribe la sucursal de destino (por ejemplo CL0099 CENTRO): sin ella nadie en la sucursal verá el pedido.', 'err'); }
    let saved;
    guardando = true; $('#btnSaveOrder').disabled = true;
    try { saved = await persistNewDoc(o); } catch (e) { return setLoadStatus(esc(e.message), 'err'); }
    finally { guardando = false; $('#btnSaveOrder').disabled = false; }
    audit('Creó pedido', { docId: saved.id, doc: saved.nombre, sucursal: saved.sucursal || null, detalle: `${saved.items.length} productos` });
    openOrder(saved.id);
  };

  function newOrder({ id, nombre, sucursal, creado, items, origen = 'central', tipo = 'pedido', fechaSistema = '' }) {
    return { id: id || uid(), tipo, nombre, sucursal, fechaSistema, creado: creado || Date.now(), creadoPor: me ? me.nombre : '', origen, items,
      counts: {}, extras: [], evid: {}, log: [], finishedAt: null, reopened: 0 };
  }

  // =========================================================
  // PEDIDO: ENVÍO / IMPORTACIÓN
  // =========================================================
  async function openOrder(id) {
    // Con servidor, el detalle completo se pide al abrir el documento.
    const cached = getOrder(id);
    if (SERVER && cached && cached._resumen) {
      try { replaceDoc((await api('documentos.php?id=' + encodeURIComponent(id))).documento); }
      catch (e) { return info('No se pudo abrir', esc(e.message)); }
    }
    current = getOrder(id);
    if (!current) return renderHome();
    show('order', current.nombre);
    audit(`Abrió ${T(current).doc}`, { detalle: current.finishedAt ? 'finalizado' : 'abierto' });
    $('#orderTitle').textContent = current.nombre;
    $('#orderMeta').textContent = `${T(current).Doc}${current.sucursal ? ' · ' + current.sucursal : ''}${current.fechaSistema ? ' · ' + fechaDoc(current) : ''}${esCiego() ? ' · recepción a ciegas' : ` · ${current.items.length} productos`}`;
    $('#shareWhat').textContent = current.tipo === 'inventario' ? 'del sistema' : 'enviadas';
    const x = orderStatus(current);
    $('#orderProgress').textContent = current.finishedAt ? `Finalizado ${fmtDate(current.finishedAt)}${current.contadoPor ? ' · contó ' + current.contadoPor : ''}${current.verifiedAt ? ' · aprobado por ' + (current.verifiedBy || 'QF') : isStaff() ? ' · por verificar' : ' · en revisión de la QF'}`
      : esCiego() ? (x.counted ? 'Recepción a ciegas · en curso' : 'Recepción a ciegas · aún sin escanear')
      : x.counted ? `${x.counted} de ${current.items.length} productos contados` : 'Aún sin contar';
    $('#orderBar').style.width = (current.finishedAt ? 100 : esCiego() ? 0 : current.items.length ? (x.counted / current.items.length) * 100 : 0) + '%';
    $('#btnStartCount').innerHTML = ic('scan') + (current.finishedAt ? (isStaff() ? ' Reabrir conteo' : ' Conteo finalizado') : x.counted ? ' Seguir contando' : ' ' + T(current).contar);
    $('#btnShowResults').innerHTML = ic('chart') + (current.tipo === 'inventario' ? ' Reporte de desviaciones' : ' Ver diferencias');
    $('#shareInfo').textContent = '';
    // Eliminar: el administrador siempre; la QF, un inventario mal cargado mientras nadie ha contado.
    $('#dangerZone').hidden = !canDeleteDoc(current);
    $('#btnDeleteOrder').innerHTML = ic('trash') + ' Eliminar ' + T(current).doc;
  }
  function canDeleteDoc(o) {
    if (isAdmin()) return true;
    return role() === 'qf' && o.tipo === 'inventario' && !o.finishedAt && !Object.keys(o.counts || {}).length && !(o.extras || []).length;
  }
  // Fecha del documento: en un inventario, la del reporte de SPOS; en un pedido desde guía, la fecha de la guía.
  const fechaDoc = (o) => (o.fechaSistema ? (o.tipo === 'inventario' ? 'reporte al ' : o.guia ? 'guía del ' : 'fecha ') + o.fechaSistema : '');
  // Misma sucursal: compara el código (ej. CL0007) si ambos lo traen; si no, el texto completo.
  function sameBranch(a, b) {
    const n = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const code = (s) => (n(s).match(/\b[a-z]{2}\d{3,}\b/) || [])[0];
    if (!n(a) || !n(b)) return false;
    return code(a) && code(b) ? code(a) === code(b) : n(a) === n(b);
  }

  // El pedido viaja comprimido, así las cantidades no quedan a la vista.
  function exportPayload(o) {
    const data = { v: 1, id: o.id, n: o.nombre, s: o.sucursal, c: o.creado, t: o.tipo || 'pedido', f: o.fechaSistema || '',
      i: o.items.map((i) => [i.codigo, i.producto, i.lote, i.precio, i.cantidad, i.vencimiento, i.sku || '', i.categoria || '']) };
    return LZString.compressToEncodedURIComponent(JSON.stringify(data));
  }
  function importPayload(str) {
    const d = JSON.parse(LZString.decompressFromEncodedURIComponent(str));
    if (!d || d.v !== 1 || !Array.isArray(d.i)) throw new Error('inválido');
    // El enlace lo puede armar cualquiera: el id solo con letras, números, - y _ (si no, uno nuevo) y los textos como texto.
    d.id = /^[A-Za-z0-9_-]{1,40}$/.test(String(d.id)) ? String(d.id) : uid();
    ['n', 's', 'f', 't'].forEach((k) => { if (d[k] != null) d[k] = String(d[k]).slice(0, 200); });
    if (!['pedido', 'inventario'].includes(d.t)) d.t = 'pedido';
    const existing = getOrder(d.id);
    if (existing) { openOrder(existing.id); return; }
    const o = newOrder({ id: d.id, nombre: d.n, sucursal: d.s, creado: d.c, origen: 'recibido', tipo: d.t || 'pedido', fechaSistema: d.f || '',
      items: d.i.map(([codigo, producto, lote, precio, cantidad, vencimiento, sku, categoria]) =>
        ({ id: uid(), codigo, producto, lote, precio, cantidad, vencimiento, sku: sku || '', categoria: categoria || '' })) });
    if (SERVER) return info('Documento recibido', 'Con servidor, los pedidos e inventarios ya están en el sistema: búscalos en el inicio.');
    db.orders.push(o);
    save();
    audit(`Abrió ${T(o).doc} recibido`, { docId: o.id, doc: o.nombre, sucursal: o.sucursal || null, detalle: `${o.items.length} productos` });
    openOrder(o.id);
  }

  $('#btnShareLink').onclick = async () => {
    const url = location.origin + location.pathname + '#p=' + exportPayload(current);
    audit('Compartió enlace del documento');
    const text = `${T(current).Doc} "${current.nombre}" para contar:`;
    if (navigator.share) {
      try { await navigator.share({ title: current.nombre, text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); $('#shareInfo').textContent = 'Enlace copiado. Pégalo en WhatsApp o correo.'; }
    catch (e) { prompt('Copia este enlace:', url); }
    if (url.length > 60000) $('#shareInfo').textContent += ' (El pedido es grande; si el enlace no abre, usa “Descargar archivo”.)';
  };
  $('#btnDownloadOrder').onclick = () => {
    const blob = new Blob([JSON.stringify({ pedido: exportPayload(current) })], { type: 'application/json' });
    download(blob, safeName(current.nombre) + '.pedido');
    audit('Descargó archivo del documento');
  };
  $('#btnDeleteOrder').onclick = async () => {
    const estado = current.verifiedAt ? `aprobado por ${esc(current.verifiedBy || 'la QF')}` : current.finishedAt ? 'con el conteo terminado' : Object.keys(current.counts || {}).length ? 'con conteo en curso' : 'sin contar';
    const r = await ask({ title: `¿Eliminar este ${T(current).doc}?`,
      html: `<p><b>${esc(current.nombre)}</b>${current.sucursal ? ' · ' + esc(current.sucursal) : ''} · ${estado}.</p>
        <p>Se borrará también el conteo, las revisiones y sus fotos. <b>No se puede deshacer.</b> Lo que pasó queda en la bitácora.</p>
        ${current.verifiedAt ? '<label>Para confirmar, escribe ELIMINAR<input name="conf" autocomplete="off"></label>' : ''}`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Eliminar', value: 'del', cls: 'danger' }] });
    if (r.value !== 'del') return;
    if (current.verifiedAt && String(r.fields.conf || '').trim().toUpperCase() !== 'ELIMINAR') return info('No se eliminó', 'Para eliminar un documento aprobado escribe ELIMINAR.');
    if (SERVER) {
      try { await api('documentos.php?id=' + encodeURIComponent(current.id), { method: 'DELETE' }); }
      catch (e) { return info('No se eliminó', esc(e.message)); }
    }
    Object.values(current.evid || {}).forEach((ev) => ev.fotos.forEach((fid) => Fotos.del(fid)));
    audit(`Eliminó ${T(current).doc}`, { detalle: `${current.items.length} productos` });
    db.orders = db.orders.filter((o) => o.id !== current.id);
    save();
    renderHome();
  };
  $('#btnStartCount').onclick = () => startCount();
  $('#btnShowResults').onclick = async () => {
    // Un conteo abierto puede estar en manos del auxiliar: verlo no lo cierra.
    if (!current.finishedAt && isStaff()) {
      const x = orderStatus(current);
      const r = await ask({ title: 'El conteo todavía está abierto',
        html: `<p>Van <b>${x.counted}</b> de ${current.items.length} productos contados${(current.tramos || []).length ? `, el último registro fue a las ${hhmm(current.tramos[current.tramos.length - 1].fin)}` : ''}.</p>
          <p><b>Ver avance</b> muestra las diferencias hasta ahora sin cerrar nada: el auxiliar puede seguir contando.</p>
          <p><b>Cerrar el conteo</b> solo si ya se terminó de contar. Después nadie podrá cambiar las cantidades.</p>`,
        buttons: [{ label: 'Cancelar', value: '' }, { label: 'Cerrar el conteo', value: 'cerrar' }, { label: 'Ver avance', value: 'avance', cls: 'primary' }] });
      if (r.value === 'avance') { audit('Vio el avance de un conteo abierto'); return renderResults(); }
      if (r.value !== 'cerrar') return;
    }
    finishCount();
  };

  function checkHash() {
    const m = location.hash.match(/^#p=(.+)$/);
    if (!m) return false;
    if (!me) return false; // se procesa después de iniciar sesión
    history.replaceState(null, '', location.pathname + location.search);
    try { importPayload(m[1]); return true; }
    catch (e) { alert('El enlace del pedido está incompleto o dañado.'); return false; }
  }

  // =========================================================
  // EVIDENCIA: motivo, nota y fotos por producto
  // Las fotos se guardan en IndexedDB (más espacio que localStorage).
  // =========================================================
  const Fotos = (() => {
    let dbp;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('revision-fotos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('fotos');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (mode, fn) => {
      const d = await open();
      return new Promise((res, rej) => {
        const t = d.transaction('fotos', mode);
        const req = fn(t.objectStore('fotos'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    };
    return {
      put: (id, blob) => run('readwrite', (st) => st.put(blob, id)),
      get: (id) => run('readonly', (st) => st.get(id)),
      del: (id) => run('readwrite', (st) => st.delete(id)).catch(() => {}),
      clear: () => run('readwrite', (st) => st.clear()).catch(() => {}),
    };
  })();
  const photoUrls = new Map();
  // Foto desde el equipo; con servidor, si no está guardada aquí, se descarga (con permiso del servidor).
  async function getPhoto(id) {
    let blob = await Fotos.get(id).catch(() => null);
    if (!blob && SERVER) {
      try { blob = await api('evidencia.php?id=' + encodeURIComponent(id)); if (blob instanceof Blob) Fotos.put(id, blob).catch(() => {}); else blob = null; }
      catch (e) { blob = null; }
    }
    return blob;
  }
  // Quita una foto. Con servidor devuelve la promesa: si el servidor no deja borrarla (de otra persona, o propia de más
  // de 1 hora con el documento cerrado), rechaza con el error y quien llama la devuelve a su producto.
  function delPhoto(id) {
    Fotos.del(id);
    return SERVER ? api('evidencia.php?id=' + encodeURIComponent(id), { method: 'DELETE' }) : Promise.resolve();
  }
  async function photoUrl(id) {
    if (!photoUrls.has(id)) {
      const blob = await getPhoto(id);
      photoUrls.set(id, blob ? URL.createObjectURL(blob) : '');
    }
    return photoUrls.get(id);
  }
  function fillPhotos(root) {
    root.querySelectorAll('img[data-photo]:not([src])').forEach(async (img) => {
      const u = await photoUrl(img.dataset.photo);
      if (u) img.src = u; else img.closest('.thumb')?.remove();
    });
  }
  // Achica la foto (máx. 1280 px, JPEG) para que no ocupe tanto.
  async function compressImage(file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.72));
  }
  const evOf = (o, id) => (o.evid || {})[id];
  const MOTIVOS = ['Dañado', 'Vencido o por vencer', 'Lote distinto', 'No llegó', 'Llegó de más', 'Mal etiquetado', 'Otro'];

  async function openEvidence(id, titulo, onDone) {
    // Un documento aprobado queda cerrado: sus evidencias solo se pueden mirar.
    if (current.verifiedAt) {
      const ev = (current.evid || {})[id];
      if (ev && ev.fotos && ev.fotos.length) return viewPhoto(ev.fotos[0]);
      return info('Documento aprobado', 'Ya no se pueden agregar ni cambiar fotos o notas. Para corregir algo, un administrador debe reabrirlo.');
    }
    current.evid = current.evid || {};
    const ev = current.evid[id] || { motivo: '', nota: '', fotos: [] };
    let fotos = [...ev.fotos];
    const nuevas = [];
    const p = ask({ title: titulo,
      html: `<p class="small muted">Deja registro de lo que viste: motivo, una nota y fotos.</p>
        <label>Motivo<select name="motivo"><option value="">Sin motivo</option>${MOTIVOS.map((m) => `<option ${m === ev.motivo ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
        <label>Nota<textarea name="nota" rows="2" maxlength="1000" placeholder="Ej: caja aplastada, 3 unidades rotas">${esc(ev.nota)}</textarea></label>
        <div class="thumbs edit" id="evPhotos"></div>
        <div class="actions">
          <label class="btn sm" tabindex="0" role="button">${ic('camera')} Tomar foto<input type="file" accept="image/*" capture="environment" hidden id="evCam"></label>
          <label class="btn sm" tabindex="0" role="button">${ic('upload')} Subir de la galería<input type="file" accept="image/*" multiple hidden id="evGal"></label>
        </div>`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Guardar', value: 'ok', cls: 'primary' }] });
    const box = $('#evPhotos');
    const draw = () => {
      box.innerHTML = fotos.length ? fotos.map((fid) => `<span class="thumb"><img data-photo="${esc(fid)}" alt="Foto de evidencia">
        <button type="button" class="thumb-del" data-fdel="${fid}" aria-label="Quitar foto">${ic('x')}</button></span>`).join('')
        : '<span class="muted small">Sin fotos todavía.</span>';
      fillPhotos(box);
    };
    box.onclick = (e) => {
      const b = e.target.closest('[data-fdel]');
      if (b) { fotos = fotos.filter((x) => x !== b.dataset.fdel); draw(); }
    };
    const add = async (e) => {
      for (const f of e.target.files) {
        try {
          const blob = await compressImage(f);
          const fid = SERVER ? (await api('evidencia.php?doc=' + encodeURIComponent(current.id), { method: 'POST', raw: blob })).id : uid();
          await Fotos.put(fid, blob);
          nuevas.push(fid);
          fotos.push(fid);
        } catch (err) { flash(`${ic('alert')}<span>No se pudo guardar la foto.</span>`, 'err'); }
      }
      e.target.value = '';
      draw();
    };
    $('#evCam').onchange = add;
    $('#evGal').onchange = add;
    draw();
    const r = await p;
    if (r.value !== 'ok') { nuevas.forEach((fid) => delPhoto(fid).catch(() => {})); return; }
    const docId = current.id;
    ev.fotos.filter((fid) => !fotos.includes(fid)).forEach((fid) => delPhoto(fid).catch((err) => {
      // Solo si el servidor la negó (403). Sin señal o 5xx: el servidor la devuelve al guardar si no se puede borrar.
      if (!err || err.status !== 403) return;
      // Vuelve a su producto (igual que hará el servidor al guardar) y se avisa. Se busca el documento por su id:
      // la persona pudo cambiar de documento o la copia pudo reemplazarse al unir cambios de otra tablet.
      const d = getOrder(docId);
      if (d) {
        d.evid = d.evid || {};
        const e2 = d.evid[id] || (d.evid[id] = { motivo: '', nota: '', fotos: [] });
        if (!e2.fotos.includes(fid)) { e2.fotos.push(fid); scheduleSync(d); }
      }
      flash(`${ic('alert')}<span>${esc(err.message || 'No se pudo quitar la foto.')}</span>`, 'err');
      if (current && current.id === docId && !$('#view-count').hidden) renderCount();
    }));
    const next = { motivo: r.fields.motivo || '', nota: (r.fields.nota || '').trim(), fotos };
    if (!next.motivo && !next.nota && !fotos.length) delete current.evid[id];
    else current.evid[id] = next;
    audit('Registró evidencia', { detalle: `${next.motivo || 'sin motivo'}${next.nota ? ' · ' + next.nota : ''} · ${fotos.length} foto(s)`, producto: titulo });
    save();
    if (onDone) onDone();
  }

  function evButton(o, id, act) {
    const ev = evOf(o, id);
    const n = ev ? ev.fotos.length : 0;
    return `<button class="ev-btn ${ev ? 'on' : ''}" ${act}="evid" title="Foto o nota" aria-label="Agregar foto o nota">${ic('camera')}${n ? `<span>${n}</span>` : ''}</button>`;
  }

  async function viewPhoto(id) {
    const u = await photoUrl(id);
    if (u) ask({ title: 'Foto de evidencia', html: `<img class="ev-big" src="${u}" alt="Foto de evidencia">`, buttons: [{ label: 'Cerrar', value: '' }] });
  }

  // =========================================================
  // CONTEO (SUCURSAL)
  // =========================================================
  function startCount() {
    if (current.finishedAt) {
      if (!isStaff()) {
        info('Conteo finalizado', 'Este conteo ya fue entregado. Lo revisa la QF; si hay que recontar algo, te lo indicará.');
        return;
      }
      if (current.verifiedAt && !isAdmin()) {
        info(`${T(current).Doc} aprobado`, `Fue aprobado por ${esc(current.verifiedBy || 'la QF')}. Solo un administrador puede reabrirlo.`).then(() => renderResults());
        return;
      }
      ask({ title: 'Este conteo ya fue terminado',
        html: `<p>¿Quieres reabrirlo para corregir? Quedará registrado que se reabrió.</p>
          <p><b>Al reabrir se borran ${current.verifiedAt ? 'la aprobación, la observación del cierre y ' : ''}las revisiones hechas</b>: cuando se vuelva a cerrar, la QF deberá revisar de nuevo las diferencias.</p>`,
        buttons: [{ label: 'Ver diferencias', value: 'res' }, { label: current.verifiedAt ? 'Anular aprobación y reabrir' : 'Reabrir conteo', value: 'open', cls: current.verifiedAt ? 'danger' : 'primary' }] })
        .then(async (r) => {
          if (r.value === 'open') {
            const antes = JSON.parse(JSON.stringify(current));
            current.finishedAt = null;
            current.reopened = (current.reopened || 0) + 1;
            ['verifiedAt', 'verifiedBy', 'obsCierre', 'revisionIni', 'cerradoPor', 'recountBy'].forEach((k) => delete current[k]);
            current.review = {}; current.recount = {};
            if (!(await commitNow())) { Object.assign(current, antes); return; }
            audit('Reabrió conteo', { detalle: antes.verifiedAt ? 'anuló la aprobación' : null });
            startCount();
          } else if (r.value === 'res') renderResults();
        });
      return;
    }
    show('count', current.nombre);
    audit('Abrió conteo');
    $('#countKicker').textContent = [current.sucursal, current.tipo === 'inventario' && current.fechaSistema ? 'reporte al ' + current.fechaSistema : current.nombre].filter(Boolean).join(' · ');
    $('#countTitle').textContent = current.tipo === 'inventario' ? 'Conteo del inventario' : 'Conteo del pedido';
    $('#search').value = '';
    const cats = [...new Set(current.items.map((i) => i.categoria).filter(Boolean))].sort();
    const sel = $('#catFilter');
    sel.hidden = cats.length < 2;
    sel.innerHTML = '<option value="">Todas las categorías</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
    renderCount();
  }

  const qty = (item) => current.counts[item.id] || 0;

  function itemMatches(i, q) {
    if (!q) return true;
    const hay = i._hay || (i._hay = normText(`${i.producto} ${i.codigo} ${i.lote} ${i.sku || ''}`));
    return q.split(/\s+/).every((t) => hay.includes(t));
  }

  function renderCount() {
    if (current) aplicarColoresUI();
    // Al abrir un documento con los colores encendidos, se asignan los que falten (una vez por documento).
    if (coloresOn && current && coloresDoc !== current.id) { coloresDoc = current.id; asignarColores({ items: current.items.concat(current.extras) }).then(() => { if (current && $('#view-count') && !$('#view-count').hidden) renderCount(); }); }
    if (current) aplicarCiegoUI();
    if (esCiego()) { pintarCiego(); renderProgress(); return; }
    const q = normText($('#search').value);
    const onlyPending = $('#onlyPending').checked;
    const cat = $('#catFilter').hidden ? '' : $('#catFilter').value;
    const items = current.items.filter((i) => itemMatches(i, q) && (!onlyPending || !qty(i)) && (!cat || i.categoria === cat));
    items.sort((a, b) => COLLATOR.compare(a.producto, b.producto));
    countView = { items, shown: 0 };
    const list = $('#countList');
    if (!items.length) list.innerHTML = '<li class="muted center">No hay productos que coincidan.</li>';
    else { list.innerHTML = ''; showMoreCount(PAGE_FIRST); }
    renderExtras();
    renderProgress();
  }

  // Lista larga (inventarios de miles de productos): se dibuja por tandas a medida que se baja.
  const COLLATOR = new Intl.Collator('es', { sensitivity: 'base' });
  const PAGE_FIRST = 60, PAGE_MORE = 200;
  let countView = { items: [], shown: 0 };
  const moreObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver((en) => { if (en.some((e) => e.isIntersecting)) showMoreCount(PAGE_MORE); }, { rootMargin: '800px 0px' })
    : null;
  function showMoreCount(n) {
    const list = $('#countList');
    const { items } = countView;
    const from = countView.shown, to = Math.min(items.length, from + n);
    if (to <= from) return;
    list.querySelector('li.more')?.remove();
    list.insertAdjacentHTML('beforeend', items.slice(from, to).map(itemHtml).join('')
      + (to < items.length ? `<li class="more muted center"><button class="btn ghost" type="button" data-more>Mostrar más (${(items.length - to).toLocaleString('es')} restantes)</button></li>` : ''));
    countView.shown = to;
    const more = list.querySelector('li.more');
    if (more && moreObserver) { moreObserver.disconnect(); moreObserver.observe(more); }
  }
  // Asegura que un producto esté dibujado (por ejemplo, al escanearlo).
  function ensureRendered(id) {
    const idx = countView.items.findIndex((i) => i.id === id);
    if (idx >= countView.shown) showMoreCount(idx - countView.shown + 1);
  }

  // ---------- Colores (caja dividida) ----------
  // Al recibir, cada producto va a una división de color de la caja. El sistema reparte los productos parejo
  // entre los 6 colores y recuerda el color de cada uno para los próximos pedidos (con servidor, para todas las tablets).
  const COLORES = [
    { n: 'Verde', c: '#16a34a', t: '#fff' }, { n: 'Amarillo', c: '#facc15', t: '#1f2937' }, { n: 'Morado', c: '#7c3aed', t: '#fff' },
    { n: 'Azul', c: '#2563eb', t: '#fff' }, { n: 'Rojo', c: '#dc2626', t: '#fff' }, { n: 'Naranjo', c: '#ea580c', t: '#fff' },
  ];
  const COLOR_MAP_KEY = 'revision-colores', COLOR_ON_KEY = 'revision-colores-on';
  let colorMap = loadJSON(COLOR_MAP_KEY, {});
  let coloresOn = (() => { try { return localStorage.getItem(COLOR_ON_KEY) === '1'; } catch (e) { return false; } })();
  let coloresDoc = null;
  // Clave por producto: material, si no código de barras, si no el nombre (solo caracteres que el servidor acepta).
  const colorKey = (i) => (i.sku ? 'm:' + normCode(i.sku) : i.codigo ? 'c:' + normCode(i.codigo) : 'n:' + normText(i.producto).slice(0, 70)).replace(/[^\p{L}\p{N} :._\-\/]/gu, '_');
  const colorDe = (i) => { const v = colorMap[colorKey(i)]; return Number.isInteger(v) && COLORES[v] ? COLORES[v] : null; };
  function guardarColores() { try { localStorage.setItem(COLOR_MAP_KEY, JSON.stringify(colorMap)); } catch (e) { /* sin espacio */ } }
  // Productos sin color: al color con menos productos de este documento (empate: el primero), en orden alfabético.
  async function asignarColores(o) {
    const usados = COLORES.map(() => 0), nuevos = {};
    const vistos = new Set();
    for (const i of o.items) { const k = colorKey(i); if (vistos.has(k)) continue; vistos.add(k); const v = colorMap[k]; if (Number.isInteger(v) && usados[v] !== undefined) usados[v]++; }
    const faltan = [...new Map(o.items.filter((i) => !colorDe(i)).map((i) => [colorKey(i), i])).values()]
      .sort((a, b) => a.producto.localeCompare(b.producto, 'es'));
    for (const i of faltan) { const v = usados.indexOf(Math.min(...usados)); nuevos[colorKey(i)] = v; colorMap[colorKey(i)] = v; usados[v]++; }
    if (!Object.keys(nuevos).length) return;
    if (SERVER) {
      try { colorMap = (await api('colores.php', { method: 'POST', body: { nuevos } })).colores || colorMap; }
      catch (e) { /* sin conexión: quedan en esta tablet y se envían la próxima vez */ }
    }
    guardarColores();
  }
  let bannerTimer = null;
  function mostrarColor(item) {
    if (!coloresOn) return;
    const col = colorDe(item);
    if (!col) return;
    const el = $('#colorBanner');
    el.style.background = col.c; el.style.color = col.t;
    el.innerHTML = `<b>${col.n.toUpperCase()}</b><span>${esc(item.producto)}</span>`;
    el.hidden = false;
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }
  function aplicarColoresUI() {
    $('#colorOn').checked = coloresOn;
    $('#btnColorSum').hidden = !coloresOn;
  }
  $('#colorOn').onchange = async () => {
    coloresOn = $('#colorOn').checked;
    try { localStorage.setItem(COLOR_ON_KEY, coloresOn ? '1' : '0'); } catch (e) { /* sin espacio */ }
    aplicarColoresUI();
    if (coloresOn && current) { await asignarColores({ items: current.items.concat(current.extras) }); coloresDoc = current.id; audit('Activó colores para ordenar', { detalle: `${new Set(current.items.map(colorKey)).size} productos en ${COLORES.length} colores` }); }
    else if (!coloresOn && current) audit('Apagó colores para ordenar');
    renderCount();
  };
  $('#btnColorSum').onclick = () => {
    if (!current) return;
    const grupos = COLORES.map((c) => ({ c, filas: [] }));
    const vistos = new Map();
    // A ciegas solo entra lo escaneado; los agregados (fuera de la guía) también van a su división.
    for (const i of current.items.concat(current.extras)) {
      const n = i.cantidad !== undefined && !current.items.includes(i) ? i.cantidad : qty(i);
      if (esCiego() && !n) continue;
      const col = colorDe(i); if (!col) continue;
      const k = colorKey(i);
      if (vistos.has(k)) { vistos.get(k).n += n; continue; }
      const f = { nombre: i.producto, n }; vistos.set(k, f); grupos[COLORES.indexOf(col)].filas.push(f);
    }
    const html = grupos.filter((g) => g.filas.length).map((g) => {
      const filas = g.filas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
      const total = filas.reduce((s, f) => s + f.n, 0);
      return `<div class="grp-sum"><div class="grp-head" style="background:${g.c.c};color:${g.c.t}"><b>${g.c.n}</b><span>${filas.length} ${filas.length === 1 ? 'producto' : 'productos'} · ${total} unid. contadas</span></div>
        <ul>${filas.map((f) => `<li class="${f.n ? '' : 'muted'}"><span>${esc(f.nombre)}</span><b>${f.n ? esc(f.n) : '—'}</b></li>`).join('')}</ul></div>`;
    }).join('');
    ask({ title: 'Resumen por color', html: `<p class="small muted">Cada grupo es una división de la caja. "—" = todavía sin contar.</p>${html}`, buttons: [{ label: 'Cerrar', value: '', cls: 'primary' }] });
  };

  // ---------- Recepción a ciegas (ajuste del administrador) ----------
  // En un pedido abierto, quien recibe no ve qué trae la guía: la lista solo muestra lo escaneado (con lo que no
  // venía en la guía mezclado, sin marcarlo aparte), sin lote ni vencimiento esperados y sin avisos de lote distinto.
  // Rige para todos los que cuentan (también QF y admin); el detalle sale al terminar, en el reporte.
  function ciegoDoc(o) { return !!o && o.tipo !== 'inventario' && !o.finishedAt && ajustes.recepcion === 'ciega'; }
  function esCiego() { return ciegoDoc(current); }
  function revela() { return isStaff() && !esCiego(); } // avisos que comparan con lo esperado
  function aplicarCiegoUI() {
    const c = esCiego();
    $('#view-count').classList.toggle('ciego', c);
    $('#onlyPending').closest('label').hidden = c;
    if (c) $('#catFilter').hidden = true;
    $('#btnAddExtra').innerHTML = ic('plus') + (c ? ' Agregar a mano' : ' No está en la lista');
    $('#ciegoAviso').hidden = !c;
    $('#btnRackMap').hidden = c; // el mapa marca lo que no está en la guía: no se usa a ciegas
  }
  function extraLi(x, st) {
    const col = coloresOn ? colorDe(x) : null;
    return `<li class="item ${st ? 'extra' : 'extra-aux done'}${col ? ' con-color' : ''}" data-xid="${esc(x.id)}"${col ? ` style="--grp:${col.c}"` : ''}>
        <span class="st">${ic(st ? 'alert' : 'check')}</span>
        <div class="info"><div class="name">${col ? `<span class="grp-chip" style="background:${col.c};color:${col.t}">${col.n}</span> ` : ''}${esc(x.producto)}</div>
          <div class="meta">${[x.codigo && `<span class="mono">${esc(x.codigo)}</span>`, !esCiego() && x.lote && `Lote <b class="mono">${esc(x.lote)}</b>`, st && esc(x.motivo)].filter(Boolean).join(' · ')}</div></div>
        ${evButton(current, x.id, 'data-xact')}
        <div class="stepper">
          <button class="step" data-xact="dec" aria-label="Restar">${ic('minus')}</button>
          <input class="qty" type="number" min="0" value="${esc(x.cantidad)}" data-xact="set" aria-label="Cantidad">
          <button class="step" data-xact="inc" aria-label="Sumar">${ic('plus')}</button>
        </div></li>`;
  }
  // Lista a ciegas: lo escaneado (de la guía y fuera de ella) en una sola lista, por nombre.
  function pintarCiego() {
    const q = normText($('#search').value);
    const filas = current.items.filter((i) => qty(i) > 0 && itemMatches(i, q)).map((i) => ({ n: i.producto, h: itemHtml(i) }))
      .concat(current.extras.filter((x) => !q || normText(`${x.producto} ${x.codigo} ${x.lote}`).includes(q)).map((x) => ({ n: x.producto, h: extraLi(x, false) })))
      .sort((a, b) => COLLATOR.compare(a.n, b.n));
    countView = { items: [], shown: 0 };
    $('#countList').innerHTML = filas.length ? filas.map((f) => f.h).join('')
      : `<li class="muted center ciego-vacio">${q ? 'No hay productos escaneados que coincidan.' : 'Escanea los productos que llegaron. Aquí irá apareciendo lo que escanees.'}</li>`;
    $('#extrasBox').innerHTML = '';
  }

  function itemHtml(i) {
    const n = qty(i);
    const ciego = esCiego();
    const col = coloresOn ? colorDe(i) : null;
    const meta = ciego ? [i.codigo && `<span class="mono">${esc(i.codigo)}</span>`] : [
      i.sku && `<b class="mono">${esc(i.sku)}</b>`,
      i.codigo && `<span class="mono">${esc(i.codigo)}</span>`,
      !ciego && i.lote && `Lote <b class="mono">${esc(i.lote)}</b>`,
      i.categoria && `<span class="opt">${esc(i.categoria)}</span>`,
      !ciego && isStaff() && i.vencimiento && (daysTo(i.vencimiento) !== null && daysTo(i.vencimiento) <= VENC_DIAS ? `<b class="venc-soon">Vence ${esc(fmtDay(i.vencimiento))}</b>` : `<span class="opt">Vence ${esc(fmtDay(i.vencimiento))}</span>`),
      isStaff() && (current.venc || {})[i.id] && `<b class="venc-soon">Leído: vence ${esc(fmtDay(current.venc[i.id]))}</b>`,
      // El auxiliar cuenta a ciegas: nunca ve costos.
      i.precio && isStaff() && !ciego ? `<span class="opt">$ ${fmtMoney(i.precio)}</span>` : '',
    ].filter(Boolean).join('<span class="dot"> · </span>');
    return `<li class="item ${n ? 'done' : ''}${col ? ' con-color' : ''}" data-id="${esc(i.id)}"${col ? ` style="--grp:${col.c}"` : ''}>
      <span class="st">${ic('check')}</span>
      <div class="info"><div class="name">${col ? `<span class="grp-chip" style="background:${col.c};color:${col.t}">${col.n}</span> ` : ''}${esc(i.producto)}</div><div class="meta">${meta}</div></div>
      ${evButton(current, i.id, 'data-act')}
      <div class="stepper">
        <button class="step" data-act="dec" aria-label="Restar">${ic('minus')}</button>
        <input class="qty" type="number" inputmode="numeric" min="0" value="${n || ''}" placeholder="0" data-act="set" aria-label="Cantidad contada">
        <button class="step" data-act="inc" aria-label="Sumar">${ic('plus')}</button>
      </div>
    </li>`;
  }

  function renderProgress() {
    const total = current.items.length;
    const done = current.items.filter((i) => qty(i) > 0).length;
    const units = Object.values(current.counts).reduce((s, n) => s + n, 0) + current.extras.reduce((s, e) => s + e.cantidad, 0);
    if (esCiego()) {
      const n = done + current.extras.length;
      $('#progressBar').style.width = '0%';
      $('#progressText').textContent = `${n.toLocaleString('es')} ${n === 1 ? 'producto escaneado' : 'productos escaneados'} · ${units.toLocaleString('es')} unid.`;
      return;
    }
    $('#progressBar').style.width = (total ? (done / total) * 100 : 0) + '%';
    $('#progressText').textContent = `${done.toLocaleString('es')} de ${total.toLocaleString('es')} productos · ${units.toLocaleString('es')} unid.`;
  }

  function updateItemRow(item) {
    const li = $(`#countList li[data-id="${item.id}"]`);
    if (!li) return;
    const n = qty(item);
    li.classList.toggle('done', n > 0);
    const input = li.querySelector('.qty');
    if (document.activeElement !== input) input.value = n || '';
  }

  // ---------- Tramos de conteo y pausas ----------
  // Ajuste del administrador "pausaMin" (1 a 30, por defecto 5): hasta esos minutos sin registrar nada se considera
  // que se está contando (por ejemplo, contando a mano antes de digitar el total). Si pasan más, solo esos primeros
  // minutos cuentan como trabajo; el resto es pausa. Ej. con 3: 2 min sin registrar = contando; 10 min = 3 contando + 7 de pausa.
  // Cada tramo nuevo guarda el ajuste con que se midió (pausaMin), para que el reporte no cambie si después se modifica.
  const AJUSTES_KEY = 'revision-ajustes';
  // usoMapa: 'guia' = el mapa del rack (foto o AR) solo marca lo ya revisado para no pasar de nuevo; el conteo se hace con la pistola o el escáner.
  //          'contar' = además cuenta las cajas que ve y las suma al conteo al terminar.
  const AJUSTES_DEF = { pausaMin: 5, usoMapa: 'guia', recepcion: 'lista', aprobar: 'aviso' };
  let ajustes = Object.assign({}, AJUSTES_DEF, loadJSON(AJUSTES_KEY, {}));
  function setAjustes(a, guardarLocal = true) {
    const p = Math.round(+a.pausaMin);
    ajustes = { pausaMin: p >= 1 && p <= 30 ? p : AJUSTES_DEF.pausaMin, usoMapa: a.usoMapa === 'contar' ? 'contar' : 'guia', recepcion: a.recepcion === 'ciega' ? 'ciega' : 'lista', aprobar: a.aprobar === 'bloquear' ? 'bloquear' : 'aviso' };
    if (guardarLocal || SERVER) { try { localStorage.setItem(AJUSTES_KEY, JSON.stringify(ajustes)); } catch (e) { /* sin almacenamiento */ } }
  }
  const pausaMs = () => ajustes.pausaMin * 60000;
  function markActivity() {
    if (!current || current.finishedAt) return;
    const now = Date.now();
    lastActivity = now; // registrar algo (también con la cámara o la pistola) es actividad
    const t = current.tramos || (current.tramos = []);
    const last = t[t.length - 1];
    const L = pausaMs();
    if (last && now - last.fin <= L) { last.fin = now; last.n = (last.n || 0) + 1; return; }
    // Tras una pausa, los últimos L minutos antes de este registro se consideran contando este producto.
    const ini = last ? now - L : now;
    if (last) audit('Retomó el conteo tras una pausa', { detalle: `pausa de ${fmtDur(ini - last.fin)} · tramo ${t.length + 1}` });
    t.push({ ini, fin: now, n: 1, por: me ? me.nombre : '', pausaMin: ajustes.pausaMin });
  }
  // Regla con que se midió un conteo (los conteos antiguos no guardaban el ajuste: eran 5 min, sin tiempo de gracia).
  function reglaPausa(o) {
    const conAjuste = (o.tramos || []).find((x) => x && x.pausaMin);
    return conAjuste ? { min: conAjuste.pausaMin, gracia: true } : { min: 5, gracia: false };
  }
  function tiempoConteo(o) {
    const t = (o.tramos || []).filter((x) => x && x.ini).sort((a, b) => a.ini - b.ini);
    if (!t.length) return null;
    // Tramos que se cruzan (dos personas a la vez, o un conteo sin conexión): el tiempo compartido cuenta una vez y
    // no hay pausa negativa.
    let finMax = t[0].fin, activo = t[0].fin - t[0].ini;
    const pausaDesde = [];
    const pausas = t.slice(1).map((x) => {
      pausaDesde.push(finMax);
      const p = Math.max(0, x.ini - finMax);
      activo += Math.max(0, x.fin - Math.max(x.ini, finMax));
      finMax = Math.max(finMax, x.fin);
      return p;
    });
    const ini = t[0].ini, fin = Math.max(finMax, o.finishedAt || 0);
    // Tiempo sin registrar entre el último registro y el cierre que quedó como pausa (al cerrar se descuenta la gracia).
    const cola = Math.max(0, fin - finMax);
    return { ini, fin, total: fin - ini, activo, pausas, pausaDesde, cola, tramos: t };
  }

  // Mismo tope que el servidor (n_ok en documentos.php): lo que se ve en la tablet es lo que se guarda.
  const MAX_CANT = 10000000;
  function topeCant(n) {
    n = Math.max(0, Math.round(Number(n) || 0));
    if (n > MAX_CANT) { flash(`${ic('alert')}<span>La cantidad máxima es ${MAX_CANT.toLocaleString('es-CL')}.</span>`, 'warn'); return MAX_CANT; }
    return n;
  }
  // Un total escrito a mano (no un +1 o una lectura) se marca: si otra tablet cambió el mismo producto, al unir gana
  // el total escrito (no se suman las dos diferencias, que inflaría la cantidad). Ver mergeLocal().
  function marcarTotal(id) { if (SERVER && current) (current._fijado || (current._fijado = {}))[id] = true; }
  function setCount(item, n, { log = true } = {}) {
    n = topeCant(n);
    const prev = qty(item);
    if (n === prev) return;
    if (n) current.counts[item.id] = n; else delete current.counts[item.id];
    if (log) {
      current.log.push({ t: 'i', id: item.id, prev });
      audit('Registró cantidad', { producto: item.producto, sku: item.sku || item.codigo || null, detalle: `${prev} → ${n}` });
    }
    current.startedAt = current.startedAt || Date.now();
    if (current.log.length > 300) current.log.shift();
    markActivity();
    save();
    updateItemRow(item);
    renderProgress();
  }

  let searchTimer;
  $('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderCount, current && current.items.length > 300 ? 150 : 0); };
  $('#catFilter').onchange = () => renderCount();
  $('#onlyPending').onchange = () => renderCount();

  $('#countList').addEventListener('click', (e) => {
    if (e.target.closest('[data-more]')) return showMoreCount(PAGE_MORE);
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.tagName === 'INPUT') return;
    const item = current.items.find((i) => i.id === btn.closest('li').dataset.id);
    if (!item) return;
    if (btn.dataset.act === 'evid') return openEvidence(item.id, item.producto + (item.lote ? ' · ' + item.lote : ''), renderCount);
    setCount(item, qty(item) + (btn.dataset.act === 'inc' ? 1 : -1));
    if (btn.dataset.act === 'inc') mostrarColor(item);
    else if (esCiego() && !qty(item)) pintarCiego();
  });
  $('#countList').addEventListener('change', (e) => {
    if (!e.target.classList.contains('qty')) return;
    if (e.target.dataset.xact) return; // agregado (recepción a ciegas): lo maneja onExtraChange
    const item = current.items.find((i) => i.id === e.target.closest('li').dataset.id);
    if (item) { setCount(item, parseNum(e.target.value)); marcarTotal(item.id); if (esCiego() && !qty(item)) pintarCiego(); }
  });
  $('#countList').addEventListener('focusin', (e) => { if (e.target.classList.contains('qty')) e.target.select(); });

  $('#btnUndo').onclick = () => {
    const last = current.log.pop();
    if (!last) return flash('Nada para deshacer', 'info');
    let nombre = '';
    if (last.t === 'i') {
      const item = current.items.find((i) => i.id === last.id);
      if (item) { setCount(item, last.prev, { log: false }); nombre = item.producto; }
    } else if (last.t === 'e') {
      let ex = current.extras.find((x) => x.id === last.id);
      // Si se había bajado a 0 (y salió de la lista), se devuelve con su cantidad anterior.
      if (!ex && last.copia && last.prev > 0) { ex = { ...last.copia }; current.extras.push(ex); }
      if (ex) {
        ex.cantidad = last.prev;
        if (!ex.cantidad) current.extras = current.extras.filter((x) => x !== ex);
        renderExtras(); renderProgress();
        nombre = ex.producto;
      }
    }
    if (!nombre) return flash('No se pudo deshacer: ese registro ya no existe', 'info');
    audit('Deshizo el último registro', { producto: nombre });
    flash('Deshecho: ' + esc(nombre), 'info');
    save();
  };

  // ---------- Productos que no están en el pedido / lote distinto ----------
  function addExtra({ codigo = '', sku = '', producto, lote = '', motivo }, amount) {
    const key = normCode(codigo) + '|' + normLote(lote) + '|' + normText(producto);
    let ex = current.extras.find((x) => normCode(x.codigo) + '|' + normLote(x.lote) + '|' + normText(x.producto) === key);
    if (!ex) { ex = { id: uid(), codigo, sku, producto, lote, motivo, cantidad: 0 }; current.extras.push(ex); }
    current.log.push({ t: 'e', id: ex.id, prev: ex.cantidad });
    current.startedAt = current.startedAt || Date.now();
    ex.cantidad += amount;
    markActivity();
    audit('Agregó producto fuera de la lista', { producto: ex.producto, sku: ex.sku || ex.codigo || null, detalle: `${ex.cantidad - amount} → ${ex.cantidad}${ex.lote ? ' · lote ' + ex.lote : ''}` });
    save();
    renderExtras();
    renderProgress();
    // Colores: lo agregado también va a una división de la caja (el mismo producto, al mismo color).
    if (coloresOn) {
      if (colorDe(ex)) mostrarColor(ex);
      else asignarColores({ items: current.items.concat(current.extras) }).then(() => { if (!current || !current.extras.includes(ex)) return; mostrarColor(ex); renderExtras(); });
    }
    return ex;
  }

  function renderExtras() {
    if (esCiego()) return pintarCiego();
    const box = $('#extrasBox');
    if (!current.extras.length) { box.innerHTML = ''; return; }
    const st = isStaff();
    box.innerHTML = `<h3 class="section-title">${ic(st ? 'alert' : 'plus')} ${isStaff() ? (current.tipo === 'inventario' ? 'Encontrados que no figuran en el sistema' : 'Recibidos que no estaban en el pedido') : 'Agregados por ti'}</h3>
      <div class="card"><ul class="items">${current.extras.map((x) => extraLi(x, st)).join('')}</ul></div>`;
  }
  function changeExtra(xid, fn) {
    const ex = current.extras.find((x) => x.id === xid);
    if (!ex) return;
    // Se guarda una copia: si baja a 0 se quita de la lista, y "Deshacer" lo puede devolver.
    current.log.push({ t: 'e', id: ex.id, prev: ex.cantidad, copia: { ...ex } });
    const antes = ex.cantidad;
    ex.cantidad = topeCant(fn(ex.cantidad));
    audit('Cambió cantidad de producto agregado', { producto: ex.producto, sku: ex.sku || ex.codigo || null, detalle: `${antes} → ${ex.cantidad}` });
    if (!ex.cantidad) current.extras = current.extras.filter((x) => x !== ex);
    markActivity();
    save(); renderExtras(); renderProgress();
  }
  const onExtraClick = (e) => {
    const b = e.target.closest('button[data-xact]');
    if (!b) return;
    if (b.dataset.xact === 'evid') {
      const x = current.extras.find((y) => y.id === b.closest('li').dataset.xid);
      return x && openEvidence(x.id, x.producto + (x.lote ? ' · ' + x.lote : ''), renderExtras);
    }
    const xid = b.closest('li').dataset.xid;
    changeExtra(xid, (n) => n + (b.dataset.xact === 'inc' ? 1 : -1));
    const x = current.extras.find((y) => y.id === xid);
    if (x && b.dataset.xact === 'inc') mostrarColor(x);
  };
  const onExtraChange = (e) => { if (e.target.dataset.xact === 'set') { const xid = e.target.closest('li').dataset.xid; changeExtra(xid, () => parseNum(e.target.value)); marcarTotal('x:' + xid); } };
  // En la recepción a ciegas los agregados van en la misma lista que el resto.
  for (const box of ['#extrasBox', '#countList']) { $(box).addEventListener('click', onExtraClick); $(box).addEventListener('change', onExtraChange); }

  $('#btnAddExtra').onclick = async () => {
    const r = await ask({ title: esCiego() ? 'Agregar producto a mano' : 'Producto que no está en la lista',
      html: `<label>Producto<input name="producto" maxlength="255"></label>
        <label>Código de barras<input name="codigo" inputmode="numeric" data-scan="ok"></label>
        <label>Lote<input name="lote"></label>
        <label>Cantidad<input name="cantidad" type="number" min="1" value="1"></label>`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Agregar', value: 'ok', cls: 'primary' }] });
    if (r.value !== 'ok' || !r.fields.producto.trim()) return;
    addExtra({ codigo: r.fields.codigo.trim(), producto: r.fields.producto.trim(), lote: r.fields.lote.trim(), motivo: T(current).extra },
      Math.max(1, parseNum(r.fields.cantidad)));
  };

  // ---------- Avisos ----------
  let toastTimer;
  function flash(msg, kind = 'ok') {
    const t = $('#toast');
    t.className = 'toast ' + kind;
    t.innerHTML = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'err' ? 4500 : 2500);
  }
  let audioCtx;
  function beep(ok = true) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = ok ? 1200 : 300;
      g.gain.value = 0.15;
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + (ok ? 0.08 : 0.35));
    } catch (e) { /* sin audio */ }
    if (navigator.vibrate) navigator.vibrate(ok ? 60 : [120, 80, 120]);
  }

  // ---------- Procesar un código escaneado o tipeado ----------
  let busy = false;
  // Las lecturas de la pistola que llegan mientras se procesa otra quedan en fila (no se pierden); las de la cámara se descartan
  // porque la cámara vuelve a leer sola.
  const colaCodigos = [];
  async function handleCode(raw, { enCola = false } = {}) {
    if (busy) { if (enCola) colaCodigos.push(raw); return; }
    busy = true;
    pauseScanner(true);
    try { await processCode(raw); while (colaCodigos.length) await processCode(colaCodigos.shift()); }
    finally { busy = false; pauseScanner(false); }
  }

  async function processCode(raw) {
    const amount = Math.max(1, Math.round(parseNum($('#scanQty').value)) || 1);
    const gs1 = GS1.parse(raw);
    const code = normCode(gs1 ? gs1.gtin : raw);
    const scannedLote = gs1 ? gs1.lote : '';
    let matches = current.items.filter((i) => (i.codigo && normCode(i.codigo) === code) || (i.sku && normCode(i.sku) === code));
    const cat = catalogFind(code);
    if (!matches.length && cat) matches = current.items.filter((i) => (i.sku && normCode(i.sku) === normCode(cat.sku)) || (i.codigo && cat.ean && normCode(i.codigo) === normCode(cat.ean)));

    if (!matches.length && esCiego()) {
      // A ciegas no se avisa que el producto no venía en la guía: se registra igual que los demás.
      const t = T(current);
      // Sin preguntar nada (una pregunta solo para algunos códigos delataría cuáles vienen en la guía).
      const nombre = (cat && cat.nombre) || `Código ${gs1 ? gs1.gtin : raw} (sin nombre en el maestro)`;
      const ex = addExtra({ codigo: cat && cat.ean ? cat.ean : (gs1 ? gs1.gtin : raw), sku: cat ? cat.sku : '', producto: nombre, lote: scannedLote, motivo: t.extra }, amount);
      if (gs1 && gs1.vencimiento) checkExpiry(ex, gs1.vencimiento);
      beep(true);
      flash(`${ic('check')}<span>${esc(ex.producto)}${scannedLote ? ' · ' + esc(scannedLote) : ''} — escaneados <b>${ex.cantidad}</b></span>`, 'ok');
      return;
    }
    if (!matches.length) {
      beep(false);
      const t = T(current);
      const r = await ask({ title: isStaff() ? `Código no está en el ${t.doc}` : 'Producto que no está en la lista',
        html: `<p class="mono">${esc(raw)}</p>${cat ? `<p>Según el maestro es <b>${esc(cat.nombre)}</b> (material <span class="mono">${esc(cat.sku)}</span>).</p>` : ''}
          ${scannedLote ? `<p>Lote leído: <b class="mono">${esc(scannedLote)}</b></p>` : ''}
          <p>${!isStaff() ? 'Si el producto está aquí, agrégalo para contarlo.' : current.tipo === 'inventario' ? 'Si el producto está en la sucursal, regístralo como sobrante.' : 'Si llegó en la cubeta, regístralo como sobrante.'}</p>
          <label>Nombre del producto<input name="producto" maxlength="255" placeholder="Ej: Ibuprofeno 400mg" value="${esc(cat ? cat.nombre : '')}"></label>`,
        buttons: [{ label: 'Ignorar', value: '' }, { label: isStaff() ? 'Registrar sobrante' : 'Agregar y contar', value: 'ok', cls: 'primary' }] });
      if (r.value === 'ok') {
        addExtra({ codigo: cat && cat.ean ? cat.ean : (gs1 ? gs1.gtin : raw), sku: cat ? cat.sku : '', producto: r.fields.producto.trim() || 'Producto sin nombre (' + raw + ')',
          lote: scannedLote, motivo: t.extra }, amount);
        flash(isStaff() ? `${ic('alert')}<span>Registrado como sobrante</span>` : `${ic('check')}<span>Agregado a la lista</span>`, isStaff() ? 'warn' : 'ok');
      }
      return;
    }

    let target = null;
    if (scannedLote) {
      // El código trae lote (DataMatrix GS1): verificamos contra el pedido.
      target = matches.find((i) => normLote(i.lote) === normLote(scannedLote));
      // Inventarios (y pedidos sin lote): si el producto no tiene lote cargado, se cuenta igual.
      if (!target) { const sinLote = matches.filter((i) => !i.lote); if (sinLote.length === 1) target = sinLote[0]; }
      if (!target) {
        const expected = matches.map((i) => i.lote || 'sin lote').join(', ');
        const exL = addExtra({ codigo: matches[0].codigo, sku: matches[0].sku || '', producto: matches[0].producto, lote: scannedLote, motivo: 'Lote distinto al enviado' }, amount);
        if (gs1 && gs1.vencimiento) checkExpiry(exL, gs1.vencimiento); // el vencimiento se audita igual
        // El auxiliar (y cualquiera en recepción a ciegas) no recibe aviso de error: solo confirma lo registrado.
        if (esCiego()) { beep(true); flash(`${ic('check')}<span>${esc(matches[0].producto)} · ${esc(scannedLote)} — escaneados <b>${exL.cantidad}</b></span>`, 'ok'); return; }
        if (!revela()) { beep(true); flash(`${ic('check')}<span>${esc(matches[0].producto)} · lote ${esc(scannedLote)} — registrado</span>`, 'ok'); return; }
        beep(false);
        flash(`${ic('alert')}<span><b>Lote incorrecto</b> · ${esc(matches[0].producto)}<br>Leído: <b class="mono">${esc(scannedLote)}</b> · En el pedido: <b class="mono">${esc(expected)}</b></span>`, 'err');
        return;
      }
    } else if (matches.length === 1) {
      target = matches[0];
    } else if (esCiego()) {
      // A ciegas no se pregunta el lote (la pregunta delataría que la guía trae varios): va al primero y la QF lo revisa.
      target = matches[0];
    } else {
      // Mismo producto con varios lotes: preguntamos cuál es.
      const r = await ask({ title: matches[0].producto,
        html: '<p>Este producto viene en varios lotes. ¿Cuál tienes en la mano?</p>' +
          matches.map((i) => `<button class="btn block" value="${i.id}">Lote <b class="mono">${esc(i.lote || 'sin lote')}</b>${i.vencimiento && isStaff() ? ' · vence ' + esc(fmtDay(i.vencimiento)) : ''}</button>`).join('') +
          '<label>¿Otro lote? Escríbelo:<input name="otro"></label>',
        buttons: [{ label: 'Cancelar', value: '' }, { label: 'Usar lote escrito', value: 'otro' }] });
      if (r.value === 'otro' && r.fields.otro.trim()) {
        const t = matches.find((i) => normLote(i.lote) === normLote(r.fields.otro));
        if (t) target = t;
        else {
          const exL = addExtra({ codigo: matches[0].codigo, sku: matches[0].sku || '', producto: matches[0].producto, lote: r.fields.otro.trim(), motivo: 'Lote distinto al enviado' }, amount);
          if (gs1 && gs1.vencimiento) checkExpiry(exL, gs1.vencimiento);
          if (!revela()) { beep(true); flash(`${ic('check')}<span>Lote ${esc(r.fields.otro.trim())} — registrado</span>`, 'ok'); return; }
          beep(false);
          flash(`${ic('alert')}<span>El lote no corresponde al pedido. Quedó registrado como diferencia.</span>`, 'err');
          return;
        }
      } else target = matches.find((i) => i.id === r.value);
      if (!target) return;
    }

    setCount(target, qty(target) + amount);
    beep(true);
    if (esCiego()) {
      pintarCiego();
      flash(`${ic('check')}<span>${esc(target.producto)}${scannedLote ? ' · ' + esc(scannedLote) : ''} — escaneados <b>${qty(target)}</b></span>`, 'ok');
    } else {
      const loteOk = scannedLote && target.lote ? ' · lote verificado' : '';
      flash(`${ic('check')}<span>${esc(target.producto)}${target.lote ? ' · ' + esc(target.lote) : ''}${loteOk} — contados <b>${qty(target)}</b></span>`, 'ok');
    }
    mostrarColor(target);
    if (gs1 && gs1.vencimiento) checkExpiry(target, gs1.vencimiento);
    // Lleva el producto a la vista
    ensureRendered(target.id);
    const li = $(`#countList li[data-id="${target.id}"]`);
    // Con la cámara abierta no se mueve la pantalla (si no, la cámara queda tapada); solo se marca el producto.
    if (li) { li.classList.add('flash'); if (!scanner) li.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => li.classList.remove('flash'), 1200); }
  }

  // ---------- Vencimiento leído del código (DataMatrix GS1) ----------
  const VENC_DIAS = 90;
  function daysTo(fecha) {
    const t = Date.parse(fecha + 'T23:59:59-03:00');
    return isNaN(t) ? null : Math.floor((t - Date.now()) / 86400000);
  }
  const fmtDay = (f) => { const [y, m, d] = String(f).split('-'); return d && m && y ? `${d}-${m}-${y}` : f; };
  function checkExpiry(item, fecha) {
    const dias = daysTo(fecha);
    if (dias === null) return;
    current.venc = current.venc || {};
    if (dias < 0 || dias <= VENC_DIAS) {
      const prev = current.venc[item.id];
      // Se guarda la fecha más próxima leída para ese producto.
      if (!prev || fecha < prev) { current.venc[item.id] = fecha; save(); }
      // El vencimiento lo audita la QF: al auxiliar no se le avisa, solo queda guardado.
      if (!isStaff()) {
        audit(dias < 0 ? 'Escaneó producto vencido' : 'Escaneó producto por vencer', { producto: item.producto, sku: item.sku || item.codigo || null, detalle: `vence ${fmtDay(fecha)}` });
        return;
      }
      if (dias < 0) {
        beep(false);
        flash(`${ic('alert')}<span><b>Producto vencido</b> · ${esc(item.producto)}<br>Venció el ${fmtDay(fecha)}. Sepáralo y regístralo con una foto.</span>`, 'err');
        audit('Escaneó producto vencido', { producto: item.producto, sku: item.sku || item.codigo || null, detalle: `vencimiento ${fmtDay(fecha)}` });
      } else {
        flash(`${ic('alert')}<span><b>Vence pronto</b> · ${esc(item.producto)}<br>Vence el ${fmtDay(fecha)} (${dias} días).</span>`, 'warn');
        audit('Escaneó producto por vencer', { producto: item.producto, sku: item.sku || item.codigo || null, detalle: `vence ${fmtDay(fecha)} · ${dias} días` });
      }
    }
  }

  // Pistola Bluetooth/USB aunque el cursor no esté en el buscador (por ejemplo, después de tocar el mapa del rack o un botón):
  // la pistola "escribe" rápido y termina con Enter. Solo cuenta si son 6 o más dígitos seguidos de Enter (igual que tipear un código en el buscador).
  let pistola = { buf: '', t: 0 };
  document.addEventListener('keydown', (e) => {
    const enPrecio = !$('#view-precio').hidden && !$('#dlg').open;
    const enConting = !$('#view-conting').hidden && !$('#dlg').open;
    if (!enPrecio && !enConting && ($('#view-count').hidden || !current || current.finishedAt || $('#dlg').open)) return;
    const el = e.target;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return; // ahí lo maneja cada campo
    const ahora = e.timeStamp; // hora en que se presionó la tecla (no cuando la app alcanzó a procesarla)
    if (ahora - pistola.t > 250) pistola.buf = '';
    pistola.t = ahora;
    if (e.key === 'Enter') {
      const v = pistola.buf; pistola.buf = '';
      if (v.length >= 6 && /\d{6,}/.test(v)) { e.preventDefault(); if (enConting) contLeer(v); else if (enPrecio) consultarCodigo(v); else handleCode(v, { enCola: true }); }
      return;
    }
    if (e.key.length === 1) pistola.buf += e.key;
  }, true);

  // Lector de código de barras USB/Bluetooth (o tipear código + Enter) en el buscador.
  $('#search').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const v = $('#search').value.trim();
    if (!v) return;
    const isCode = (/^[\]\(]?[\w\u001d()\]]{6,}$/.test(v) && /\d{6,}/.test(v)) || (esCiego() && /^\d{4,}$/.test(v));
    const c = normCode(GS1.parse(v)?.gtin || v);
    const exact = current.items.some((i) => (i.codigo && normCode(i.codigo) === c) || (i.sku && normCode(i.sku) === c)) || !!catalogFind(c);
    if (isCode || exact) {
      e.preventDefault();
      $('#search').value = '';
      renderCount();
      handleCode(v, { enCola: true });
    }
  });

  // ---------- Cámara: lector ZXing-C++ (WebAssembly) incluido en vendor/zxing ----------
  // Lee EAN/UPC, Code 128/39/93, ITF, Codabar, GS1 DataBar, DataMatrix y QR en cualquier navegador
  // (también iPhone/iPad, que no traen lector propio) y funciona sin internet.
  const ZX_OPTS = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'Code93', 'ITF', 'Codabar', 'DataBar', 'DataBarExp', 'DataMatrix', 'QRCode'],
    tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 1, textMode: 'Plain' };
  let zxReady = null;
  function loadZXing() {
    if (zxReady) return zxReady;
    zxReady = new Promise((resolve, reject) => {
      const init = () => {
        try {
          ZXingWASM.prepareZXingModule({
            overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('vendor/zxing/' + path, location.href).href : prefix + path) },
            fireImmediately: true,
          }).then(resolve, reject);
        } catch (e) { reject(e); }
      };
      if (window.ZXingWASM) return init();
      const sc = document.createElement('script');
      sc.src = 'vendor/zxing/zxing-reader.js';
      sc.onload = init;
      sc.onerror = () => reject(new Error('No se pudo cargar el lector de códigos.'));
      document.head.appendChild(sc);
    }).catch((e) => { zxReady = null; throw e; });
    return zxReady;
  }
  async function decodeImage(src) {
    await loadZXing();
    const res = await ZXingWASM.readBarcodes(src, ZX_OPTS);
    const ok = res.find((r) => r.isValid && r.text);
    return ok ? { text: ok.text, formato: ok.format } : null;
  }
  // Todos los códigos de una imagen (para contar varias cajas con una sola foto).
  async function decodeAll(src) {
    await loadZXing();
    const res = await ZXingWASM.readBarcodes(src, { ...ZX_OPTS, maxNumberOfSymbols: 120 });
    return res.filter((r) => r.isValid && r.text).map((r) => ({ text: r.text, formato: r.format, puntos: puntosDe(r) }));
  }
  const puntosDe = (r) => (r.position ? [r.position.topLeft, r.position.topRight, r.position.bottomRight, r.position.bottomLeft].map((q) => [q.x, q.y]) : null);
  // Una caja puede mostrar su EAN y su DataMatrix (mismo producto): esos dos cuentan 1.
  // Cada DataMatrix se une al EAN más cercano del mismo producto si está a menos de ~1,4 anchos de código.
  // Dos EAN nunca se unen entre sí (una caja no trae dos EAN), ni dos DataMatrix.
  function unirMismaCaja(lecturas) {
    const centro = (p) => [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
    const lado = (p) => Math.max(...p.map((q, i) => Math.hypot(q[0] - p[(i + 1) % p.length][0], q[1] - p[(i + 1) % p.length][1])));
    const esDM = (l) => /DataMatrix/i.test(l.formato || '');
    const eans = lecturas.filter((l) => !esDM(l)).map((l) => ({ ...l, par: null }));
    const cajas = [...eans];
    for (const dm of lecturas.filter(esDM)) {
      let mejor = null, dist = Infinity;
      if (dm.puntos) {
        const [x, y] = centro(dm.puntos);
        for (const e of eans) {
          if (e.par || !e.puntos) continue;
          const [ex, ey] = centro(e.puntos), d = Math.hypot(ex - x, ey - y);
          if (d < lado(e.puntos) * 1.4 && d < dist) { mejor = e; dist = d; }
        }
      }
      if (mejor) { mejor.par = dm; mejor.text = dm.text; } // se usa el DataMatrix: trae lote y vencimiento
      else cajas.push(dm);
    }
    return cajas;
  }
  // Para pruebas y diagnóstico.
  window.__zx = { decodeImage, loadZXing, decodeAll: (f) => decodeAll(f), unirMismaCaja: (l) => unirMismaCaja(l) };

  let scanner = null, lastCode = '', lastTime = 0;
  $('#btnScan').onclick = () => (scanner ? stopScanner() : startScanner());
  $('#btnStopScan').onclick = () => stopScanner();

  // Un código cuenta una sola vez mientras siga a la vista: para sumar otra caja igual,
  // hay que sacarlo del recuadro (1 segundo sin verlo) y volver a mostrarlo.
  function onDecoded(text) {
    const now = Date.now();
    const same = text === lastCode && now - lastTime < 1000;
    lastCode = text; lastTime = now;
    if (!same) {
      handleCode(text);
      // Cada caja suma una vez mientras siga a la vista: se explica en pantalla después de la primera lectura.
      const stx = $('#scanStatus');
      if (stx) stx.textContent = 'Listo. Para sumar otra caja igual, saca el código del recuadro y muestra la siguiente. Varias iguales: usa "Unidades por escaneo" o "Foto".';
    }
  }

  // Errores de la cámara en palabras simples (el navegador los entrega en inglés).
  function camaraError(err) {
    const n = (err && err.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'El navegador no tiene permiso para usar la cámara.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No se encontró una cámara en este equipo.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'La cámara está ocupada por otra aplicación. Ciérrala e intenta de nuevo.';
    return /[áéíóúñ]|cámara|navegador/i.test((err && err.message) || '') ? err.message : 'No se pudo abrir la cámara.';
  }
  async function startScanner() {
    $('#scanner').hidden = false;
    $('#btnScan').innerHTML = ic('x') + ' Cerrar';
    $('#scanStatus').textContent = 'Abriendo la cámara…';
    const st = { stream: null, video: null, canvas: document.createElement('canvas'), paused: false, timer: 0, busy: false, track: null };
    scanner = st;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Este navegador no permite usar la cámara aquí (la página debe abrirse con https).');
      const [stream] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }),
        loadZXing(),
      ]);
      if (scanner !== st) { stream.getTracks().forEach((t) => t.stop()); return; }
      st.stream = stream;
      st.track = stream.getVideoTracks()[0];
      try { await st.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) { /* sin enfoque continuo */ }
      const v = document.createElement('video');
      v.setAttribute('playsinline', ''); v.muted = true; v.srcObject = stream;
      $('#reader').innerHTML = '<div class="reader-frame"><span></span></div>';
      $('#reader').prepend(v);
      st.video = v;
      await v.play();
      try { $('#btnTorch').hidden = !(st.track.getCapabilities && st.track.getCapabilities().torch); } catch (e) { $('#btnTorch').hidden = true; }
      $('#scanStatus').textContent = 'Apunta al código de barras o DataMatrix dentro del recuadro…';
      const loop = async () => {
        if (scanner !== st) return;
        if (!st.paused && !st.busy && v.readyState >= 2 && v.videoWidth) {
          st.busy = true;
          try {
            // Se lee la zona del recuadro (80 % del ancho, 60 % del alto), reducida a 1280 px como máximo.
            const vw = v.videoWidth, vh = v.videoHeight;
            const cw = Math.round(vw * 0.8), ch = Math.round(vh * 0.6);
            const k = Math.min(1, 1280 / cw);
            st.canvas.width = Math.round(cw * k); st.canvas.height = Math.round(ch * k);
            const ctx = st.canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(v, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, st.canvas.width, st.canvas.height);
            const r = await decodeImage(ctx.getImageData(0, 0, st.canvas.width, st.canvas.height));
            if (r && scanner === st) onDecoded(r.text);
          } catch (e) { /* cuadro ilegible */ }
          st.busy = false;
        }
        st.timer = setTimeout(loop, 90);
      };
      loop();
    } catch (err) {
      await stopScanner();
      const r = await ask({ title: 'No se pudo abrir la cámara',
        html: `<p>${esc(camaraError(err))}</p><p class="small muted">Revisa que el navegador tenga permiso de cámara. Mientras tanto, puedes <b>leer el código desde una foto</b> o escribirlo en el buscador.</p>`,
        buttons: [{ label: 'Cerrar', value: '' }, { label: 'Leer desde foto', value: 'foto', cls: 'primary' }] });
      if (r.value === 'foto') $('#fileScanPhoto').click();
    }
  }
  let torchOn = false;
  $('#btnTorch').onclick = async () => {
    try { torchOn = !torchOn; await scanner.track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch (e) { /* no soportado */ }
  };
  function pauseScanner(p) { if (scanner) scanner.paused = !!p; }
  async function stopScanner() {
    if (!scanner) return;
    const s = scanner;
    scanner = null;
    clearTimeout(s.timer);
    try { if (s.stream) s.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ya detenido */ }
    $('#reader').innerHTML = '';
    $('#scanner').hidden = true;
    $('#btnScan').innerHTML = ic('scan') + ' Escanear';
    $('#btnTorch').hidden = true;
    torchOn = false;
  }
  // Leer el código desde una foto (si la cámara en vivo no está disponible o el código cuesta).
  $('#fileScanPhoto').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    flash(`<span>Buscando códigos en la foto…</span>`, 'info');
    try {
      const codes = await decodeAll(f);
      if (!codes.length) { beep(false); return flash(`${ic('alert')}<span>No se encontró ningún código en la foto. Acércate, enfoca y que los códigos queden derechos y con buena luz.</span>`, 'err'); }
      if (codes.length === 1) { audit('Leyó código desde foto', { detalle: codes[0].formato }); return handleCode(codes[0].text); }
      await countFromPhoto(codes);
    } catch (err) { flash(`${ic('alert')}<span>${esc(err.message || 'No se pudo leer la foto.')}</span>`, 'err'); }
  };

  // Contar varias cajas con una foto: cada código visible es una caja.
  function itemForCode(raw) {
    const gs1 = GS1.parse(raw);
    const code = normCode(gs1 ? gs1.gtin : raw);
    let it = current.items.find((i) => (i.codigo && normCode(i.codigo) === code) || (i.sku && normCode(i.sku) === code));
    if (!it) { const cat = catalogFind(code); if (cat) it = current.items.find((i) => (i.sku && normCode(i.sku) === normCode(cat.sku)) || (i.codigo && cat.ean && normCode(i.codigo) === normCode(cat.ean))); }
    return { it, code };
  }
  async function countFromPhoto(codes) {
    const per = Math.max(1, Math.round(parseNum($('#scanQty').value)) || 1);
    const groups = new Map();
    for (const c of codes) {
      const { it, code } = itemForCode(c.text);
      const k = it ? 'i:' + it.producto : 'c:' + code;
      const g = groups.get(k) || { nombre: it ? it.producto : null, code, lecturas: [] };
      g.lecturas.push(c); groups.set(k, g);
    }
    for (const g of groups.values()) { g.raws = unirMismaCaja(g.lecturas).map((c) => c.text); g.n = g.raws.length; }
    // A ciegas no se separa lo que viene en la guía: todo se muestra igual (nombre del maestro o el código) y todo se suma.
    if (esCiego()) for (const g of groups.values()) if (!g.nombre) { const cat = catalogFind(g.code); g.nombre = cat ? cat.nombre : `Código ${g.code}`; }
    const known = [...groups.values()].filter((g) => g.nombre), unknown = [...groups.values()].filter((g) => !g.nombre);
    const nCajas = [...groups.values()].reduce((t, g) => t + g.n, 0);
    const r = await ask({ title: `Se detectaron ${codes.length} códigos en la foto${nCajas !== codes.length ? ` · ${nCajas} ${nCajas === 1 ? 'caja' : 'cajas'}` : ''}`,
      html: `<p class="small muted">Cada código visible cuenta como una caja (si una caja muestra su EAN y su DataMatrix, cuenta 1)${per > 1 ? ` de <b>${per}</b> unidades (Unidades por escaneo)` : ''}. Revisa que no falte ni sobre ninguna antes de sumar.</p>
        <ul class="foto-res">${known.map((g) => `<li><b>${esc(g.nombre)}</b><span>${g.n} ${g.n === 1 ? 'caja' : 'cajas'}${per > 1 ? ` · ${g.n * per} unid.` : ''}</span></li>`).join('')}
        ${unknown.map((g) => `<li class="otro"><span class="mono">${esc(g.code)}</span><span>${g.n} ${g.n === 1 ? 'caja' : 'cajas'} · no está en la lista (no se suma)</span></li>`).join('')}</ul>`,
      buttons: [{ label: 'Cancelar', value: '' }, ...(known.length ? [{ label: 'Sumar al conteo', value: 'ok', cls: 'primary' }] : [])] });
    if (r.value !== 'ok') return;
    for (const g of known) for (const raw of g.raws) await processCode(raw);
    audit('Contó desde foto', { detalle: known.map((g) => `${g.nombre}: ${g.n}`).join(' · ') + (unknown.length ? ` · ${unknown.reduce((s, g) => s + g.n, 0)} códigos fuera de la lista` : '') });
    flash(`${ic('check')}<span>Sumado desde la foto: ${known.map((g) => `${esc(g.nombre)} +${g.n * per}`).join(' · ')}</span>`, 'ok');
  }

  // =========================================================
  // MAPA DEL RACK: foto de lejos = mapa; al pasar la cámara de cerca, lo revisado se pinta de verde
  // y cada caja se cuenta una sola vez según su lugar en el mapa (ver mapa.js).
  // =========================================================
  // El motor (OpenCV.js + mapa.js) corre en un hilo aparte (mapa-worker.js): OpenCV necesita eval y la página no lo permite.
  let rmWorker = null, rmSeq = 0;
  const rmEspera = new Map();
  function workerMapa() {
    if (rmWorker) return rmWorker;
    rmWorker = new Worker('mapa-worker.js');
    rmWorker.onmessage = (e) => { const f = rmEspera.get(e.data.id); if (f) { rmEspera.delete(e.data.id); f(e.data); } };
    rmWorker.onerror = () => {
      rmEspera.forEach((f) => f({ error: 'No se pudo cargar el módulo del mapa. La primera vez necesita internet; revisa la señal e intenta de nuevo.' }));
      rmEspera.clear(); rmWorker.terminate(); rmWorker = null;
    };
    return rmWorker;
  }
  const rmPedir = (msg, transfer = []) => new Promise((resolve) => { const id = ++rmSeq; rmEspera.set(id, resolve); workerMapa().postMessage({ ...msg, id }, transfer); });
  const rm = { listo: false, foto: null, stream: null, corriendo: false, cuadros: 0, ubicados: 0, cobertura: [], cajas: [] };
  // Cajas que ya cuentan (vistas en su lugar al menos 2 veces, igual que VISTAS_PARA_CONTAR en mapa.js).
  // Un código desconocido justo encima de una caja ya identificada es una mala lectura de esa caja: no se muestra.
  const rmContadas = () => {
    const ok = rm.cajas.filter((c) => c.vistas >= 2);
    const conocidas = ok.filter((c) => c.nombre);
    return ok.filter((c) => c.nombre || !conocidas.some((k) => Math.hypot(k.x - c.x, k.y - c.y) < Math.max(k.r || 0, c.r || 0)));
  };
  const RM_ANCHO = 640; // ancho del cuadro que se envía al hilo del mapa (igual que ANCHO_CUADRO en mapa.js)
  const rmCuadro = document.createElement('canvas');
  const rmChico = document.createElement('canvas');
  const rmMascara = document.createElement('canvas');
  const MOTIVOS_MAPA = {
    'no reconozco esta parte': 'No reconozco esta parte del rack: aléjate un poco o vuelve a una zona verde.',
    'ubicación dudosa': 'Ubicación dudosa: pasa más despacio y sin girar la tablet.',
    'poco detalle': 'Poca luz o imagen desenfocada: acércate un poco o enciende la linterna.',
  };
  const soloGuia = () => ajustes.usoMapa !== 'contar';
  // Textos y botones del mapa según el ajuste del administrador.
  function aplicarUsoMapa() {
    const g = soloGuia();
    $('#rmFinish').innerHTML = ic('check') + (g ? ' Terminar' : ' Terminar y sumar');
    $('#arFin').textContent = g ? 'Terminar' : 'Terminar y sumar';
    $('#arSalir').hidden = g;
    $('#rmList').hidden = g; $('#arList').hidden = g;
    $('#rmVacio').textContent = g
      ? 'Aquí aparecerá la foto del rack. Al pasar la cámara de cerca, lo ya revisado se pinta de verde para no pasar de nuevo. El conteo se hace con la pistola o escaneando, como siempre.'
      : 'Aquí aparecerá la foto del rack. Después, al pasar la cámara de cerca, cada parte se pinta de verde y cada caja se cuenta una sola vez.';
  }
  function rmEstado(cls, txt) { const e = $('#rmStatus'); e.className = 'rm-status ' + (cls || ''); e.textContent = txt; }
  function rmDibujar() {
    const c = $('#rmCanvas');
    if (!rm.foto || !rm.listo) return;
    const W = rm.foto.width, H = rm.foto.height;
    if (c.width !== W) { c.width = W; c.height = H; rmMascara.width = W; rmMascara.height = H; }
    const g = c.getContext('2d');
    g.drawImage(rm.foto, 0, 0);
    // Lo que falta queda gris; lo ya pasado se ve limpio y levemente verde.
    const m = rmMascara.getContext('2d');
    m.globalCompositeOperation = 'source-over'; m.clearRect(0, 0, W, H); m.fillStyle = 'rgba(20, 32, 46, 0.55)'; m.fillRect(0, 0, W, H);
    m.globalCompositeOperation = 'destination-out';
    for (const q of rm.cobertura) { m.beginPath(); q.forEach(([x, y], i) => (i ? m.lineTo(x, y) : m.moveTo(x, y))); m.closePath(); m.fill(); }
    g.drawImage(rmMascara, 0, 0);
    g.fillStyle = 'rgba(21, 122, 70, 0.12)';
    for (const q of rm.cobertura) { g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); }
    // Cajas: verde y numerada si ya cuenta; amarilla chica si se vio una sola vez (falta confirmarla).
    const R = Math.max(9, W / 140);
    g.font = `bold ${Math.round(R * 1.1)}px Roboto, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    let n = 0;
    const valen = new Set(rmContadas());
    for (const it of rm.cajas) {
      if (!it.nombre && it.vistas >= 2 && !valen.has(it)) continue; // mala lectura sobre una caja conocida
      const ok = it.vistas >= 2;
      g.beginPath(); g.arc(it.x, it.y, ok ? R : R * 0.6, 0, Math.PI * 2);
      g.fillStyle = ok ? (it.nombre ? '#157a46' : '#a8590a') : 'rgba(168, 89, 10, 0.8)'; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
      if (ok && !soloGuia()) { n++; g.fillStyle = '#fff'; g.fillText(String(n), it.x, it.y + 1); }
    }
    // Resumen por producto (lo contado en este mapa, no lo que dice el sistema).
    const grupos = new Map();
    for (const it of rmContadas()) { const k = it.nombre || 'Código ' + it.codigo; grupos.set(k, (grupos.get(k) || 0) + 1); }
    $('#rmList').innerHTML = [...grupos].map(([k, v]) => `<li class="${k.startsWith('Código ') ? 'otro' : ''}"><b>${esc(k)}</b><span>${v} ${v === 1 ? 'caja' : 'cajas'}${k.startsWith('Código ') ? ' · no está en la lista' : ''}</span></li>`).join('');
    $('#rmFinish').disabled = soloGuia() ? !rm.listo : !rmContadas().some((i) => i.nombre);
    if (soloGuia() && rm.cobertura.length) $('#rmPaso').textContent = 'En verde lo ya revisado; lo que falta está en gris. El conteo se hace con la pistola o escaneando.';
  }
  function abrirMapa() {
    stopScanner();
    $('#rackMap').hidden = false;
    $('#rmPaso').textContent = '1. Saca una foto de lejos donde salga el rack completo (bien derecha y con luz).' + (soloGuia() ? ' El mapa es solo una guía: no suma al conteo.' : '');
    aplicarUsoMapa();
    rmEstado('', '');
    $('#rmVacio').hidden = !!rm.foto;
    $('#rackMap').scrollIntoView({ block: 'start', behavior: 'smooth' });
    audit('Abrió mapa del rack');
  }
  function detenerCamaraMapa() {
    rm.corriendo = false;
    if (rm.stream) { rm.stream.getTracks().forEach((t) => t.stop()); rm.stream = null; }
    const v = $('#rmVideo'); v.srcObject = null; v.hidden = true;
    $('#rmStart').innerHTML = ic('scan') + ' Pasar la cámara';
  }
  function cerrarMapa() {
    if ($('#rackMap').hidden) return; // (también se llama al arrancar, antes de que exista el estado del mapa)
    detenerCamaraMapa();
    if (rmWorker) rmWorker.postMessage({ tipo: 'liberar' });
    Object.assign(rm, { listo: false, foto: null, cuadros: 0, ubicados: 0, cobertura: [], cajas: [] });
    const c = $('#rmCanvas'); c.removeAttribute('width'); c.removeAttribute('height');
    $('#rmList').innerHTML = ''; $('#rmStart').disabled = true; $('#rmFinish').disabled = true;
    $('#rackMap').hidden = true;
  }
  $('#btnRackMap').onclick = () => ($('#rackMap').hidden ? abrirMapa() : $('#rmClose').click());
  $('#rmClose').onclick = async () => {
    if (rmContadas().length) {
      const r = await ask({ title: '¿Cerrar el mapa sin sumar?', html: '<p>Lo que contaste en este mapa todavía no se sumó al conteo y se perderá.</p>',
        buttons: [{ label: 'Seguir en el mapa', value: '' }, { label: 'Cerrar sin sumar', value: 'ok', cls: 'danger' }] });
      if (r.value !== 'ok') return;
      audit('Cerró mapa del rack sin sumar', { detalle: `${rmContadas().length} cajas no sumadas` });
    }
    cerrarMapa();
  };
  $('#rmFoto').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    detenerCamaraMapa();
    rmEstado('', 'Preparando el mapa… (la primera vez puede tardar: descarga el módulo del mapa)');
    $('#rmStart').disabled = true;
    try {
      const img = await createImageBitmap(f);
      // El mapa se trabaja a 2000 px de ancho como máximo (basta para ubicarse; en él no se lee ningún código).
      const k = Math.min(1, 2000 / img.width);
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const [r] = await Promise.all([rmPedir({ tipo: 'mapa', img: c.getContext('2d').getImageData(0, 0, c.width, c.height) }), loadZXing()]);
      if (r.error) throw new Error(r.error);
      Object.assign(rm, { listo: true, foto: c, cuadros: 0, ubicados: 0, cobertura: [], cajas: [] });
      $('#rmVacio').hidden = true;
      $('#rmStart').disabled = false;
      $('#rmPaso').textContent = '2. Pasa la cámara de cerca (a unos 20 cm), despacio y repisa por repisa. Lo revisado se pinta de verde.';
      rmEstado('ok', 'Mapa listo. Toca "Pasar la cámara".');
      rmDibujar();
      audit('Sacó foto del rack para el mapa');
    } catch (err) { rmEstado('warn', err.message || 'No se pudo preparar el mapa.'); }
  };
  $('#rmStart').onclick = async () => {
    if (!rm.listo) return;
    if (rm.corriendo) { detenerCamaraMapa(); rmEstado('', 'Cámara en pausa. Puedes seguir o terminar y sumar.'); return; }
    try {
      rm.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (err) { return rmEstado('warn', camaraError(err)); }
    const v = $('#rmVideo'); v.srcObject = rm.stream; v.hidden = false; await v.play();
    rm.corriendo = true;
    workerMapa().postMessage({ tipo: 'reiniciar' });
    $('#rmStart').innerHTML = ic('x') + ' Pausar cámara';
    rmCiclo();
  };
  // Un cuadro a la vez: se leen los códigos aquí (imagen completa) y el hilo del mapa lo ubica (imagen achicada).
  async function rmCiclo() {
    if (!rm.corriendo || !rm.listo) return;
    const v = $('#rmVideo');
    if (v.videoWidth) {
      rmCuadro.width = v.videoWidth; rmCuadro.height = v.videoHeight;
      const ctx = rmCuadro.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(v, 0, 0);
      const k = RM_ANCHO / rmCuadro.width;
      rmChico.width = RM_ANCHO; rmChico.height = Math.round(rmCuadro.height * k);
      rmChico.getContext('2d').drawImage(rmCuadro, 0, 0, rmChico.width, rmChico.height);
      let lecturas = [];
      try {
        // Solo los formatos de las cajas de remedios (EAN/UPC y DataMatrix): menos lecturas falsas.
        const res = await ZXingWASM.readBarcodes(ctx.getImageData(0, 0, rmCuadro.width, rmCuadro.height), { ...ZX_OPTS, formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'DataMatrix'], maxNumberOfSymbols: 30, tryRotate: false, tryInvert: false });
        lecturas = res.filter((r) => r.isValid && r.text && r.position);
      } catch (e) { /* cuadro sin lectura */ }
      const codigos = lecturas.map((r) => { const { it, code } = itemForCode(r.text); return { clave: it ? it.id : 'c:' + code, nombre: it ? it.producto : null, codigo: r.text, ancho1d: !/DataMatrix|QR/i.test(r.format), puntos: puntosDe(r).map(([x, y]) => [x * k, y * k]) }; });
      const img = rmChico.getContext('2d').getImageData(0, 0, rmChico.width, rmChico.height);
      const r = await rmPedir({ tipo: 'cuadro', img, codigos, t: Date.now() }, [img.data.buffer]);
      if (!rm.corriendo && !rm.listo) return;
      rm.cuadros++;
      if (r.error) rmEstado('warn', r.error);
      else if (r.ok && !r.conflicto) {
        rm.ubicados++;
        if (r.quad) rm.cobertura.push(r.quad);
        rm.cajas = r.cajas;
        rmEstado('ok', soloGuia() ? 'Ubicado · sigue por lo que está en gris' : `Ubicado · ${rmContadas().length} cajas en el mapa`);
        if (r.nuevas) beep(true);
      } else if (r.conflicto) rmEstado('warn', 'Se perdió la ubicación: vuelve a una zona verde del mapa y sigue desde ahí.');
      else rmEstado('warn', MOTIVOS_MAPA[r.motivo] || 'Buscando dónde estás en el mapa…');
      rmDibujar();
    }
    if (rm.corriendo) setTimeout(rmCiclo, 30);
  }
  // Confirma y suma al conteo las cajas contadas (mapa con foto o modo AR). Devuelve true si se sumaron.
  async function sumarCajas(inst, { origen, detalleExtra = '' }) {
    const grupos = new Map();
    for (const it of inst) { const k = it.nombre || 'c:' + it.codigo; const g = grupos.get(k) || { nombre: it.nombre, codigo: it.codigo, cajas: [] }; g.cajas.push(it); grupos.set(k, g); }
    const known = [...grupos.values()].filter((g) => g.nombre), unknown = [...grupos.values()].filter((g) => !g.nombre);
    const per = Math.max(1, Math.round(parseNum($('#scanQty').value)) || 1);
    const r = await ask({ title: `Se contaron ${inst.length} ${inst.length === 1 ? 'caja' : 'cajas'} ${origen === 'ar' ? 'con el modo AR' : 'en el mapa'}`,
      html: `<p class="small muted">Cada caja se contó una vez según su lugar en el rack${per > 1 ? `, de <b>${per}</b> unidades (Unidades por escaneo)` : ''}. Lo que no se pasó con la cámara no está contado: cuéntalo aparte si tiene productos.</p>
        <ul class="foto-res">${known.map((g) => `<li><b>${esc(g.nombre)}</b><span>${g.cajas.length} ${g.cajas.length === 1 ? 'caja' : 'cajas'}</span></li>`).join('')}
        ${unknown.map((g) => `<li class="otro"><span class="mono">${esc(g.codigo)}</span><span>${g.cajas.length} · no está en la lista (no se suma)</span></li>`).join('')}</ul>`,
      buttons: [{ label: 'Volver', value: '' }, { label: 'Sumar al conteo', value: 'ok', cls: 'primary' }] });
    if (r.value !== 'ok') return false;
    for (const g of known) for (const it of g.cajas) await processCode(it.codigo);
    audit(origen === 'ar' ? 'Contó con modo AR' : 'Contó con mapa del rack', { detalle: known.map((g) => `${g.nombre}: ${g.cajas.length}`).join(' · ') + detalleExtra + (unknown.length ? ` · ${unknown.reduce((s, g) => s + g.cajas.length, 0)} códigos fuera de la lista` : '') });
    flash(`${ic('check')}<span>Sumado ${origen === 'ar' ? 'con el modo AR' : 'desde el mapa'}: ${known.map((g) => `${esc(g.nombre)} +${g.cajas.length * per}`).join(' · ')}</span>`, 'ok');
    return true;
  }
  $('#rmFinish').onclick = async () => {
    if (!rm.listo) return;
    detenerCamaraMapa();
    if (soloGuia()) {
      audit('Usó el mapa del rack como guía', { detalle: `${rm.cajas.filter((c) => c.vistas >= 2).length} cajas reconocidas (no se suman) · ${rm.ubicados} de ${rm.cuadros} imágenes ubicadas` });
      flash(`${ic('check')}<span>Mapa cerrado. El conteo no cambió: se cuenta con la pistola o escaneando.</span>`, 'ok');
      return cerrarMapa();
    }
    if (await sumarCajas(rmContadas(), { origen: 'mapa', detalleExtra: ` · ${rm.ubicados} de ${rm.cuadros} imágenes ubicadas` })) cerrarMapa();
  };

  // ---------- Modo AR (beta): Android con ARCore (ver ar.js) ----------
  const arEstado = { sesion: null, sumar: false };
  // El botón solo aparece donde el navegador permite realidad aumentada.
  if (window.RackAR) RackAR.soportado().then((si) => { $('#rmAR').hidden = !si; });
  // Cajas del modo AR que ya cuentan; un código desconocido encima de una caja conocida es una mala lectura.
  function arContadas(reg) {
    const ok = reg.contadas(), conocidas = ok.filter((c) => c.nombre);
    return ok.filter((c) => c.nombre || !conocidas.some((k) => Math.hypot(k.u - c.u, k.v - c.v) < Math.max(k.r, c.r)));
  }
  function arPintarLista(reg) {
    const g = new Map();
    for (const it of arContadas(reg)) { const k = it.nombre || 'Código ' + it.codigo; g.set(k, (g.get(k) || 0) + 1); }
    $('#arList').innerHTML = [...g].map(([k, v]) => `<li class="${k.startsWith('Código ') ? 'otro' : ''}"><b>${esc(k)}</b><span>${v} ${v === 1 ? 'caja' : 'cajas'}</span></li>`).join('');
  }
  $('#rmAR').onclick = async () => {
    detenerCamaraMapa();
    await loadZXing();
    $('#arOverlay').hidden = false; $('#arList').innerHTML = ''; $('#arStatus').textContent = 'Iniciando…';
    arEstado.sumar = false;
    try {
      arEstado.sesion = await RackAR.iniciar({
        overlay: $('#arOverlay'),
        leer: async (img) => (await ZXingWASM.readBarcodes(img, { ...ZX_OPTS, formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'DataMatrix'], maxNumberOfSymbols: 30, tryRotate: false, tryInvert: false }))
          .filter((r) => r.isValid && r.text && r.position).map((r) => ({ text: r.text, format: r.format, puntos: puntosDe(r) })),
        aCodigo: (text) => { const { it, code } = itemForCode(text); return { clave: it ? it.id : 'c:' + code, nombre: it ? it.producto : null, codigo: text }; },
        alEstado: (txt, tipo) => { const e = $('#arStatus'); e.textContent = txt; e.className = tipo || ''; },
        alCambio: (reg, nuevas) => { arPintarLista(reg); if (nuevas && nuevas.length) beep(true); },
        alTerminar: async (reg) => {
          $('#arOverlay').hidden = true;
          const sesion = arEstado.sesion; arEstado.sesion = null;
          if (!sesion) return;
          const inst = arContadas(reg);
          if (soloGuia()) { audit('Usó el modo AR como guía', { detalle: `${inst.length} cajas reconocidas (no se suman)` }); return; }
          if (arEstado.sumar && inst.length) { if (await sumarCajas(inst, { origen: 'ar' })) cerrarMapa(); }
          else if (inst.length) audit('Salió del modo AR sin sumar', { detalle: `${inst.length} cajas no sumadas` });
        },
      });
      audit('Abrió modo AR');
    } catch (err) {
      $('#arOverlay').hidden = true;
      rmEstado('warn', 'No se pudo abrir el modo AR en esta tablet (' + (err && err.message ? err.message : 'sin soporte') + '). Usa el mapa con foto.');
    }
  };
  $('#arFijar').onclick = () => {
    if (!arEstado.sesion) return;
    if (arEstado.sesion.fijarRack()) { $('#arFijar').textContent = 'Volver a fijar rack'; audit('Fijó el plano del rack (AR)'); }
    else $('#arStatus').textContent = 'Todavía no se reconoce el rack: muévete despacio frente a él.';
  };
  $('#arFin').onclick = () => { if (arEstado.sesion) { arEstado.sumar = true; arEstado.sesion.terminar(); } };
  $('#arSalir').onclick = () => { if (arEstado.sesion) { arEstado.sumar = false; arEstado.sesion.terminar(); } };


  // =========================================================
  // RESULTADOS
  // =========================================================
  $('#btnFinish').onclick = () => finishCount();

  async function finishCount() {
    if (!current.finishedAt) {
      const pending = current.items.filter((i) => !qty(i)).length;
      const ciego = esCiego();
      const nEsc = current.items.filter((i) => qty(i) > 0).length + current.extras.length;
      const uEsc = current.items.reduce((s, i) => s + qty(i), 0) + current.extras.reduce((s, x) => s + x.cantidad, 0);
      const r = await ask({ title: ciego ? '¿Terminaste de recibir?' : '¿Terminaste de contar?',
        html: `<p>${ciego ? `Escaneaste <b>${nEsc}</b> ${nEsc === 1 ? 'producto' : 'productos'} (<b>${uEsc}</b> unid.). Lo que no escaneaste se toma como que no llegó.` : pending ? `Hay <b>${pending}</b> ${pending === 1 ? 'producto' : 'productos'} sin contar; se tomarán como <b>${T(current).cero}</b>.` : 'Todos los productos tienen conteo.'}</p>
          <label>Contado por<input name="por" placeholder="Nombre de quien contó" value="${esc(((current.tramos || []).slice(-1)[0] || {}).por || (me ? me.nombre : lastPerson()))}" ${me ? 'readonly' : ''}></label>
          <p class="small muted">${isStaff() ? 'Al ver las diferencias el conteo queda cerrado.' : 'Al finalizar ya no podrás cambiar las cantidades. La QF revisará el conteo.'}</p>`,
        buttons: [{ label: ciego ? 'Seguir escaneando' : 'Seguir contando', value: '' }, { label: isStaff() ? (ciego ? 'Sí, ver el detalle' : 'Sí, ver diferencias') : 'Sí, finalizar', value: 'ok', cls: 'primary' }] });
      if (r.value !== 'ok') return;
      const ahora = Date.now();
      const ult = (current.tramos || [])[(current.tramos || []).length - 1];
      // Hasta "pausaMin" sin registrar antes de cerrar = revisando y cerrando; si pasó más, solo esos minutos son trabajo.
      if (ult) ult.fin = Math.min(ahora, ult.fin + pausaMs());
      current.finishedAt = ahora;
      // "Contó" es quien registró el conteo (último tramo); si lo cierra la QF, queda aparte como quien cerró.
      current.contadoPor = (ult && ult.por) || (r.fields.por || '').trim();
      if (me && current.contadoPor !== me.nombre) current.cerradoPor = me.nombre;
      const tc = tiempoConteo(current);
      audit('Finalizó conteo', { detalle: `${current.items.filter((i) => qty(i) > 0).length} productos con cantidad · ${current.items.filter((i) => !qty(i)).length} sin contar · ${current.extras.length} agregados${tc ? ` · total ${fmtDur(tc.total)}, contando ${fmtDur(tc.activo)}, ${tc.pausas.filter((x) => x > 0).length} pausa(s)` : ''}`, duracionSeg: tc ? Math.round(tc.total / 1000) : null });
      try { localStorage.setItem('revision-responsable', current.contadoPor); } catch (e) { /* sin almacenamiento */ }
      if (!(await commitNow())) { current.finishedAt = null; delete current.cerradoPor; return; }
    }
    if (!isStaff()) {
      // El auxiliar solo recibe la confirmación; las desviaciones las ve el QF.
      const n = current.items.filter((i) => qty(i) > 0).length + current.extras.length;
      await ask({ title: 'Conteo finalizado', html: `<div class="done-ok">${ic('check')}</div>
        <p class="center">Quedó registrado tu conteo de <b>${n.toLocaleString('es')}</b> productos.<br>La QF revisará las desviaciones.</p>`,
        buttons: [{ label: 'Volver al inicio', value: 'ok', cls: 'primary' }] });
      return renderHome();
    }
    renderResults();
  }

  function lastPerson() {
    try { return localStorage.getItem('revision-responsable') || ''; } catch (e) { return ''; }
  }
  const fmtDur = (ms) => { const m = Math.round(ms / 60000); return ms <= 0 ? '0 min' : m < 1 ? 'menos de 1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };

  // Costo unitario: el del pedido o, si no tiene, el del maestro / lista de precios.
  function priceFor(sku, ean) {
    const p = (sku && catalogIndex().sku.get(normCode(sku))) || (ean && catalogIndex().ean.get(normCode(ean)));
    return p && p.precio ? p.precio : 0;
  }
  // Revisión del QF por producto: { decision: 'correcta' | 'corregida', cantidad, obs, por, ts, seg, origen }.
  // Compatibilidad: los recuentos antiguos (o.recount) se leen como "corregida".
  function reviewOf(o, id) {
    const r = (o.review || {})[id];
    if (r) return r;
    const old = (o.recount || {})[id];
    return old != null ? { decision: 'corregida', cantidad: old, obs: '', por: o.recountBy || '', ts: null, seg: null, origen: 'diferencia' } : null;
  }
  const sampledIds = (o) => new Set((o.samples || []).flatMap((m) => m.ids));

  function computeResults(o) {
    const t = T(o);
    const sampled = sampledIds(o);
    const mk = (base, contadoAux, esperado, estadoExtra) => {
      const rv = reviewOf(o, base.id);
      const recuento = rv && rv.decision === 'corregida' ? rv.cantidad : null;
      const contado = recuento ?? contadoAux;
      const dif = contado - esperado;
      const difAux = contadoAux - esperado;
      let estado = estadoExtra || 'OK';
      if (!estadoExtra) {
        if (dif < 0) estado = contado === 0 ? t.noLlego : 'Faltante';
        else if (dif > 0) estado = 'Sobrante';
      }
      const precio = base.precio || priceFor(base.sku, base.codigo);
      return { ...base, contadoAux, recuento, review: rv, muestra: sampled.has(base.id), contado, esperado, dif, difAux, estado, precio,
        valor: +(dif * precio).toFixed(2), valorAux: +(difAux * precio).toFixed(2) };
    };
    const rows = o.items.map((i) => mk({ id: i.id, codigo: i.codigo, sku: i.sku || '', categoria: i.categoria || '', producto: i.producto, lote: i.lote, precio: i.precio },
      o.counts[i.id] || 0, i.cantidad));
    for (const x of o.extras) {
      // Un producto que llegó con otro lote vale lo mismo que el del pedido (si no, el sobrante quedaría en $0).
      const mismo = x.codigo ? o.items.find((i) => normCode(i.codigo) === normCode(x.codigo) && i.precio) : null;
      rows.push(mk({ id: x.id, codigo: x.codigo, sku: x.sku || (mismo ? mismo.sku || '' : ''), categoria: mismo ? mismo.categoria || '' : '', producto: x.producto, lote: x.lote, precio: mismo ? mismo.precio : 0 },
        x.cantidad, 0, x.motivo === 'Lote distinto al enviado' ? 'Lote distinto' : t.extra));
    }
    return rows;
  }
  // Lo que el QF debe revisar: toda desviación del conteo del auxiliar y toda la muestra aleatoria.
  const mustReview = (r) => r.difAux !== 0 || r.muestra;

  // Clasificación ABC de las desviaciones del conteo: A = 80 % del valor, B = siguiente 15 %, C = resto.
  // Sin costos, se ordena por unidades de diferencia.
  // Clase ABC: por valor si hay costos; sin costos, por unidades.
  // Caso mixto: una desviación sin costo no se puede valorizar, así que no se la deja al final (sería C por
  // tener $0): se marca "sin costo", va primero y cuenta como A para que la QF la mire antes.
  function classifyABC(rows) {
    const diffs = rows.filter((r) => r.difAux !== 0);
    const byValue = diffs.some((r) => r.precio > 0);
    const key = (r) => (byValue ? Math.abs(r.valorAux) : Math.abs(r.difAux));
    const sinCosto = byValue ? diffs.filter((r) => !(r.precio > 0)) : [];
    const conCosto = byValue ? diffs.filter((r) => r.precio > 0) : diffs;
    sinCosto.sort((a, b) => Math.abs(b.difAux) - Math.abs(a.difAux));
    conCosto.sort((a, b) => key(b) - key(a));
    const total = conCosto.reduce((s, r) => s + key(r), 0) || 1;
    let acc = 0;
    for (const r of conCosto) {
      const before = acc / total;
      r.abc = before < 0.8 ? 'A' : before < 0.95 ? 'B' : 'C';
      acc += key(r);
    }
    sinCosto.forEach((r) => { r.abc = 'A'; r.sinCosto = true; });
    rows.forEach((r) => { if (r.difAux === 0) r.abc = ''; });
    return { byValue, order: [...sinCosto, ...conCosto], key, sinCosto: sinCosto.length };
  }

  function renderResults() {
    if (!isStaff()) { audit('Intento de ver el reporte de desviaciones', { resultado: 'denegado' }); return renderHome(); }
    show('results', current.nombre);
    $('#abcFilter').value = '';
    $('#reportSearch').value = '';
    audit('Abrió reporte de desviaciones');
    // Hito del proceso: la primera vez que el QF abre el reporte de un conteo terminado.
    if (current.finishedAt && !current.revisionIni && !current.verifiedAt && role() === 'qf') {
      current.revisionIni = Date.now();
      audit('Inició la revisión del conteo');
      save();
    }
    renderSummary();
    renderResultsTable();
  }

  function renderSummary() {
    const rows = computeResults(current);
    const { byValue, order, sinCosto } = classifyABC(rows);
    const t = T(current);
    const falt = rows.filter((r) => r.dif < 0), sobr = rows.filter((r) => r.dif > 0);
    const uFalt = -falt.reduce((s, r) => s + r.dif, 0), uSobr = sobr.reduce((s, r) => s + r.dif, 0);
    const vFalt = -falt.reduce((s, r) => s + r.valor, 0), vSobr = sobr.reduce((s, r) => s + r.valor, 0);
    const ok = rows.length - order.length;
    const pct = rows.length ? (ok === rows.length ? 100 : Math.min(99, Math.round((ok / rows.length) * 100))) : 0;
    const nA = order.filter((r) => r.abc === 'A'), nB = order.filter((r) => r.abc === 'B'), nC = order.filter((r) => r.abc === 'C');
    const req = rows.filter(mustReview);
    const done = req.filter((r) => r.review).length;
    const doneA = nA.filter((r) => r.review).length;
    const samp = rows.filter((r) => r.muestra);
    const vPct = req.length ? (done === req.length ? 100 : Math.min(99, Math.round((done / req.length) * 100))) : 100;
    const tcK = tiempoConteo(current);
    const dur = tcK ? fmtDur(tcK.total) : current.startedAt && current.finishedAt ? fmtDur(current.finishedAt - current.startedAt) : '';
    const money = (v) => (Math.abs(v) >= 1e6 ? (v < 0 ? '-$ ' : '$ ') + (Math.abs(v) / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 }) + ' M' : clp(v));
    const prod = (n) => `${n.toLocaleString('es-CL')} ${n === 1 ? 'producto' : 'productos'}`;
    $('#summary').innerHTML = `
      ${current.finishedAt ? '' : `<div class="banner-avance">${ic('alert')}<span><b>Avance del conteo, todavía abierto.</b> Las cantidades pueden cambiar. Para revisar y aprobar, el conteo debe estar cerrado.</span></div>`}
      <div class="page-head">
        <div>
          <span class="kicker">${[t.Doc, esc(current.sucursal || 'Sucursal'), current.fechaSistema && esc(fechaDoc(current)), current.finishedAt ? 'finalizado ' + fmtDate(current.finishedAt) : 'conteo abierto', current.contadoPor && 'contó ' + esc(current.contadoPor), dur, current.reopened && `reabierto ${current.reopened}×`].filter(Boolean).join(' · ')}</span>
          <h2 class="page-title">${current.tipo === 'inventario' ? 'Reporte de desviaciones' : 'Diferencias del pedido'}</h2>
        </div>
        ${current.verifiedAt ? `<span class="pill ok big-pill">${ic('check')} Aprobado por ${esc(current.verifiedBy || 'QF')} · ${fmtDate(current.verifiedAt)}</span>` : ''}
        ${current.verifiedAt && current.aproboQuienConto ? `<span class="pill warn big-pill" title="Quien aprobó también registró cantidades en este documento">${ic('alert')} Aprobó quien también contó</span>` : ''}
      </div>
      ${byValue || !order.length ? '' : `<div class="load-status warn" style="margin-bottom:14px">${ic('alert')}<span>Sin costos cargados: el orden ABC se calcula por <b>unidades</b> de diferencia. Para ordenarlo por valor, ${isAdmin() ? 'carga los costos en Menú → Maestro de productos' : 'pídele al administrador que cargue los costos'}.</span></div>`}
      <div class="kpis five">
        <div class="kpi ${order.length ? '' : 'ok'}"><div class="l">Exactitud del conteo</div><div class="v">${pct}%</div><div class="s">${ok.toLocaleString('es-CL')} de ${rows.length.toLocaleString('es-CL')} líneas sin desviación</div><div class="meter"><span style="width:${pct}%"></span></div></div>
        <div class="kpi ${uFalt ? 'bad' : ''}"><div class="l">Faltan</div><div class="v">${byValue ? money(vFalt) : uFalt.toLocaleString('es-CL')}</div><div class="s">${uFalt.toLocaleString('es-CL')} unid. · ${prod(falt.length)}</div></div>
        <div class="kpi ${uSobr ? 'warn' : ''}"><div class="l">Sobran</div><div class="v">${byValue ? money(vSobr) : uSobr.toLocaleString('es-CL')}</div><div class="s">${uSobr.toLocaleString('es-CL')} unid. · ${prod(sobr.length)}</div></div>
        <div class="kpi"><div class="l">Desviaciones ABC</div><div class="v abc-v"><span class="abc A">A ${nA.length}</span><span class="abc B">B ${nB.length}</span><span class="abc C">C ${nC.length}</span></div><div class="s">${byValue ? 'por valor' : 'por unidades'} · A = 80 % del total${sinCosto ? ` · <b class="warn-t">${sinCosto} sin costo (van en A)</b>` : ''}</div></div>
        <div class="kpi ${vPct === 100 ? 'ok' : ''}"><div class="l">Revisión QF</div><div class="v">${done.toLocaleString('es-CL')} / ${req.length.toLocaleString('es-CL')}</div><div class="s">Clase A: ${doneA} de ${nA.length}${samp.length ? ` · aleatorias: ${samp.filter((r) => r.review).length} de ${samp.length}` : ''}</div><div class="meter"><span style="width:${vPct}%"></span></div></div>
      </div>
      ${procesoHtml(current)}
      ${tiempoHtml(current)}`;
    $('#btnApprove').hidden = !!current.verifiedAt;
    $('#btnRandom').hidden = !!current.verifiedAt;
  }

  // Tiempo del conteo: total, tiempo contando, pausas y cada tramo en una línea de tiempo.
  const hhmm = (ts) => new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ts);
  function tiempoHtml(o) {
    const tc = tiempoConteo(o);
    if (!tc) return '';
    const span = Math.max(tc.total, 1);
    const pct = (ms) => (ms / span) * 100;
    const pausaTot = tc.pausas.reduce((s, x) => s + x, 0) + tc.cola;
    const nPausas = tc.pausas.filter((x) => x > 0).length + (tc.cola ? 1 : 0);
    const regs = tc.tramos.reduce((s, x) => s + (x.n || 0), 0);
    const ritmo = tc.activo >= 60000 ? regs / (tc.activo / 60000) : null;
    const maxPausa = tc.pausas.length ? Math.max(...tc.pausas) : 0;
    // Segmentos de la barra: tramo (contando) y pausa, en orden y proporcionales al tiempo.
    const seg = [];
    const filas = [];
    tc.tramos.forEach((x, i) => {
      if (i && tc.pausas[i - 1] > 0) {
        const d = tc.pausas[i - 1], larga = tc.pausas.length > 1 && d === maxPausa;
        seg.push(`<span class="tl-seg pausa" style="flex-grow:${pct(d)}" title="Pausa de ${fmtDur(d)}">${pct(d) >= 9 ? `Pausa ${fmtDur(d)}` : ''}</span>`);
        filas.push(`<li class="tl-row pausa"><i></i><b>Pausa</b><span>${hhmm(tc.pausaDesde[i - 1])}–${hhmm(x.ini)}</span><span class="dur">${fmtDur(d)}</span><span class="muted">sin registros${larga ? ' · <em>la más larga</em>' : ''}</span></li>`);
      }
      const d = x.fin - x.ini;
      seg.push(`<span class="tl-seg" style="flex-grow:${Math.max(pct(d), 1.2)}" title="Tramo ${i + 1}: ${fmtDur(d)}">${pct(d) >= 5 ? fmtDur(d) : ''}</span>`);
      filas.push(`<li class="tl-row"><i></i><b>Tramo ${i + 1}</b><span>${hhmm(x.ini)}–${hhmm(x.fin)}</span><span class="dur">${fmtDur(d)}</span><span class="muted">${(x.n || 0).toLocaleString('es-CL')} ${(x.n || 0) === 1 ? 'registro' : 'registros'}${x.por ? ' · ' + esc(x.por) : ''}${x.cont ? ' · sin conexión (hora de la tablet)' : ''}</span></li>`);
    });
    if (tc.cola) {
      const ult = tc.tramos[tc.tramos.length - 1].fin;
      seg.push(`<span class="tl-seg pausa" style="flex-grow:${pct(tc.cola)}" title="Sin registros hasta el cierre: ${fmtDur(tc.cola)}">${pct(tc.cola) >= 9 ? `Pausa ${fmtDur(tc.cola)}` : ''}</span>`);
      filas.push(`<li class="tl-row pausa"><i></i><b>Pausa</b><span>${hhmm(ult)}–${hhmm(tc.fin)}</span><span class="dur">${fmtDur(tc.cola)}</span><span class="muted">sin registros hasta que se cerró el conteo</span></li>`);
    }
    const pctActivo = tc.total > 0 ? Math.round((tc.activo / tc.total) * 100) : 100;
    return `<div class="card pad tiempo">
      <div class="tiempo-head"><h3 class="card-title">${ic('clock')} Tiempo del conteo</h3>
        <span class="muted small">${((rg) => rg.gracia ? `Hasta ${rg.min} min sin registrar se considera contando; desde ahí, pausa.` : `Es pausa cuando pasan más de ${rg.min} min sin registrar nada.`)(reglaPausa(o))}</span></div>
      <div class="tiempo-kpis">
        <div><span>Horario</span><b>${hhmm(tc.ini)}–${hhmm(tc.fin)}</b><small>${fmtDate(tc.ini).slice(0, 10)}</small></div>
        <div><span>Tiempo total</span><b>${fmtDur(tc.total)}</b><small>de principio a fin</small></div>
        <div class="ok"><span>Contando</span><b>${fmtDur(tc.activo)}</b><small>${pctActivo} % del tiempo total</small></div>
        <div class="${nPausas ? 'warn' : ''}"><span>En pausa</span><b>${nPausas ? fmtDur(pausaTot) : '0 min'}</b><small>${nPausas ? `${nPausas} ${nPausas === 1 ? 'pausa' : 'pausas'}` : 'sin pausas'}</small></div>
        <div><span>Ritmo</span><b>${ritmo === null ? '—' : ritmo.toLocaleString('es-CL', { maximumFractionDigits: ritmo < 10 ? 1 : 0 })}</b><small>registros por minuto contando</small></div>
      </div>
      <div class="tl-bar" aria-hidden="true">${seg.join('')}</div>
      <div class="tl-axis" aria-hidden="true"><span>${hhmm(tc.ini)}</span><span>${hhmm(tc.fin)}</span></div>
      <ol class="tl-rows">${filas.join('')}</ol>
    </div>`;
  }

  // Tiempos del proceso completo: carga → conteo → revisión del QF → aprobación.
  function tiemposProceso(o) {
    const tc = tiempoConteo(o);
    const h = {
      cargado: o.creado || null,
      inicio: tc ? tc.ini : (o.startedAt || null),
      fin: o.finishedAt || null,
      revision: o.revisionIni || (o.verifiedAt ? o.finishedAt : null),
      aprobado: o.verifiedAt || null,
    };
    const d = (a, b) => (a && b && b >= a ? b - a : null);
    return { h, espera: d(h.cargado, h.inicio), conteo: d(h.inicio, h.fin), esperaRev: d(h.fin, h.revision),
      revision: d(h.revision, h.aprobado), total: d(h.cargado, h.aprobado) };
  }
  function procesoHtml(o) {
    const p = tiemposProceso(o);
    if (!p.h.cargado) return '';
    const dia = (ts) => new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit' }).format(ts).replace('/', '-');
    const hora = (ts) => ts ? (dia(ts) === dia(p.h.cargado) ? hhmm(ts) : `${dia(ts)} ${hhmm(ts)}`) : '';
    const hitos = [[o.tipo === 'inventario' ? 'PDF cargado' : 'Pedido cargado', p.h.cargado], ['Inicio del conteo', p.h.inicio], ['Fin del conteo', p.h.fin], ['Inicio revisión QF', p.h.revision], ['Aprobado', p.h.aprobado]];
    const tramos = [['Espera antes de contar', p.espera], ['Conteo', p.conteo], ['Espera de revisión', p.esperaRev], ['Revisión de la QF', p.revision]];
    const vivo = (i) => hitos[i][1] && !hitos[i + 1][1];
    const total = p.total !== null ? fmtDur(p.total) : `${fmtDur(Date.now() - p.h.cargado)} hasta ahora`;
    const cierre = `<div class="cierre">
        <div><span>Inicio del ${esc(T(o).doc)}</span><b>${p.h.inicio ? fmtDate(p.h.inicio) : 'Aún no se empieza a contar'}</b></div>
        <div><span>Término</span><b>${p.h.aprobado ? fmtDate(p.h.aprobado) : p.h.fin ? 'En revisión de la QF' : 'En curso'}</b></div>
        <div><span>Cerrado por</span><b>${o.verifiedBy ? esc(o.verifiedBy) : '—'}</b></div>
      </div>
      ${o.obsCierre ? `<div class="obs-cierre"><span>Observación general del cierre</span><p>${esc(o.obsCierre)}</p></div>` : ''}`;
    return `<div class="card pad proceso">
      ${cierre}
      <div class="tiempo-head"><h3 class="card-title">${ic('history')} Tiempos del proceso</h3>
        <span class="proceso-total">Total: <b>${total}</b></span></div>
      <ol class="proceso-line">${hitos.map(([n, ts], i) => `
        <li class="hito ${ts ? 'ok' : ''}"><span class="dot"></span><b>${n}</b><span class="muted">${ts ? hora(ts) : 'pendiente'}</span></li>
        ${i < tramos.length ? `<li class="tramo ${tramos[i][1] !== null ? '' : vivo(i) ? 'vivo' : 'nada'}"><span>${tramos[i][0]}</span><b>${tramos[i][1] !== null ? fmtDur(tramos[i][1]) : vivo(i) ? 'en curso' : '—'}</b></li>` : ''}`).join('')}
      </ol>
      ${o.reopened ? `<p class="small muted" style="margin:0">El conteo se reabrió ${o.reopened} vez(es): las horas son las del último cierre.</p>` : ''}
    </div>`;
  }

  let resultsLimit = { sig: '', n: 100 };
  function renderResultsTable() {
    const rows = computeResults(current);
    const { key } = classifyABC(rows);
    const f = $('#abcFilter').value;
    const q = normText($('#reportSearch').value);
    const rank = { A: 0, B: 1, C: 2, '': 3 };
    let list;
    if (q) list = rows.filter((r) => normText(`${r.producto} ${r.sku} ${r.codigo} ${r.lote} ${r.categoria}`).includes(q));
    else {
      const pass = {
        '': (r) => mustReview(r) || r.review || evOf(current, r.id),
        pend: (r) => mustReview(r) && !r.review,
        rev: (r) => !!r.review,
        A: (r) => r.abc === 'A', B: (r) => r.abc === 'B', C: (r) => r.abc === 'C',
        muestra: (r) => r.muestra,
        todo: () => true,
      }[f] || (() => true);
      list = rows.filter(pass);
    }
    list.sort((a, b) => rank[a.abc] - rank[b.abc] || key(b) - key(a) || COLLATOR.compare(a.producto, b.producto));
    if (!list.length) {
      const msg = q ? `No hay productos que coincidan con “${esc($('#reportSearch').value)}”.`
        : f === 'pend' ? 'No quedan desviaciones pendientes de revisión.' : f === 'muestra' ? 'Aún no hay revisión aleatoria. Usa el botón Revisión aleatoria.'
          : f ? 'No hay productos en esta vista.' : 'Todo correcto: ' + T(current).ok + '.';
      $('#resultsTable').innerHTML = `<div class="card good-msg">${ic('check')} ${msg}</div>`;
      return;
    }
    const t = T(current);
    const locked = !!current.verifiedAt;
    // Se dibujan 100 filas y se agregan más a pedido (con 1.000+ desviaciones la tablet no se traba).
    const sig = f + '|' + q + '|' + current.id;
    if (sig !== resultsLimit.sig) resultsLimit = { sig, n: 100 };
    const shown = list.slice(0, resultsLimit.n);
    $('#resultsTable').innerHTML = `<div class="card"><div class="table-wrap"><table class="results">
      <thead><tr><th>Clase</th><th>Producto</th><th class="num">${t.debia}</th><th class="num">Contado</th><th class="num">Dif.</th><th class="num">Valor</th><th>Revisión QF</th></tr></thead>
      <tbody>${shown.map((r) => {
        const rv = r.review;
        const revTxt = rv ? (rv.decision === 'corregida' ? `Corregida a ${rv.cantidad}` : 'Cantidad correcta') : '';
        return `<tr data-rid="${esc(r.id)}" class="${rv ? 'verified' : ''}">
        <td data-label="Clase">${r.abc ? `<span class="abc ${r.abc}">${r.abc}</span>` : ''}${r.sinCosto ? '<span class="pill warn" title="Este producto no tiene costo: no se puede valorizar">sin costo</span>' : ''}</td>
        <td data-label="Producto" class="c-prod"><b>${esc(r.producto)}</b><div class="sub">${[r.sku && `<span class="mono">${esc(r.sku)}</span>`, r.codigo && `<span class="mono">${esc(r.codigo)}</span>`, r.lote && `Lote <span class="mono">${esc(r.lote)}</span>`, r.categoria && esc(r.categoria)].filter(Boolean).join(' · ')}</div>
          <div class="state-cell" style="margin-top:6px"><span class="pill ${r.dif === 0 ? 'ok' : r.dif < 0 ? 'bad' : 'warn'}">${esc(r.estado)}</span>${r.muestra ? '<span class="pill sample">Aleatoria</span>' : ''}${vencPill(r.id)}</div>${evHtml(r.id)}</td>
        <td data-label="${t.debia}" class="num">${r.esperado.toLocaleString('es-CL')}</td>
        <td data-label="Contado" class="num">${r.contadoAux.toLocaleString('es-CL')}${r.recuento !== null ? `<div class="sub">QF: ${r.recuento.toLocaleString('es-CL')}</div>` : ''}</td>
        <td data-label="Dif." class="num ${r.dif < 0 ? 'd-neg' : r.dif > 0 ? 'd-pos' : ''}">${r.dif > 0 ? '+' : ''}${r.dif.toLocaleString('es-CL')}</td>
        <td data-label="Valor" class="num">${r.precio ? clp(r.valor) : '<span class="muted">—</span>'}</td>
        <td data-label="Revisión QF"><div class="rev-cell">
          ${rv ? `<span class="pill ok">${ic('check')} ${esc(revTxt)}</span><span class="sub">${esc(rv.por || '')}${rv.ts ? ' · ' + fmtDate(rv.ts) : ''}${rv.seg ? ' · ' + fmtSecs(rv.seg) : ''}</span>${rv.obs ? `<span class="obs">“${esc(rv.obs)}”</span>` : ''}`
            : mustReview(r) ? '<span class="pill warn">Pendiente</span>' : ''}
          <div class="state-cell">${locked ? '' : `<button class="btn sm ${rv ? 'ghost' : 'primary'}" data-review="${r.id}">${ic(rv ? 'edit' : 'check')} ${rv ? 'Editar' : 'Revisar'}</button>`}${evButton(current, r.id, 'data-rev')}</div>
        </div></td>
      </tr>`;
      }).join('')}</tbody></table></div>
      ${list.length > shown.length ? `<p class="small muted center" style="padding:10px 14px;margin:0">Mostrando ${shown.length.toLocaleString('es-CL')} de ${list.length.toLocaleString('es-CL')} · <button class="btn sm ghost" type="button" data-more-res>Mostrar ${Math.min(200, list.length - shown.length)} más</button></p>` : ''}</div>`;
    fillPhotos($('#resultsTable'));
  }

  // ---------- Revisión de un producto por el QF (se mide el tiempo que lo tuvo abierto) ----------
  async function openReview(id, draft = null, startT = null) {
    const rows = computeResults(current);
    classifyABC(rows);
    const r = rows.find((x) => x.id === id);
    if (!r || current.verifiedAt || !isStaff()) return;
    if (!current.finishedAt) return info('El conteo sigue abierto', 'Las revisiones se hacen cuando el conteo está cerrado: así lo revisado no cambia después.');
    const origen = r.difAux !== 0 ? 'diferencia' : r.muestra ? 'aleatoria' : 'búsqueda';
    const t0 = startT || Date.now();
    const rv = r.review;
    const pre = draft || (rv ? { decision: rv.decision, cantidad: rv.cantidad, obs: rv.obs } : {});
    const ev = evOf(current, r.id);
    const t = T(current);
    const masMenos = r.difAux > 0 ? `realmente hay <b>${r.difAux} más</b> de lo que dice ${t.debia.toLowerCase()}` : r.difAux < 0 ? `realmente hay <b>${-r.difAux} menos</b> de lo que dice ${t.debia.toLowerCase()}` : 'el conteo coincide';
    const p = ask({ title: r.producto,
      html: `<p class="small muted">${[r.sku && 'Material ' + esc(r.sku), r.codigo && 'EAN ' + esc(r.codigo), r.lote && 'Lote ' + esc(r.lote), r.categoria && esc(r.categoria)].filter(Boolean).join(' · ')}${r.abc ? ` · <span class="abc ${r.abc}">${r.abc}</span>` : ''}${r.muestra ? ' · <span class="pill sample">Aleatoria</span>' : ''}</p>
        <div class="rev-facts">
          <div><span>${t.debia}</span><b>${r.esperado.toLocaleString('es-CL')}</b></div>
          <div><span>Contó ${esc(current.contadoPor || 'auxiliar')}</span><b>${r.contadoAux.toLocaleString('es-CL')}</b></div>
          <div><span>Diferencia</span><b class="${r.difAux < 0 ? 'd-neg' : r.difAux > 0 ? 'd-pos' : ''}">${r.difAux > 0 ? '+' : ''}${r.difAux}</b></div>
          <div><span>Valor</span><b>${r.precio ? clp(r.valorAux) : '—'}</b></div>
        </div>
        ${ev ? `<p class="small"><b>Evidencia del conteo:</b> ${esc(ev.motivo || '')}${ev.motivo && ev.nota ? ' · ' : ''}${esc(ev.nota || '')}${ev.fotos.length ? ` · ${ev.fotos.length} foto(s)` : ''}</p>` : ''}
        <div class="choice-list">
          <label class="choice"><input type="radio" name="decision" value="correcta" ${pre.decision === 'correcta' ? 'checked' : ''}>
            <span><b>La cantidad contada es correcta</b><small>Lo verifiqué: ${masMenos}.</small></span></label>
          <label class="choice"><input type="radio" name="decision" value="corregida" ${pre.decision === 'corregida' ? 'checked' : ''}>
            <span><b>Corregir la cantidad</b><small>Al recontar, la cantidad real es:</small>
            <input class="choice-qty" name="cantidad" type="number" inputmode="numeric" min="0" placeholder="Cantidad" value="${pre.decision === 'corregida' && pre.cantidad != null ? esc(pre.cantidad) : ''}"></span></label>
        </div>
        <label>Observación<textarea name="obs" rows="2" maxlength="1000" placeholder="Ej: 2 cajas estaban en bodega; producto vencido apartado">${esc(pre.obs || '')}</textarea></label>
        <p class="rev-timer" id="revTimer">Revisando desde hace 0 s</p>`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Guardar revisión', value: 'ok', cls: 'primary' }] });
    const tick = setInterval(() => { const el = $('#revTimer'); if (el) el.textContent = 'Revisando desde hace ' + fmtSecs(Math.round((Date.now() - t0) / 1000)); }, 1000);
    // Escribir una cantidad marca la opción "Corregir".
    const qtyIn = $('#dlgBody [name=cantidad]');
    qtyIn.addEventListener('input', () => { $('#dlgBody [value=corregida]').checked = true; });
    const res = await p;
    clearInterval(tick);
    // Si falta algo, se avisa y se vuelve a abrir con lo ya escrito (el tiempo sigue corriendo).
    const sinObs = String(res.fields.obs || '').trim().length < 2;
    if (res.value === 'ok' && (!res.fields.decision || (res.fields.decision === 'corregida' && String(res.fields.cantidad || '').trim() === '') || sinObs)) {
      const keep = res.fields;
      const falta = !keep.decision ? 'Elige si la cantidad es correcta o si hay que corregirla.'
        : keep.decision === 'corregida' && String(keep.cantidad || '').trim() === '' ? 'Escribe la cantidad real que encontraste al recontar.'
          : 'Escribe una observación: qué revisaste o por qué la cantidad es esa (por ejemplo, "Recontado en góndola y bodega").';
      const back = await ask({ title: 'Falta completar', html: `<p>${falta}</p>`,
        buttons: [{ label: 'Descartar', value: '' }, { label: 'Volver a la revisión', value: 'back', cls: 'primary' }] });
      if (back.value === 'back') return openReview(id, keep, t0);
      res.value = '';
    }
    const seg = Math.round((Date.now() - t0) / 1000);
    const base = { producto: r.producto, sku: r.sku || r.codigo || null, duracionSeg: seg };
    if (res.value !== 'ok') {
      audit('Vio producto sin guardar revisión', { ...base, detalle: `origen: ${origen}` });
      return;
    }
    const f = res.fields;
    const nueva = { decision: f.decision, cantidad: f.decision === 'corregida' ? topeCant(parseNum(f.cantidad)) : null,
      obs: (f.obs || '').trim(), por: me.nombre, porId: me.id, ts: Date.now(), seg: (rv && rv.seg ? rv.seg : 0) + seg, origen };
    current.review = current.review || {};
    current.review[id] = nueva;
    if (current.recount) delete current.recount[id];
    save();
    audit(rv ? 'Modificó revisión de producto' : 'Revisó producto', { ...base,
      detalle: `${nueva.decision === 'corregida' ? `corregida a ${nueva.cantidad}` : 'cantidad correcta'} · ${t.debia.toLowerCase()} ${r.esperado}, contado ${r.contadoAux}${rv ? ` (antes: ${rv.decision === 'corregida' ? 'corregida a ' + rv.cantidad : 'correcta'})` : ''} · origen: ${origen}${nueva.obs ? ' · obs: ' + nueva.obs : ''}` });
    renderSummary();
    renderResultsTable();
  }

  $('#resultsTable').addEventListener('click', (e) => {
    if (e.target.closest('[data-more-res]')) { resultsLimit.n += 200; return renderResultsTable(); }
    const b = e.target.closest('[data-review]');
    if (b) openReview(b.dataset.review);
  });
  $('#abcFilter').onchange = () => { audit('Filtró reporte', { detalle: $('#abcFilter').options[$('#abcFilter').selectedIndex].textContent }); renderResultsTable(); };
  let searchLogTimer, lastLogged = '';
  $('#reportSearch').oninput = () => {
    renderResultsTable();
    clearTimeout(searchLogTimer);
    const v = $('#reportSearch').value.trim();
    if (v.length >= 3 && v !== lastLogged) searchLogTimer = setTimeout(() => { lastLogged = v; audit('Buscó producto en el reporte', { detalle: v }); }, 1200);
  };

  // ---------- Revisión aleatoria ----------
  $('#btnRandom').onclick = async () => {
    if (!current.finishedAt) return info('El conteo sigue abierto', 'La revisión aleatoria se hace cuando el conteo está cerrado.');
    const rows = computeResults(current).filter((r) => !r.review && !r.muestra && current.items.some((i) => i.id === r.id));
    const withPrice = rows.some((r) => r.precio > 0);
    const keyOf = (r) => (withPrice ? r.precio : r.esperado);
    const sorted = rows.slice().sort((a, b) => keyOf(b) - keyOf(a));
    const n = sorted.length;
    const tiers = { alto: sorted.slice(0, Math.ceil(n * 0.2)), medio: sorted.slice(Math.ceil(n * 0.2), Math.ceil(n * 0.5)), bajo: sorted.slice(Math.ceil(n * 0.5)), todos: sorted };
    const label = withPrice ? { alto: 'Más caros', medio: 'Costo medio', bajo: 'Más baratos' } : { alto: 'Más unidades', medio: 'Unidades medias', bajo: 'Menos unidades' };
    const r = await ask({ title: 'Revisión aleatoria',
      html: `<p class="small muted">La app elige productos al azar para recontar, incluidos los que no tuvieron diferencia. ${withPrice ? 'Los grupos se arman por costo unitario.' : 'Sin costos cargados, los grupos se arman por cantidad en sistema.'}</p>
        <div class="choice-list">
          ${['alto', 'medio', 'bajo', 'todos'].map((k) => `<label class="choice${tiers[k].length ? '' : ' disabled'}"><input type="radio" name="estrato" value="${k}" ${tiers[k].length ? '' : 'disabled'} ${k === ['alto', 'medio', 'bajo', 'todos'].find((x) => tiers[x].length) ? 'checked' : ''}>
            <span><b>${k === 'todos' ? 'Cualquiera' : label[k]}</b><small>${k === 'alto' ? '20 % superior' : k === 'medio' ? '30 % siguiente' : k === 'bajo' ? '50 % restante' : 'todo el documento'} · ${tiers[k].length.toLocaleString('es-CL')} productos disponibles</small></span></label>`).join('')}
        </div>
        <label>¿Cuántos productos?<input name="cantidad" type="number" min="1" max="200" value="10"></label>`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Elegir al azar', value: 'ok', cls: 'primary' }] });
    if (r.value !== 'ok') return;
    const pool = tiers[r.fields.estrato] || [];
    const k = Math.min(pool.length, Math.max(1, Math.round(parseNum(r.fields.cantidad) || 10)));
    if (!k) return info('Sin productos', 'No quedan productos disponibles en ese grupo.');
    // Selección al azar sin repetir (Fisher-Yates con números aleatorios del navegador).
    const arr = pool.slice();
    const rnd = new Uint32Array(arr.length);
    crypto.getRandomValues(rnd);
    for (let i = arr.length - 1; i > 0; i--) { const j = rnd[i] % (i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    const pick = arr.slice(0, k);
    current.samples = current.samples || [];
    const estrato = r.fields.estrato === 'todos' ? 'cualquiera' : label[r.fields.estrato].toLowerCase();
    current.samples.push({ id: uid(), ts: Date.now(), por: me.nombre, porId: me.id, estrato, ids: pick.map((x) => x.id) });
    save();
    audit('Creó revisión aleatoria', { detalle: `${k} productos · grupo: ${estrato} · ${pick.slice(0, 15).map((x) => x.sku || x.producto).join(', ')}${k > 15 ? '…' : ''}` });
    $('#abcFilter').value = 'muestra';
    $('#reportSearch').value = '';
    renderSummary();
    renderResultsTable();
  };

  $('#btnApprove').onclick = async () => {
    if (!current.finishedAt) return info('El conteo sigue abierto', 'Para aprobar, primero hay que cerrar el conteo.');
    // Separación de funciones (si el administrador la exige): quien registró cantidades no aprueba. El servidor también lo revisa.
    if (ajustes.aprobar === 'bloquear' && (current.registro || []).some((x) => x && String(x.porId) === String(me.id))) {
      audit('Intento de aprobar lo que contó', { resultado: 'denegado' });
      return info('Debe aprobar otra persona', 'Registraste cantidades en este documento. Según los ajustes del administrador, lo tiene que aprobar otra QF o el administrador.');
    }
    const rows = computeResults(current);
    classifyABC(rows);
    const pend = rows.filter((r) => mustReview(r) && !r.review);
    if (pend.length) {
      const r = await ask({ title: 'Aún no se puede aprobar',
        html: `<p>Faltan <b>${pend.length.toLocaleString('es-CL')}</b> productos por revisar (${pend.filter((x) => x.abc === 'A').length} de clase A${pend.some((x) => x.muestra) ? `, ${pend.filter((x) => x.muestra).length} de la revisión aleatoria` : ''}).</p><p>Todas las desviaciones deben quedar revisadas antes de aprobar.</p>`,
        buttons: [{ label: 'Cerrar', value: '' }, { label: 'Ver pendientes', value: 'ver', cls: 'primary' }] });
      audit('Intento de aprobar con revisiones pendientes', { resultado: 'denegado', detalle: `${pend.length} pendientes` });
      if (r.value === 'ver') { $('#abcFilter').value = 'pend'; $('#reportSearch').value = ''; renderResultsTable(); }
      return;
    }
    // Cierre: la QF deja una observación general (obligatoria; puede ser "Sin observaciones").
    let obs = '', falta = false, r;
    for (;;) {
      r = await ask({ title: `Cerrar y aprobar ${T(current).doc}`,
        html: `<p>Todas las desviaciones están revisadas. Al aprobar, el reporte queda cerrado con las cantidades finales y a nombre de <b>${esc(me.nombre)}</b>.</p>
          <label>Observación general del cierre<textarea name="obsCierre" rows="3" maxlength="1000" placeholder="Ej: Se encontraron 2 cajas en bodega trasera; se informa a la central. Si no hay nada que destacar, escribe: Sin observaciones.">${esc(obs)}</textarea></label>
          ${falta ? '<p class="small" style="color:var(--bad);margin:0">Escribe una observación general para cerrar.</p>' : ''}`,
        buttons: [{ label: 'Cancelar', value: '' }, { label: 'Aprobar y cerrar', value: 'ok', cls: 'primary' }] });
      if (r.value !== 'ok') return;
      obs = (r.fields.obsCierre || '').trim().slice(0, 1000);
      if (obs.length >= 3) break;
      falta = true;
    }
    current.verifiedAt = Date.now();
    current.verifiedBy = me.nombre;
    current.obsCierre = obs;
    if (!(await commitNow())) {
      // El servidor no lo aceptó (por ejemplo, otra QF agregó algo por revisar): no queda aprobado.
      delete current.verifiedAt; delete current.verifiedBy;
      renderSummary(); renderResultsTable();
      return;
    }
    audit(`Aprobó ${T(current).doc}`, { detalle: `${rows.filter((x) => x.review).length} productos revisados · obs: ${obs.slice(0, 200)}` });
    renderSummary();
    renderResultsTable();
  };
  $('#btnDocLog').onclick = () => renderLog({ docId: current.id });

  function vencPill(id) {
    const f = (current.venc || {})[id];
    if (!f) return '';
    const d = daysTo(f);
    return d < 0 ? `<span class="pill bad">Vencido ${esc(fmtDay(f))}</span>` : `<span class="pill warn">Vence ${esc(fmtDay(f))}</span>`;
  }
  function evHtml(id) {
    const ev = evOf(current, id);
    if (!ev) return '';
    return `<div class="ev-line">${ev.motivo ? `<b>${esc(ev.motivo)}</b>` : ''}${ev.motivo && ev.nota ? ' · ' : ''}${esc(ev.nota)}</div>
      ${ev.fotos.length ? `<div class="thumbs">${ev.fotos.map((fid) => `<span class="thumb"><img data-photo="${esc(fid)}" data-view="${esc(fid)}" alt="Foto de evidencia"></span>`).join('')}</div>` : ''}`;
  }
  $('#resultsTable').addEventListener('click', (e) => {
    const v = e.target.closest('[data-view]');
    if (v) return viewPhoto(v.dataset.view);
    const b = e.target.closest('[data-rev]');
    if (!b) return;
    const r = computeResults(current).find((x) => x.id === b.closest('tr').dataset.rid);
    if (r) openEvidence(r.id, r.producto + (r.lote ? ' · ' + r.lote : ''), () => renderResultsTable());
  });

  $('#btnBackToCount').onclick = () => startCount();
  $('#btnPrint').onclick = () => { audit('Imprimió reporte'); window.print(); };

  // Evita que Excel ejecute fórmulas escondidas en textos (=, +, -, @ al inicio).
  const safeCell = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v);
  const safeRow = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, safeCell(v)]));
  function exportRows() {
    const inv = current.tipo === 'inventario';
    const t = T(current);
    const rows = computeResults(current);
    const { byValue } = classifyABC(rows);
    const rank = { A: 0, B: 1, C: 2, '': 3 };
    const key = (r) => (byValue ? Math.abs(r.valor) : Math.abs(r.dif));
    return rows.sort((a, b) => rank[a.abc] - rank[b.abc] || key(b) - key(a)).map((r) => {
      const ev = evOf(current, r.id);
      const base = inv
        ? { 'Clase ABC': r.abc, 'Material': r.sku, 'Código de barras': r.codigo, 'Producto': r.producto, 'Categoría': r.categoria }
        : { 'Clase ABC': r.abc, 'Código': r.codigo, 'Producto': r.producto, 'Lote': r.lote };
      const rv = r.review;
      return safeRow(Object.assign(base, { [t.debia]: r.esperado, 'Contado auxiliar': r.contadoAux, 'Recuento QF': r.recuento ?? '', 'Cantidad final': r.contado,
        'Diferencia': r.dif, 'Costo unitario': r.precio || '', 'Valor diferencia': r.precio ? r.valor : '', 'Estado': r.estado,
        'Revisión QF': rv ? (rv.decision === 'corregida' ? 'Corregida' : 'Cantidad correcta') : (mustReview(r) ? 'Pendiente' : ''),
        'Observación QF': rv?.obs || '', 'Revisado por': rv?.por || '', 'Fecha revisión': rv?.ts ? fmtDate(rv.ts) : '', 'Tiempo de revisión (s)': rv?.seg ?? '',
        'Revisión aleatoria': r.muestra ? 'Sí' : '',
        'Vencimiento leído': (current.venc || {})[r.id] ? fmtDay(current.venc[r.id]) : '',
        'Motivo (conteo)': ev?.motivo || '', 'Nota (conteo)': ev?.nota || '', 'Fotos': ev?.fotos.length || 0 }));
    });
  }
  $('#btnExportXlsx').onclick = () => {
    const ws = XLSX.utils.json_to_sheet(exportRows());
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Diferencias');
    const info = [[T(current).Doc, safeCell(current.nombre)], ['Sucursal', current.sucursal || ''], ...(current.fechaSistema ? [[current.tipo === 'inventario' ? 'Reporte al' : current.guia ? 'Guía del' : 'Fecha', current.fechaSistema]] : []), ...(current.guia ? [['Guía de despacho', current.guia]] : []), ['Contado por', current.contadoPor || ''],
      ['Inicio conteo', current.startedAt ? fmtDate(current.startedAt) : ''], ['Cierre', current.finishedAt ? fmtDate(current.finishedAt) : ''],
      ...((pr) => [['Inicio del ' + T(current).doc, pr.h.inicio ? fmtDate(pr.h.inicio) : ''], ['Término', pr.h.aprobado ? fmtDate(pr.h.aprobado) : ''],
        ['Observación general del cierre', safeCell(current.obsCierre || '')]])(tiemposProceso(current)),
      ...((pr) => [[current.tipo === 'inventario' ? 'PDF cargado' : 'Pedido cargado', pr.h.cargado ? fmtDate(pr.h.cargado) : ''], ['Espera antes de contar', pr.espera !== null ? fmtDur(pr.espera) : ''],
        ['Inicio revisión QF', pr.h.revision ? fmtDate(pr.h.revision) : ''], ['Espera de revisión', pr.esperaRev !== null ? fmtDur(pr.esperaRev) : ''],
        ['Revisión de la QF', pr.revision !== null ? fmtDur(pr.revision) : ''], ['Tiempo total del proceso', pr.total !== null ? fmtDur(pr.total) : '']])(tiemposProceso(current)),
      ...((tc) => tc ? [['Tiempo total', fmtDur(tc.total)], ['Tiempo contando', fmtDur(tc.activo)], ['Pausas', tc.pausas.filter((x) => x > 0).length + (tc.cola ? 1 : 0)], ['Tiempo en pausa', fmtDur(tc.pausas.reduce((s, x) => s + x, 0) + tc.cola)], ['Regla de pausa', ((rg) => rg.gracia ? `más de ${rg.min} min sin registrar (los primeros ${rg.min} min cuentan como contando)` : `más de ${rg.min} min sin registrar`)(reglaPausa(current))]] : [])(tiempoConteo(current)),
      ['Veces reabierto', current.reopened || 0], ['Aprobado por', current.verifiedBy || ''], ['Aprobado el', current.verifiedAt ? fmtDate(current.verifiedAt) : '']];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(info), 'Resumen');
    const tc = tiempoConteo(current);
    if (tc) {
      const filas = [];
      tc.tramos.forEach((x, i) => {
        if (i && tc.pausas[i - 1] > 0) filas.push({ Tipo: 'Pausa', Desde: hhmm(tc.pausaDesde[i - 1]), Hasta: hhmm(x.ini), Minutos: Math.round(tc.pausas[i - 1] / 60000), Registros: '', Quién: '' });
        filas.push({ Tipo: 'Tramo ' + (i + 1) + (x.cont ? ' (sin conexión, hora de la tablet)' : ''), Desde: hhmm(x.ini), Hasta: hhmm(x.fin), Minutos: Math.round((x.fin - x.ini) / 60000), Registros: x.n || 0, Quién: safeCell(x.por || '') });
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filas), 'Tiempo del conteo');
    }
    XLSX.writeFile(wb, safeName(current.nombre) + '-diferencias.xlsx');
    audit('Exportó reporte a Excel', { detalle: `${exportRows().length} filas` });
  };
  $('#btnExportCsv').onclick = () => {
    const rows = exportRows();
    const head = Object.keys(rows[0] || {});
    const cell = (v) => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '﻿' + [head.join(';'), ...rows.map((r) => head.map((h) => cell(r[h])).join(';'))].join('\r\n');
    download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), safeName(current.nombre) + '-diferencias.csv');
    audit('Exportó reporte a CSV', { detalle: `${rows.length} filas` });
  };
  $('#btnShareResults').onclick = async () => {
    const all = computeResults(current);
    const { byValue } = classifyABC(all);
    const rows = all.filter((r) => r.dif !== 0 || evOf(current, r.id))
      .sort((a, b) => ({ A: 0, B: 1, C: 2, '': 3 }[a.abc] - { A: 0, B: 1, C: 2, '': 3 }[b.abc]) || (byValue ? Math.abs(b.valor) - Math.abs(a.valor) : Math.abs(b.dif) - Math.abs(a.dif)));
    const lines = rows.map((r) => {
      const ev = evOf(current, r.id);
      const dif = r.dif === 0 ? 'correcto' : r.dif > 0 ? 'sobran ' + r.dif : 'faltan ' + -r.dif;
      return `• ${r.abc ? '[' + r.abc + '] ' : ''}${r.producto}${r.sku ? ' [' + r.sku + ']' : ''}${r.lote ? ' (L ' + r.lote + ')' : ''}: ${T(current).llego.toLowerCase()} ${r.contado} und | ${T(current).debia.toLowerCase()} ${r.esperado} und → ${dif}` +
        `${r.estado === 'Lote distinto' ? ' [lote distinto]' : ''}${ev && ev.motivo ? ' — ' + ev.motivo : ''}${ev && ev.nota ? ': ' + ev.nota : ''}`;
    });
    const nFotos = rows.reduce((s, r) => s + (evOf(current, r.id)?.fotos.length || 0), 0);
    audit('Compartió reporte', { detalle: `${lines.length} líneas · ${nFotos} fotos` });
    const text = `${current.tipo === 'inventario' ? 'Inventario' : 'Revisión'} ${current.nombre}${current.sucursal ? ' - ' + current.sucursal : ''}\n` +
      (current.contadoPor ? `Contó: ${current.contadoPor}\n` : '') +
      (current.verifiedBy ? `Aprobado por: ${current.verifiedBy}\n` : '') +
      (lines.length ? `Desviaciones (${lines.length}, orden ABC):\n${lines.slice(0, 80).join('\n')}${lines.length > 80 ? `\n… y ${lines.length - 80} más (ver Excel)` : ''}` : 'Todo correcto, sin diferencias.');
    // Adjunta las fotos cuando el equipo lo permite (WhatsApp, correo, etc.).
    const files = [];
    for (const r of rows) {
      const ev = evOf(current, r.id);
      if (!ev) continue;
      let k = 1;
      for (const fid of ev.fotos) {
        const blob = await getPhoto(fid);
        if (blob) files.push(new File([blob], `${safeName(r.producto)}-${safeName(r.lote || 'sl')}-${k++}.jpg`, { type: 'image/jpeg' }));
      }
    }
    if (navigator.share) {
      try {
        if (files.length && navigator.canShare && navigator.canShare({ files })) await navigator.share({ text, files });
        else await navigator.share({ text });
        return;
      } catch (e) { if (e.name === 'AbortError') return; }
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(text + (nFotos ? `\n(${nFotos} fotos guardadas en la tablet)` : '')), '_blank');
  };


  // =========================================================
  // USUARIOS Y SESIÓN
  // Las contraseñas se guardan cifradas (PBKDF2) en este equipo; nunca en texto.
  // =========================================================
  const USERS_KEY = 'revision-usuarios-v1';
  const SESSION_KEY = 'revision-sesion-v1';
  let users = loadJSON(USERS_KEY, []);
  users.forEach((u) => { if (u.rol === 'sucursal') u.rol = 'auxiliar'; });
  function loadJSON(key, def) {
    try { const v = JSON.parse(localStorage.getItem(key)); return v ?? def; } catch (e) { return def; }
  }
  function saveUsers() { localStorage.setItem(USERS_KEY, JSON.stringify(users)); }
  const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
  // Contraseñas: mínimo 8 caracteres y no de las más comunes.
  const COMMON = ['123456', '1234567', '12345678', '123456789', '111111', '000000', 'password', 'contraseña', 'contrasena', 'qwerty', 'abc123', 'admin', 'admin123', 'farmacia', 'sucursal'];
  function passProblem(p, usuario = '') {
    if (p.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
    if (COMMON.includes(p.toLowerCase()) || (usuario && p.toLowerCase().includes(usuario.toLowerCase()))) return 'Esa contraseña es muy fácil de adivinar. Usa otra.';
    return '';
  }
  // Bloqueo temporal tras 5 intentos fallidos (por usuario, en este equipo).
  const LOCK_KEY = 'revision-intentos-v1';
  const lockInfo = (u) => loadJSON(LOCK_KEY, {})[u] || { n: 0, hasta: 0 };
  function setLock(u, v) { const all = loadJSON(LOCK_KEY, {}); if (v) all[u] = v; else delete all[u]; try { localStorage.setItem(LOCK_KEY, JSON.stringify(all)); } catch (e) { /* sin almacenamiento */ } }
  // Iteraciones de PBKDF2-SHA256 (recomendación OWASP). Las cuentas antiguas no tienen 'it' y se leen con 120.000;
  // al entrar se vuelven a cifrar con el valor actual.
  const PBKDF2_IT = 600000;
  async function hashPass(pass, salt, it = PBKDF2_IT) {
    if (!crypto.subtle) throw new Error('Este navegador no permite guardar contraseñas de forma segura (abre la app con https).');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: it, hash: 'SHA-256' }, key, 256);
    return toB64(bits);
  }
  async function makeUser({ nombre, usuario, pass, rol = 'auxiliar', sucursal = '' }) {
    const salt = randHex(16);
    return { id: uid(), nombre: nombre.trim(), usuario: usuario.trim().toLowerCase(), rol, sucursal: sucursal.trim(), salt, it: PBKDF2_IT, hash: await hashPass(pass, salt), creado: Date.now() };
  }
  const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const rolName = (r) => ({ admin: 'Administrador', qf: 'QF', auxiliar: 'Auxiliar', sucursal: 'Auxiliar' }[r] || r);

  function setSession(u) {
    me = u;
    try { if (u) localStorage.setItem(SESSION_KEY, u.id); else localStorage.removeItem(SESSION_KEY); } catch (e) { /* sin almacenamiento */ }
    document.body.classList.remove('role-admin', 'role-qf', 'role-auxiliar');
    if (u) document.body.classList.add('role-' + role());
    const b = $('#btnUser');
    b.hidden = !u;
    if (u) b.innerHTML = `<span class="avatar">${esc(initials(u.nombre))}</span><span class="uname">${esc(u.nombre)}</span>`;
  }

  function showLogin() {
    setSession(null);
    current = null;
    stopScanner();
    // Lo que mostraba la sesión anterior no queda en la página (el siguiente puede ser un auxiliar).
    ['#usersList', '#catalogStats', '#catalogList', '#invPreview', '#logStats', '#logList', '#orderList', '#loadPreview', '#countList', '#extrasBox', '#summary']
      .forEach((sel) => { const el = $(sel); if (el) el.innerHTML = ''; });
    const tb = $('#resultsTable tbody'); if (tb) tb.innerHTML = '';
    if (SERVER) {
      db.orders = [];
      // Con servidor, las fotos de la tablet son solo copias de las que ya están en el servidor (se suben antes de
      // guardarse aquí): al salir se borran, para que la siguiente persona no las vea. Lo pendiente de enviar se conserva.
      Fotos.clear();
      photoUrls.forEach((u) => { if (u) URL.revokeObjectURL(u); }); photoUrls.clear();
    }
    const setup = SERVER ? !(serverInfo && serverInfo.configurado) : !users.length;
    show('login');
    $('#loginTitle').textContent = setup ? 'Configurar la app' : 'Iniciar sesión';
    $('#loginSub').textContent = setup ? 'Crea el usuario administrador. Con él podrás crear los usuarios de cada sucursal.' : 'Ingresa con tu usuario y contraseña.';
    $('#setupFields').hidden = !setup;
    $('#setupTokenField').hidden = !(setup && SERVER && serverInfo && serverInfo.requiereClave);
    $('#setupFields2').hidden = !setup;
    $('#setupImport').hidden = !setup || SERVER;
    $('#btnLoginText').textContent = setup ? 'Crear administrador y entrar' : 'Entrar';
    $('#loginPass').autocomplete = setup ? 'new-password' : 'current-password';
    $('#loginError').hidden = true;
    $('#loginForm').reset();
    $('#loginDemo').hidden = !window.REVISION_DEMO;
    $('#loginDemo').innerHTML = `<span class="demo-title">Entrar con un toque (demo)</span>
      <span class="demo-btns">${DEMO_USERS.map(([nombre, usuario, , rol]) => `<button type="button" class="btn ${rol === 'auxiliar' ? 'primary' : ''}" data-demo="${usuario}">${ic(rol === 'admin' ? 'shield' : rol === 'qf' ? 'check' : 'scan')} ${esc(nombre)}</button>`).join('')}</span>
      <span class="small muted">Trae un inventario y un pedido de ejemplo listos para contar.</span>`;
    // Pone el cursor en el primer campo, salvo que la persona ya esté escribiendo en otro (no le quita el cursor).
    setTimeout(() => { const a = document.activeElement; if (!a || a === document.body || !$('#loginForm').contains(a)) (setup ? $('#setupNombre') : $('#loginUser')).focus(); }, 50);
  }
  function loginError(msg) { const e = $('#loginError'); e.textContent = msg; e.hidden = false; }

  // Demo: entrar con un toque como Administrador, QF o Auxiliar.
  const DEMO_USERS = [['Administrador', 'admin', 'admin123', 'admin'], ['QF', 'qf', 'qf123', 'qf'], ['Auxiliar', 'auxiliar', 'aux1234', 'auxiliar']];
  $('#loginDemo').addEventListener('click', (e) => {
    const b = e.target.closest('[data-demo]');
    const d = b && DEMO_USERS.find((x) => x[1] === b.dataset.demo);
    if (!d) return;
    $('#loginUser').value = d[1]; $('#loginPass').value = d[2];
    $('#loginForm').requestSubmit();
  });
  $('#loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const usuario = $('#loginUser').value.trim().toLowerCase();
    const pass = $('#loginPass').value;
    const btn = $('#btnLogin');
    btn.disabled = true;
    try {
      if (SERVER) {
        // Con servidor: el servidor valida la contraseña, bloquea intentos y registra la bitácora.
        if (!(serverInfo && serverInfo.configurado)) {
          if (pass !== $('#setupPass2').value) return loginError('Las contraseñas no coinciden.');
          const r = await api('setup.php', { method: 'POST', body: { nombre: $('#setupNombre').value.trim(), usuario, clave: pass, ...(serverInfo && serverInfo.requiereClave ? { token: $('#setupToken').value } : {}) } });
          serverInfo.configurado = true;
          return afterLogin(r.usuario);
        }
        const r = await api('login.php', { method: 'POST', body: { usuario, clave: pass } });
        return afterLogin(r.usuario);
      }
      if (!users.length) {
        const nombre = $('#setupNombre').value.trim();
        if (!nombre || !usuario) return loginError('Completa el nombre y el usuario.');
        const pp = passProblem(pass, usuario);
        if (pp) return loginError(pp);
        if (pass !== $('#setupPass2').value) return loginError('Las contraseñas no coinciden.');
        const u = await makeUser({ nombre, usuario, pass, rol: 'admin' });
        users.push(u);
        saveUsers();
        setSession(u);
        audit('Configuró la app y creó el administrador', { detalle: u.usuario });
        return afterLogin(u);
      }
      const lk = lockInfo(usuario);
      if (lk.hasta > Date.now()) {
        audit('Inicio de sesión bloqueado', { usuario, resultado: 'denegado', detalle: 'demasiados intentos fallidos' });
        return loginError(`Demasiados intentos fallidos. Espera ${Math.ceil((lk.hasta - Date.now()) / 60000)} min y vuelve a intentar.`);
      }
      const u = users.find((x) => x.usuario === usuario);
      if (!u || (await hashPass(pass, u.salt, u.it || 120000)) !== u.hash) {
        const n = lk.n + 1;
        setLock(usuario, { n, hasta: n >= 5 ? Date.now() + 5 * 60000 : 0 });
        audit('Inicio de sesión fallido', { usuario, resultado: 'denegado', detalle: `intento ${n}${n >= 5 ? ' · bloqueado 5 min' : ''}` });
        return loginError(n >= 5 ? 'Demasiados intentos fallidos. Espera 5 min y vuelve a intentar.' : 'Usuario o contraseña incorrectos.');
      }
      setLock(usuario, null);
      if ((u.it || 120000) < PBKDF2_IT) { u.salt = randHex(16); u.it = PBKDF2_IT; u.hash = await hashPass(pass, u.salt); saveUsers(); }
      afterLogin(u);
    } catch (err) { loginError(err.message); }
    finally { btn.disabled = false; }
  };

  // Cierre de sesión por inactividad (30 min), útil en tablets compartidas.
  const IDLE_MS = 30 * 60000;
  let lastActivity = Date.now();
  const ACT_KEY = 'revision-ultima-actividad';
  let actSaved = 0;
  ['pointerdown', 'keydown', 'scroll'].forEach((ev) => document.addEventListener(ev, () => {
    lastActivity = Date.now();
    if (lastActivity - actSaved > 30000) { actSaved = lastActivity; try { localStorage.setItem(ACT_KEY, String(lastActivity)); } catch (e) { /* sin almacenamiento */ } }
  }, { passive: true, capture: true }));
  setInterval(() => {
    // Con la cámara abierta (escáner, mapa del rack o AR) se está contando aunque no se toque la pantalla.
    if (scanner || rm.corriendo || arEstado.sesion) lastActivity = Date.now();
    if (me && Date.now() - lastActivity > IDLE_MS) {
      closeViewTimer();
      audit('Sesión cerrada por inactividad');
      if ($('#dlg').open) $('#dlg').close('');
      if (SERVER) { keepPending(); flushSyncs().then(flushAudit).finally(() => api('logout.php', { method: 'POST' }).then(refreshCsrf).catch(() => {})); }
      showLogin();
      loginError('Tu sesión se cerró por inactividad. Vuelve a entrar.');
    }
  }, 30000);

  async function afterLogin(u, restored = false) {
    lastActivity = Date.now();
    try { localStorage.setItem(ACT_KEY, String(lastActivity)); } catch (e) { /* sin almacenamiento */ }
    cambiarDuenoPendientes(u.id);
    setSession(u);
    audit(restored ? 'Retomó sesión abierta' : 'Inicio de sesión');
    if (SERVER) {
      try { await loadServerData(); await restorePending(); flushAudit(); }
      catch (e) { if (e.status === 401) return; info('No se pudo cargar', esc(e.message)); }
    }
    if (checkHash()) return;
    if (SERVER && await ofrecerContingencia()) return;
    // Al recargar, se vuelve a la pantalla en que estaba.
    let st = null;
    try { st = restored ? JSON.parse(sessionStorage.getItem(VISTA_KEY)) : null; } catch (e) { /* nada */ }
    if (st && st.view !== 'home') irA(st); else renderHome();
  }

  // ---------- Menú de usuario ----------
  $('#btnUser').onclick = async () => {
    if (!me) return;
    const opts = [
      ...(isAdmin() ? [['users', 'users', 'Usuarios'], ['catalog', 'list', 'Maestro de productos'], ['ajustes', 'settings', 'Ajustes del conteo']] : []),
      ...(isStaff() ? [['log', 'history', 'Bitácora']] : []),
      ...(isAdmin() && !SERVER ? [['export', 'download', 'Exportar configuración'], ['import', 'upload', 'Importar configuración']] : []),
      ['pass', 'lock', 'Cambiar mi contraseña'], ['privacy', 'shield', 'Privacidad y mis datos'], ['logout', 'logout', 'Cerrar sesión'],
    ];
    const r = await ask({ title: 'Mi cuenta',
      html: `<div class="menu-who"><span class="avatar">${esc(initials(me.nombre))}</span><div><b>${esc(me.nombre)}</b><div class="small muted">${esc(me.usuario)} · ${rolName(me.rol)}${me.sucursal ? ' · ' + esc(me.sucursal) : ''}</div></div></div>
        <div class="menu-list">${opts.map(([v, i, l]) => `<button class="btn" value="${v}">${ic(i)} ${l}</button>`).join('')}</div>`,
      buttons: [{ label: 'Cerrar', value: '' }] });
    if (r.value === 'logout') {
      closeViewTimer();
      audit('Cierre de sesión');
      if (SERVER) { await flushSyncs(); await flushAudit(); try { await api('logout.php', { method: 'POST' }); await refreshCsrf(); } catch (e) { /* ya sin sesión */ } }
      showLogin();
    }
    else if (r.value === 'users') renderUsers();
    else if (r.value === 'log') renderLog();
    else if (r.value === 'privacy') showPrivacy();
    else if (r.value === 'catalog') renderCatalog();
    else if (r.value === 'ajustes') editAjustes();
    else if (r.value === 'export') exportConfig();
    else if (r.value === 'import') pickFile('.json', (f) => importConfig(f));
    else if (r.value === 'pass') changePassword(me);
  };

  const USO_MAPA = { guia: 'Solo guía', contar: 'Guía y cuenta' };
  const RECEPCION = { lista: 'Con lista', ciega: 'A ciegas' };
  const APROBAR = { aviso: 'Con aviso', bloquear: 'Otra persona' };
  async function editAjustes() {
    let err = '';
    for (;;) {
      const r = await ask({ title: 'Ajustes del conteo',
        html: `<label>Minutos sin registrar para considerar pausa
            <input name="pausaMin" type="number" inputmode="numeric" min="1" max="30" step="1" value="${ajustes.pausaMin}" required></label>
          <p class="small muted">Mientras el auxiliar no pase este tiempo sin registrar nada, se considera que está contando (por ejemplo, contando cajas a mano antes de digitar el total).
          Si pasa más tiempo, solo estos minutos se cuentan como trabajo y el resto queda como pausa en el reporte de la QF.</p>
          <p class="small muted">Ejemplo con 3: si pasan 2 min, está contando; si pasan 10 min, son 3 min contando y 7 de pausa.</p>
          <p class="small muted">Se aplica a los conteos desde ahora; los registrados antes mantienen la regla con que se midieron.</p>
          <p class="lbl-sec"><b>Mapa del rack (foto o modo AR)</b></p>
          <div class="choice-list">
            <label class="choice"><input type="radio" name="usoMapa" value="guia" ${ajustes.usoMapa !== 'contar' ? 'checked' : ''}>
              <span><b>Solo guía</b><small>La cámara arma el mapa y marca lo ya revisado para no pasar de nuevo. No suma nada: se cuenta con la pistola o escaneando.</small></span></label>
            <label class="choice"><input type="radio" name="usoMapa" value="contar" ${ajustes.usoMapa === 'contar' ? 'checked' : ''}>
              <span><b>Guía y cuenta</b><small>Además cuenta cada caja que ve con el código a la vista y, al terminar, la suma al conteo.</small></span></label>
          </div>
          <p class="lbl-sec"><b>Recepción de pedidos</b></p>
          <div class="choice-list">
            <label class="choice"><input type="radio" name="recepcion" value="lista" ${ajustes.recepcion !== 'ciega' ? 'checked' : ''}>
              <span><b>Con lista</b><small>Quien recibe ve la lista de productos de la guía (sin cantidades) y los va marcando.</small></span></label>
            <label class="choice"><input type="radio" name="recepcion" value="ciega" ${ajustes.recepcion === 'ciega' ? 'checked' : ''}>
              <span><b>A ciegas</b><small>Quien recibe no ve qué trae la guía: solo escanea, y la pantalla muestra lo que va escaneando. Al terminar, la QF ve el detalle completo comparado con la guía.</small></span></label>
          </div>
          <p class="lbl-sec"><b>Si quien aprueba también contó</b></p>
          <div class="choice-list">
            <label class="choice"><input type="radio" name="aprobar" value="aviso" ${ajustes.aprobar !== 'bloquear' ? 'checked' : ''}>
              <span><b>Con aviso</b><small>Puede aprobar, pero el reporte y la bitácora marcan "Aprobó quien también contó". Útil en sucursales con una sola QF.</small></span></label>
            <label class="choice"><input type="radio" name="aprobar" value="bloquear" ${ajustes.aprobar === 'bloquear' ? 'checked' : ''}>
              <span><b>Otra persona</b><small>Quien registró cantidades en un documento no lo puede aprobar: debe hacerlo otra QF o el administrador.</small></span></label>
          </div>
          ${err ? `<p class="login-error" role="alert">${esc(err)}</p>` : ''}`,
        buttons: [{ label: 'Cancelar', value: '' }, { label: 'Guardar', value: 'ok', cls: 'primary' }] });
      if (r.value !== 'ok') return;
      const apr = r.fields.aprobar === 'bloquear' ? 'bloquear' : 'aviso';
      const p = Number(r.fields.pausaMin);
      if (!Number.isInteger(p) || p < 1 || p > 30) { err = 'Escribe un número entero de minutos entre 1 y 30.'; continue; }
      const uso = r.fields.usoMapa === 'contar' ? 'contar' : 'guia';
      const rec = r.fields.recepcion === 'ciega' ? 'ciega' : 'lista';
      const antes = { ...ajustes };
      if (SERVER) {
        try { const res = await api('ajustes.php', { method: 'PUT', body: { ajustes: { pausaMin: p, usoMapa: uso, recepcion: rec, aprobar: apr } } }); setAjustes(res.ajustes); }
        catch (e) { err = e.message; continue; }
      } else setAjustes({ pausaMin: p, usoMapa: uso, recepcion: rec, aprobar: apr });
      const cambios = [p !== antes.pausaMin ? `pausa desde ${antes.pausaMin} → ${p} min` : '', uso !== antes.usoMapa ? `mapa del rack: ${USO_MAPA[antes.usoMapa]} → ${USO_MAPA[uso]}` : '', rec !== antes.recepcion ? `recepción de pedidos: ${RECEPCION[antes.recepcion]} → ${RECEPCION[rec]}` : '', apr !== antes.aprobar ? `aprobar quien contó: ${APROBAR[antes.aprobar]} → ${APROBAR[apr]}` : ''].filter(Boolean);
      if (cambios.length) audit('Cambió los ajustes', { doc: null, detalle: cambios.join(' · ') });
      aplicarUsoMapa();
      return flash(`Guardado: pausa desde ${p} min · mapa del rack: ${USO_MAPA[uso].toLowerCase()} · recepción ${RECEPCION[rec].toLowerCase()}.`);
    }
  }

  function pickFile(accept, cb) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept;
    inp.onchange = () => { if (inp.files[0]) cb(inp.files[0]); };
    inp.click();
  }

  async function changePassword(u, byAdmin = false) {
    const r = await ask({ title: byAdmin ? `Nueva contraseña para ${u.nombre}` : 'Cambiar mi contraseña',
      html: `${byAdmin ? '' : '<label>Contraseña actual<input name="actual" type="password" autocomplete="current-password"></label>'}
        <label>Nueva contraseña<input name="nueva" type="password" autocomplete="new-password"></label>
        <label>Repite la nueva contraseña<input name="nueva2" type="password" autocomplete="new-password"></label>`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Guardar', value: 'ok', cls: 'primary' }] });
    if (r.value !== 'ok') return;
    const f = r.fields;
    if (SERVER) {
      if (f.nueva !== f.nueva2) return info('No se cambió', 'Las contraseñas no coinciden.');
      try {
        if (byAdmin) await api('usuarios.php?id=' + encodeURIComponent(u.id), { method: 'PUT', body: { clave: f.nueva } });
        else await api('clave.php', { method: 'POST', body: { actual: f.actual, nueva: f.nueva } });
      } catch (e) { return info('No se cambió', esc(e.message)); }
      return info('Contraseña actualizada', byAdmin ? `${esc(u.nombre)} ya puede entrar con la nueva contraseña.` : 'Usa la nueva contraseña la próxima vez que entres.');
    }
    if (!byAdmin && (await hashPass(f.actual, u.salt, u.it || 120000)) !== u.hash) return info('No se cambió', 'La contraseña actual no es correcta.');
    const pp = passProblem(f.nueva, u.usuario);
    if (pp) return info('No se cambió', pp);
    if (f.nueva !== f.nueva2) return info('No se cambió', 'Las contraseñas no coinciden.');
    u.salt = randHex(16); u.it = PBKDF2_IT;
    u.hash = await hashPass(f.nueva, u.salt);
    saveUsers();
    audit(byAdmin ? 'Cambió la contraseña de otro usuario' : 'Cambió su contraseña', { detalle: byAdmin ? u.usuario : null });
    info('Contraseña actualizada', byAdmin ? `${esc(u.nombre)} ya puede entrar con la nueva contraseña.` : 'Usa la nueva contraseña la próxima vez que entres.');
  }
  const info = (title, html) => ask({ title, html: `<p>${html}</p>`, buttons: [{ label: 'Aceptar', value: 'ok', cls: 'primary' }] });

  // ---------- Administración de usuarios ----------
  async function renderUsers() {
    if (!isAdmin()) return renderHome();
    if (SERVER) {
      try { users = (await api('usuarios.php')).usuarios; }
      catch (e) { return info('No se pudo cargar', esc(e.message)); }
    }
    show('users', 'Usuarios');
    document.querySelectorAll('[data-rolecount]').forEach((el) => { el.textContent = users.filter((u) => (u.rol === 'sucursal' ? 'auxiliar' : u.rol) === el.dataset.rolecount).length; });
    $('#usersList').innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Sucursal</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr data-uid="${u.id}">
        <td><b>${esc(u.nombre)}</b>${u.id === me.id ? ' <span class="pill">tú</span>' : ''}</td>
        <td class="mono">${esc(u.usuario)}</td>
        <td><span class="pill ${u.rol === 'admin' ? 'type' : ''}">${rolName(u.rol)}</span></td>
        <td>${esc(u.sucursal || '—')}</td>
        <td><div class="row-actions">
          <button class="btn sm ghost" data-uact="edit">${ic('edit')} Editar</button>
          <button class="btn sm ghost" data-uact="pass">${ic('lock')} Contraseña</button>
          <button class="btn sm ghost" data-uact="data">${ic('download')} Datos</button>
          ${u.id !== me.id ? `<button class="btn sm ghost danger" data-uact="del" title="Eliminar usuario" aria-label="Eliminar a ${esc(u.nombre)}">${ic('trash')}</button>` : '<span class="slot" aria-hidden="true"></span>'}
        </div></td></tr>`).join('')}</tbody></table></div>`;
  }
  $('#btnNewUser').onclick = () => editUser(null);
  $('#btnHomeUsers').onclick = () => renderUsers();
  document.querySelectorAll('[data-newrole]').forEach((b) => { b.onclick = () => editUser(null, b.dataset.newrole); });
  $('#usersList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-uact]');
    if (!b) return;
    const u = users.find((x) => x.id === b.closest('tr').dataset.uid);
    if (!u) return;
    if (b.dataset.uact === 'edit') editUser(u);
    else if (b.dataset.uact === 'pass') changePassword(u, true);
    else if (b.dataset.uact === 'data') exportUserData(u);
    else if (b.dataset.uact === 'del') deleteUser(u);
  });
  async function editUser(u, rolNuevo = 'auxiliar') {
    const rolSel = u ? (u.rol === 'sucursal' ? 'auxiliar' : u.rol) : rolNuevo;
    const titulo = u ? 'Editar usuario' : { qf: 'Nueva QF (Químico Farmacéutico)', auxiliar: 'Nuevo auxiliar de farmacia', admin: 'Nuevo administrador' }[rolNuevo] || 'Nuevo usuario';
    const r = await ask({ title: titulo,
      html: `<label>Nombre completo<input name="nombre" maxlength="120" value="${esc(u ? u.nombre : '')}"></label>
        <label>Usuario (para entrar)<input name="usuario" value="${esc(u ? u.usuario : '')}" autocapitalize="none" spellcheck="false"></label>
        <label>Rol<select name="rol">
          <option value="auxiliar" ${rolSel === 'auxiliar' ? 'selected' : ''}>Auxiliar de farmacia: solo digita cantidades</option>
          <option value="qf" ${rolSel === 'qf' ? 'selected' : ''}>QF (Químico Farmacéutico): carga el inventario, revisa y aprueba</option>
          <option value="admin" ${rolSel === 'admin' ? 'selected' : ''}>Administrador: configura y carga pedidos</option></select></label>
        <label>Sucursal${SERVER ? ' (obligatoria para QF y auxiliar)' : ' (opcional)'}<input name="sucursal" value="${esc(u ? u.sucursal : '')}" placeholder="Ej: CL0099 CENTRO"></label>
        ${u ? '' : '<label>Contraseña inicial<input name="pass" type="password" autocomplete="new-password"></label><p class="small muted">Mínimo 8 caracteres; no se aceptan claves comunes como 123456. La persona puede cambiarla después en Mi cuenta.</p>'}`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Guardar', value: 'ok', cls: 'primary' }] });
    if (r.value !== 'ok') return;
    const f = r.fields;
    const usuario = f.usuario.trim().toLowerCase();
    if (!f.nombre.trim() || !usuario) return info('No se guardó', 'Completa el nombre y el usuario.');
    if (!/^[a-z0-9._\-@]+$/.test(usuario)) return info('No se guardó', 'El usuario solo puede tener letras sin tilde, números, punto, guion o @.');
    if (users.some((x) => x.usuario === usuario && x !== u)) return info('No se guardó', `Ya existe el usuario <b>${esc(usuario)}</b>.`);
    if (SERVER && f.rol !== 'admin' && !f.sucursal.trim()) return info('No se guardó', 'La QF y el auxiliar deben tener sucursal (por ejemplo CL0099 CENTRO): solo ven los documentos de su sucursal.');
    if (SERVER) {
      const body = { nombre: f.nombre.trim(), usuario, rol: f.rol, sucursal: f.sucursal.trim() };
      try {
        if (u) await api('usuarios.php?id=' + encodeURIComponent(u.id), { method: 'PUT', body });
        else await api('usuarios.php', { method: 'POST', body: { ...body, clave: f.pass || '' } });
      } catch (e) { return info('No se guardó', esc(e.message)); }
      if (u && u.id === me.id) setSession({ ...me, ...body });
      return renderUsers();
    }
    if (u) {
      if (u.id === me.id && f.rol !== 'admin') return info('No se guardó', 'No puedes quitarte el rol de administrador a ti mismo.');
      const antes = `${u.usuario} · ${rolName(u.rol)}`;
      Object.assign(u, { nombre: f.nombre.trim(), usuario, rol: f.rol, sucursal: f.sucursal.trim() });
      audit('Editó usuario', { detalle: `${antes} → ${u.usuario} · ${rolName(u.rol)}${u.sucursal ? ' · ' + u.sucursal : ''}` });
      if (u.id === me.id) setSession(u);
    } else {
      const pp = passProblem(f.pass || '', usuario);
      if (pp) return info('No se guardó', pp);
      users.push(await makeUser({ nombre: f.nombre, usuario, pass: f.pass, rol: f.rol, sucursal: f.sucursal }));
      audit('Creó usuario', { detalle: `${usuario} · ${rolName(f.rol)}${f.sucursal.trim() ? ' · ' + f.sucursal.trim() : ''}` });
    }
    saveUsers();
    renderUsers();
  }
  async function deleteUser(u) {
    if (u.rol === 'admin' && users.filter((x) => x.rol === 'admin').length < 2) return info('No se eliminó', 'Debe quedar al menos un administrador.');
    const r = await ask({ title: `¿Eliminar a ${esc(u.nombre)}?`, html: `<p><b>${esc(u.usuario)}</b> · ${rolName(u.rol)}${u.sucursal ? ' · ' + esc(u.sucursal) : ''}</p><p>Ya no podrá entrar ${SERVER ? 'en ningún equipo' : 'en este equipo'}. Sus conteos y su historial en la bitácora se mantienen.</p>`,
      buttons: [{ label: 'Cancelar', value: '' }, { label: 'Eliminar', value: 'del', cls: 'danger' }] });
    if (r.value !== 'del') return;
    if (SERVER) {
      try { await api('usuarios.php?id=' + encodeURIComponent(u.id), { method: 'DELETE' }); }
      catch (e) { return info('No se eliminó', esc(e.message)); }
      return renderUsers();
    }
    users = users.filter((x) => x !== u);
    audit('Eliminó usuario', { detalle: `${u.usuario} · ${rolName(u.rol)}` });
    saveUsers();
    renderUsers();
  }

  // ---------- Exportar / importar configuración (usuarios + maestro) ----------
  function exportConfig() {
    const data = { tipo: 'revision-config', v: 1, exportado: Date.now(), usuarios: users, catalogo: catalog, ajustes };
    download(new Blob([JSON.stringify(data)], { type: 'application/json' }), 'configuracion-revision.json');
    audit('Exportó configuración', { detalle: `${users.length} usuarios · ${(catalog.items || []).length} productos` });
  }
  async function importConfig(file) {
    let d;
    try { d = JSON.parse(await file.text()); } catch (e) { d = null; }
    if (!d || d.tipo !== 'revision-config' || !Array.isArray(d.usuarios)) return info('No se pudo importar', 'El archivo no es una configuración de esta app.');
    for (const u of d.usuarios) {
      if (!u || !u.usuario || !u.hash || !u.salt) continue;
      const i = users.findIndex((x) => x.usuario === u.usuario);
      if (i >= 0) users[i] = u; else users.push(u);
    }
    saveUsers();
    if (d.catalogo && Array.isArray(d.catalogo.items) && d.catalogo.items.length) setCatalog(d.catalogo);
    if (d.ajustes && d.ajustes.pausaMin) setAjustes(d.ajustes);
    await info('Configuración importada', `${d.usuarios.length} usuarios${d.catalogo && d.catalogo.items ? ' y ' + d.catalogo.items.length + ' productos del maestro' : ''}. ${me ? '' : 'Ahora inicia sesión.'}`);
    audit('Importó configuración', { detalle: `${d.usuarios.length} usuarios` });
    if (me) renderHome(); else showLogin();
  }
  $('#fileConfigSetup').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importConfig(f); };

  // =========================================================
  // MAESTRO DE PRODUCTOS
  // Relaciona código de material con código de barras (EAN).
  // =========================================================
  const CATALOG_KEY = 'revision-catalogo-v1';
  let catalog = loadJSON(CATALOG_KEY, { items: [] });
  let catIdx = null;
  function setCatalog(c) {
    catalog = c;
    catIdx = null;
    if (SERVER) {
      api('catalogo.php', { method: 'PUT', body: { catalogo: c } }).catch((e) => info('No se guardó el maestro', esc(e.message)));
      return;
    }
    try { localStorage.setItem(CATALOG_KEY, JSON.stringify(c)); }
    catch (e) { info('No se pudo guardar el maestro', 'No hay espacio suficiente en este equipo.'); }
  }
  function catalogIndex() {
    if (!catIdx) {
      catIdx = { ean: new Map(), sku: new Map() };
      for (const p of catalog.items || []) {
        if (p.ean) catIdx.ean.set(normCode(p.ean), p);
        if (p.sku) catIdx.sku.set(normCode(p.sku), p);
      }
    }
    return catIdx;
  }
  // Busca por código de barras o por código de material.
  const catalogFind = (code) => { const x = catalogIndex(); return x.ean.get(code) || x.sku.get(code) || null; };

  const CAT_RULES = [
    ['ean', /ean|upc|barra|gtin/],
    ['sku', /^material$|^sku|cod.*material|material.*cod|^codigo$|^cod\.?$|^articulo$/],
    ['nombre', /texto|descrip|nombre|producto/],
    ['unidad', /unidad|^um$|medida/],
    ['venta', /venta|pvp|p\.v\.p|publico/], // precio de venta: antes que "precio" para que no se tome como costo
    ['precio', /precio|costo|valor|^pmp$|^cpp$/],
    ['grupo', /nivel|grupo|categ|familia|linea/],
  ];
  function parseCatalogRows(rows) {
    let hIdx = -1, map = null;
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const m = {};
      rows[i].forEach((h, k) => {
        const n = normText(h);
        for (const [key, re] of CAT_RULES) if (m[key] === undefined && n && re.test(n)) { m[key] = k; break; }
      });
      if (m.nombre !== undefined && (m.sku !== undefined || m.ean !== undefined)) { hIdx = i; map = m; break; }
    }
    if (!map) throw new Error('No encontré las columnas del maestro. Debe tener al menos Material (o código de barras) y el nombre del producto.');
    const items = [];
    for (const r of rows.slice(hIdx + 1)) {
      const nombre = String(r[map.nombre] ?? '').trim();
      if (!nombre) continue;
      const ean = map.ean !== undefined ? String(r[map.ean] ?? '').replace(/\.0+$/, '').trim() : '';
      items.push({ sku: map.sku !== undefined ? String(r[map.sku] ?? '').trim() : '', nombre, ean: /^\d{6,14}$/.test(ean) ? ean : '',
        unidad: map.unidad !== undefined ? String(r[map.unidad] ?? '').trim() : '', grupo: map.grupo !== undefined ? String(r[map.grupo] ?? '').trim() : '',
        precio: map.precio !== undefined ? parseNum(r[map.precio]) : 0, venta: map.venta !== undefined ? Math.max(0, Math.round(parseNum(r[map.venta]))) : 0 });
    }
    return items;
  }

  function renderCatalog() {
    if (!isAdmin()) return renderHome();
    show('catalog', 'Maestro de productos');
    const items = catalog.items || [];
    $('#catalogStats').innerHTML = `
      <div class="kpi"><div class="l">Productos</div><div class="v">${items.length.toLocaleString('es')}</div><div class="s">en el maestro</div></div>
      <div class="kpi ok"><div class="l">Con código de barras</div><div class="v">${items.filter((p) => p.ean).length.toLocaleString('es')}</div><div class="s">se pueden escanear</div></div>
      <div class="kpi ${items.length && items.some((p) => !p.ean) ? 'warn' : ''}"><div class="l">Sin código de barras</div><div class="v">${items.filter((p) => !p.ean).length.toLocaleString('es')}</div><div class="s">se buscan por nombre</div></div>
      <div class="kpi ${items.some((p) => p.precio) ? 'ok' : 'warn'}"><div class="l">Con costo</div><div class="v">${items.filter((p) => p.precio).length.toLocaleString('es')}</div><div class="s">ABC por valor · ${items.filter((p) => p.venta).length.toLocaleString('es')} con precio de venta</div></div>
      <div class="kpi"><div class="l">Actualizado</div><div class="v" style="font-size:18px">${catalog.actualizado ? fmtDate(catalog.actualizado) : '—'}</div><div class="s">${esc(catalog.archivo || 'sin cargar')}</div></div>`;
    renderCatalogList();
  }
  function renderCatalogList() {
    const items = catalog.items || [];
    if (!items.length) { $('#catalogList').innerHTML = '<div class="empty">Aún no hay maestro. Sube el Excel con los productos (Material, Texto breve de material, Código EAN/UPC).</div>'; return; }
    const q = normText($('#catalogSearch').value);
    const found = q ? items.filter((p) => normText(`${p.nombre} ${p.sku} ${p.ean}`).includes(q)) : items;
    $('#catalogList').innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Material</th><th>Producto</th><th>Código de barras</th><th>Unidad</th><th class="num">Costo</th><th class="num">Precio venta</th></tr></thead>
      <tbody>${found.slice(0, 150).map((p) => `<tr><td class="mono">${esc(p.sku)}</td><td>${esc(p.nombre)}</td><td class="mono">${esc(p.ean) || '<span class="muted">—</span>'}</td><td>${esc(p.unidad)}</td><td class="num">${p.precio ? '$ ' + fmtMoney(p.precio) : '<span class="muted">—</span>'}</td><td class="num">${p.venta ? '$ ' + fmtMoney(p.venta) : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted" style="padding:10px 14px;margin:0">${found.length > 150 ? `Mostrando 150 de ${found.length.toLocaleString('es')}. Usa el buscador para encontrar otros.` : `${found.length} productos`}</p>`;
  }
  $('#catalogSearch').oninput = () => renderCatalogList();
  $('#fileCatalog').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const st = $('#catalogStatus');
    try {
      const rows = await readSheetRows(f);
      const items = parseCatalogRows(rows);
      if (!items.length) throw new Error('El archivo no tiene productos.');
      setCatalog({ items, actualizado: Date.now(), archivo: f.name });
      audit('Cargó maestro de productos', { docId: null, doc: null, detalle: `${items.length} productos · ${f.name}` });
      renderCatalog();
      st.className = 'load-status ok'; st.hidden = false;
      st.innerHTML = `${ic('check')}<span>Maestro cargado: ${items.length.toLocaleString('es')} productos de ${esc(f.name)}.</span>`;
    } catch (err) {
      st.className = 'load-status err'; st.hidden = false;
      st.innerHTML = `${ic('alert')}<span>${esc(err.message)}</span>`;
    }
  };
  // Listas que se agregan al maestro: costos (para el ABC, solo QF y admin) o precios de venta (para "Consultar precio").
  // Material (o código de barras) + Costo / Precio venta. Si la planilla trae ambas columnas, cada botón toma la suya.
  const ES_VENTA = /venta|pvp|p\.v\.p|publico/, ES_COSTO = /costo|^pmp$|^cpp$|compra/;
  async function cargarListaPrecios(f, campo) {
    const venta = campo === 'venta';
    const st = $('#catalogStatus');
    try {
      const rows = await readSheetRows(f);
      let hIdx = -1, cCode = -1, cEan = -1, cPrice = -1, cName = -1;
      for (let i = 0; i < Math.min(rows.length, 15) && hIdx < 0; i++) {
        let fuerte = -1, debil = -1;
        cCode = cEan = cName = -1;
        rows[i].forEach((h, k) => {
          const n = normText(h);
          if (!n) return;
          const precioCol = venta ? ES_VENTA.test(n) : ES_COSTO.test(n) && !ES_VENTA.test(n);
          const generico = /precio|valor/.test(n) && !(venta ? ES_COSTO : ES_VENTA).test(n);
          if (precioCol) { if (fuerte < 0) fuerte = k; }
          else if (generico) { if (debil < 0) debil = k; }
          else if (cEan < 0 && /ean|upc|barra|gtin/.test(n)) cEan = k;
          else if (cCode < 0 && /material|cod|sku|articulo/.test(n)) cCode = k;
          else if (cName < 0 && /texto|descrip|nombre|producto/.test(n)) cName = k;
        });
        cPrice = fuerte >= 0 ? fuerte : debil;
        if (cPrice >= 0 && (cCode >= 0 || cEan >= 0)) hIdx = i;
      }
      if (hIdx < 0) throw new Error(venta ? 'No encontré las columnas. La lista debe tener el código de barras (o Material) y el Precio de venta.' : 'No encontré las columnas. La lista debe tener Material (o código de barras) y Precio o Costo.');
      const items = (catalog.items || []).slice();
      const bySku = new Map(items.filter((p) => p.sku).map((p) => [normCode(p.sku), p]));
      const byEan = new Map(items.filter((p) => p.ean).map((p) => [normCode(p.ean), p]));
      let upd = 0, added = 0;
      for (const r of rows.slice(hIdx + 1)) {
        const valor = venta ? Math.round(parseNum(r[cPrice])) : parseNum(r[cPrice]);
        if (!(valor > 0)) continue;
        const sku = cCode >= 0 ? String(r[cCode] ?? '').trim() : '';
        const ean = cEan >= 0 ? String(r[cEan] ?? '').replace(/\.0+$/, '').trim() : '';
        let p = (ean && byEan.get(normCode(ean))) || (sku && bySku.get(normCode(sku)));
        if (p) { p[campo] = valor; upd++; }
        else if (sku || /^\d{6,14}$/.test(ean)) {
          p = { sku, ean: /^\d{6,14}$/.test(ean) ? ean : '', nombre: cName >= 0 ? String(r[cName] ?? '').trim() : '', unidad: '', grupo: '', precio: 0, venta: 0 };
          p[campo] = valor; items.push(p); added++;
          if (p.ean) byEan.set(normCode(p.ean), p);
          if (p.sku) bySku.set(normCode(p.sku), p);
        }
      }
      if (!upd && !added) throw new Error('No encontré precios válidos en el archivo.');
      setCatalog({ ...catalog, items, actualizado: Date.now(), [venta ? 'ventas' : 'precios']: f.name });
      audit(venta ? 'Cargó precios de venta' : 'Cargó costos', { docId: null, doc: null, detalle: `${upd} actualizados · ${added} agregados · ${f.name}` });
      renderCatalog();
      st.className = 'load-status ok'; st.hidden = false;
      st.innerHTML = `${ic('check')}<span>${venta ? 'Precios de venta' : 'Costos'} cargados: ${upd.toLocaleString('es')} productos actualizados${added ? `, ${added} agregados` : ''}.</span>`;
    } catch (err) {
      st.className = 'load-status err'; st.hidden = false;
      st.innerHTML = `${ic('alert')}<span>${esc(err.message)}</span>`;
    }
  }
  $('#filePrices').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) cargarListaPrecios(f, 'precio'); };
  $('#fileSalePrices').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) cargarListaPrecios(f, 'venta'); };

  // ---------- Consultar precio (todos los roles) ----------
  // Muestra el precio de venta del maestro. El costo solo lo ven la QF y el administrador (al auxiliar no le llega).
  // El lote y el vencimiento de un DataMatrix también son solo para QF y administrador (regla del conteo a ciegas).
  var camPrecio = null;
  const recientesPrecio = [];
  function renderPrecio() {
    show('precio', 'Consultar precio');
    pintarRecientes();
    setTimeout(() => { if (!$('#view-precio').hidden && !$('#dlg').open) $('#precioBuscar').focus(); }, 50);
  }
  $('#btnHomePrice').onclick = () => renderPrecio();
  const esCodigo = (v) => /\d{6,}/.test(v) && /^[\]\(]?[\w\u001d()\]]{6,}$/.test(v);
  function fichaPrecio(p, gs1) {
    const ext = [p.ean && `Código de barras <span class="mono">${esc(p.ean)}</span>`, p.sku && `Material <span class="mono">${esc(p.sku)}</span>`, p.unidad && `Unidad ${esc(p.unidad)}`, p.grupo && esc(p.grupo)].filter(Boolean).join(' · ');
    const lote = isStaff() && gs1 && (gs1.lote || gs1.vencimiento) ? `<p class="small">${gs1.lote ? `Lote <b class="mono">${esc(gs1.lote)}</b>` : ''}${gs1.lote && gs1.vencimiento ? ' · ' : ''}${gs1.vencimiento ? `vence ${esc(fmtDay(gs1.vencimiento))}` : ''}</p>` : '';
    return `<div class="card precio-card">
      <div class="precio-nombre">${esc(p.nombre || 'Producto sin nombre')}</div>
      ${p.venta > 0 ? `<div class="precio-valor">${clp(p.venta)}</div><div class="small muted">Precio de venta</div>` : '<div class="precio-sin">Sin precio de venta cargado</div>'}
      <p class="small muted precio-ext">${ext}</p>${lote}
      ${isStaff() && p.precio > 0 ? `<p class="small precio-costo">Costo ${clp(p.precio)} <span class="muted">· solo QF y administrador</span></p>` : ''}
    </div>`;
  }
  function mostrarPrecio(p, gs1) {
    $('#precioRes').innerHTML = fichaPrecio(p, gs1);
    const k = p.ean || p.sku;
    const i = recientesPrecio.findIndex((x) => (x.ean || x.sku) === k);
    if (i >= 0) recientesPrecio.splice(i, 1);
    recientesPrecio.unshift(p); recientesPrecio.length = Math.min(recientesPrecio.length, 8);
    pintarRecientes();
  }
  function pintarRecientes() {
    const l = recientesPrecio.slice(1);
    $('#precioRecientes').innerHTML = l.length ? `<h3 class="sec-t">Consultados recién</h3><ul class="precio-lista">${l.map((p, n) => `<li><button class="precio-item" data-rec="${n + 1}"><span>${esc(p.nombre)}</span><b>${p.venta > 0 ? clp(p.venta) : '—'}</b></button></li>`).join('')}</ul>` : '';
    $('#precioRecientes').querySelectorAll('[data-rec]').forEach((b) => { b.onclick = () => mostrarPrecio(recientesPrecio[+b.dataset.rec]); });
  }
  function consultarCodigo(raw) {
    const gs1 = GS1.parse(raw);
    const code = normCode(gs1 ? gs1.gtin : raw);
    const p = catalogFind(code);
    if (p) { beep(true); mostrarPrecio(p, gs1); return true; }
    beep(false);
    $('#precioRes').innerHTML = `<div class="card precio-card precio-no">${ic('alert')}<div><b>No encontramos el código <span class="mono">${esc(gs1 ? gs1.gtin : raw)}</span> en el maestro.</b>
      <p class="small muted">${(catalog.items || []).length ? (isAdmin() ? 'Agrégalo en Menú → Maestro de productos.' : 'Avísale al administrador para que lo agregue al maestro.') : (isAdmin() ? 'Todavía no hay maestro: súbelo en Menú → Maestro de productos.' : 'Todavía no hay maestro de productos cargado. Avísale al administrador.')}</p></div></div>`;
    return false;
  }
  function buscarNombrePrecio(v) {
    const q = normText(v).split(/\s+/).filter(Boolean);
    if (!q.length) return [];
    return (catalog.items || []).filter((p) => { const h = normText(`${p.nombre} ${p.sku} ${p.ean}`); return q.every((t) => h.includes(t)); }).slice(0, 30);
  }
  function listaNombres(v) {
    const r = buscarNombrePrecio(v);
    $('#precioRes').innerHTML = r.length ? `<ul class="precio-lista card">${r.map((p, n) => `<li><button class="precio-item" data-n="${n}"><span>${esc(p.nombre)}<small class="muted mono"> ${esc(p.ean || p.sku)}</small></span><b>${p.venta > 0 ? clp(p.venta) : '—'}</b></button></li>`).join('')}</ul>`
      : `<div class="empty">No hay productos que coincidan con "${esc(v)}".</div>`;
    $('#precioRes').querySelectorAll('[data-n]').forEach((b) => { b.onclick = () => mostrarPrecio(r[+b.dataset.n]); });
  }
  let precioT = 0;
  $('#precioBuscar').addEventListener('input', () => {
    clearTimeout(precioT);
    const v = $('#precioBuscar').value.trim();
    if (v.length < 3 || /^\d+$/.test(v)) return; // los números se consultan con Enter (la pistola lo envía sola)
    precioT = setTimeout(() => listaNombres(v), 250);
  });
  $('#precioBuscar').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); clearTimeout(precioT);
    const v = $('#precioBuscar').value.trim();
    if (!v) return;
    if (esCodigo(v) || /^\d{4,}$/.test(v)) { consultarCodigo(v); $('#precioBuscar').value = ''; return; }
    const r = buscarNombrePrecio(v);
    if (r.length === 1) mostrarPrecio(r[0]); else listaNombres(v);
  });
  // Cámara para consultar precio: lee la zona central cada 120 ms y muestra cada producto distinto que pase.
  // (También la usa el conteo de contingencia: otra caja, otro botón y otra acción al leer.)
  const CAM_PRECIO = { vista: 'precio', box: '#precioCam', btn: '#btnPrecioCam', st: '#precioCamSt', foto: '#filePrecioFoto', alLeer: (c) => consultarCodigo(c) };
  async function abrirCamPrecio(cfg = CAM_PRECIO) {
    if (camPrecio) return cerrarCamPrecio();
    const box = $(cfg.box), st = { stream: null, timer: 0, ultimo: '', t: 0, cfg };
    camPrecio = st;
    box.hidden = false; $(cfg.btn).innerHTML = ic('x') + ' Cerrar';
    $(cfg.st).textContent = 'Abriendo la cámara…';
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Este navegador no permite usar la cámara aquí (la página debe abrirse con https).');
      const [stream] = await Promise.all([navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } }), loadZXing()]);
      if (camPrecio !== st) { stream.getTracks().forEach((t) => t.stop()); return; }
      st.stream = stream;
      const v = document.createElement('video');
      v.setAttribute('playsinline', ''); v.muted = true; v.srcObject = stream;
      const cont = box.querySelector('.precio-video'); cont.innerHTML = '<div class="reader-frame"><span></span></div>'; cont.prepend(v);
      await v.play();
      $(cfg.st).textContent = 'Apunta al código de barras dentro del recuadro…';
      const cv = document.createElement('canvas');
      const loop = async () => {
        if (camPrecio !== st) return;
        if (v.readyState >= 2 && v.videoWidth) {
          try {
            const vw = v.videoWidth, vh = v.videoHeight, cw = Math.round(vw * 0.8), ch = Math.round(vh * 0.6), k = Math.min(1, 1280 / cw);
            cv.width = Math.round(cw * k); cv.height = Math.round(ch * k);
            const ctx = cv.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(v, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, cv.width, cv.height);
            const r = await decodeImage(ctx.getImageData(0, 0, cv.width, cv.height));
            const ahora = Date.now();
            if (r && camPrecio === st && (r.text !== st.ultimo || ahora - st.t > 2500)) { st.ultimo = r.text; st.t = ahora; cfg.alLeer(r.text); }
          } catch (e) { /* cuadro ilegible */ }
        }
        st.timer = setTimeout(loop, 120);
      };
      loop();
    } catch (err) {
      cerrarCamPrecio();
      const r = await ask({ title: 'No se pudo abrir la cámara', html: `<p>${esc(camaraError(err))}</p><p class="small muted">Puedes leer el código desde una <b>foto</b> o escribirlo en el buscador.</p>`,
        buttons: [{ label: 'Cerrar', value: '' }, { label: 'Leer desde foto', value: 'foto', cls: 'primary' }] });
      if (r.value === 'foto') $(cfg.foto).click();
    }
  }
  function cerrarCamPrecio() {
    const st = camPrecio;
    camPrecio = null;
    if (!st) return;
    clearTimeout(st.timer);
    try { if (st.stream) st.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ya detenido */ }
    $(st.cfg.box).querySelector('.precio-video').innerHTML = '';
    $(st.cfg.box).hidden = true;
    $(st.cfg.btn).innerHTML = ic('scan') + ' Escanear';
  }
  $('#btnPrecioCam').onclick = () => abrirCamPrecio();
  $('#btnPrecioCamStop').onclick = () => cerrarCamPrecio();
  $('#filePrecioFoto').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    $('#precioRes').innerHTML = '<div class="empty">Buscando el código en la foto…</div>';
    try {
      if (tooBig(f)) throw new Error(`La foto pesa más de ${MAX_MB} MB.`);
      const r = await decodeImage(f);
      if (r) consultarCodigo(r.text);
      else { beep(false); $('#precioRes').innerHTML = `<div class="card precio-card precio-no">${ic('alert')}<div><b>No se encontró ningún código en la foto.</b><p class="small muted">Acércate, enfoca y que el código quede derecho y con buena luz.</p></div></div>`; }
    } catch (err) { $('#precioRes').innerHTML = `<div class="empty">${esc(err.message || 'No se pudo leer la foto.')}</div>`; }
  };

  async function readSheetRows(f) {
    if (tooBig(f)) throw new Error(`El archivo pesa más de ${MAX_MB} MB. Revisa que sea el correcto.`);
    if (/\.(csv|txt)$/i.test(f.name)) return parseDelimited(await f.text());
    const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true });
    // Los números se leen como números (no como el texto con formato de la celda): así "$ 2,499" con
    // 3 decimales no se confunde con 2.499 pesos. Las fechas se pasan a texto aaaa-mm-dd.
    return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' })
      .map((row) => row.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c)));
  }

  // =========================================================
  // NUEVO INVENTARIO (desde el reporte de inventario de SPOS)
  // =========================================================
  let invDraft = null;
  $('#btnNewInventory').onclick = () => {
    if (!me) return;
    if (!isStaff()) return;
    invDraft = null;
    show('inv', 'Nuevo inventario');
    $('#invStatus').hidden = true;
    $('#invPreview').innerHTML = (catalog.items || []).length ? ''
      : `<div class="load-status warn">${ic('alert')}<span>Aún no está cargado el <b>maestro de productos</b>. Sin él no se puede escanear por código de barras; solo buscar por nombre o código. ${isAdmin() ? 'Cárgalo desde el menú de usuario → Maestro de productos.' : 'Pídele al administrador que lo cargue.'}</span></div>`;
    $('#invFoot').hidden = true;
  };
  const INV_RULES = [
    ['categoria', /categ|familia|grupo|linea|nivel/],
    ['cantidad', /cant|existenc|stock|saldo|unidades|^qty/],
    ['ean', /ean|upc|barra|gtin/],
    ['sku', /cod|material|sku|articulo/],
    ['producto', /nombre|descrip|producto|texto/],
  ];
  function parseInventoryRows(rows) {
    let hIdx = -1, map = null;
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
      const m = {};
      rows[i].forEach((h, k) => {
        const n = normText(h);
        for (const [key, re] of INV_RULES) if (m[key] === undefined && n && re.test(n)) { m[key] = k; break; }
      });
      if (m.producto !== undefined && m.cantidad !== undefined) { hIdx = i; map = m; break; }
    }
    if (!map) throw new Error('No encontré las columnas Código, Nombre y Cantidad en el archivo.');
    const items = [];
    for (const r of rows.slice(hIdx + 1)) {
      const producto = String(r[map.producto] ?? '').trim();
      if (!producto) continue;
      items.push({ sku: map.sku !== undefined ? String(r[map.sku] ?? '').trim() : '', ean: map.ean !== undefined ? String(r[map.ean] ?? '').trim() : '',
        producto, cantidad: parseNum(r[map.cantidad]), categoria: map.categoria !== undefined ? String(r[map.categoria] ?? '').trim() : '' });
    }
    return { sucursal: '', fecha: '', items };
  }
  // Reporte de inventario: PDF de SPOS, Excel/CSV, Word (.docx, tabla o texto) o XML.
  async function leerInventario(f) {
    const name = f.name.toLowerCase();
    if (/\.pdf$/.test(name)) return Importar.parseExistencias(await Importar.fromPdf(f));
    if (/\.docx?$/.test(name)) {
      const w = await Importar.fromWord(f);
      // Encabezado del documento: sucursal y fecha, como en el reporte de SPOS.
      const cab = Importar.parseExistencias(w.lines.map((l) => [{ t: l }]));
      let mejor = null;
      for (const t of w.tables) { try { const r = parseInventoryRows(t); if (!mejor || r.items.length > mejor.items.length) mejor = r; } catch (e) { /* tabla sin encabezados */ } }
      if (mejor && mejor.items.length) return { ...mejor, sucursal: cab.sucursal, fecha: cab.fecha };
      // Sin tabla: líneas "Código  Nombre  Cantidad" (por ejemplo, el reporte de SPOS copiado a Word).
      const r = Importar.parseExistencias(w.lines.map((l) => l.split(/\t|\s{2,}/).map((t) => ({ t }))));
      if (r.items.length) return r;
      throw new Error('No encontré la tabla de productos en el Word (columnas Código, Nombre y Cantidad).');
    }
    if (/\.xml$/.test(name)) {
      const buf = await f.arrayBuffer();
      const enc = /encoding="ISO-8859-1"/i.test(new TextDecoder('latin1').decode(buf.slice(0, 200))) ? 'latin1' : 'utf-8';
      const x = Importar.rowsFromXml(new TextDecoder(enc).decode(buf));
      return { ...parseInventoryRows(x.rows), sucursal: x.sucursal, fecha: x.fecha };
    }
    return parseInventoryRows(await readSheetRows(f));
  }
  $('#fileInventory').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const st = $('#invStatus');
    st.className = 'load-status busy'; st.hidden = false;
    st.innerHTML = `<span class="spinner"></span><span>Leyendo ${esc(f.name)}…</span>`;
    try {
      if (tooBig(f)) throw new Error(`El archivo pesa más de ${MAX_MB} MB. Revisa que sea el correcto.`);
      const rep = await leerInventario(f);
      if (!rep.items.length) throw new Error('No encontré productos en el reporte. Revisa que sea el reporte de inventario de SPOS.');
      // Completa el código de barras con el maestro.
      for (const it of rep.items) {
        let p = it.sku ? catalogIndex().sku.get(normCode(it.sku)) : null;
        if (!p && /^\d{8,14}$/.test(it.sku)) { p = catalogIndex().ean.get(normCode(it.sku)); if (p) { it.ean = it.sku; it.sku = p.sku; } }
        if (!it.ean && p) it.ean = p.ean;
      }
      invDraft = { ...rep, archivo: f.name };
      renderInvPreview();
      st.className = 'load-status ok';
      st.innerHTML = `${ic('check')}<span>${rep.items.length.toLocaleString('es')} productos leídos de ${esc(f.name)}.</span>`;
    } catch (err) {
      st.className = 'load-status err';
      st.innerHTML = `${ic('alert')}<span>${esc(err.message)}</span>`;
    }
  };
  function renderInvPreview() {
    const d = invDraft;
    const units = d.items.reduce((s, i) => s + i.cantidad, 0);
    const withEan = d.items.filter((i) => i.ean).length;
    const cats = {};
    for (const i of d.items) { const c = i.categoria || 'Sin categoría'; (cats[c] = cats[c] || { n: 0, u: 0 }); cats[c].n++; cats[c].u += i.cantidad; }
    const pctEan = d.items.length ? Math.round((withEan / d.items.length) * 100) : 0;
    $('#invPreview').innerHTML = `
      <div class="card pad">
        <h3 class="card-title">Datos del inventario</h3>
        <div class="grid2">
          <label class="field">Sucursal<input id="invSucursal" value="${esc(d.sucursal)}" placeholder="Ej: CL0099 CENTRO"></label>
          <label class="field">Fecha del reporte<input id="invFecha" value="${esc(d.fecha)}" placeholder="dd-mm-aaaa"></label>
        </div>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="l">Productos</div><div class="v">${d.items.length.toLocaleString('es')}</div><div class="s">líneas del reporte</div></div>
        <div class="kpi"><div class="l">Unidades</div><div class="v">${units.toLocaleString('es')}</div><div class="s">según el sistema</div></div>
        <div class="kpi"><div class="l">Categorías</div><div class="v">${Object.keys(cats).length}</div><div class="s">${esc(Object.keys(cats).slice(0, 2).join(', '))}${Object.keys(cats).length > 2 ? '…' : ''}</div></div>
        <div class="kpi ${pctEan < 80 ? 'warn' : 'ok'}"><div class="l">Se pueden escanear</div><div class="v">${pctEan}%</div><div class="s">${withEan.toLocaleString('es')} con código de barras</div></div>
      </div>
      ${withEan < d.items.length ? `<p class="small muted">${(d.items.length - withEan).toLocaleString('es')} productos no tienen código de barras en el maestro: se cuentan buscándolos por nombre o código.</p>` : ''}
      <div class="card"><div class="table-wrap"><table class="cat-table">
        <thead><tr><th>Categoría</th><th class="num">Productos</th><th class="num">Unidades</th></tr></thead>
        <tbody>${Object.entries(cats).map(([c, v]) => `<tr><td>${esc(c)}</td><td class="num">${v.n.toLocaleString('es')}</td><td class="num">${v.u.toLocaleString('es')}</td></tr>`).join('')}</tbody>
      </table></div></div>`;
    $('#invFoot').hidden = false;
  }
  $('#btnSaveInventory').onclick = async () => {
    if (!invDraft || guardando) return;
    const sucursal = $('#invSucursal').value.trim() || (me && me.sucursal) || '';
    const fecha = $('#invFecha').value.trim();
    if (SERVER && !isAdmin() && !me.sucursal) return info('Falta tu sucursal', 'Tu usuario no tiene sucursal asignada. Pídele al administrador que la agregue.');
    if (!isAdmin() && me.sucursal && !sameBranch(sucursal, me.sucursal))
      return info('Reporte de otra sucursal', `Este reporte es de <b>${esc(sucursal)}</b> y tú estás asignada a <b>${esc(me.sucursal)}</b>. Revisa que descargaste de SPOS el reporte de tu sucursal.`);
    const o = newOrder({
      tipo: 'inventario',
      nombre: `Inventario ${sucursal || ''} ${fecha || hoy()}`.replace(/\s+/g, ' ').trim(),
      sucursal, fechaSistema: fecha,
      items: invDraft.items.map((i) => ({ id: uid(), sku: i.sku, codigo: i.ean || '', producto: i.producto, categoria: i.categoria, cantidad: i.cantidad, lote: '', precio: 0, vencimiento: '' })),
    });
    if (SERVER && !o.sucursal) return info('Falta la sucursal', 'Escribe la sucursal del inventario (por ejemplo CL0099 CENTRO).');
    let saved;
    guardando = true; $('#btnSaveInventory').disabled = true;
    try { saved = await persistNewDoc(o); } catch (e) { return info('No se pudo crear', esc(e.message)); }
    finally { guardando = false; $('#btnSaveInventory').disabled = false; }
    audit('Creó inventario', { docId: saved.id, doc: saved.nombre, sucursal: saved.sucursal || null, detalle: `${saved.items.length} productos · ${invDraft.archivo || ''}` });
    invDraft = null;
    openOrder(saved.id);
  };

  // =========================================================
  // BITÁCORA (pantalla para administrador y QF)
  // =========================================================
  let logRows = [];
  let logLimit = 200;
  async function renderLog(filter = {}) {
    if (!isStaff()) {
      // Con servidor el intento lo registra el servidor (la tablet no puede escribir esa acción): se le pide la bitácora y la niega.
      if (SERVER) api('bitacora.php?limite=1').catch(() => {}); else audit('Intento de ver la bitácora', { resultado: 'denegado' });
      return renderHome();
    }
    const fromDoc = filter.docId ? current : null;
    current = fromDoc;
    show('log', 'Bitácora');
    audit('Vio la bitácora', { docId: fromDoc ? fromDoc.id : null, doc: fromDoc ? fromDoc.nombre : null, detalle: fromDoc ? 'filtrada por documento' : null });
    $('#logStatus').hidden = true;
    if (SERVER) {
      // Con servidor: filtros, totales y páginas los resuelve el servidor.
      await flushAudit();
      try {
        const o = await api('bitacora.php?opciones=1');
        const fill = (sel, label, pairs) => { sel.innerHTML = `<option value="">${label}</option>` + pairs.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join(''); };
        fill($('#logUser'), 'Todos los usuarios', o.usuarios.map((x) => [x.usuario, x.nombre ? `${x.nombre} (${x.usuario})` : x.usuario]));
        fill($('#logAction'), 'Todas las acciones', o.acciones.map((x) => [x, x]));
        const docs = o.documentos.map((x) => [x.doc_id, x.doc || x.doc_id]);
        if (fromDoc && !docs.some(([id]) => id === fromDoc.id)) docs.unshift([fromDoc.id, fromDoc.nombre]);
        fill($('#logDoc'), 'Todos los documentos', docs);
      } catch (e) { return info('No se pudo cargar la bitácora', esc(e.message)); }
      $('#logUser').value = ''; $('#logAction').value = ''; $('#logDoc').value = filter.docId || '';
      $('#logFrom').value = ''; $('#logTo').value = ''; $('#logText').value = '';
      return loadLogPage(true);
    } else logRows = (await Bitacora.all()).reverse();
    logLimit = 200;
    const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    const fill = (sel, label, vals, fmt = (v) => v) => {
      sel.innerHTML = `<option value="">${label}</option>` + vals.map((v) => `<option value="${esc(v)}">${esc(fmt(v))}</option>`).join('');
    };
    const names = {};
    logRows.forEach((r) => { if (r.usuario) names[r.usuario] = r.nombre ? `${r.nombre} (${r.usuario})` : r.usuario; });
    fill($('#logUser'), 'Todos los usuarios', uniq(logRows.map((r) => r.usuario)), (v) => names[v] || v);
    fill($('#logAction'), 'Todas las acciones', uniq(logRows.map((r) => r.accion)));
    const docs = {};
    logRows.forEach((r) => { if (r.docId) docs[r.docId] = r.doc || r.docId; });
    $('#logDoc').innerHTML = '<option value="">Todos los documentos</option>' + Object.entries(docs).map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
    $('#logUser').value = ''; $('#logAction').value = ''; $('#logDoc').value = filter.docId || '';
    $('#logFrom').value = ''; $('#logTo').value = ''; $('#logText').value = '';
    renderLogList();
  }
  // Fecha local de Santiago (aaaa-mm-dd) para comparar con los filtros de fecha.
  const dayKey = (ts) => { const p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ts)).forEach((x) => { p[x.type] = x.value; }); return `${p.year}-${p.month}-${p.day}`; };
  const mapLogRow = (x) => ({ n: +x.n, ts: +x.ts_ms, usuarioId: x.usuario_id, usuario: x.usuario, nombre: x.nombre, rol: x.rol, accion: x.accion,
    docId: x.doc_id, doc: x.doc, sucursal: x.sucursal, producto: x.producto, sku: x.sku, detalle: x.detalle,
    duracionSeg: x.duracion_seg == null ? null : +x.duracion_seg, resultado: x.resultado, equipo: x.equipo, ip: x.ip, hash: x.hash });
  // Exportar la bitácora del servidor por páginas de 5.000 (hasta EXPORT_MAX); avisa si quedó algo fuera.
  const EXPORT_MAX = 300000;
  async function bajarBitacora(url) {
    const todos = [];
    let antes = 0;
    for (;;) {
      const r = await api(url + '&limite=5000' + (antes ? '&antes_de=' + antes : ''));
      todos.push(...r.registros);
      if (r.registros.length < 5000) return { registros: todos, cortado: false };
      antes = r.registros[r.registros.length - 1].n;
      if (todos.length >= EXPORT_MAX) return { registros: todos, cortado: true };
    }
  }
  function logQuery(extra = {}) {
    const p = new URLSearchParams();
    const add = (k, v) => { if (v) p.set(k, v); };
    add('usuario', $('#logUser').value); add('accion', $('#logAction').value); add('doc', $('#logDoc').value);
    add('desde', $('#logFrom').value); add('hasta', $('#logTo').value); add('texto', $('#logText').value.trim());
    Object.entries(extra).forEach(([k, v]) => add(k, v));
    return 'bitacora.php?' + p.toString();
  }
  let logStats = null, logMore = false;
  async function loadLogPage(reset) {
    try {
      const last = logRows.length ? logRows[logRows.length - 1].n : 0;
      const r = await api(logQuery(reset ? { limite: 200 } : { limite: 200, antes_de: last }));
      const rows = r.registros.map(mapLogRow);
      logRows = reset ? rows : logRows.concat(rows);
      if (r.stats) logStats = r.stats;
      logMore = rows.length === 200;
    } catch (e) { if (reset) logRows = []; info('No se pudo cargar la bitácora', esc(e.message)); }
    renderLogList();
  }
  let logTextTimer;
  function filteredLog() {
    if (SERVER) return logRows;
    const u = $('#logUser').value, a = $('#logAction').value, d = $('#logDoc').value;
    const from = $('#logFrom').value, to = $('#logTo').value, q = normText($('#logText').value);
    return logRows.filter((r) => (!u || r.usuario === u) && (!a || r.accion === a) && (!d || r.docId === d)
      && (!from || dayKey(r.ts) >= from) && (!to || dayKey(r.ts) <= to)
      && (!q || normText(`${r.producto || ''} ${r.sku || ''} ${r.detalle || ''} ${r.doc || ''} ${r.nombre || ''} ${r.accion}`).includes(q)));
  }
  function renderLogList() {
    const list = filteredLog();
    let st;
    if (SERVER && logStats) {
      st = { n: +logStats.registros, total: +logStats.total, people: +logStats.usuarios, reviews: +logStats.revisiones || 0, avg: logStats.seg_revision == null ? null : Math.round(+logStats.seg_revision), denied: +logStats.denegados || 0 };
    } else {
      const reviews = list.filter((r) => /Revisó producto|Modificó revisión/.test(r.accion));
      st = { n: list.length, total: logRows.length, people: new Set(list.map((r) => r.usuario).filter(Boolean)).size, reviews: reviews.length,
        avg: reviews.length ? Math.round(reviews.reduce((s, r) => s + (r.duracionSeg || 0), 0) / reviews.length) : null, denied: list.filter((r) => r.resultado === 'denegado').length };
    }
    // Con servidor y sin fecha ni documento, los indicadores son de hoy (la lista sí muestra todo).
    const per = SERVER && logStats && logStats.periodo === 'hoy' ? ' · hoy (elige fechas para otro período)' : '';
    $('#logStats').innerHTML = `
      <div class="kpi"><div class="l">Registros</div><div class="v">${st.n.toLocaleString('es-CL')}</div><div class="s">de ${st.total.toLocaleString('es-CL')} en total${per}</div></div>
      <div class="kpi"><div class="l">Usuarios</div><div class="v">${st.people}</div><div class="s">con actividad en el filtro${per}</div></div>
      <div class="kpi"><div class="l">Productos revisados</div><div class="v">${st.reviews.toLocaleString('es-CL')}</div><div class="s">${st.reviews ? 'promedio ' + fmtSecs(st.avg) + ' por producto' : 'sin revisiones'}</div></div>
      <div class="kpi ${st.denied ? 'bad' : ''}"><div class="l">Accesos denegados</div><div class="v">${st.denied}</div><div class="s">intentos fallidos o sin permiso</div></div>`;
    if (!list.length) { $('#logList').innerHTML = '<div class="empty">No hay registros con estos filtros.</div>'; return; }
    const shown = SERVER ? list : list.slice(0, logLimit);
    $('#logList').innerHTML = `<div class="table-wrap"><table class="log">
      <thead><tr><th>Fecha y hora</th><th>Usuario</th><th>Acción</th><th>Documento</th><th>Producto</th><th>Detalle</th><th class="num">Tiempo</th></tr></thead>
      <tbody>${shown.map((r) => `<tr>
        <td class="when mono">${fmtDate(r.ts, true)}</td>
        <td>${esc(r.nombre || r.usuario || '—')}${r.rol ? `<div class="sub">${esc(rolName(r.rol))}</div>` : ''}</td>
        <td>${esc(r.accion)}${r.resultado && r.resultado !== 'ok' ? ` <span class="pill denegado">${esc(r.resultado)}</span>` : ''}</td>
        <td>${esc(r.doc || '')}${r.sucursal ? `<div class="sub">${esc(r.sucursal)}</div>` : ''}</td>
        <td>${esc(r.producto || '')}${r.sku ? `<div class="sub mono">${esc(r.sku)}</div>` : ''}</td>
        <td class="small">${esc(r.detalle || '')}<div class="sub">${esc(r.equipo || '')}</div></td>
        <td class="num">${r.duracionSeg != null ? fmtSecs(r.duracionSeg) : ''}</td>
      </tr>`).join('')}</tbody></table></div>
      ${SERVER ? (logMore ? `<div class="actions" style="justify-content:center;padding:12px"><button class="btn" id="btnLogMore">Mostrar 200 más (quedan ${(st.n - list.length).toLocaleString('es-CL')})</button></div>` : '')
        : list.length > shown.length ? `<div class="actions" style="justify-content:center;padding:12px"><button class="btn" id="btnLogMore">Mostrar 200 más (quedan ${(list.length - shown.length).toLocaleString('es-CL')})</button></div>` : ''}`;
    const more = $('#btnLogMore');
    if (more) more.onclick = () => { if (SERVER) loadLogPage(false); else { logLimit += 200; renderLogList(); } };
  }
  ['logUser', 'logAction', 'logDoc', 'logFrom', 'logTo'].forEach((id) => { $('#' + id).onchange = () => { logLimit = 200; if (SERVER) loadLogPage(true); else renderLogList(); }; });
  $('#logText').oninput = () => {
    logLimit = 200;
    if (!SERVER) return renderLogList();
    clearTimeout(logTextTimer);
    logTextTimer = setTimeout(() => loadLogPage(true), 300);
  };
  $('#btnLogVerify').onclick = async () => {
    const st = $('#logStatus');
    st.className = 'load-status busy'; st.hidden = false;
    st.innerHTML = '<span class="spinner"></span><span>Verificando la cadena de registros…</span>';
    let r;
    if (SERVER) {
      // Por partes (el servidor revisa hasta 200.000 registros por llamada y dice desde dónde seguir).
      try {
        let v, desde = 0;
        do {
          v = await api('bitacora.php?verificar=1&desde_n=' + desde);
          desde = v.siguiente || 0;
          if (desde) st.innerHTML = `<span class="spinner"></span><span>Verificando la cadena de registros… ${v.total.toLocaleString('es-CL')} revisados</span>`;
        } while (v.integra && desde);
        r = { ok: v.integra, total: v.total, motivo: v.motivo, malo: v.ts ? { ts: v.ts } : null, archivados: v.archivados || 0, tramos: v.tramos || 0 };
      } catch (e) { r = { ok: false, total: 0, motivo: e.message }; }
    } else r = await Bitacora.verify();
    audit('Verificó integridad de la bitácora', { resultado: r.ok ? 'ok' : 'error', detalle: r.ok ? `${r.total} registros íntegros` : r.motivo });
    st.className = 'load-status ' + (r.ok ? 'ok' : 'err');
    st.innerHTML = r.ok ? `${ic('check')}<span>Bitácora íntegra: ${r.total.toLocaleString('es-CL')} registros sin alteraciones${r.archivados ? ` (${r.archivados.toLocaleString('es-CL')} de ellos archivados en ${r.tramos} ${r.tramos === 1 ? 'tramo' : 'tramos'})` : ''}.${SERVER && isAdmin() ? ' Para detectar también que se borraron los últimos registros o que alguien con acceso a la base rehízo la cadena, compárala con los sellos guardados afuera (botón "Sello").' : ''}</span>`
      : `${ic('alert')}<span><b>Se detectó una alteración:</b> ${esc(r.motivo)}${r.malo ? ` (registro del ${fmtDate(r.malo.ts, true)})` : ''}.</span>`;
  };
  // Sello: último número y hash de la bitácora, para guardarlo fuera del sistema (lo publica también una tarea diaria, ver DEPLOY.md).
  $('#btnLogSeal').onclick = async () => {
    const { value: v } = await ask({ title: 'Sello de la bitácora',
      html: `<p>El sello es el número y el código (hash) del último registro. Guardado fuera del sistema, sirve para comprobar después que nadie borró los últimos registros ni rehízo la cadena con acceso directo a la base.</p>
        <p class="small muted">Con servidor, una tarea diaria lo publica en un almacenamiento que no se puede borrar (ver DEPLOY.md). También puedes descargarlo y guardarlo tú.</p>
        <label class="field">Sellos guardados (uno o varios archivos .json)<input type="file" id="selloFiles" accept=".json,application/json" multiple></label>`,
      buttons: [{ label: 'Cerrar', value: 'no' }, { label: 'Descargar sello actual', value: 'bajar' }, { label: 'Verificar con estos sellos', value: 'verificar', cls: 'primary' }] });
    const st = $('#logStatus');
    if (v === 'bajar') {
      try {
        const s = (await api('sello.php')).sello;
        download(new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }), `sello-bitacora-${dayKey(Date.now())}-n${s.n}.json`);
      } catch (e) { info('No se pudo descargar el sello', esc(e.message)); }
      return;
    }
    if (v !== 'verificar') return;
    const files = [...(($('#selloFiles') || {}).files || [])];
    if (!files.length) return info('Elige los sellos', 'Selecciona uno o varios archivos de sello (.json) para compararlos con la bitácora.');
    const sellos = [];
    for (const f of files) {
      try { const j = JSON.parse(await f.text()); (Array.isArray(j) ? j : [j]).forEach((x) => sellos.push(x)); }
      catch (e) { return info('Archivo no válido', `${esc(f.name)} no es un sello (.json).`); }
    }
    st.className = 'load-status busy'; st.hidden = false;
    st.innerHTML = '<span class="spinner"></span><span>Comparando con los sellos…</span>';
    try {
      const r = await api('sello.php', { method: 'POST', body: { sellos } });
      const malos = r.resultados.filter((x) => x.ok === false), arch = r.resultados.filter((x) => x.ok === null);
      st.className = 'load-status ' + (malos.length ? 'err' : 'ok');
      st.innerHTML = malos.length
        ? `${ic('alert')}<span><b>La bitácora no coincide con ${malos.length} de ${r.resultados.length} sellos:</b> ${malos.slice(0, 3).map((x) => esc(x.motivo)).join(' · ')}${malos.length > 3 ? '…' : ''}</span>`
        : `${ic('check')}<span>Coincide con ${r.coinciden} de ${r.resultados.length} sellos${arch.length ? ` (${arch.length} en tramos archivados: se revisan con el archivo del tramo)` : ''}. Último registro: ${r.ultimo.toLocaleString('es-CL')}.</span>`;
    } catch (e) { st.className = 'load-status err'; st.innerHTML = `${ic('alert')}<span>${esc(e.message)}</span>`; }
  };
  $('#btnLogExport').onclick = async () => {
    let list = filteredLog();
    if (SERVER) {
      try {
        const r = await bajarBitacora(logQuery({ exportar: 1 }));
        list = r.registros.map(mapLogRow);
        if (r.cortado) await info('Exportación parcial', `Se exportan los ${EXPORT_MAX.toLocaleString('es-CL')} registros más recientes. Para lo anterior, usa un filtro de fechas.`);
      } catch (e) { return info('No se pudo exportar', esc(e.message)); }
    }
    const rows = list.map((r) => ({ 'N°': r.n || r.id, 'Fecha y hora (Santiago)': fmtDate(r.ts, true), 'Usuario': r.usuario || '', 'Nombre': r.nombre || '', 'Rol': r.rol ? rolName(r.rol) : '',
      'Acción': r.accion, 'Resultado': r.resultado || '', 'Documento': r.doc || '', 'Sucursal': r.sucursal || '', 'Producto': r.producto || '', 'Código': r.sku || '',
      'Detalle': r.detalle || '', 'Tiempo (s)': r.duracionSeg ?? '', 'Equipo': r.equipo || '', ...(SERVER ? { 'IP': r.ip || '' } : {}), 'Hash': r.hash || '' })).map(safeRow);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Bitácora');
    XLSX.writeFile(wb, `bitacora-${dayKey(Date.now())}.xlsx`);
    if (!SERVER) audit('Exportó la bitácora', { detalle: `${rows.length} registros` });
  };

  // =========================================================
  // PRIVACIDAD (Ley 19.628 modificada por la Ley 21.719)
  // =========================================================
  const CONSERVACION = '2 años desde el registro, salvo que la ley o un proceso en curso exija conservarlos más tiempo';
  function showPrivacy() {
    if (me) audit('Leyó la política de privacidad');
    ask({ title: 'Política de privacidad',
      html: `<div class="privacy-doc">
        <p class="small muted">Plantilla preparada para el responsable del tratamiento. <b>Debe revisarla un abogado</b> y completar los datos de contacto antes de usarla en producción.</p>
        <h4>Quién es responsable</h4>
        <p>El empleador que usa esta app (por ejemplo, la cadena de farmacias) es el responsable de los datos. Contacto para ejercer derechos: <b>[completar correo o área responsable]</b>.</p>
        <h4>Qué datos se registran</h4>
        <ul>
          <li>De cada usuario: nombre, usuario, rol y sucursal. La contraseña se guarda como una huella irreversible (hash): nadie puede verla.</li>
          <li>Actividad en la app (bitácora): inicios y cierres de sesión, documentos abiertos, cantidades registradas, revisiones y su tiempo, revisiones aleatorias, exportaciones y cambios de administración, con fecha, hora y equipo${SERVER ? ', y la dirección IP' : ''}.</li>
          <li>Fotos de evidencia de productos, cuando el usuario las toma${SERVER ? ' (se guardan sin ubicación ni datos del equipo)' : ''}.</li>
          <li>En un conteo sin conexión, el nombre que declara quien cuenta.</li>
          ${SERVER ? '<li>Una copia de cada documento eliminado, para poder recuperarlo.</li>' : ''}
        </ul>
        <p>No se registran datos sensibles (salud, biometría ni datos bancarios).</p>
        <h4>Para qué se usan</h4>
        <p>Únicamente para controlar la recepción de pedidos y los inventarios de las sucursales, revisar diferencias y mantener trazabilidad de quién hizo cada registro.</p>
        <h4>Quién puede verlos</h4>
        <p>La bitácora solo la ven los administradores y los químicos farmacéuticos (QF). Los auxiliares no ven la actividad de otros.</p>
        <h4>Dónde se guardan y por cuánto tiempo</h4>
        ${SERVER ? `<p>En el servidor central de la empresa (Google Cloud), con acceso restringido y respaldos. Bitácora y copias de documentos eliminados: ${CONSERVACION}; lo vencido se archiva o borra con el proceso de conservación que programa el administrador del sistema. Documentos aprobados y sus fotos: <b>[plazo a definir por la empresa]</b>.</p>`
          : '<p>En este equipo (navegador). Quedan aquí hasta que se borren los datos del navegador o el administrador elimine los documentos: este modo no borra nada por plazo.</p>'}
        <h4>Tus derechos</h4>
        <p>Puedes pedir acceso a tus datos, su rectificación, supresión, oposición, portabilidad o bloqueo. El administrador puede exportar todos tus datos desde Usuarios → Datos. Los registros de la bitácora no se modifican, porque son prueba de lo ocurrido; si algo es incorrecto, se deja constancia con un registro nuevo.</p>
      </div>`,
      buttons: [{ label: 'Cerrar', value: '', cls: 'primary' }] });
  }
  $('#btnPrivacyLogin').onclick = () => showPrivacy();

  // Acceso y portabilidad: exporta en Excel los datos de un usuario y toda su actividad.
  async function exportUserData(u) {
    let rows;
    if (SERVER) {
      try { rows = (await bajarBitacora('bitacora.php?exportar=1&usuario_id=' + encodeURIComponent(u.id))).registros.map((x) => ({ ts: +x.ts_ms, accion: x.accion, doc: x.doc, sucursal: x.sucursal, producto: x.producto, sku: x.sku, detalle: x.detalle, duracionSeg: x.duracion_seg, resultado: x.resultado, equipo: x.equipo, ip: x.ip })); }
      catch (e) { return info('No se pudo exportar', esc(e.message)); }
    } else rows = (await Bitacora.all()).filter((x) => x.usuarioId === u.id || x.usuario === u.usuario);
    const perfil = [['Nombre', u.nombre], ['Usuario', u.usuario], ['Rol', rolName(u.rol)], ['Sucursal', u.sucursal || ''], ['Exportado el', fmtDate(Date.now(), true)], ['Exportado por', me.nombre]].map(([k, v]) => [k, safeCell(v)]);
    const act = rows.map((r) => safeRow({ 'Fecha y hora (Santiago)': fmtDate(r.ts, true), 'Acción': r.accion, 'Documento': r.doc || '', 'Sucursal': r.sucursal || '', 'Producto': r.producto || '',
      'Código': r.sku || '', 'Detalle': r.detalle || '', 'Tiempo (s)': r.duracionSeg ?? '', 'Resultado': r.resultado || '', 'Equipo': r.equipo || '', ...(SERVER ? { 'IP': r.ip || '' } : {}) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(perfil), 'Datos del usuario');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(act.length ? act : [{ 'Actividad': 'Sin registros' }]), 'Actividad');
    XLSX.writeFile(wb, `datos-${safeName(u.usuario)}-${dayKey(Date.now())}.xlsx`);
    audit('Exportó datos personales de un usuario', { detalle: `${u.usuario} · ${rows.length} registros` });
  }

  // ---------- Utilidades ----------
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const safeName = (s) => stripAccents(s || 'pedido').replace(/[^\w\-]+/g, '_').slice(0, 60);

  // ---------- Arranque ----------
  window.addEventListener('hashchange', checkHash);
  if (!window.REVISION_DEMO && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sin modo offline */ });
  }
  // =========================================================
  // CONTEO DE CONTINGENCIA: el servidor no responde al abrir la app
  // =========================================================
  // Se cuenta a ciegas (solo códigos y cantidades, sin datos del sistema) y se guarda en la tablet. Al volver la conexión,
  // quien entra elige el pedido o inventario abierto de su sucursal y el conteo se suma con el guardado normal
  // (el servidor pone quién y cuándo; la bitácora registra que vino de una contingencia y el nombre que se declaró).
  const CONT_KEY = 'revision-contingencia';
  const CONT_MAX = 20000;
  const contLeerDatos = () => { const c = loadJSON(CONT_KEY, null); return c && Array.isArray(c.lecturas) ? c : null; };
  const contGuardar = (c) => { try { localStorage.setItem(CONT_KEY, JSON.stringify(c)); return true; } catch (e) { alert('No se pudo guardar en esta tablet: ' + e.message); return false; } };
  const CAM_CONT = { vista: 'conting', box: '#contCam', btn: '#btnContCam', st: '#contCamSt', foto: '#fileContFoto', alLeer: (c) => contLeer(c) };
  function abrirContingencia() {
    const c = contLeerDatos() || { inicio: Date.now(), quien: '', lecturas: [] };
    contGuardar(c);
    show('conting', 'Conteo de contingencia');
    $('#contQuien').value = c.quien || '';
    contPintar();
    setTimeout(() => $('#contQuien').value ? $('#contCodigo').focus() : $('#contQuien').focus(), 50);
  }
  function contPintar() {
    const c = contLeerDatos() || { lecturas: [] };
    const tot = new Map();
    c.lecturas.forEach((l) => tot.set(l.c, (tot.get(l.c) || 0) + l.n));
    const uds = c.lecturas.reduce((a, l) => a + l.n, 0);
    $('#contResumen').textContent = c.lecturas.length ? `${c.lecturas.length.toLocaleString('es-CL')} lecturas · ${tot.size.toLocaleString('es-CL')} códigos · ${uds.toLocaleString('es-CL')} unidades${c.inicio ? ' · desde ' + fmtDate(c.inicio) : ''}` : 'Aún no hay lecturas.';
    // La última lectura arriba; se muestran los 200 códigos más recientes (el resto queda guardado igual).
    const orden = [...new Set(c.lecturas.slice().reverse().map((l) => l.c))].slice(0, 200);
    $('#contLista').innerHTML = orden.length ? `<ul class="cont-lista">${orden.map((k) => `<li><span>${esc(k)}</span><b>${tot.get(k).toLocaleString('es-CL')}</b></li>`).join('')}</ul>` : '';
    $('#btnContUndo').disabled = !c.lecturas.length;
  }
  function contLeer(raw) {
    const g = GS1.parse(String(raw || '').trim());
    const code = normCode(g ? g.gtin : raw);
    if (!code) return;
    const c = contLeerDatos() || { inicio: Date.now(), quien: '', lecturas: [] };
    if (c.lecturas.length >= CONT_MAX) { beep(false); return flash('Se alcanzó el máximo de lecturas guardadas en la tablet.', 'warn'); }
    const n = Math.min(9999, Math.max(1, Math.round(parseNum($('#contQty').value)) || 1));
    // c: código normalizado (para buscar); r: como se leyó (sin perder ceros a la izquierda); lote y vencimiento del DataMatrix.
    c.lecturas.push({ c: code, r: String(g ? g.gtin : raw).trim().slice(0, 64), n, ts: Date.now(), ...(g && g.lote ? { lote: g.lote } : {}), ...(g && g.vencimiento ? { v: g.vencimiento } : {}) });
    c.quien = $('#contQuien').value.trim().slice(0, 80);
    if (!contGuardar(c)) return;
    $('#contQty').value = '1';
    beep(true);
    flash(`${ic('check')}<span>${esc(code)} · +${n}</span>`, 'ok');
    contPintar();
  }
  $('#contCodigo').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = e.target.value.trim(); e.target.value = '';
    if (v) contLeer(v);
  });
  // Si la pistola lee con el cursor en "Quién cuenta", la lectura va como código y no queda en el nombre.
  $('#contQuien').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const m = e.target.value.match(/^(.*?)(\d{6,})$/);
    if (m) { e.target.value = m[1].trim(); contLeer(m[2]); }
    $('#contCodigo').focus();
  });
  $('#contQuien').addEventListener('change', () => { const c = contLeerDatos(); if (c) { c.quien = $('#contQuien').value.trim().slice(0, 80); contGuardar(c); } });
  $('#btnContUndo').onclick = () => {
    const c = contLeerDatos(); if (!c || !c.lecturas.length) return;
    const l = c.lecturas.pop(); contGuardar(c); contPintar();
    flash(`Deshecho: ${esc(l.c)} · ${l.n}`, 'info');
  };
  $('#btnContCam').onclick = () => abrirCamPrecio(CAM_CONT);
  $('#btnContCamStop').onclick = () => cerrarCamPrecio();
  $('#fileContFoto').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      if (tooBig(f)) throw new Error(`La foto pesa más de ${MAX_MB} MB.`);
      const r = await decodeImage(f);
      if (r) contLeer(r.text); else { beep(false); flash('No se encontró ningún código en la foto.', 'warn'); }
    } catch (err) { flash(esc(err.message || 'No se pudo leer la foto.'), 'warn'); }
  };
  $('#btnContRetry').onclick = async () => {
    const b = $('#btnContRetry'); b.disabled = true;
    const ok = await detectServer();
    b.disabled = false;
    if (ok) location.reload();
    else flash('El servidor sigue sin responder. Lo contado sigue guardado en la tablet.', 'warn');
  };
  // Al entrar con servidor: si hay un conteo de contingencia, se ofrece sumarlo a un documento abierto.
  async function ofrecerContingencia() {
    const c = contLeerDatos();
    if (!c || !c.lecturas.length || !SERVER || !me) return false;
    // ¿Hay en esta tablet cambios sin enviar de ese documento (de esta u otra persona)? Entonces no se suma ahora:
    // al enviarse podrían llevar ya la contingencia (se sumaría dos veces) o se pisarían esos cambios.
    const pendiente = (id) => pendingSync.has(id) || pendRetenidos.has(id) || Object.values(leerPendientes()).some((docs) => docs && docs[id]);
    if (c.enviadoA && pendiente(c.enviadoA)) {
      flash('El conteo de contingencia está pendiente de envío: se confirmará cuando lleguen los cambios guardados en la tablet.', 'warn');
      return false;
    }
    // Ya se sumó antes pero no se confirmó el guardado: si el servidor ya lo tiene (su tramo, que se identifica por la
    // hora de la primera lectura), se borra de la tablet; si no, se ofrece de nuevo. Así nunca se suma dos veces.
    if (c.enviadoA) {
      try {
        const d = (await api('documentos.php?id=' + encodeURIComponent(c.enviadoA))).documento;
        if ((d.tramos || []).some((t) => t && (t.iniT || t.ini) === c.lecturas[0].ts)) {
          try { localStorage.removeItem(CONT_KEY); } catch (e) { /* nada */ }
          flash(`${ic('check')}<span>El conteo de contingencia ya está en ${esc(d.nombre)}</span>`, 'ok');
          return false;
        }
      } catch (e) { if (e.status !== 404 && e.status !== 403) return false; }
      delete c.enviadoA; contGuardar(c);
    }
    const abiertos = db.orders.filter((o) => !o.finishedAt && !o.verifiedAt);
    const resumen = `${c.lecturas.length.toLocaleString('es-CL')} lecturas${c.quien ? ` de ${esc(c.quien)}` : ''}, entre el ${fmtDate(c.lecturas[0].ts)} y el ${fmtDate(c.lecturas[c.lecturas.length - 1].ts)}`;
    if (!abiertos.length) {
      await ask({ title: 'Conteo de contingencia pendiente', html: `<p>Esta tablet tiene un conteo hecho sin conexión (${resumen}).</p><p>No hay pedidos ni inventarios abiertos de tu sucursal para sumarlo. Pide que se cree el documento y vuelve a entrar: el conteo sigue guardado en la tablet.</p>` });
      return false;
    }
    const opts = abiertos.map((o) => `<option value="${esc(o.id)}">${esc(o.nombre)}${o.sucursal ? ' · ' + esc(o.sucursal) : ''}</option>`).join('');
    const r = await ask({ title: 'Conteo de contingencia pendiente',
      html: `<p>Esta tablet tiene un conteo hecho sin conexión (${resumen}).</p>
        <label class="field">Sumarlo a<select name="doc">${opts}</select></label>
        <p class="small muted">Las cantidades se suman a lo ya contado en ese documento. Queda en la bitácora a tu nombre, con el nombre declarado de quien contó.</p>`,
      buttons: [{ label: 'Más tarde', value: '' }, { label: 'Descartar', value: 'descartar', cls: 'danger' }, { label: 'Sumar al documento', value: 'sumar', cls: 'primary' }] });
    if (r.value === 'descartar') {
      const ok = await ask({ title: '¿Descartar el conteo de contingencia?', html: `<p>Se borrarán de esta tablet ${resumen}. No se puede deshacer.</p>`,
        buttons: [{ label: 'Cancelar', value: '' }, { label: 'Descartar', value: 'si', cls: 'danger' }] });
      if (ok.value === 'si') {
        audit('Descartó un conteo de contingencia', { doc: null, detalle: `${c.lecturas.length} lecturas · declarado: ${c.quien || 'sin nombre'}` });
        try { localStorage.removeItem(CONT_KEY); } catch (e) { /* nada */ }
      }
      return false;
    }
    if (r.value !== 'sumar' || !r.fields.doc) return false;
    if (pendiente(r.fields.doc)) { info('Espera un momento', 'Ese documento tiene cambios guardados en esta tablet que aún no llegan al servidor. Cuando se envíen, vuelve a entrar para sumar el conteo de contingencia (sigue guardado).'); return false; }
    try { replaceDoc((await api('documentos.php?id=' + encodeURIComponent(r.fields.doc))).documento); }
    catch (e) { info('No se pudo abrir', esc(e.message)); return false; }
    const o = getOrder(r.fields.doc);
    if (!o || o.finishedAt) { info('No se pudo sumar', 'Ese documento ya se cerró. Elige otro.'); return false; }
    current = o;
    // Sumar por código y lote: producto del documento (código o SKU, también por el maestro), el lote como en el conteo
    // normal (otro lote = agregado "Lote distinto al enviado") y, si no está, agregado. El vencimiento se guarda para la QF.
    const grupos = new Map();
    c.lecturas.forEach((l) => {
      const k = l.c + '|' + normLote(l.lote || '');
      const g = grupos.get(k) || grupos.set(k, { code: l.c, raw: l.r || l.c, lote: l.lote || '', n: 0, v: '' }).get(k);
      g.n += l.n;
      if (l.v && (!g.v || l.v < g.v)) g.v = l.v;
    });
    let enLista = 0, fuera = 0;
    o.counts = o.counts || {}; o.extras = o.extras || []; o.venc = o.venc || {};
    const extra = (datos) => {
      let ex = o.extras.find((x) => normCode(x.codigo) === normCode(datos.codigo) && normLote(x.lote) === normLote(datos.lote));
      if (!ex) { ex = { id: uid(), sku: '', cantidad: 0, ...datos }; o.extras.push(ex); }
      return ex;
    };
    for (const g of grupos.values()) {
      const cat = catalogFind(g.code);
      let matches = o.items.filter((i) => (i.codigo && normCode(i.codigo) === g.code) || (i.sku && normCode(i.sku) === g.code));
      if (!matches.length && cat) matches = o.items.filter((i) => (i.sku && normCode(i.sku) === normCode(cat.sku)) || (i.codigo && cat.ean && normCode(i.codigo) === normCode(cat.ean)));
      let destino, id;
      if (matches.length) {
        let it = g.lote ? matches.find((i) => normLote(i.lote) === normLote(g.lote)) : matches[0];
        if (!it && g.lote) { const sinLote = matches.filter((i) => !i.lote); if (sinLote.length === 1) it = sinLote[0]; }
        if (it) { o.counts[it.id] = (Number(o.counts[it.id]) || 0) + g.n; id = it.id; enLista++; }
        else { destino = extra({ codigo: matches[0].codigo, sku: matches[0].sku || '', producto: matches[0].producto, lote: g.lote, motivo: 'Lote distinto al enviado' }); fuera++; }
      } else {
        destino = extra({ codigo: cat && cat.ean ? cat.ean : g.raw, sku: cat ? cat.sku : '', producto: (cat && cat.nombre) || `Código ${g.raw} (contingencia)`, lote: g.lote, motivo: T(o).extra });
        fuera++;
      }
      if (destino) { destino.cantidad += g.n; id = destino.id; }
      if (g.v) { const dias = daysTo(g.v); if (dias !== null && dias <= VENC_DIAS && (!o.venc[id] || g.v < o.venc[id])) o.venc[id] = g.v; }
    }
    // El tiempo de la contingencia queda como un tramo propio (de la primera a la última lectura). Su hora de inicio
    // identifica el envío (ver arriba).
    const t = o.tramos || (o.tramos = []);
    // cont: contado sin conexión; sus horas son las del reloj de la tablet (el servidor no las pudo poner) y el reporte lo indica.
    t.push({ ini: c.lecturas[0].ts, fin: c.lecturas[c.lecturas.length - 1].ts, n: c.lecturas.length, por: me.nombre, pausaMin: ajustes.pausaMin, cont: true });
    o.startedAt = o.startedAt || c.lecturas[0].ts;
    audit('Subió conteo de contingencia', { detalle: `${c.lecturas.length} lecturas · ${grupos.size} códigos/lotes (${enLista} del documento, ${fuera} fuera de la lista) · contó (declarado): ${c.quien || 'sin nombre'} · ${fmtDate(c.lecturas[0].ts)} a ${fmtDate(c.lecturas[c.lecturas.length - 1].ts)}` });
    // La contingencia se borra de la tablet solo cuando el servidor confirmó el guardado.
    c.enviadoA = o.id; contGuardar(c);
    pendingSync.add(o.id); o._rev = (o._rev || 0) + 1;   // como cualquier cambio: queda pendiente en la tablet hasta que el servidor lo confirme
    const guardado = await syncDoc(o.id);
    if (guardado) { try { localStorage.removeItem(CONT_KEY); } catch (e) { /* nada */ } }
    await openOrder(o.id);
    if (!guardado) { flash('El conteo de contingencia quedó en la tablet y se volverá a ofrecer al entrar.', 'warn'); return true; }
    flash(`${ic('check')}<span>Conteo de contingencia sumado a ${esc(o.nombre)}</span>`, 'ok');
    return true;
  }

  (async () => {
    // ¿Hay servidor? Entonces usuarios, documentos y bitácora viven allá.
    serverInfo = await detectServer();
    const MODO_KEY = 'revision-modo';
    const eraServidor = (() => { try { return localStorage.getItem(MODO_KEY) === 'servidor'; } catch (e) { return false; } })();
    if (!serverInfo && eraServidor && !window.REVISION_DEMO) {
      // Esta tablet trabaja con servidor: sin señal no se pasa al modo local (pediría crear otro administrador).
      for (;;) {
        const pend = contLeerDatos();
        const r = await ask({ title: 'Sin conexión con el servidor', html: '<p>No se pudo conectar con el servidor. Revisa la señal (wifi o datos) y vuelve a intentar.</p><p class="small muted">Lo que alcanzaste a registrar quedó guardado en este equipo y se enviará al volver a entrar.</p><p class="small muted">Si el servidor no vuelve y hay que seguir, puedes <b>contar sin conexión</b>: las lecturas quedan en la tablet y se suman a un pedido o inventario al volver la conexión.</p>',
          buttons: [{ label: pend && pend.lecturas.length ? 'Seguir contando sin conexión' : 'Contar sin conexión', value: 'cont' }, { label: 'Reintentar', value: 'ok', cls: 'primary' }] });
        if (r.value === 'cont') { abrirContingencia(); return; }
        serverInfo = await detectServer();
        if (serverInfo) break;
      }
    }
    if (serverInfo) {
      try { localStorage.setItem(MODO_KEY, 'servidor'); } catch (e) { /* sin almacenamiento */ }
      SERVER = true;
      document.body.classList.add('mode-server');
      try {
        const s = await refreshCsrf();
        if (s.usuario) { afterLogin(s.usuario, true); return; }
      } catch (e) { /* sin sesión */ }
      showLogin();
      return;
    }
    // Sin servidor: aviso permanente de que es para probar (los datos no salen de este navegador ni tienen respaldo).
    $('#avisoDemo').hidden = false;
    // Demo: usuarios de prueba para entrar sin configurar nada.
    if (window.REVISION_DEMO) {
      for (const [nombre, usuario, pass, rol] of DEMO_USERS) {
        if (!users.some((u) => u.usuario === usuario)) users.push(await makeUser({ nombre, usuario, pass, rol, sucursal: rol === 'admin' ? '' : DEMO_SUC }));
      }
      saveUsers();
    }
    // Demo: inventario y pedido de ejemplo (también si el equipo traía la demo antigua).
    if (window.REVISION_DEMO && !db.orders.some((o) => / \(ejemplo\)$/.test(o.nombre || ''))) createDemo();
    const sid = loadJSON(SESSION_KEY, null) || (() => { try { return localStorage.getItem(SESSION_KEY); } catch (e) { return null; } })();
    const u = users.find((x) => x.id === sid);
    // La sesión guardada solo se retoma si no pasó el tiempo de inactividad (igual que con servidor).
    const ult = Number((() => { try { return localStorage.getItem(ACT_KEY); } catch (e) { return 0; } })()) || 0;
    if (u && Date.now() - ult <= IDLE_MS) afterLogin(u, true);
    else { if (u) setSession(null); showLogin(); if (u) loginError('Tu sesión se cerró por inactividad. Vuelve a entrar.'); }
  })();

  // Exponer funciones para pruebas
  window.__app = { parseDelimited, rowsToItems, normCode, parseNum, computeResults, classifyABC, clp, processCode: (c) => handleCode(c), parseCatalogRows };
})();
