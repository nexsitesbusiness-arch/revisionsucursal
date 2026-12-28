# 07 · Base de datos

MySQL 8 (Cloud SQL) en producción; MariaDB 10.11 en las pruebas. Esquema: `servidor/sql/01_esquema.sql` + `04_fase2.sql`; permisos: `02_usuario_app.sql`; bases ya creadas: `03_fase1.sql`, `04_fase2.sql`; reversa: `99_reversa.sql`. Descripción para personas: `BASE_DE_DATOS.md`.

## Estructura (10 tablas)

| Tabla | Clave primaria | Índices | Permisos de `revision_app` |
|---|---|---|---|
| usuarios | id CHAR(32) | usuario (único) | SELECT, INSERT, UPDATE, DELETE |
| intentos_login | usuario (clave hash `u:`/`ip:`/`c:`) | — | SELECT, INSERT, UPDATE, DELETE |
| sesiones | id (SHA-256 del id de sesión) | actualizado | SELECT, INSERT, UPDATE, DELETE |
| configuracion | clave (`catalogo`, `ajustes`, `colores`) | — | SELECT, INSERT, UPDATE |
| documentos | id | estado, sucursal, creado_en | SELECT, INSERT, UPDATE, DELETE |
| documentos_eliminados | n | id, eliminado_en_ms | SELECT, INSERT |
| evidencias | id | documento_id | SELECT, INSERT, DELETE |
| limites | clave | hasta | SELECT, INSERT, UPDATE, DELETE |
| bitacora | id (AUTO_INCREMENT) | n (único), ts_ms, accion, (doc_id, n), (usuario_id, n), (usuario, n) | **SELECT, INSERT** |
| bitacora_tramos | id | desde_n, hasta_n | SELECT |

Triggers: `bitacora_sin_update` (siempre bloquea) y `bitacora_sin_delete` (solo deja borrar registros de un tramo archivado, de más de 700 días, con `@revision_depurar = 1`, que solo pone `servidor/depurar.php`).

Verificado en la base local: `SHOW GRANTS FOR 'revision_app'` coincide con `02_usuario_app.sql` (ver `05`, prueba BD-01).

## Relaciones

Sin llaves foráneas, a propósito: la bitácora y las copias de documentos eliminados deben sobrevivir aunque se borre el documento o se anonimice el usuario. Las referencias son lógicas: `documentos.creado_por → usuarios.id`, `evidencias.documento_id → documentos.id` (o a la copia en `documentos_eliminados`), `bitacora.usuario_id / doc_id`.

## Integridad

- La cadena de la bitácora (`hash_anterior → hash`, `audit_canon()`) se verifica por partes de 200.000 (`bitacora_verificar`) y con el sello externo (prueba_sello_depurar).
- Choques entre tablets: `UPDATE … WHERE version = ?` (control optimista). **H-02** corrige que el perdedor de un choque en el UPDATE recibiera 409 sin documento.
- Consultas de integridad ejecutadas tras el proceso completo (BD-02 en `05`): fotos sin documento ni copia, documentos sin sucursal, sesiones de usuarios inexistentes, y huecos en la numeración de la bitácora.

## Consultas críticas y rendimiento (con 300 inventarios y 500.000 registros de bitácora)

| Consulta | Antes | Después | Cómo |
|---|---|---|---|
| Lista de documentos (admin / QF) | 0,016 s / 0,003 s | igual | índice sucursal |
| Bitácora admin, página de 200 | 0,08 s | igual | índice n |
| Bitácora QF, página de 200 | 0,83 s | 0,06 s | UNION ALL por `(usuario_id, n)` y `(doc_id, n)` |
| Bitácora QF, un año con indicadores | 1,86 s | 0,74 s | ídem |
| Filtros de la QF (acciones) | 3,46 s | 0,05 s | últimos 5.000 por parte |
| Verificar cadena (500.000) | 0,91 s | igual | por partes |
| Exportar página de 5.000 | 0,05 s | igual | — |

`EXPLAIN` antes: `index_merge` + `sort_union` + `filesort` sobre ~100.000 filas. Después cada parte usa su índice compuesto.

## Problemas y soluciones

- H-01 (rendimiento de la bitácora de la QF): corregido sin tocar la tabla (sin migración ni índices nuevos, que en una tabla de solo inserción grande tienen riesgo en producción).
- H-02 (pérdida de datos en un choque): corregido en el servidor y en la app.
- No se requiere migración nueva para esta entrega.

## Respaldo y recuperación

Definidos en `DEPLOY.md` (copias automáticas de Cloud SQL con recuperación a un punto en el tiempo, 30 copias, exportación mensual fuera de la instancia, prueba de restauración anual; objetivo propuesto RPO 5 min / RTO 4 h). **No verificable desde aquí:** requiere acceso al proyecto de Google Cloud (ver `09`).
