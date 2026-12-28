# 02 · Mapa completo

## Arquitectura

```
Tablets (auxiliar, QF) y PC central (administrador)
  └── Navegador: index.html + app.js (SPA sin framework) + styles.css
        ├── importar.js   Excel, Word, PDF (SPOS, guía), XML (DTE 52), OCR de fotos
        ├── gs1.js        GTIN, lote y vencimiento de DataMatrix / GS1-128
        ├── vendor/zxing  lector de códigos (WASM)
        ├── mapa.js + mapa-worker.js + vendor/opencv   mapa del rack (hilo aparte)
        ├── ar.js         modo AR (WebXR, Android/ARCore)
        ├── bitacora.js   bitácora local encadenada (modo sin servidor)
        ├── desplegable.js reemplazo de <select>
        └── sw.js         funciona sin internet (caché revision-vN)
            │ HTTPS JSON + cookie de sesión + X-CSRF-Token
            ▼
Cloud Run: Apache + PHP 8.3 (Dockerfile, servidor/apache.conf)
  └── api/*.php (todos parten con _init.php → servidor/lib.php)
            │ PDO (socket Cloud SQL)
            ▼
Cloud SQL MySQL 8: usuarios, intentos_login, sesiones, configuracion, documentos,
  documentos_eliminados, evidencias, limites, bitacora (+ triggers), bitacora_tramos
Cloud Storage (opcional): sellos diarios y tramos archivados de la bitácora
Cloud Scheduler (opcional): POST api/sellar.php diario · Cloud Run job: servidor/depurar.php mensual
```

## Módulos y archivos

| Módulo | Archivos | Qué hace |
|---|---|---|
| Sesión y usuarios | `api/setup.php`, `login.php`, `logout.php`, `sesion.php`, `clave.php`, `usuarios.php`, `lib.php` (DbSession, hash_clave, bloqueo) | Primer admin (con `SETUP_TOKEN`), login con bloqueo por cuenta/IP, sesiones en BD (id como SHA-256), roles |
| Documentos | `api/documentos.php`, `lib.php` (doc_for_user, doc_resumen, rev_ok) | Pedidos e inventarios en JSON con versión (409 entre tablets), permisos por rol y sucursal, limpieza de campos |
| Evidencias | `api/evidencia.php`, `lib.php` (foto_sin_metadatos, puede_borrar_foto) | Fotos verificadas por contenido, sin metadatos, con topes |
| Maestro, ajustes, colores | `api/catalogo.php`, `ajustes.php`, `colores.php` | Productos (costo solo a QF/admin), ajustes del conteo, colores de caja dividida |
| Guía de despacho | `api/guia.php`, `importar.js` (parseGuiaDTE, parseGuiaPDF) | Descarga del XML solo desde `*.acepta.com/v01/…` |
| Bitácora | `api/bitacora.php`, `sello.php`, `sellar.php`, `servidor/depurar.php`, `bitacora.js` | Registro encadenado, filtros, indicadores, exportar por páginas, sello externo, conservación por tramos |
| Interfaz | `index.html` (12 vistas), `app.js` (~4.550 líneas), `styles.css`, `desplegable.js` | Login, inicio, carga, conteo, resultados/revisión, usuarios, maestro, precio, bitácora, contingencia |

## Dependencias (todas en `vendor/`, con SHA-256 en `vendor/LEEME.md` e inventario `vendor/sbom.cdx.json`)

xlsx 0.20.3 · lz-string 1.5.0 · mammoth 1.13.1 · pdf.js 4.10.38 · zxing-wasm 3.1.5 · OpenCV.js 4.12.0 · fuentes Roboto/Roboto Mono. Solo tesseract.js 5.1.1 (OCR) viene de jsdelivr con SRI. Servidor: imagen `php:8.3-apache` fijada por digest.

## Integraciones externas

Acepta (XML de la guía, `api/guia.php`), Cloud Storage (`subir_gcs()` en lib.php), Cloud Scheduler (sello), GitHub Actions (pruebas antes de publicar, avisos de dependencias mensuales, Dependabot), GitHub Pages (demo sin servidor, solo archivos de la app vía `servidor/publicar-estatico.sh`).

## Flujo de información

1. Admin carga el maestro y crea el pedido (guía/Excel) → `POST documentos.php` (lista blanca de campos).
2. QF carga el inventario de su sucursal desde el PDF de SPOS (se lee en el navegador).
3. Auxiliar abre el conteo: `GET documentos.php?id=` llega **sin cantidad, precio, vencimientos ni revisiones** (`doc_for_user`). Cuenta con pistola/cámara/mapa; cada guardado `PUT` con versión y número de envío; el servidor pone autoría y hora.
4. Cierre del conteo (lo marca el servidor) → QF ve diferencias, clase ABC, muestra aleatoria; revisa cada una con observación; aprueba con observación general (el servidor bloquea si falta algo).
5. Todo hito queda en `bitacora` (cadena SHA-256, solo inserción); sello diario afuera; lo vencido se archiva por tramos.
