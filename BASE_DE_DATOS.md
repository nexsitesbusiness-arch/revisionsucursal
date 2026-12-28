# Base de datos

MySQL 8 (Cloud SQL). Esquema en `servidor/sql/01_esquema.sql` y `04_fase2.sql` (tramos de la bitácora), permisos en `02_usuario_app.sql` (ejecutar después de 04). Para bases ya creadas: `03_fase1.sql` y `04_fase2.sql`. Todas las tablas usan `utf8mb4`.

| Tabla | Para qué | Datos personales | Permisos de la app |
|---|---|---|---|
| `usuarios` | Cuentas: usuario, nombre, rol (admin/qf/auxiliar), sucursal, contraseña como hash Argon2id (o bcrypt 12 si el servidor no tiene Argon2id; se rehace sola al entrar; se vacía al eliminar el usuario), activo | **Sí:** nombre y usuario | Leer, crear, cambiar y borrar (en la práctica se desactiva, no se borra) |
| `intentos_login` | Bloqueo de 5 min tras 5 fallidos (cuenta + IP), 15 min tras 20 fallidos desde una IP y 15 min tras 30 en una cuenta | Solo huellas (hash) de cuenta e IP, no el texto | Todo |
| `sesiones` | Sesiones en la base (Cloud Run puede tener varias instancias). El id se guarda como hash SHA-256: quien lea la tabla no puede usarlas. Las visitas sin usuario no se guardan | Identificador del usuario | Todo |
| `configuracion` | En JSON: maestro de productos con costos y precios de venta (`catalogo`), ajustes del conteo (`ajustes`) y colores de la caja dividida (`colores`) | No | Leer, crear y cambiar |
| `documentos` | Pedidos e inventarios. `datos` es el documento completo en JSON (productos, conteos, revisiones del QF, evidencias). `resumen` guarda los totales para la lista. `version` evita que dos tablets se pisen | Nombres de quien contó y revisó | Todo |
| `evidencias` | Fotos de evidencia (máx. 5 MB, JPG, PNG o WebP verificado por contenido) | **Puede haber:** una foto podría mostrar a una persona | Leer, crear y borrar |
| `bitacora` | Auditoría: quién, qué, cuándo, documento, producto, tiempo, equipo e IP. Encadenada con SHA-256 (`hash_anterior` → `hash`) | **Sí:** usuario, nombre, IP y equipo | **Solo leer e insertar.** Además hay triggers: UPDATE siempre bloqueado; DELETE solo de tramos ya archivados con más de 700 días y desde `servidor/depurar.php` (`@revision_depurar = 1`) |
| `documentos_eliminados` | Copia completa de cada documento eliminado (para recuperarlo) | Nombres de quien contó y revisó | Solo leer e insertar |
| `limites` | Topes de frecuencia por persona (respuesta 429) | Id del usuario en la clave | Todo |
| `bitacora_tramos` | Tramos archivados de la bitácora (números, hash y huella del archivo) | No | Solo leer |

## Relaciones

- `documentos.creado_por` / `actualizado_por` → `usuarios.id`
- `evidencias.documento_id` → `documentos.id` (al eliminar un documento queda una copia en `documentos_eliminados` y las fotos se conservan; `servidor/depurar.php` las borra cuando vence la copia, a los 2 años)
- `bitacora.usuario_id` → `usuarios.id` y `bitacora.doc_id` → `documentos.id`. Son solo referencias, sin llave foránea, porque la bitácora debe sobrevivir aunque se borre el documento o el usuario.

## Índices importantes

- `bitacora`: `(doc_id, n)`, `(usuario_id, n)`, `(usuario, n)`, `ts_ms`, `accion`. La paginación es por cursor (`n < último`), no por OFFSET.
- `documentos`: `sucursal`, `estado`, `creado_en`.

## Volumen probado

50 inventarios de 1.219 productos y 100.000 registros de bitácora. La lista de documentos tarda 3 ms, abrir un inventario 5 ms, guardar 60 ms, una página de bitácora 66 ms, los filtros entre 18 y 134 ms, y verificar la integridad de toda la cadena 0,4 s. Para generar ese volumen se usa `servidor/tests/generar_volumen.php` (solo en la base local).

## Conservación de datos (Ley 21.719)

La política de privacidad de la app propone conservar la bitácora 2 años. Lo más antiguo que 2 años se archiva por tramos con `servidor/depurar.php` (simula por defecto; `--ejecutar` aplica, ver DEPLOY 2.8). Falta que el abogado confirme el plazo y decidir si se usa `--documentos` (borra documentos aprobados antiguos y sus fotos). Un usuario puede pedir sus datos: el administrador los exporta desde **Usuarios → botón Datos** (Excel).
