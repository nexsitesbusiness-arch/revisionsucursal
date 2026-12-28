# 05 · Resultados de pruebas

Ejecutadas el 28-12-2026 en el entorno local de pruebas, con el código final de esta entrega:

- Ubuntu, MariaDB 10.11 y PHP 8.3 (`php -S` en 8780; sin servidor en 8765).
- Apache con `servidor/apache.conf` en 8798.
- Chromium de Playwright.
- Imagen Docker `php:8.3-apache` construida desde el `Dockerfile`.

Cada prueba vuelve a crear la base local antes de correr (`reset_db_local.sh`). Los registros completos quedan en la carpeta temporal de la sesión, no en el repositorio.

En GitHub, el mismo conjunto corre en `.github/workflows/pruebas.yml` antes de cada publicación. Su resultado está en `10`.

## Regresión completa (23 conjuntos, todos con resultado final 0 FALLA)

| ID | Prueba (`servidor/tests/`) | Objetivo | Datos | Esperado | Obtenido | Estado |
|---|---|---|---|---|---|---|
| P-01 | `smoke_api.sh` | API completa: permisos, roles, sucursales, conteo a ciegas, revisiones, fotos, topes, sesiones, bitácora, seguridad controlada | Usuarios y documentos de prueba creados por la API | 0 con falla | **238 OK, 0 con falla** | Pasó |
| P-02 | `navegador_contingencia.js` | Conteo sin servidor y subida posterior | Lecturas ficticias | 0 FALLA | 20 OK | Pasó |
| P-03 | `prueba_sello_depurar.sh` | Sello, tramos, depurar.php, clave de instalación | Cloud Storage simulado (`gcs_falso/`) | 0 con falla | 30 OK | Pasó |
| P-04 | `navegador_fase0.js` | Recuperación: 503, choque 409, tablet compartida, XSS, reapertura, dos tablets, **choque sin documento (nuevo), foto que no se puede borrar (nuevo)** | Pedido ficticio | 0 FALLA | 23 OK | Pasó |
| P-05 | `navegador_completo.js` (con servidor) | Proceso completo con 3 roles: usuarios, inventario PDF/Excel/Word/XML, pedido por guía XML/PDF y Excel, conteo, revisión, aprobación, Excel, permisos | `ejemplos/` (ficticios) | 58 de 58 | 58 de 58 | Pasó |
| P-06 | `navegador_completo.js` (sin servidor) | Lo mismo en modo demo | ídem | 54 de 54 | 54 de 54 | Pasó |
| P-07 | `navegador_auditoria.js` | Dos tablets, sesión vencida, bitácora | — | 0 FALLA | 23 OK | Pasó |
| P-08/09 | `navegador_ciego.js` (con / sin servidor) | Recepción a ciegas | — | 0 FALLA | 29 / 28 OK | Pasó |
| P-10/11 | `navegador_colores.js` (con / sin) | Colores de caja dividida | — | 0 FALLA | 13 / 12 OK | Pasó |
| P-12/13 | `navegador_precios.js` (con / sin) | Consultar precio de venta; costo oculto al auxiliar | — | 0 FALLA | 21 / 20 OK | Pasó |
| P-14 | `navegador_guia.js` | Guía de despacho (XML/PDF, ignora copia CEDIBLE) | `guia_pdf.py` | 0 FALLA | 12 OK | Pasó |
| P-15 | `simulacion_inventario.js` | Inventario de 1.219 productos de punta a punta: ABC, muestra, aprobación | Volumen ficticio | sin errores | sin errores en la página | Pasó |
| P-16 | `gs1_codigos.js` | GTIN, lote y vencimiento GS1 | Códigos de prueba | 0 FALLA | 8 OK | Pasó |
| P-17 | `ar_matematica.js` | Geometría del modo AR, deriva | Simulación | 0 FALLA | 10 OK (error ±4 mm) | Pasó |
| P-18 | `navegador_librerias.js` | Librerías propias, CSP sin bloqueos ni pedidos externos | — | 0 FALLA | 12 OK | Pasó |
| P-19 | `navegador_librerias.js` con Apache | CSP real en cabecera, service worker | — | 0 FALLA | 13 OK | Pasó |
| P-20/21 | `navegador_mapa.js` (guía y cuenta / solo guía) | Mapa del rack, no contar de más al pasar de nuevo | `mapa_escena.py` + video | 0 FALLA | 11 / 11 OK | Pasó |
| P-22 | `navegador_ar.js` | Botón AR con y sin soporte | — | 0 FALLA | 5 OK | Pasó |
| P-23 | `navegador_ar_simulado.js` | AR de punta a punta con ARCore simulado y deriva | `mapa_escena.py … ar` | 0 FALLA | 10 OK | Pasó |

## Pruebas específicas de esta revisión

| ID | Objetivo | Procedimiento | Resultado esperado | Resultado obtenido | Estado |
|---|---|---|---|---|---|
| R-01 | Rendimiento de la bitácora (H-01) | `generar_volumen.php 300 500000`, luego `curl -w %{time_total}` como admin y como QF | QF por debajo de 1 s | Antes: 0,83 s (página), 1,86 s (año), 3,46 s (filtros). Después: 0,06 s, 0,74 s y 0,05 s | Pasó |
| R-02 | Mismos registros tras el cambio | Total de indicadores de la QF contra `COUNT(*)` en SQL con el filtro OR original | Iguales | 100.011 contra 100.012 (la diferencia es el registro "Vio la bitácora" de esa misma consulta); en smoke, prueba exacta | Pasó |
| R-03 | Choque en el UPDATE (H-02) | Copia del código con una pausa de 0,4 s antes del UPDATE, PHP con 8 procesos, 4 PUT simultáneos | Todo 409 trae `documento` | Código anterior: 2 de 3 choques sin documento. Código nuevo: 3 de 3 con documento | Pasó |
| R-04 | Barrido de interfaz | 9 pantallas y diálogos en 360, 800 y 1366 px; consola, desborde, elementos tapados, nombres accesibles | Sin errores | 0 errores de consola, 0 desbordes horizontales; "tapados" solo detrás de diálogos abiertos (esperado); el contenido se desplaza sobre la barra fija inferior | Pasó |
| R-05 | Imagen Docker | `docker build`, contenedor contra la base local, `smoke_api.sh` | 0 con falla | **238 OK, 0 con falla**; `servidor/lib.php` y `CLAUDE.md` responden 403; cabeceras CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy y Permissions-Policy presentes | Pasó |
| BD-01 | Permisos mínimos | `SHOW GRANTS FOR 'revision_app'@'%'` | Igual a `02_usuario_app.sql` | bitacora: solo SELECT e INSERT; bitacora_tramos: SELECT; documentos_eliminados: SELECT e INSERT | Pasó |
| BD-02 | Integridad tras el proceso completo | P-05 y luego consultas SQL | 0 problemas | Fotos sin documento ni copia: 0; documentos sin sucursal: 0; creador inexistente: 0; JSON inválido: 0; huecos en la numeración de la bitácora: 0; `bitacora_verificar` → `{"integra":true,"total":112}` | Pasó |
| S-01 | Secretos en el repositorio | `gitleaks detect --no-git` | Sin hallazgos | "no leaks found" | Pasó |
| S-02 | Inyección y rutas | Incluidas en P-01: comillas, UNION, OR 1=1 y `%` en los filtros; ids con `../` | 200 sin registros de más / 404 | Como se esperaba | Pasó |

## Errores encontrados durante las pruebas (y qué se hizo)

- R-01 y R-03 mostraron H-01 y H-02 (corregidos, ver `04`).
- Primera versión de las pruebas nuevas:
  - una usaba `doc_id` en vez de `docId`;
  - otra usaba un JPG inválido y esperaba un campo oculto.

  Se corrigieron las pruebas, no el código de la app.
- Antes, en la Fase 3: `navegador_librerias` falló dos veces en local porque el CDN no entregó tesseract. En esta regresión corrió sin la descarga (`OCR=0`, igual que en CI), y la versión con Apache pasó con 13 OK.

## Pruebas bloqueadas o no ejecutadas

| Prueba | Motivo | Cómo validarla |
|---|---|---|
| Despliegue y configuración real en Cloud Run / Cloud SQL / Scheduler | Sin acceso a Google Cloud | `09`, puntos 1 y 2 |
| AR en una tablet con ARCore; cámara y pistola físicas | Sin hardware | `09`, puntos 3 y 4 |
| Enlace real de Acepta | Sin acceso a Acepta | `09`, punto 8 |
| Carga sostenida con muchos usuarios en Cloud Run | Requiere el entorno real; aquí `php -S` atiende de a uno | k6 o similar contra un entorno de prueba en Cloud Run |
| Safari en iPad | Solo hay Chromium en este entorno | Abrir la demo en un iPad y hacer un conteo corto |
