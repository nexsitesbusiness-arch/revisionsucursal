# Arquitectura

```mermaid
flowchart LR
  subgraph Sucursal
    A[Tablet auxiliar<br/>cuenta a ciegas] 
    Q[Tablet QF<br/>revisa y aprueba]
  end
  C[Computador central<br/>administrador]
  subgraph Google Cloud - Santiago
    R[Cloud Run<br/>PHP 8.3 + Apache<br/>app + api/]
    S[(Cloud SQL MySQL 8<br/>documentos, usuarios,<br/>evidencias, bitácora)]
    K[Secret Manager<br/>clave de la BD]
  end
  CDN[jsdelivr<br/>solo lector de fotos OCR, con SRI]
  A -- HTTPS JSON + cookie de sesión --> R
  Q -- HTTPS --> R
  C -- HTTPS --> R
  R -- socket Cloud SQL --> S
  K -. DB_PASS .-> R
  A & Q & C -. OCR solo al leer una foto .-> CDN
```

## Cómo viajan los datos

1. **El administrador** sube el maestro (Excel), los costos y los pedidos (guía de despacho, Excel, Word, PDF o foto). **La QF** sube el inventario de su sucursal (reporte de SPOS). La lectura se hace **en el navegador**, y al servidor solo llega el documento ya armado (`POST api/documentos.php`). La excepción es la guía por enlace de Acepta: el servidor descarga el XML (`api/guia.php`, solo `*.acepta.com/v01/…`).
2. **El auxiliar** abre el documento. El servidor le entrega los productos **sin cantidades ni costos**. Cada cantidad se guarda con `PUT` (con número de versión) y cada acción va a la bitácora (`POST api/bitacora.php`, en tandas).
3. **El QF** recibe el documento completo, revisa las desviaciones y aprueba. El servidor verifica que no queden pendientes.
4. **Las fotos de evidencia** se suben a `api/evidencia.php` y quedan en la tabla `evidencias`. Solo las ve quien puede ver el documento.

## Sin servidor (GitHub Pages / demo)

Los mismos archivos estáticos funcionan solos: los datos quedan en el navegador y los documentos se envían a la sucursal por enlace comprimido o archivo `.pedido`. El service worker permite trabajar sin internet.

## Tareas programadas, colas y webhooks

No hay webhooks. Lo periódico es:
- **Sello diario de la bitácora:** Cloud Scheduler llama a `api/sellar.php` (DEPLOY 2.7).
- **Conservación mensual:** trabajo de Cloud Run con `servidor/depurar.php` (DEPLOY 2.8).
- **Limpieza de sesiones vencidas:** la hace PHP solo (`gc` de `DbSession`).
- **Cola de bitácora en la tablet:** si se corta internet, los eventos esperan en `localStorage` (`revision-bitacora-cola`) y se envían al volver la conexión. La hora del registro es siempre la del servidor; si el evento esperó en la cola, la hora del equipo se agrega al detalle (si tiene menos de 30 días).
- **Respaldos de Cloud SQL:** diarios a las 03:00 (configurados en `DEPLOY.md`).

## Integraciones externas

- **Acepta:** descarga del XML de la guía de despacho (`api/guia.php`).
- **Cloud Storage:** sellos y tramos archivados de la bitácora (`subir_gcs()` en `servidor/lib.php`).

No hay conexión con el ERP ni con SAP. Los demás datos entran por archivo.
