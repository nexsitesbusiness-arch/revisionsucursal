# 03 · Matriz de cumplimiento

Estados: **FUNCIONAL Y VALIDADO** = probado de punta a punta con prueba automática repetible (resultado en `05`). **BLOQUEADO POR DEPENDENCIA EXTERNA** = no se puede probar desde este entorno. Las pruebas citadas están en `servidor/tests/`.

| # | Objetivo esperado | Implementación (archivos) | Estado real | Problema detectado → solución | Prueba que lo demuestra |
|---|---|---|---|---|---|
| 1 | Primer administrador protegido | `api/setup.php`, `estado.php` (`SETUP_TOKEN`) | FUNCIONAL Y VALIDADO | — | smoke "Crear administrador", "Segunda configuración bloqueada"; prueba_sello_depurar (clave de instalación) |
| 2 | Login seguro con bloqueo | `api/login.php`, `lib.php` (Argon2id, `intentos_login`) | FUNCIONAL Y VALIDADO | — | smoke "Tras 5 intentos queda bloqueado" (429), contraseña común/corta rechazada |
| 3 | Usuarios por rol y sucursal | `api/usuarios.php`, vista Usuarios | FUNCIONAL Y VALIDADO | — | smoke (auxiliar no administra), navegador_completo (crea usuarios desde la pantalla) |
| 4 | Maestro de productos (costo solo QF/admin) | `api/catalogo.php`, `importar.js`, vista Maestro | FUNCIONAL Y VALIDADO | — | smoke "Auxiliar NO recibe costos"; navegador_precios |
| 5 | Inventario desde SPOS (PDF), Excel, Word, XML por la QF de su sucursal | `importar.js` (parseExistencias, rowsFromXml), `documentos.php` (same_branch) | FUNCIONAL Y VALIDADO | — | navegador_completo (4 formatos), smoke "QF no puede crear inventario de otra sucursal" |
| 6 | Pedido desde guía de despacho (XML, PDF, enlace Acepta) | `importar.js` (parseGuiaDTE/PDF), `api/guia.php` | FUNCIONAL Y VALIDADO (enlace real de Acepta: BLOQUEADO, sin acceso a Acepta desde aquí) | — | navegador_guia, navegador_completo; smoke 4 pruebas de dominio/ruta/red interna rechazados |
| 7 | Conteo a ciegas (sin cantidades ni costos para el auxiliar) | `doc_for_user()`, `renderCount()` | FUNCIONAL Y VALIDADO | — | smoke "Auxiliar NO recibe cantidades/costos/vencimientos"; navegador_completo (privacidad) |
| 8 | Recepción a ciegas (solo lo escaneado) | `ciegoDoc()`, `pintarCiego()` | FUNCIONAL Y VALIDADO | — | navegador_ciego (con y sin servidor) |
| 9 | Lectura con pistola, cámara, foto, GS1 (lote/vencimiento) | `startScanner()`, `decodeImage()`, `gs1.js`, `colaCodigos` | FUNCIONAL Y VALIDADO (cámara física: simulada) | — | gs1_codigos, navegador_completo (pistola), navegador_librerias (lector WASM) |
| 10 | Varias tablets contando el mismo documento | `mergeLocal()`, `_envios`, versión 409 | FUNCIONAL Y VALIDADO | **Choque en el UPDATE devolvía 409 sin documento y la tablet descartaba lo pendiente** → servidor manda el documento; app reintenta (H-02) | smoke "Guardados simultáneos…"; navegador_fase0 7; reproducción con 8 procesos (`05`) |
| 11 | Sin pérdida ante caídas (500/503/sin señal) | `keepPending()`, `restorePending()` | FUNCIONAL Y VALIDADO | — | navegador_fase0 1, 1b, 2; navegador_auditoria |
| 12 | Conteo de contingencia sin servidor | `abrirContingencia()`, `ofrecerContingencia()` | FUNCIONAL Y VALIDADO | — | navegador_contingencia |
| 13 | Evidencias con fotos | `openEvidence()`, `api/evidencia.php` | FUNCIONAL Y VALIDADO | **Foto no borrable desaparecía sin aviso** → vuelve y avisa (H-03) | smoke (fotos, metadatos, topes); navegador_fase0 8 |
| 14 | Tiempo del conteo, pausas, tiempos del proceso | `markActivity()`, `tiempoConteo()`, `reglaPausa()` | FUNCIONAL Y VALIDADO | — | navegador_completo (reporte y Excel), simulacion_inventario |
| 15 | Diferencias, clase ABC, muestra aleatoria | `computeResults()`, `classifyABC()` | FUNCIONAL Y VALIDADO | — | simulacion_inventario, navegador_completo |
| 16 | QF revisa todo y aprueba con observación (bloqueado si falta) | `openReview()`, `pending_reviews`, `obsCierre` | FUNCIONAL Y VALIDADO | — | smoke "Admin no puede aprobar con pendientes", navegador_completo |
| 17 | Separación de funciones al aprobar (ajuste) | `ajustes.aprobar` | FUNCIONAL Y VALIDADO | — | smoke (aprobar=bloquear) |
| 18 | Reabrir y corregir | `documentos.php` (reopened, revisionesAnteriores) | FUNCIONAL Y VALIDADO | — | smoke "Admin reabre…", navegador_fase0 5 |
| 19 | Reporte imprimible y Excel | `btnPrint`, `btnExportXlsx` | FUNCIONAL Y VALIDADO | — | navegador_completo (lee el Excel generado) |
| 20 | Bitácora inalterable, filtros, verificación | `api/bitacora.php`, triggers, `bitacora_verificar` | FUNCIONAL Y VALIDADO | **QF esperaba 0,8–3,5 s con 500.000 registros** → consultas por índice (H-01) | smoke (filtros, QF sin otras sucursales, total = SQL); medición en `05` |
| 21 | Sello externo y conservación por tramos | `sello.php`, `sellar.php`, `depurar.php`, `04_fase2.sql` | FUNCIONAL Y VALIDADO localmente (con Cloud Storage simulado); en Google Cloud: BLOQUEADO | — | prueba_sello_depurar (30) |
| 22 | Mapa del rack (guía / guía y cuenta) | `mapa.js`, `mapa-worker.js` | FUNCIONAL Y VALIDADO con video simulado | No estaba en CI → agregado | navegador_mapa (2 modos) |
| 23 | Modo AR (beta) | `ar.js` | FUNCIONAL Y VALIDADO con ARCore simulado; en tablet real: BLOQUEADO | No estaba en CI → agregado | navegador_ar, navegador_ar_simulado, ar_matematica |
| 24 | Colores de caja dividida | `asignarColores()`, `api/colores.php` | FUNCIONAL Y VALIDADO | — | navegador_colores (con y sin servidor) |
| 25 | Consultar precio de venta | `renderPrecio()` | FUNCIONAL Y VALIDADO | — | navegador_precios (con y sin servidor) |
| 26 | Funciona sin internet / demo sin servidor | `sw.js`, `bitacora.js` | FUNCIONAL Y VALIDADO | — | navegador_completo con BASE sin servidor (54), navegador_librerias |
| 27 | Privacidad (Ley 21.719): aviso, acceso y portabilidad | `showPrivacy()`, `exportUserData()` | IMPLEMENTADO; texto legal **pendiente de abogado** | **Texto prometía 2 años para todo** → corregido (H-05) | revisión del texto contra `depurar.php`; navegador_completo abre la política |
| 28 | Seguridad de la web (CSP, cabeceras, sin CDN) | `index.html`, `apache.conf`, `_headers` | FUNCIONAL Y VALIDADO | — | navegador_librerias y librerias_apache (CSP real de Apache) |
| 29 | Publicación en producción | `Dockerfile`, `DEPLOY.md` | BLOQUEADO POR DEPENDENCIA EXTERNA (sin acceso a Google Cloud) | — | Ver `09` |
