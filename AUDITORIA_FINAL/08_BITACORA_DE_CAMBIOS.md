# 08 · Bitácora de cambios (esta revisión, 28-12-2026)

Historial anterior: `CAMBIOS.md` y `git log` (Fases 0 a 3: commits 2846008, 66fd57d, 7f56640, ab5ecf8, 0f5f453).

| Fecha | Modificación | Archivo | Motivo | Resultado | Prueba asociada |
|---|---|---|---|---|---|
| 28-12-2026 | Filtro de sucursal de la QF como dos consultas con `UNION ALL`; `acciones_visibles()` | `api/bitacora.php` | H-01: 0,8 a 3,5 s con 500.000 registros | 0,05 a 0,74 s, mismos registros | smoke: 5 pruebas de bitácora QF; medición BD |
| 28-12-2026 | 409 del choque en el UPDATE trae `documento` (revisando que se pueda ver) | `api/documentos.php` | H-02: la tablet descartaba lo pendiente | 3 de 3 choques con documento (antes 0 de 3) | smoke "Guardados simultáneos"; reproducción con 8 procesos |
| 28-12-2026 | 409 con `conflicto` sin documento: conservar y reintentar | `app.js` (`syncDoc`) | H-02 (defensa en la app) | Lo contado llega tras el choque | navegador_fase0 7 |
| 28-12-2026 | `delPhoto()` devuelve la promesa; foto negada (403) vuelve a su producto con aviso | `app.js` | H-03 | Foto sigue y se avisa el motivo | navegador_fase0 8 |
| 28-12-2026 | `flushAudit()`: 413 reintenta con la mitad; otros 4xx descartan el lote | `app.js` | H-04: lote rechazado trancaba la cola | Cola no se tranca, sin perder por tamaño | revisión independiente |
| 28-12-2026 | "Intento de ver la bitácora" con servidor lo registra el servidor | `app.js` | H-04: se perdía | Queda en la bitácora como denegado | smoke "Auxiliar no puede ver la bitácora" |
| 28-12-2026 | Política de privacidad por modo y tipo de dato | `app.js` (`showPrivacy`) | H-05: plazo de 2 años no aplicaba a todo | Texto coincide con `depurar.php` | revisión de texto |
| 28-12-2026 | Texto de la bitácora distinto con y sin servidor | `index.html` | Decía "en este equipo" también con servidor | — | barrido de interfaz |
| 28-12-2026 | Mapa del rack (2 modos) y AR (2 pruebas) en CI | `.github/workflows/pruebas.yml` | H-06 | Corren antes de publicar | ver `10` (ejecución en GitHub) |
| 28-12-2026 | Pruebas de seguridad controladas, de bitácora QF y de choque | `servidor/tests/smoke_api.sh` (222 → 238) | Dejar evidencia repetible | 0 con falla | smoke |
| 28-12-2026 | Escenarios 7 y 8 | `servidor/tests/navegador_fase0.js` (19 → 23) | H-02, H-03 | 0 FALLA | navegador_fase0 |
| 28-12-2026 | 41 correcciones de documentación | README, ARQUITECTURA, BASE_DE_DATOS, ACCESOS, DEPLOY, CLAUDE.md, vendor/LEEME.md, `01_esquema.sql` (comentario), comentarios de `login.php` y `documentos.php` | H-07 | Coinciden con el código | revisión contra el código |
| 28-12-2026 | Limpieza: `input.rec`, `data-ok`, comentario ESLint, tope de `cobertura` | `styles.css`, `app.js`, `mapa-worker.js`, `mapa.js` | H-08 | — | navegador_mapa |
| 28-12-2026 | Caché del service worker `revision-v48` | `sw.js` | Archivos estáticos cambiaron | Las tablets bajan la versión nueva | navegador_librerias |
| 28-12-2026 | Entrada en `CAMBIOS.md` y carpeta `AUDITORIA_FINAL/` | — | Trazabilidad | — | — |
