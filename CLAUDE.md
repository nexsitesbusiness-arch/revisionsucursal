# Contexto para la IA o el desarrollador que siga

App web (español de Chile) para **revisar pedidos que llegan a sucursales de farmacia** y **contar inventarios a ciegas**, con revisión del Químico Farmacéutico (QF) y bitácora de auditoría inalterable.

Antes de cambiar algo, usar las skills **estandares-bastian**, **cambios-sin-romper**, **revision-seguridad**, **proteccion-datos-chile**, **qa-rendimiento** y **documentacion-traspaso**. Actualizar `CAMBIOS.md` en cada entrega.

## Stack

| Parte | Tecnología |
|---|---|
| Front-end | HTML + CSS + JavaScript sin framework ni compilación (`index.html`, `app.js`, `styles.css`) |
| Librerías (incluidas en `vendor/`, ver `vendor/LEEME.md`) | xlsx 0.20.3, lz-string 1.5.0; a pedido: mammoth 1.13.1 (Word), pdf.js 4.10.38 (módulo, `isEvalSupported:false`). Solo tesseract.js 5.1.1 (OCR) viene del CDN, con SRI y rutas exactas en la CSP |
| Lector de códigos (incluido) | `vendor/zxing/`: zxing-wasm 3.1.5 (ZXing-C++ en WebAssembly). Se carga al abrir la cámara o leer una foto, y el service worker lo guarda para usarlo sin internet. Ver `vendor/zxing/LEEME.md` |
| Servidor (opcional) | PHP 8.3 + Apache (imagen `php:8.3-apache`), PDO MySQL, OPcache |
| Base de datos | MySQL 8 (Cloud SQL) o MariaDB 10.6+ en local |
| Nube | Google Cloud Run + Cloud SQL + Secret Manager, región `southamerica-west1` |

## Dos modos (la app los detecta sola)

- **Sin servidor** (GitHub Pages, demo): todo vive en el navegador de cada tablet (localStorage + IndexedDB). Sirve para probar o una sucursal sola.
- **Con servidor**: si responde `api/estado.php`, la app usa la API. Nada de documentos queda en la tablet; permisos, sesión y bitácora los valida el servidor. Las clases CSS `.local-only` se ocultan en este modo.

## Estructura

```
index.html        Todas las vistas (login, usuarios, maestro, inicio, carga, conteo, resultados, bitácora, consultar precio)
app.js            Lógica de la app (un IIFE). Funciones clave: api(), audit(), renderCount(), computeResults(), classifyABC(), openReview()
styles.css        Estilo "Ejecutivo/Marino", solo tema claro, Roboto
desplegable.js    Reemplaza TODO <select> por un desplegable propio (con buscador si hay > 8 opciones)
bitacora.js       Bitácora local (IndexedDB, cadena SHA-256) para el modo sin servidor
vendor/zxing/     Lector de códigos ZXing-C++ (WASM). Escáner en app.js: startScanner() (cámara, lee la zona del recuadro cada 90 ms) y decodeImage() (también para "Leer desde foto")
mapa.js           Motor del "Mapa del rack": ubica cada imagen de la cámara en la foto de lejos (ORB + flujo óptico + homografía, OpenCV.js) y cuenta cada caja una vez por su lugar
mapa-worker.js    Hilo aparte donde corren OpenCV.js y mapa.js (OpenCV necesita eval; la página no lo permite)
ar.js             Modo AR (beta, WebXR immersive-ar + hit-test + camera-access, Android/ARCore): cajas ubicadas en el plano del rack en metros
vendor/opencv/    OpenCV.js 4.12.0 (~11 MB, Apache 2.0), solo para el mapa del rack. Ver vendor/opencv/LEEME.md
gs1.js            Lee GTIN, lote (10) y vencimiento (17) de códigos DataMatrix / GS1-128
importar.js       Lee Word, PDF, fotos (OCR), el reporte de inventario (PDF de SPOS) y la guía de despacho (XML: parseGuiaDTE; PDF: parseGuiaPDF, ignora la copia CEDIBLE); rowsFromXml para inventarios en XML
sw.js             Service worker (funciona sin internet). Subir CACHE ('revision-vN') en cada cambio de archivos estáticos
api/*.php         Endpoints JSON. Todos parten con require '_init.php'
servidor/lib.php  Conexión, sesiones en BD, CSRF, permisos, bitácora del servidor, resumen de documentos
servidor/sql/     01_esquema.sql (tablas y triggers), 02_usuario_app.sql (permisos mínimos), 03_fase1.sql (documentos_eliminados y limites, para bases ya creadas), 99_reversa.sql
servidor/tests/   smoke_api.sh (194 pruebas de la API), navegador_librerias.js (librerías y CSP; con `apache_local.sh` prueba la CSP real de apache.conf), navegador_auditoria.js, navegador_fase0.js (pendientes ante error 500/503 y tablet compartida), navegador_mapa.js, navegador_ar.js y navegador_ar_simulado.js, simulacion_inventario.js, navegador_guia.js, navegador_colores.js, navegador_precios.js, navegador_ciego.js y navegador_completo.js (Playwright; el completo corre con y sin servidor), ar_matematica.js y gs1_codigos.js (node), spos_pdf.py (PDF de SPOS ficticio), guia_pdf.py (PDF de guía ficticio), mapa_escena.py (rack ficticio), reset_db_local.sh, generar_volumen.php
```

## Patrones

- **Conexión:** `db()` en `servidor/lib.php`, datos desde variables de entorno (`DB_SOCKET` o `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASS`). Nunca credenciales en el código.
- **Consultas:** siempre `q($sql, $params)` con parámetros, nunca concatenar datos del usuario.
- **Permisos:** `require_login()`, `require_role([...])`, `can_see_doc($u, $doc)` (QF y auxiliar solo ven su sucursal). Toda petición que cambia datos exige el encabezado `X-CSRF-Token`.
- **Documentos:** se guardan completos como JSON en `documentos.datos`, con `version` para detectar choques entre tablets (409). `resumen` guarda los totales para la lista liviana. Al crear (`new_doc()`), el servidor solo acepta los datos de carga (lista blanca). En un 409 la app une sus cambios con los del servidor (`mergeLocal()`: diferencia de cada conteo respecto de `_base`) y reintenta; lo pendiente se copia en `localStorage` (`revision-pendientes`) y se recupera al volver a entrar (`restorePending()`).
- **Pendientes en la tablet:** `revision-pendientes` guarda `{porUsuario: {uid: {docId: doc}}}` (`keepPending()`, `leerPendientes()` lee también el formato antiguo `{uid, docs}`). Un error 5xx o sin señal conserva y reintenta; solo un 4xx descarta. Cada PUT lleva `envio` (número único). El servidor guarda los últimos 20 de cada persona en `_envios`, y `doc_for_user()` devuelve solo los propios como `_envio` (lista). La tablet guarda los envíos sin confirmar en `o._enviado` y `usarEnviado()` (en el 409 y en `restorePending()`) parte desde el último que llegó: nada se suma dos veces.
- **Guardar JSON:** usar `json_guardar()` (lib.php), nunca `json_encode` directo en un INSERT/UPDATE. `json_in()` rechaza números infinitos.
- **Edición del admin:** `limpiar_items()` (documentos.php) limpia los productos al crear y al corregir. Un documento aprobado no admite cambios de nombre, sucursal, fecha ni productos (409); hay que reabrirlo. Cada corrección queda como "Servidor: documento editado".
- **Bitácora desde la tablet (`api/bitacora.php` POST):** rechaza acciones que empiezan con "Servidor", las de `ACCIONES_SERVIDOR`, las que tienen letras no latinas o caracteres invisibles, y documentos que la persona no ve. Si el servidor registra una acción nueva por su cuenta, agregarla a `ACCIONES_SERVIDOR`. La hora es la del servidor (la del equipo va al detalle). Nombre y sucursal del documento salen de la base.
- **Bloqueo de login:** `intentos_login` guarda claves `u:`hash(cuenta|IP), `ip:`hash(IP o red /64) y `c:`hash(cuenta), donde cuenta es el id del usuario si existe. Se suma de forma atómica (INSERT … ON DUPLICATE KEY UPDATE). `bloqueado_hasta` > 0 es un bloqueo vigente; < 0 es el fin de la ventana de conteo. Constantes en lib.php: `MAX_INTENTOS`, `BLOQUEO_MS`, `VENTANA_MS`, `MAX_INTENTOS_IP`, `BLOQUEO_IP_MS`. `client_ip()` es `REMOTE_ADDR`, que Apache (`mod_remoteip`) reemplaza por la IP que agrega el balanceador confiable (`RemoteIPInternalProxy` en `apache.conf`). Si la IP es `169.254.…` (no se resolvió), no se bloquea por IP; queda el tope por cuenta (`MAX_INTENTOS_CUENTA`).
- **Rareza de PHP:** un objeto JSON vacío `{}` vuelve como lista `[]`. Por eso existen `doc_fix_maps()` (servidor) y `normDoc()` (app) para `counts`, `evid`, `review`, `recount` y `venc`. No quitarlos.
- **Bitácora:** en la app, todo pasa por `audit(accion, extra)`. En el servidor, `audit_server()`, que pone usuario, IP y equipo; la app no puede falsificarlos. Los hitos (documento creado, conteo cerrado, aprobado con su observación, reabierto, maestro actualizado) los registra el servidor solo, con acción "Servidor: …".
- **Lo que manda la tablet se limpia:** en `documentos.php`, `limpiar_campos()` revisa cada campo de `CAMPOS_CONTEO`/`CAMPOS_QF` (ids `ID_RE`, números `n_ok`, textos `t_ok`, fechas). Si se agrega un campo nuevo al documento, agregarlo ahí. Una revisión cuenta como hecha solo con decisión válida y observación (`rev_ok()` en lib.php); las muestras solo se agregan.
- **Autoría desde el servidor (Fase 1):** en `documentos.php`, `tramos_servidor()` pone nombre y hora de la sesión en los tramos (cada uno edita solo los suyos). La clave de un tramo es la hora que mandó la tablet; si se ajustó, la original va en `iniT`, y `mergeLocal()` también une por `iniT || ini`. Cada guardado con cambios de cantidad agrega una entrada a `registro` (`{porId, por, ts, n}`), y de ahí sale `contadoPor` al cerrar. Las revisiones y muestras nuevas llevan `por`/`porId`/`ts` del servidor. Un cierre con `reopened` menor que el del servidor se ignora y la respuesta trae `aviso: 'reabierto'` (la app avisa con `avisoReabierto()`; en un 409 también). La tablet no reenvía `registro` ni `revisionesAnteriores`. En un 409, una revisión solo gana si cambió respecto de `_baseRev`. Al reabrir, lo anterior va a `revisionesAnteriores`. `aproboQuienConto` marca que aprobó alguien que también contó. El auxiliar no recibe `revisionesAnteriores` ni `aproboQuienConto` (`doc_for_user()`).
- **Fotos de evidencia:** la regla de borrado está en `puede_borrar_foto()` (lib.php) y la usan `evidencia.php` (DELETE) y `evid_servidor()` (PUT: una foto que no se puede borrar vuelve a su producto). Se suben solo con el documento no aprobado (el auxiliar, solo con el conteo abierto). Se borran con el documento abierto, o si son propias y de menos de 1 hora. Tope `MAX_FOTOS_DOC`/`MAX_BYTES_DOC`. Al eliminar un documento, la copia va a `documentos_eliminados` (la app solo hace SELECT/INSERT) y las fotos se conservan.
- **Topes:** `json_in($max)` (2 MB por defecto; documentos 16 MB, maestro 30 MB). `frenar($que, $max, $seg, $suma)` cuenta por persona en la tabla `limites` y responde 429. La app trata el 429 como un 5xx: conserva y reintenta. Las sesiones sin usuario no se guardan (`DbSession::write`). Sin sesión, el CSRF va en la cookie `REVCSRF` (`csrf_token()`); usar siempre `csrf_token()`, nunca `$_SESSION['csrf']` directo.
- **Librerías:** nada de scripts de CDN nuevos. Se agregan a `vendor/` y a `vendor/LEEME.md`, y la CSP de `index.html` debe coincidir con la de `apache.conf` y `_headers`. `navegador_librerias.js` revisa que no haya bloqueos ni pedidos a otros sitios.
- **Indicadores de la bitácora:** sin `desde` ni `doc`, se calculan para hoy (`periodo: 'hoy'`), acotados por `ts_ms` y `n`.
- **Pistola con una ventana abierta:** `ask()` aparta las lecturas rápidas (6+ dígitos + Enter) a `colaCodigos` y las procesa al cerrar. Un campo que debe recibir códigos lleva `data-scan="ok"`.

## Reglas de negocio que no son obvias

0a. **Pedidos desde la guía de despacho (DTE 52):** el admin pega el enlace de Acepta o la lista del portal (o sube el XML). `Importar.parseGuiaDTE()` lee folio, sucursal (`CdgIntRecep`) y por línea el material (`VlrCodigo`), cantidad, precio, y lote y vencimiento desde `DscItem` (`nro*lote*dd.mm.aaaa`; año > 2100 = sin vencimiento). El EAN sale del maestro. El servidor baja el XML con `api/guia.php`, que **solo acepta `*.acepta.com/v01/…`** (no abrirlo a otros sitios). El pedido guarda `guia` (folio) para no duplicar.
0. **Quién carga qué:** el **inventario** lo carga la **QF** desde el reporte de inventario que descarga de **SPOS** (PDF, ver `Importar.parseExistencias`). Los **pedidos** y la configuración (usuarios, maestro, costos) son del **administrador**. La QF solo puede crear inventarios de su sucursal (`same_branch()` compara el código tipo CL0007) y eliminarlos mientras nadie haya contado.

1. **El auxiliar cuenta a ciegas.** Nunca debe recibir `cantidad` ni `precio` del sistema: el servidor los quita en `doc_for_user()`. Al finalizar ve solo "Conteo finalizado", sin totales ni avisos de correcto o incorrecto (tampoco "lote distinto").
2. **Clase ABC:** se ordenan las desviaciones por valor absoluto. A son las que suman el primer 80 % del valor, B el siguiente 15 % y C el resto. Sin costos, se calcula por unidades. Caso mixto: las desviaciones sin costo se marcan "sin costo", van primero y cuentan como A.
3. **El QF debe revisar TODO** lo que tiene diferencia y lo que salió en la muestra aleatoria. Por cada uno marca "correcta" o "corregida" (con la cantidad real) y deja una observación (obligatoria). **Aprobar** se bloquea en la app y en el servidor (`pending_reviews` + `obsCierre`) mientras quede algo pendiente, para todos los roles. Solo se revisa y aprueba con el conteo **cerrado**: "Ver diferencias" sobre un conteo abierto muestra un avance sin cerrarlo.
3a. **Reabrir** borra aprobación, `obsCierre`, `revisionIni` y revisiones (app y servidor). La QF reabre mientras no esté aprobado; el admin, siempre.
3b. **Sucursal (con servidor):** QF y auxiliar deben tenerla; todo documento también. `same_branch()` devuelve falso si falta: sin sucursal no se ve nada (salvo el admin).
4. **Revisión aleatoria:** el QF elige el estrato (caros, medios o baratos) y N productos; el azar usa `crypto.getRandomValues`.
5. **Tiempo del conteo (tramos y pausas):** cada registro del conteo extiende el tramo actual (`o.tramos = [{ini, fin, n, por, pausaMin}]`, ver `markActivity()`). El administrador fija en **Ajustes del conteo** los minutos sin registrar para considerar pausa (`pausaMin`, 1 a 30, por defecto 5; `api/ajustes.php`, clave `ajustes` de `configuracion`; sin servidor, `localStorage` `revision-ajustes`). Hasta ese tiempo se considera que se está contando; si pasa más, solo esos primeros minutos son trabajo y el resto es pausa (ej. con 3: 10 min = 3 contando + 7 de pausa). Cada tramo guarda el ajuste con que se midió; los conteos antiguos (sin `pausaMin`) se leen con la regla anterior (5 min, sin gracia), ver `reglaPausa()`. El reporte del QF muestra inicio, fin, tiempo total, tiempo contando, pausas y cada tramo; también va al Excel (hoja "Tiempo del conteo") y a la bitácora ("Retomó el conteo tras una pausa").
5a. **Tiempos del proceso:** el reporte muestra los hitos carga (`creado`) → inicio del conteo (primer tramo) → fin (`finishedAt`, lo pone el servidor) → inicio de la revisión (`revisionIni`, la primera vez que la QF abre el reporte; solo QF/admin pueden guardarlo) → aprobación (`verifiedAt`), con las esperas y duraciones entre cada uno y el total. Si un reloj está mal y una duración da negativa, se muestra "—".
5c. **Cierre:** al aprobar, la QF escribe una **observación general** obligatoria (`obsCierre`, máx. 1000 caracteres; el servidor la recorta y solo la acepta de QF/admin). El reporte muestra inicio del documento (inicio del conteo), término (aprobación), quién cerró y la observación; también va al Excel y a la bitácora.
5b. **Tiempo por producto:** se mide cuánto tiempo estuvo abierta la revisión de cada producto (`seg`) y queda en la bitácora.
6. **Vencimiento (lo audita la QF):** si el código trae vencimiento y faltan ≤ 90 días (`VENC_DIAS`), se guarda en `o.venc`. Al auxiliar no se le avisa ni se le muestran vencimientos (tampoco los recibe del servidor); la QF y el administrador los ven en el conteo, en el reporte y en el Excel.
7. **Fechas:** dd-mm-aaaa, hora de `America/Santiago` (`fmtDate`, `hoy()`). Montos en CLP sin decimales (`fmtMoney`, `clp()` con signo adelante: -$ 1.000).
7a. **Pistola Bluetooth/USB:** escribe como teclado. Se lee en el buscador o, si el cursor está en otro lado de la pantalla de conteo (por ejemplo, en el mapa), con un lector global (6 o más dígitos + Enter). Las lecturas que llegan mientras se procesa otra quedan en fila (`colaCodigos`), no se pierden.
8. **Navegación:** `show()` guarda cada pantalla en el historial (`pushState`) y en `sessionStorage` (`revision-vista`); `irA()` la reabre con el botón atrás o al recargar, revisando permisos.
9. **Mapa del rack:** el administrador elige en **Ajustes del conteo** su uso (`ajustes.usoMapa`): **Solo guía** (`guia`, por defecto: marca en verde lo ya revisado para no pasar de nuevo y no suma nada; se cuenta con la pistola o el escáner) o **Guía y cuenta** (`contar`: además suma las cajas al terminar). Lo mismo aplica al modo AR. La foto de lejos es el mapa; al pasar la cámara, cada caja se registra en su lugar del mapa (misma clave y mismo lugar = la misma caja). Se cuenta cuando se vio en su lugar en 2 imágenes. Protecciones contra ubicar mal (que provocarían cajas de más): movimiento creíble entre imágenes, búsqueda guiada cerca de la posición prevista, parecido de imagen ≥ 0,8 con el mapa y control por códigos (otro producto ya registrado en ese lugar = ubicación mala, se descarta y se reinicia el seguimiento). Regla: ante la duda, contar de menos, nunca de más. `worker-src` de la CSP permite el hilo; el permiso de eval va solo en la cabecera de `mapa-worker.js` (`_headers`, `apache.conf`).
10. **Modo AR (beta):** `ar.js` ubica cada código en el plano del rack (rayo de cámara × plano fijado con hit-test). Misma regla de conteo (2 vistas en el mismo lugar). Corrige deriva con cajas ya contadas (búsqueda 3 cm) y, si WebXR avisa pérdida de seguimiento (`reset` o `emulatedPosition`), deja de contar hasta reubicarse con ≥ 3 cajas de ≥ 2 productos distintos. Sin aviso, un salto mayor a ~2,5 cm duplicaría: limitación conocida. Solo Android/ARCore; en iPad se usa el mapa con foto.
11. **Colores para ordenar (caja dividida):** el interruptor "Colores" del conteo (`#colorOn`, se recuerda por tablet) da a cada producto uno de 6 colores (`COLORES` en app.js) para dejarlo en esa división de una caja. Los colores no significan nada. `asignarColores()` da a los que faltan el color menos usado en ese documento. La clave es `colorKey()`: `m:`material, `c:`código o `n:`nombre. El mapa se guarda en `localStorage` (`revision-colores`) y, con servidor, en `api/colores.php` (clave `colores` de `configuracion`). Ahí gana el primero (`FOR UPDATE`), así un producto no cambia de color entre tablets. Los del maestro siempre se guardan; fuera del maestro, hasta `MAX_FUERA_MAESTRO` (5.000). Al entrar, la app sube los colores que asignó sin conexión. Al escanear aparece la franja `#colorBanner`; "Resumen por color" agrupa lo contado. No tiene cantidades del sistema, así que el auxiliar lo puede usar.
12. **Consultar precio (`#view-precio`, `renderPrecio()`):** todos los roles consultan el **precio de venta** (`venta` en cada producto del maestro). No hay que confundirlo con `precio`, que es el **costo** y solo sirve para el ABC. El auxiliar nunca recibe el costo: `api/catalogo.php` lo quita; `venta` sí le llega. En la ficha, el costo y el lote o vencimiento del DataMatrix se muestran solo a QF y admin. La lista se carga con `cargarListaPrecios(f, 'venta')` (botón "Subir precios de venta") o con una columna "Precio venta"/"PVP" en el maestro (regla `venta` de `CAT_RULES`, que va antes que `precio`). La pistola global también funciona en esta pantalla (`consultarCodigo()`). Las consultas no van a la bitácora, para no llenarla.
13. **Recepción a ciegas (`ajustes.recepcion`: `lista` | `ciega`, solo el admin, `api/ajustes.php`):** en un pedido abierto (`ciegoDoc()`/`esCiego()`), la lista del conteo solo muestra lo escaneado (`pintarCiego()`). Los agregados van en la misma lista (`extraLi()`), sin título aparte. No se muestran lote, vencimiento ni costo de la guía. No hay avisos que comparen con lo esperado (`revela()` es falso aunque sea QF/admin). El avance no muestra el total y ni el inicio ni la cabecera dicen cuántos productos trae. Todas las filas muestran solo el código; un lote distinto o algo que no venía se confirma igual que cualquier lectura, sin preguntar nombre ni lote (varios lotes: suma al primero). El mapa del rack se oculta. Las cantidades ya no le llegaban al auxiliar. Los nombres sí llegan a la tablet, porque se necesitan para reconocer lo escaneado; solo no se muestran. El detalle sale en el reporte de la QF.

## Zonas peligrosas

- **Tabla `bitacora`:** solo inserción. Tiene triggers que impiden UPDATE y DELETE, y el usuario de la app solo tiene SELECT e INSERT. No cambiar `AUDIT_FIELDS` ni `audit_canon()`, porque rompería la verificación de toda la cadena histórica.
- **`doc_for_user()`:** si se agrega un campo con cantidades o costos al documento, hay que quitarlo para el auxiliar.
- **`documentos.php` (PUT):** decide qué campos puede cambiar cada rol (`CAMPOS_CONTEO`, `CAMPOS_QF`). Un error aquí deja que un auxiliar se apruebe a sí mismo.
- **Nunca** `DROP`, `TRUNCATE` ni `DELETE` masivo en producción sin respaldo y confirmación.
- **Datos reales:** el reporte de inventario de SPOS y el maestro del cliente son confidenciales. No subirlos al repositorio ni a la demo publicada.

## Cómo probar

```bash
bash servidor/tests/reset_db_local.sh                 # solo base LOCAL de pruebas
DB_USER=revision_app DB_PASS=clave_local_pruebas php -S 127.0.0.1:8780 -t . &
BASE=http://127.0.0.1:8780 bash servidor/tests/smoke_api.sh   # debe decir "0 con falla" (194 pruebas)
bash servidor/tests/reset_db_local.sh && node servidor/tests/navegador_auditoria.js   # dos tablets, sesión vencida, etc.
bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 node servidor/tests/navegador_completo.js   # todo el proceso (también con BASE=http://127.0.0.1:8765, sin servidor)
# Mapa del rack (ver instrucciones al inicio de servidor/tests/navegador_mapa.js): rack ficticio + video → 0 FALLA
python3 -m http.server 8765                           # modo sin servidor
```

Las pruebas de navegador (Playwright) cubren tres tablets en modo servidor (admin, auxiliar y QF), la vista en celular, XSS, importación, modo sin conexión, vencimiento, privacidad y rendimiento con 1.219 productos.
