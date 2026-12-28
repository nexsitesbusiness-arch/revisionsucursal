# Cambios

Formato: fecha (dd-mm-aaaa) · qué cambió en simple · decisiones y por qué.

## 28-12-2026 · Revisión integral: velocidad de la bitácora, choques entre tablets y documentación

Se recorrió el proyecto completo (código, pantallas, base, pruebas y documentos) contra lo que dice hacer. Detalle con evidencias en `AUDITORIA_FINAL/`.

1. **Bitácora de la QF con mucho volumen:** con 500.000 registros, ver la bitácora tardaba 0,8 s, con fechas de todo el año 1,9 s y la lista de acciones del filtro 3,5 s. La causa: el filtro de sucursal (por persona **o** por documento) obligaba a la base a juntar y ordenar todo lo de la sucursal. Ahora son dos consultas, cada una por su índice, unidas (`UNION ALL`): 0,05 s, 0,74 s y 0,05 s, con los mismos registros (comprobado contra SQL). Las acciones del filtro de la QF salen de sus últimos 5.000 registros por parte. Sin cambios en la tabla.
2. **Dos tablets guardan en el mismo instante:** si ambas pasaban la revisión de versión, la que perdía recibía un 409 sin el documento y la tablet **descartaba lo pendiente**. Reproducido con un servidor de 8 procesos (3 de 4 choques sin documento). Ahora el servidor manda el documento actual en ese caso, y la app, si igual llega un choque sin documento, lo conserva y reintenta.
3. **Quitar una foto que el servidor no deja borrar** (de otra persona, o propia de más de 1 hora con el documento cerrado): antes desaparecía sin aviso y volvía sola después. Ahora vuelve a su producto al momento y la tablet dice por qué.
4. **Bitácora desde la tablet:** un lote que el servidor rechaza (400, 413) ya no se reenvía para siempre trancando lo que viene detrás. "Intento de ver la bitácora" con servidor lo registra el servidor (la tablet no puede escribir esa acción; antes se perdía).
5. **Política de privacidad (en la app):** decía "2 años" para todo. Ahora distingue: bitácora y copias de documentos eliminados, 2 años con el proceso de conservación; documentos aprobados y fotos, plazo a definir por la empresa; sin servidor, nada se borra por plazo. Agrega el nombre declarado en el conteo sin conexión, las copias de documentos eliminados y que las fotos van sin metadatos. "Cifrada" pasa a "huella irreversible (hash)".
6. **Pruebas en GitHub:** el mapa del rack (los dos modos) y el modo AR (con y sin ARCore simulado) ahora corren antes de cada publicación; antes se corrían a mano.
7. **Documentación al día** (README, ARQUITECTURA, BASE_DE_DATOS, ACCESOS, DEPLOY, CLAUDE.md, vendor/LEEME.md): 41 diferencias con el código corregidas, entre otras: librerías ya no vienen de CDN (salvo el OCR), tablas nuevas, contraseñas con Argon2id, el enlace del pedido sin servidor lleva las cantidades (comprimidas, no cifradas), botones con sus nombres actuales, tareas programadas y conexiones con Acepta y Cloud Storage.
8. **Limpieza:** se quitó un estilo sin uso (`input.rec`) y un atributo sin uso; el cuaderno de cobertura de `mapa.js` tiene tope (crecía sin límite durante la sesión).

Pruebas: smoke 238 (16 nuevas: bitácora de la QF sin repetidos, con lo del admin en sus documentos, total igual a SQL, guardados simultáneos y 9 de seguridad controladas: inyección en filtros, rutas con ../), navegador_fase0 23 (4 nuevas: choque sin documento, foto que no se puede borrar).

## 28-12-2026 · Fase 3: hallazgos menores restantes de la auditoría

Se repasaron los hallazgos LOW/INFO que quedaban. Cada cambio tiene su prueba.

1. **Si quien aprueba también contó (UPA-022):** nuevo ajuste del administrador. **Con aviso** (por defecto, igual que antes: aprueba y queda marcado) u **Otra persona** (quien registró cantidades no puede aprobar; el servidor lo rechaza y lo anota en la bitácora).
2. **Dos tablets escriben el total del mismo producto (UPA-066):** antes se sumaban las dos diferencias (5 y 3 daban 8). Ahora un total escrito a mano queda tal cual y la otra tablet recibe aviso. Las lecturas (+1) de las dos se siguen sumando, y un agregado que una tablet deja en 0 ya no vuelve al unir.
3. **Fotos sin metadatos (UPA-080):** el servidor quita EXIF, GPS, XMP y comentarios de JPG, PNG y WebP sin volver a comprimir, y descarta lo pegado después de la imagen (video de "foto en movimiento"). Conserva el perfil de color.
4. **Sesiones (UPA-081):** en la base se guarda el hash del id de sesión, no el id. Al publicar, todos vuelven a entrar una vez.
5. **Datos y existencia (UPA-044, UPA-075):** un usuario eliminado pierde su contraseña al momento. Crear un documento con un id que existe en otra sucursal ya no da 409 (que revelaba que existe): recibe otro id.
6. **Guardar (UPA-027, UPA-068, UPA-078):** un guardado sin cambios no sube la versión (menos choques entre tablets). La tablet avisa si una cantidad pasa de 10.000.000 (antes el servidor la cambiaba sin decir). Un documento más grande de lo que acepta la base (`max_allowed_packet`) responde 413 (la tablet conserva lo contado) en vez de un error 500.
7. **Bitácora (UPA-037, UPA-062):** si no se obtiene el candado o dos escriben el mismo número, se reintenta en vez de perder el evento. Exportar va por páginas de 5.000 (hasta 300.000 por archivo, con aviso), sin agotar la memoria, y queda una vez en la bitácora.
8. **Modo sin servidor (UPA-041):** contraseñas con PBKDF2 de 600.000 iteraciones; las antiguas se actualizan al entrar.
9. **Tiempo del conteo:** los tramos que se cruzan (dos personas a la vez o un conteo sin conexión) no se cuentan dos veces ni dan pausas negativas. El tramo de contingencia dice "sin conexión (hora de la tablet)".
10. **Dependencias (UPA-057, UPA-083, UPA-085):** imagen base fija por su huella (digest), Dependabot mensual para acciones y Docker, inventario `vendor/sbom.cdx.json` revisado una vez al mes contra OSV (`.github/workflows/avisos.yml`). `prueba-camara.html` tiene su propia CSP.
11. **DEPLOY.md:** objetivo propuesto de respaldo (RPO 5 min, RTO 4 h, a confirmar), copia mensual fuera de la instancia, prueba de restauración anual, actualizar la imagen base (UPA-033, UPA-057).

**No se cambió (con motivo):** monolito de `app.js` y reglas duplicadas en PHP y JS (UPA-028, UPA-029: refactor grande sin falla concreta), documento entero como JSON (UPA-030), migraciones sin herramienta (UPA-031: archivos numerados en `servidor/sql/`), claves foráneas y fotos en la base (UPA-046, UPA-048), escritura en serie de la bitácora (UPA-064: la cadena lo exige; ~760 eventos/s alcanza), índices (UPA-082: cambiar la clave de una tabla de solo inserción con triggers en producción es más riesgo que beneficio), descarga de guías solo de `*.acepta.com` (UPA-089, ya acotada). El auxiliar sigue recibiendo el lote de cada producto, porque lo necesita para asignar la lectura (UPA-072; los campos desconocidos ya se quitaban desde la Fase 1). Bus factor y accesos a Google Cloud (UPA-076) son tarea de la empresa.

Una revisión independiente encontró 6 puntos en lo nuevo (agregado en 0 que volvía, tope de 15 MB fijo que impedía guardar documentos grandes, comentario exagerado sobre el id, aviso de aprobación con datos viejos, JPG con datos pegados al final, hora de inicio de pausas con tramos cruzados); todos corregidos.

Pruebas: smoke 222, navegador_fase0 19 (nuevas: dos tablets con el mismo producto y agregado en 0).

## 26-12-2026 · Fase 2 de la auditoría: sello externo, conservación, contingencia y menores

Esta entrega corrige los puntos de la Fase 2 del plan (90 días). Cada uno tiene su prueba.

1. **Sello externo de la bitácora (UPA-017):** la cadena de hash detecta un registro cambiado, pero no que alguien con acceso a la base borre los últimos registros o rehaga toda la cadena.
   - **Sello:** número y hash del último registro. El administrador lo descarga desde **Bitácora → Sello**, y una tarea diaria (`api/sellar.php`, Cloud Scheduler) lo publica en un bucket con retención bloqueada (DEPLOY.md 2.7).
   - **Verificar con estos sellos** compara sellos guardados con la bitácora y dice si se borraron los últimos registros o si fue reescrita. Probado con los dos ataques (quitando los triggers en la base local).
   - La verificación de integridad ahora va por partes (200.000 registros por llamada), así no se corta con millones de registros.
2. **Conservación de 2 años sin romper la cadena (UPA-010):** `servidor/depurar.php` (lo corre el administrador de la base; simula por defecto) archiva lo más antiguo por tramos: escribe el archivo, verifica la cadena, lo sube al bucket, guarda el tramo en `bitacora_tramos` y recién ahí borra. El trigger de borrado se cambió: solo deja borrar registros de un tramo ya archivado, con más de 700 días, y si el script lo pide (`@revision_depurar`). Tramos de a 100.000 registros; cada archivo se vuelve a leer desde el disco antes de borrar y el tramo con su borrado van en una transacción. La verificación sigue la cadena desde el último tramo, y `--verificar-archivo` revisa un archivo de tramo contra la base. También limpia copias de documentos eliminados, sesiones, topes e intentos vencidos y anonimiza usuarios eliminados; los documentos aprobados solo con `--documentos`. Migración: `servidor/sql/04_fase2.sql`.
3. **Conteo de contingencia (UPA-006):** si el servidor no responde al abrir la app, se puede **Contar sin conexión**: lecturas a ciegas guardadas en la tablet (aguantan recargas). Al volver la conexión, quien entra elige el pedido o inventario abierto de su sucursal y se suma con el guardado normal (el servidor pone quién y cuándo; la bitácora anota el nombre declarado y las horas). Respeta lote (otro lote = agregado "Lote distinto") y guarda el vencimiento para la QF. La tablet borra la contingencia solo cuando el servidor confirmó; si el guardado falla, al volver a entrar revisa si el servidor ya la tiene, así nunca se suma dos veces. Si el servidor responde con error 500/503, la app abre igual desde la copia guardada.
4. **Demo sin servidor (UPA-009, UPA-052):** aviso fijo arriba de que es para probar y no para datos reales. La app no se muestra dentro de un marco de otra página (GitHub Pages no permite la cabecera; se corta desde la página).
5. **Menores:**
   - Errores 500 con número de referencia y, en el log, usuario y ruta. Ya no salen dos JSON pegados cuando la base falla después de responder (UPA-060, UPA-039).
   - Parámetros como arreglo (`?desde[]=`) responden 400, no 500 (UPA-077).
   - La zona horaria de la base sigue el horario de Chile (verano e invierno), no un -03:00 fijo (UPA-047).
   - Productos con id repetido reciben uno nuevo, el costo negativo se guarda como 0 y los conteos de productos que no existen se descartan (UPA-040, UPA-067).
   - Se puede eliminar un usuario con nombre de 56 a 64 caracteres (UPA-038).
   - Contraseñas de 8 caracteres o más y distintas de la actual; se guardan con Argon2id (parámetros de OWASP: 19 MiB, para no agotar la memoria de Cloud Run con varios inicios de sesión a la vez) y las antiguas se actualizan solas al entrar (UPA-070, UPA-079).
   - La sesión no acepta identificadores inventados y vence a las 14 horas aunque se use (UPA-071).
   - Un intento fallido de entrar desde una sesión abierta ya no queda a nombre de esa persona (UPA-043).
   - El primer administrador pide la clave de instalación `SETUP_TOKEN` en producción (UPA-056).
   - La QF solo ve en los filtros de la bitácora las acciones de su sucursal (UPA-073). Las fotos de evidencia no quedan en la caché del navegador (UPA-074) y, con servidor, se borran de la tablet al cerrar sesión (UPA-042; lo pendiente de enviar se conserva).
   - Imagen de Cloud Run: copia solo los archivos de la app (lista de permitidos), de root y solo lectura; respuestas comprimidas salvo las que traen el token CSRF (UPA-058, UPA-059, UPA-065). Probado construyendo la imagen y corriendo las pruebas contra ella.
   - Fuente Roboto incluida en la app; la CSP ya no permite Google Fonts (UPA-045).
   - Acciones de GitHub fijadas por SHA (UPA-049). Campos con largo máximo visible (UPA-069).
   - DEPLOY.md: red privada para la base, protección contra borrado, respaldos confidenciales y restauración en Cloud SQL, rama que se publica (UPA-086, UPA-035, UPA-036, UPA-084).
6. **Revisión independiente:** encontró 9 problemas en lo nuevo (ids repetidos que cambiaban en cada guardado, conteos filtrados que bloqueaban a la QF, archivo de tramo incompleto, tramo y borrado sin transacción, tramo falso reciente, contingencia que se borraba antes de confirmar, la app sin abrir ante un 503, memoria de Argon2id, lote y vencimiento en la contingencia). Todos corregidos, con prueba.
7. **Pruebas nuevas:** `prueba_sello_depurar.sh` (30), `navegador_contingencia.js` (20) y 14 más en `smoke_api.sh` (208). Todas corren en GitHub antes de publicar la demo.

**Para producción (en este orden):** respaldo → `04_fase2.sql` + `GRANT SELECT ON bitacora_tramos` → secreto `SETUP_TOKEN` (solo si la base está vacía) → publicar → bucket de sellos, `SELLO_TOKEN` y la tarea diaria → usuario `revision_depurar` y el trabajo mensual. Ver DEPLOY.md 2.1, 2.3, 2.7 y 2.8.

## 26-12-2026 · Fase 1 de la auditoría: autoría desde el servidor, librerías propias y topes

Esta entrega corrige los puntos de la Fase 1 del plan (30 días). Cada uno tiene su prueba.

1. **Quién contó y cuándo lo decide el servidor (UPA-021, UPA-018):**
   - Los tramos del conteo (`tramos`) se guardan con el nombre de la sesión y la hora del servidor. Cada persona solo agrega o cambia sus propios tramos, y las horas imposibles se ajustan (desde un día antes de crear el documento hasta ahora).
   - Cada guardado con cambios de cantidad deja un `registro` (quién, cuándo, cuántos). `contadoPor` sale de ahí al cerrar, ordenado por quién registró más.
   - Cada revisión de la QF guarda quién, cuándo y cuánto tardó según el servidor (`por`, `porId`, `ts`). Una revisión que no cambió conserva la original.
   - La bitácora del servidor registra: "Servidor: cantidades guardadas" (producto y "antes → después"), "Servidor: producto revisado" y "Servidor: revisión aleatoria".
2. **Un cierre viejo no deshace una reapertura (UPA-008):** si una tablet con una copia de antes de la reapertura intenta cerrar, el servidor lo ignora y lo anota ("Cierre rechazado: copia anterior a la reapertura"). En la app, `mergeLocal()` ya no revive el cierre ni la aprobación de una copia vieja. Al reabrir, la revisión anterior queda guardada en `revisionesAnteriores` (las últimas 20), que el auxiliar no recibe.
3. **Separación de funciones (UPA-022, mitigación):** si quien aprueba también contó, el reporte lo muestra ("Aprobó quien también contó"), queda en el documento (`aproboQuienConto`) y en la bitácora. No se bloquea: es una decisión del negocio.
4. **Fotos de evidencia (UPA-024):**
   - Con el documento aprobado no se suben ni borran fotos.
   - El auxiliar solo sube con el conteo abierto.
   - Una foto se borra solo con el documento abierto, o si es propia y tiene menos de una hora (cerrado sin aprobar).
   - Tope de 150 fotos y 250 MB por documento.
   - Subir y borrar quedan en la bitácora con la huella SHA-256 de la foto.
5. **Eliminar un documento es recuperable (UPA-007):** antes de borrarlo, el servidor guarda una copia completa en `documentos_eliminados` (la app solo puede leer e insertar ahí) y las fotos no se borran. DEPLOY.md explica cómo devolverlo.
6. **Lista y bitácora rápidas con mucho volumen (UPA-026, UPA-019):**
   - La lista de documentos de QF y auxiliar se filtra por sucursal en la base, de a 1.000, en vez de traer todo y filtrar en PHP.
   - Los indicadores de la bitácora, sin fechas elegidas, son los de hoy (antes recorrían toda la tabla).
   - Medido con 1 millón de filas: de 4,6 s a 0,1 s.
7. **Librerías incluidas en la app, sin CDN (UPA-013, UPA-015):**
   - Excel: xlsx **0.20.3**. La 0.18.5 tenía CVE-2023-30533 y CVE-2024-22363.
   - Word: mammoth **1.13.1**. La 1.6.0 tenía CVE-2025-11849.
   - PDF: pdf.js **4.10.38**. La 3.11 tenía CVE-2024-4367; además se abre con `isEvalSupported: false`.
   - lz-string 1.5.0, igual que antes.
   - Todas quedan en `vendor/`, con su origen, licencia y huella en `vendor/LEEME.md`. Se verificó cada descarga contra el registro de npm.
   - La política de seguridad (CSP) ya no permite scripts de cdnjs ni de jsdelivr en general. Solo permite las rutas exactas del lector de fotos (tesseract 5.1.1, que sigue en el CDN con SRI porque pesa ~15 MB) y agrega `frame-src 'none'`.
   - Con servidor, la CSP también va como cabecera (`apache.conf`, `_headers`) con `frame-ancestors 'none'`.
   - El service worker ya no guarda páginas de error como copia sin conexión.
8. **Topes de tamaño y frecuencia (UPA-003, UPA-004):**
   - Tamaño: 2 MB por solicitud (documentos 16 MB, maestro 30 MB).
   - Frecuencia, por persona: documentos, fotos, bitácora, guía, maestro, usuarios, clave, colores y ajustes (tabla nueva `limites`). La tabla completa está en DEPLOY.md.
   - Al pasarse, la respuesta es 429. La tablet lo trata como una falla pasajera: guarda lo registrado y reintenta.
   - Las visitas sin iniciar sesión ya no crean filas en `sesiones`: el token CSRF de la pantalla de entrada va en la cookie `REVCSRF`.
   - Los intentos con usuarios inventados dejan a lo más 5 filas por minuto por equipo en la bitácora, y los reintentos durante un bloqueo, 1 por minuto.
9. **Pruebas antes de publicar (UPA-011):** `.github/workflows/pruebas.yml` corre todas las pruebas en cada pull request. `pages.yml` solo publica la demo si pasan.
10. **Producción (UPA-016):** DEPLOY.md agrega:
    - cuenta de servicio propia con permisos mínimos;
    - balanceador con Cloud Armor y `--ingress` (recomendado, con costo);
    - cómo recuperar un documento eliminado;
    - los ajustes de GitHub que conviene activar.

**Para publicar en producción:** antes del código nuevo, ejecutar `servidor/sql/03_fase1.sql` y sus dos permisos (solo agrega tablas).

**Lo que encontró la revisión independiente (corregido):**
- **Tramos duplicados (alto):** con el reloj de la tablet adelantado, cada guardado agregaba un tramo nuevo. Ahora la clave es la hora que mandó la tablet; si hubo que ajustarla, queda en `iniT`.
- **Lector de fotos bloqueado con servidor (alto):** la CSP en cabecera también rige al service worker, y no lo dejaba descargar tesseract. Se agregaron sus dos rutas exactas. Ahora la prueba se corre también con Apache y la configuración real (`servidor/tests/apache_local.sh`).
- **`prueba-camara.html`:** su script pasó a `prueba-camara.js`, porque la CSP no permite scripts en línea.
- **Cierre sobre una copia vieja:** antes se descartaba sin avisar. Ahora la tablet muestra "El documento fue reabierto" y la persona vuelve a finalizar.
- **Fotos:** quitar del documento una foto que no se puede borrar ya no la saca del reporte (`evid_servidor()`, misma regla que el borrado: `puede_borrar_foto()`).
- **Lo contado y el error 413:** la tablet ya no reenvía `registro` ni `revisionesAnteriores`, que solo escribe el servidor. Si el documento igual queda demasiado grande (413), lo contado se conserva en el equipo.
- **Revisiones en un choque (409):** una revisión que esta tablet no cambió no pisa la del servidor (`_baseRev`).
- **Otros arreglos:**
  - `contadoPor` usa los tramos en los conteos empezados antes de esta versión.
  - Los indicadores de "hoy" no se aplican si se eligió una fecha "hasta".
  - El tope lee su contador de forma atómica (`LAST_INSERT_ID`).
  - El tope de inicio de sesión cuenta por red /64 en IPv6 y sube a 120 por minuto, por si varias sucursales salen a internet por la misma IP.
  - La tablet ya no puede escribir "Intento de ver la bitácora".
  - El SQL de recuperación deja el resumen en `NULL` para que se recalcule.

- **Pruebas:**
  - `smoke_api.sh`: **194 de 194** (39 nuevas).
  - `navegador_librerias.js` (nueva): Excel, Word, PDF, foto, CSP, service worker y sitios externos. Se corre sin servidor y con Apache.
  - `navegador_fase0.js`: con el aviso de reapertura.
  - El resto de las pruebas de navegador pasan con y sin servidor.

## 25-12-2026 · Fase 0 de la auditoría: 2 fallas altas y 4 medias

La auditoría general encontró 89 puntos (ninguno crítico). Esta entrega corrige los 2 altos y 4 medios que más riesgo tenían, cada uno con su prueba. Todas las pruebas nuevas fallan con la versión anterior y pasan con esta.

1. **Documento vaciado por un número imposible (alto):** si llegaba un número fuera de rango (por ejemplo `1e400`), el servidor guardaba el documento vacío y respondía "ok". Ahora el servidor rechaza esos números al recibirlos (`json_in()`). Además, todo lo que se guarda pasa por `json_guardar()`, que se detiene si algo no se puede guardar. Nunca más queda un documento vacío.
2. **Documento aprobado modificable (alto):** el administrador podía cambiar productos, cantidades del sistema o sucursal de un documento ya aprobado, sin dejar rastro y con campos inventados.
   - Ahora un documento aprobado es de solo lectura: para corregirlo hay que reabrirlo, así la QF revisa de nuevo. El intento queda en la bitácora.
   - La comparación es exacta: un código con o sin 0 inicial cuenta como cambio.
   - Mientras no está aprobado, el admin puede corregirlo, pero cada producto pasa por la misma limpieza que al crear (`limpiar_items()`, solo los campos conocidos).
   - El servidor registra "Servidor: documento editado" con lo que cambió: productos agregados, quitados y cantidades del sistema distintas.
3. **Conteo perdido si el servidor fallaba (medio):** con un error 500 o 503 la tablet borraba lo registrado. Ahora lo trata igual que la falta de señal: lo guarda en el equipo y reintenta.
   - Cada envío lleva un número. El servidor recuerda los últimos 20 de cada persona (`_envios`) y cada una recibe solo los suyos.
   - Si la respuesta se pierde (recarga, corte o un 503 después de guardar), la tablet sabe que el envío ya llegó. Esto vale al volver a entrar y en un choque con otra tablet (409). Así no suma dos veces.
   - Este caso lo encontraron la prueba nueva y la revisión independiente.
4. **Tablet compartida (medio):** lo pendiente de una persona se perdía si otra entraba y guardaba en la misma tablet. Ahora cada persona tiene su espacio en `revision-pendientes`, y lo de cada una se recupera cuando vuelve a entrar. El formato anterior se sigue leyendo.
5. **Bitácora escrita por la tablet (medio):**
   - El servidor rechaza los eventos que imitan sus hitos: los "Servidor: …" y los que registra por su cuenta, como "Eliminó documento". Tampoco se pueden disfrazar con letras parecidas (cirílicas) ni caracteres invisibles.
   - También rechaza los eventos que citan un documento que esa persona no puede ver.
   - La hora es siempre la del servidor; si el evento quedó en fila sin conexión, la hora del equipo va en el detalle.
   - El nombre y la sucursal del documento salen de la base, no de la tablet.
6. **Bloqueo de inicio de sesión (medio):**
   - Antes, cualquiera podía dejar al administrador sin acceso con 5 claves malas. Ahora el bloqueo de 5 minutos es por usuario **y equipo (IP)**, así que no afecta a quien entra desde otro lugar.
   - Además, 20 intentos fallidos desde una misma IP, en cualquier cuenta, bloquean esa IP 15 minutos. Los intentos se cuentan dentro de 15 minutos y después vencen.
   - En la tabla se guarda un resumen (hash), no lo que se escribió como usuario. En la bitácora, un usuario que no existe queda como "(usuario desconocido)".
   - Los contadores usan la cuenta real. La base no distingue tildes ni mayúsculas, así que "ádmin" o "ADMIN" cuentan como "admin" y no sirven para esquivar el tope.
   - Se suman en la base de una vez, sin carreras: muchas peticiones a la vez se cuentan todas. La ventana corre desde el primer fallo.
   - En IPv6 se cuenta por red /64.
   - Si la IP es interna (balanceadores de Google o red privada), no se bloquea por IP, porque la comparten todos.
   - Los intentos durante un bloqueo vuelven a quedar en la bitácora ("Inicio de sesión bloqueado").
   - Tope por cuenta, sin importar desde dónde: 30 fallidos en 15 minutos bloquean esa cuenta 15 minutos. Es el respaldo si la IP no fuera confiable. Alguien con muchos equipos todavía podría bloquear una cuenta, pero necesita 30 intentos (antes 5): riesgo menor que queda anotado.
   - **IP no falsificable:** Apache tomaba como IP lo que el navegador escribía en `X-Forwarded-For` (probado: aceptaba una IP inventada). Ahora solo confía en el balanceador de Cloud Run (`RemoteIPInternalProxy 169.254.0.0/16` en `apache.conf`). Al publicar, revisar la IP en la bitácora (ver DEPLOY.md).
   - No requiere cambiar la base: se usa la misma tabla `intentos_login`, y las filas antiguas se limpian solas.
- **Texto con HTML:** el aviso "Deshecho: …" y un enlace `#p=` armado a mano (modo sin servidor) ahora muestran el nombre como texto. El id del enlace se valida.
- **Pruebas:**
  - `smoke_api.sh`: **155 de 155** (28 nuevas).
  - `navegador_fase0.js` (nueva): 10 de 10. Prueba error 503 y recarga, guardado sin respuesta seguido de choque 409, tablet compartida con sesión vencida, "Deshecho" con HTML y enlace `#p=` con HTML.
  - Revisión independiente del cambio: encontró 8 puntos (2 altos: doble suma tras un 409 y tope evadible con tildes) y quedaron corregidos con prueba.
  - Regresión completa sin fallas (ver más abajo).

## 21-12-2026 · Revisión general: 7 correcciones

Cuatro revisiones en paralelo (servidor, sin servidor y demo publicada, seguridad, uso real) encontraron estos problemas. Todos quedan corregidos y cada uno con su prueba.

1. **Pistola con un diálogo abierto:** si se escaneaba mientras había una ventana abierta (por ejemplo, "Producto que no está en la lista"), el código se escribía en el nombre y el Enter la confirmaba: se creaba un producto falso. Ahora la lectura se aparta, la ventana sigue abierta y el código se cuenta al cerrarla (`ask()` + `colaCodigos`).
2. **Cursor que saltaba en las ventanas:** al abrir una ventana, el cursor podía volver al primer campo mientras se escribía en otro. Ya no se mueve si se está escribiendo en la ventana. Era la causa de la falla intermitente de la prueba completa.
3. **Códigos que empiezan con 01 o 00:** un EAN/UPC común como `012345678905` se leía como GS1 y quedaba cortado (no encontraba el producto). Ahora solo se toma como GS1 si trae el GTIN completo (01/02 + 14 dígitos, o 00 + 18).
4. **El servidor limpia lo que manda la tablet:** conteos, agregados, evidencias, historial, tramos, vencimientos, revisiones y muestras se revisan campo por campo (números como números, ids sin símbolos, textos con largo máximo, fechas como fechas). Así nadie puede guardar código malicioso que después se muestre a otra persona. La app además escapa esos datos al mostrarlos.
5. **Recepción a ciegas sin pistas:** la cabecera ya no dice cuántos productos trae la guía; todas las filas muestran lo mismo (solo el código, sin lote); un lote distinto o un producto que no venía confirman igual que cualquier lectura ("… — escaneados 1"); no se pregunta el nombre ni el lote; se oculta el mapa del rack (habría mostrado la guía). Al bajar un producto a 0 desaparece de la lista.
6. **Colores en lo agregado a mano:** "No está en la lista" ahora también da color y muestra la franja, y entra al resumen por color.
7. **Servidor más estricto:**
   - Una revisión de la QF cuenta solo si tiene decisión válida (correcta/corregida) y observación; sin observación sigue pendiente y no se puede aprobar.
   - La revisión aleatoria ya hecha no se puede borrar ni cambiar, y solo con productos del documento.
   - La bitácora del servidor registra por su cuenta: documento creado, conteo cerrado, documento aprobado (con la observación del cierre), documento reabierto y maestro actualizado. Ya no depende de que la tablet lo informe.
   - Colores: los productos del maestro siempre pueden guardar color; los que no están en el maestro, hasta 5.000 (antes una tablet podía llenar la lista y bloquear los colores de todos). Dos tablets que guardan a la vez ya no chocan. Los colores asignados sin conexión se suben al volver.
- Pruebas:
  - `smoke_api.sh`: **127 de 127** (17 nuevas: datos maliciosos, revisión sin observación, muestras, bitácora del servidor, tope de colores).
  - `gs1_codigos.js` (nueva, node): 8 de 8.
  - Colores: 4 pruebas nuevas (agregado a mano y pistola con ventana abierta). Ciego: 3 nuevas (29 de 29 con servidor, 28 de 28 sin servidor).
  - Regresión: proceso completo 58 de 58 (5 veces seguidas sin falla) y 54 de 54 sin servidor; auditoría 23, guía 12, precios 21/20, simulación y AR sin fallas.
- **Pendiente (menor, para otra entrega):** el nombre de quien contó lo puede mandar la tablet; la lista de documentos lee 500 antes de filtrar por sucursal; se pueden subir fotos de evidencia después de aprobar; el auxiliar recibe el lote esperado y la cantidad de productos del documento (no se muestran a ciegas); el service worker guarda también respuestas con error; la bitácora acepta acciones escritas por la tablet (el usuario, la IP y la hora sí los pone el servidor).

## 15-12-2026 · Recepción de pedidos a ciegas

- **Nuevo ajuste "Recepción de pedidos"** en Menú → Ajustes del conteo (solo el administrador): **Con lista** (como hasta ahora) o **A ciegas**.
- **A ciegas**, la guía se sube igual, pero quien recibe no ve qué trae:
  - Al empezar la lista está vacía; va mostrando solo lo que se escanea, con un aviso de "Recepción a ciegas".
  - Lo que no venía en la guía se agrega solo, sin preguntar, y va en la misma lista (no aparte).
  - No hay avisos de lote distinto ni se muestran los lotes, vencimientos o costos de la guía. Si el producto viene en varios lotes, se suma al primero (no se pregunta, para no revelar la guía).
  - El avance dice "N productos escaneados · M unid.", sin total. En el inicio, el auxiliar ve "recepción a ciegas" en lugar de cuántos productos trae la guía.
  - Al terminar: "Escaneaste N productos". Lo no escaneado se toma como que no llegó.
- **Colores también a ciegas:** con "Colores" encendido, cada lectura muestra la franja grande con el color de su división (por ejemplo, "AZUL · NAPROXENO"), incluso para lo que no venía en la guía y para un lote distinto (va al mismo color que ese producto). Cada fila muestra su color, y el "Resumen por color" muestra solo lo escaneado. Antes faltaba el color en el lote distinto, en el "+" sobre lo agregado y en las filas de lo agregado.
- **Al terminar sale el detalle completo** para la QF y el administrador: lo que no llegó, lo que faltó, lo que sobró, lo que no venía en la guía y los lotes distintos, igual que siempre. El auxiliar ve solo "Conteo finalizado".
- Rige para todos los que reciben (también la QF o el admin si escanean) y solo para pedidos; los inventarios no cambian. El cambio de ajuste queda en la bitácora.
- Pruebas:
  - `servidor/tests/navegador_ciego.js` (incluye colores): 26 de 26 con servidor y 25 de 25 sin servidor.
  - 5 pruebas nuevas en `smoke_api.sh`: **110 de 110**.
  - Regresión: proceso completo 58 de 58 y 54 de 54; colores, precios, auditoría y guía sin fallas.

## 15-12-2026 · Consultar precio con el código de barras

- **Nuevo apartado "Consultar precio"** en el inicio, para todos los roles.
  - Se escanea el código con la pistola (aunque el cursor no esté en el buscador), con la cámara o con una foto, o se escribe el código o el nombre del producto.
  - Muestra el producto y su **precio de venta** en grande, con el código de barras, el material y la unidad.
  - Lee EAN y también el DataMatrix GS1 de los medicamentos.
  - Guarda una lista de los consultados recién.
- **Precio de venta separado del costo:**
  - El maestro tiene ahora un campo `venta` distinto del costo (`precio`), que se sigue usando para el ABC.
  - El administrador lo carga con **"Subir precios de venta (Excel)"** en Maestro de productos (código de barras o Material + Precio venta), o en el mismo maestro con una columna "Precio venta" o "PVP".
  - Si una planilla trae costo y precio de venta, cada botón toma su columna.
- **Quién ve qué:**
  - Todos ven el precio de venta, porque es el precio público.
  - El **costo** y el **lote o vencimiento** leídos del DataMatrix solo los ven la QF y el administrador.
  - Con servidor, al auxiliar nunca le llega el costo (ya era así).
- Nuevo ejemplo ficticio: `ejemplos/precios-venta-ejemplo.xlsx`. Cefalmin y Naproxeno tienen sus EAN reales; sus precios son inventados.
- Pruebas:
  - `servidor/tests/navegador_precios.js`: 21 de 21 con servidor y 20 de 20 sin servidor.
  - 5 pruebas nuevas en `smoke_api.sh`: **105 de 105**.
  - Regresión: proceso completo 58 de 58 y 54 de 54; colores, auditoría y guía sin fallas.

## 15-12-2026 · Colores para ordenar lo recibido (caja dividida en 6)

- **Interruptor "Colores"** en la pantalla de conteo (pedidos e inventarios). Al encenderlo, la app le da un color a cada producto: Verde, Amarillo, Morado, Azul, Rojo o Naranjo. La idea es tener una caja con 6 divisiones de esos colores e ir dejando cada producto en la suya, para ordenarlo después más rápido.
  - **El reparto es automático y parejo:** los productos nuevos van al color que tiene menos en ese pedido (con 50 productos quedan unos 8 o 9 por color). Nadie tiene que elegir nada.
  - **Se recuerda:** el mismo producto (por material; si no hay, por código o nombre) sale siempre del mismo color en los pedidos siguientes. Con servidor, todas las tablets comparten los colores (`api/colores.php`, clave `colores` de `configuracion`). Si dos tablets asignan a la vez, gana la primera, para que un producto nunca cambie de color.
  - **Al escanear o tocar "+",** aparece arriba una franja grande con el color y el producto (por ejemplo, "AMARILLO · CEFALMIN") durante 2 segundos.
  - Cada producto de la lista lleva su etiqueta y una barra del color a la izquierda.
  - **"Resumen por color":** cada división de la caja con sus productos y las unidades contadas.
- Los colores no significan nada (no son categorías ni alertas). Son solo para agrupar. Encender o apagar el interruptor queda en la bitácora. El interruptor se recuerda en cada tablet.
- Pruebas nuevas:
  - 6 en `smoke_api.sh`: sin sesión no se lee, solo se guardan valores válidos, gana el primero, otra tablet lee lo mismo y se rechazan datos malos. Ahora son **100 de 100**.
  - `servidor/tests/navegador_colores.js`: reparto parejo, franja al escanear, resumen, memoria entre pedidos, dos tablets con servidor y celular. **9 de 9 con servidor y 8 de 8 sin servidor.**
- Regresión: proceso completo 58 de 58 (con servidor) y 54 de 54 (sin servidor), auditoría y guía sin fallas.

## 03-12-2026 · Revisión completa: más formatos, sección de usuarios y prueba de punta a punta

- **Pedido desde el PDF de la guía de despacho** (el que entrega Acepta): se sube con "Subir archivo" y se lee igual que el XML (folio, sucursal, productos, lote, vencimiento, precio). La segunda copia "CEDIBLE" se ignora para no duplicar cantidades. Con 2 guías reales, el PDF dio exactamente lo mismo que el XML.
- **Inventario desde Word (.docx) y XML**, además de PDF de SPOS y Excel/CSV.
  - Word: toma la tabla con Código, Nombre y Cantidad, y la sucursal y fecha del encabezado.
  - XML: una etiqueta por producto (`<Producto><Codigo>…`) o la "Hoja de cálculo XML 2003" de Excel. Si se sube una guía de despacho como inventario, la app avisa que va en "Nuevo pedido".
- **Sección Usuarios más visible:**
  - Botón **Usuarios** en el inicio del administrador.
  - Tarjetas para crear **QF (Químico Farmacéutico)**, **Auxiliar de farmacia** y **Administrador**, con el rol ya elegido y cuántos hay de cada uno.
- **Corrección:** al cerrar sesión, la pantalla de inicio de sesión ponía el cursor en "Usuario" con un pequeño retraso. Si alguien ya estaba escribiendo la contraseña, el texto quedaba en el campo equivocado. Ahora no le quita el cursor a quien ya escribe.
- Nuevos ejemplos ficticios: `guia-despacho-ejemplo.pdf` (generado con `servidor/tests/guia_pdf.py`), `inventario-ejemplo.docx` e `inventario-ejemplo.xml`.
- **Nueva prueba completa** `servidor/tests/navegador_completo.js`, que corre con y sin servidor. Cubre:
  - usuarios de los 3 roles y sus validaciones;
  - pedido por XML, PDF y Excel, sin guías duplicadas;
  - inventario en PDF, Excel, Word y XML;
  - conteo a ciegas, con un control de que el navegador del auxiliar nunca recibe cantidades ni precios;
  - revisión de la QF (corregida, confirmadas y al azar), bloqueo de la aprobación con pendientes, aprobación y Excel;
  - recepción con lote correcto y lote distinto;
  - aislamiento entre sucursales y bitácora íntegra.
  - Resultado: **58 de 58 con servidor y 54 de 54 sin servidor**. Además: API 94 de 94, auditoría 23 de 23, guía, mapa y AR sin fallas.

## 02-12-2026 · Pedidos desde la guía de despacho electrónica

- **Nuevo pedido → Guía de despacho:** se pega el **enlace de Acepta** de la guía (DTE tipo 52) o la **lista de guías** copiada del portal (con encabezados: folio, uri, cdgintrecep…). Con una lista se crea **un pedido por guía**, cada uno para su sucursal.
  - También se puede **subir el XML** (vista XML de Acepta) con "Subir archivo". Esta opción sirve también en la demo sin servidor.
- De cada guía se toma:
  - el folio, que da el nombre del pedido ("Guía 2045784");
  - la fecha y la **sucursal de destino** (`CdgIntRecep`, ej. CL0109);
  - por producto: el código interno (material del maestro), el nombre, la cantidad, el precio y, del campo `DscItem` ("nro*lote*dd.mm.aaaa"), el **lote** y el **vencimiento**. Un vencimiento con año 3000 significa "sin vencimiento".
- El código de barras se agrega desde el maestro, así que al escanear un DataMatrix se verifica el lote de la guía. Con el maestro real, los 22 productos de 2 guías de prueba tenían código de barras.
- **No se carga dos veces la misma guía:** el pedido guarda el folio (`guia`). Si una guía ya existe, se avisa al subirla y una lista la salta.
- Servidor: nuevo `api/guia.php`, solo para el administrador.
  - Descarga el XML de Acepta (`ca4webv3/XmlSource`) y lo pasa a UTF-8.
  - **Seguridad:** solo acepta enlaces `*.acepta.com/v01/…`. Rechaza otros sitios, dominios parecidos y la red interna, para que el servidor no se use para consultar otros sitios. No sigue redirecciones, corta a los 5 MB y queda en la bitácora.
- Pruebas: 6 nuevas de la API (94 de 94) y `navegador_guia.js` (guía de ejemplo `ejemplos/guia-despacho-ejemplo.xml`, con datos ficticios). Se probó además con 2 guías reales (enlace y lista) sin guardarlas en el repositorio.
- En un pedido cargado desde guía, la pantalla y el Excel dicen "guía del dd-mm-aaaa" (antes decía "reporte al", que es el texto de los inventarios) y el Excel incluye el folio.
- **Siguiente paso (pendiente):** recibir las guías en una **casilla de correo** y que el servidor las cargue solo. Necesita la casilla y su acceso.

## 02-12-2026 · Mapa del rack: "Solo guía" o "Guía y cuenta"

- Nuevo ajuste del administrador en **Ajustes del conteo**: uso del mapa del rack (foto o modo AR). Lo pidió Bastian: el mapa no es para contar como tal.
  - **Solo guía** (por defecto): la cámara arma el mapa y pinta de verde lo ya revisado; lo que falta queda en gris, para no pasar de nuevo. No suma nada. El botón dice "Terminar", no se muestran cantidades y la bitácora registra "Usó el mapa del rack como guía".
  - **Guía y cuenta**: como antes, además cuenta las cajas con el código a la vista y las suma al terminar.
  - Con servidor, `api/ajustes.php` guarda `usoMapa`. Todos lo leen, solo el administrador lo cambia, y queda en la bitácora.
- **Corrección:** la pistola Bluetooth solo funcionaba con el cursor en el buscador. Después de tocar el mapa o un botón, las lecturas se perdían. Ahora, en la pantalla de conteo, se reconoce aunque el cursor esté en otro lado (6 o más dígitos + Enter).
- **Corrección:** si la pistola leía muy seguido, la segunda lectura se descartaba mientras se procesaba la primera. Ahora quedan en fila.
- Pruebas:
  - API: 4 nuevas (88 de 88).
  - `navegador_mapa.js` con `MODO=guia`: marca lo revisado, no suma y la pistola cuenta con el mapa abierto.
  - Las pruebas de "Guía y cuenta" (mapa y AR simulado) fijan ese ajuste.

## 01-12-2026 · Ajuste: desde cuántos minutos es pausa

- Nuevo **Ajustes del conteo** en el menú del administrador: se elige cuántos minutos sin registrar nada se consideran pausa (de 1 a 30, por defecto 5). Lo pidió Bastian.
  - Hasta ese tiempo, el auxiliar está contando (por ejemplo, contando cajas a mano antes de digitar el total). Si pasa más, solo esos minutos cuentan como trabajo y el resto queda como pausa. Ejemplo con 3: 2 min sin registrar = contando; 10 min = 3 contando y 7 de pausa.
  - Antes, toda la espera contaba como pausa. En la simulación del inventario, el reporte mostraba 54 min de pausa cuando las reales eran 27. Ahora, con 5 min, muestra 29.
  - Cada conteo guarda la regla con que se midió: cambiar el ajuste no altera los reportes ya hechos. Los conteos anteriores se siguen leyendo con la regla antigua.
  - Con servidor, lo guarda `api/ajustes.php`: todos lo leen y solo el administrador lo cambia, con registro en la bitácora ("Cambió los ajustes"). Sin servidor, queda en cada tablet y viaja en "Exportar configuración".
  - El reporte y el Excel muestran la regla usada.
- Pruebas: 8 nuevas de la API (84 de 84). La simulación acepta `PAUSA=3` para probar con otro ajuste.

## 01-12-2026 · Simulación del proceso completo de inventario

- Nueva prueba `servidor/tests/simulacion_inventario.js`: simula dos inventarios de punta a punta en la app real, con reloj simulado. Participan la QF (sube el PDF de SPOS, revisa y aprueba), el auxiliar (cuenta con pausas) y un "mundo" ficticio con ventas que siguen ocurriendo mientras se cuenta y pérdidas ocultas.
  - El PDF de SPOS con datos ficticios lo genera `servidor/tests/spos_pdf.py`.
  - Resultado: la QF encontró las 6 diferencias reales y corrigió el error de conteo; no hubo errores en la página.
- **Corrección:** al contar con la cámara, el mapa del rack o el modo AR, sin tocar la pantalla, la app cerraba la sesión por inactividad a los 30 minutos, en medio del conteo. Ahora cada registro del conteo y la cámara abierta cuentan como actividad.
- **Hallazgos para decidir (no se cambiaron):**
  - Cuando el auxiliar cuenta a mano un producto con muchas cajas y después digita el total, pasan más de 5 minutos sin registros. El reporte lo muestra como pausa: en la simulación dio 54 min de pausa cuando las pausas reales fueron 27.
  - Si se cuenta con la farmacia abierta, las ventas hechas durante el conteo aparecen como faltantes. En la simulación fueron 23 % del faltante, y la QF tuvo que explicarlas una por una.

## 01-12-2026 · Modo AR del mapa del rack (beta, Android)

- Nuevo **Modo AR (beta)** dentro del Mapa del rack, solo en tablets Android con ARCore (Chrome). Idea de Bastian: como un visor VR que "escanea el sector".
  - La tablet sigue su posición en el espacio (WebXR): no necesita la foto de lejos. Se toca **Fijar rack** y se pasa la tablet; cada caja queda ubicada en el rack en centímetros y lo revisado se pinta de verde sobre la imagen real.
  - Corrige sola los desvíos de posición al volver a pasar por cajas ya contadas. Si la tablet avisa que perdió el seguimiento, deja de contar hasta reubicarse sobre algo ya contado (con al menos 2 productos distintos), para no duplicar.
  - El botón solo aparece si la tablet lo soporta. Si la sesión falla, avisa y sugiere el mapa con foto. En iPad no existe.
- Pruebas: matemática con cámara simulada (`ar_matematica.js`: 8 cajas idénticas, hasta 3 pasadas, deriva de hasta 6 cm y saltos de hasta 15 cm con aviso, siempre exacto) y la app completa con un **ARCore simulado** (`navegador_ar_simulado.js`: 15 de 16, ninguna de más).
  - **Limitación:** si la posición salta más de ~2,5 cm sin que la tablet lo avise, podría duplicar cajas.
  - **Pendiente:** probarlo en una tablet Android real con ARCore.

## 01-12-2026 · Mapa del rack (prototipo)

- Nuevo botón **Mapa del rack** en el conteo: se saca una **foto de lejos** del rack completo (el mapa) y luego se **pasa la cámara de cerca**. Lo revisado se pinta de verde y cada caja se cuenta **una sola vez por su lugar**: dos cajas iguales en distinto lugar son dos cajas, y volver a pasar por una repisa no suma de nuevo. Al terminar, se confirma y se suma al conteo (bitácora: "Contó con mapa del rack").
  - *Decisión (pedido de Bastian):* la foto de lejos sirve de guía para saber qué parte ya se pasó; los códigos se leen de cerca.
  - *Decisión:* ante la duda, contar de menos y nunca de más. Hay cuatro controles contra ubicar mal una imagen (movimiento creíble, búsqueda guiada, parecido con el mapa y control por códigos).
- Motor nuevo: **OpenCV.js 4.12.0** (`vendor/opencv/`, Apache 2.0, ~11 MB) en un **hilo aparte** (`mapa-worker.js`). Se descarga solo al usar el mapa y queda guardado para trabajar sin internet.
  - *Seguridad:* OpenCV necesita `eval`. No se abrió ese permiso en la página: solo el hilo del mapa lo tiene (cabecera propia en `_headers` y `apache.conf`), y ese hilo no tiene acceso a la página.
  - Las fotos y el video del rack no se guardan ni salen de la tablet.
- Pruebas con racks ficticios (`servidor/tests/mapa_escena.py` y `navegador_mapa.js`, con cámara simulada en la app real): 16 de 16 cajas en la escena normal y en la difícil (8 cajas idénticas seguidas, mapa inclinado y con otra luz), pasando dos veces, sin ninguna caja de más. En el banco de pruebas del motor, al procesar menos imágenes (como si se pasara más rápido) cuenta de menos, nunca de más.
  - **Pendiente:** probarlo con mini-racks y tablets reales (luz, reflejos, velocidad de la tablet).
- **Corrección:** en el conteo por foto, una caja que mostraba su EAN y su DataMatrix contaba 2. Ahora cuenta 1 (cada DataMatrix se une al EAN más cercano del mismo producto).
- En el celular, "Foto" y "Mapa del rack" quedan solo con ícono para que la fila quepa en la pantalla.

## 24-11-2026 · Correcciones de la auditoría (parte 2)

Se corrigió todo lo que quedaba del informe parcial (medios y bajos):

- **Botón atrás y recarga:** el botón atrás del navegador (o el gesto de Android) vuelve a la pantalla anterior en vez de salir de la app, y al recargar se vuelve a la misma pantalla (conteo, reporte, bitácora), si la persona tiene permiso.
- **ABC con costos incompletos:** una desviación sin costo ya no queda al final como C (valía $0). Se marca "sin costo", va primero y cuenta como A; el indicador ABC dice cuántas son.
  - *Decisión:* sin costo no se puede saber cuánto vale, así que la QF la mira primero. Revisar con el negocio si prefieren otra regla.
- **Deshacer** devuelve un producto agregado que se había bajado a 0, y solo queda en la bitácora cuando de verdad deshizo algo.
- **Montos en pesos sin decimales** y con el signo adelante (-$ 76.720); el redondeo es igual para faltantes y sobrantes.
- **Fechas dd-mm-aaaa** también en los nombres por defecto ("Pedido 24-11-2026") y en la fecha del reporte de SPOS.
- La lista de inicio cuenta las desviaciones finales (con lo corregido por la QF), igual que el reporte, también con servidor.
- Con servidor, los botones "Cargar ejemplo" piden confirmar (crean datos ficticios en la base real).
- Inicio no se muestra antes de entrar; "Nuevo pedido" y "Nuevo inventario" no hacen nada sin sesión.
- Eliminar un documento muestra su nombre y estado y avisa que no se puede deshacer; si está aprobado pide escribir ELIMINAR. Eliminar usuario muestra sus datos y el botón tiene nombre para lectores de pantalla.
- Al auxiliar, los productos agregados se muestran con estilo neutro (sin ícono de alerta que delate un lote distinto).
- "Unidades por escaneo" solo acepta enteros.
- El escáner explica que para sumar otra caja igual hay que sacar el código del recuadro.
- Los botones de subir archivo y "Foto" se pueden usar con el teclado (Tab y Enter).
- Textos: "la QF" en toda la app; el reporte de un pedido se llama "Diferencias del pedido"; a la QF se le pide al administrador cargar costos o maestro (no se le dice que lo haga ella).
- Diseño: Roboto con todos los pesos usados (600 y 800), botones con Roboto, nombre completo en la vista previa del pedido, acciones de usuarios alineadas, 5 indicadores del maestro en una fila, barra inferior del ancho del contenido en escritorio, columnas de la bitácora más legibles, CSS duplicado o sin uso eliminado.
- Encabezado del reporte sin "· —" al final; duración calculada con los tramos.

**Pruebas:** 76 en `smoke_api.sh` y 23 en `navegador_auditoria.js`.

**Sin cambiar (decisión pendiente):** el nombre "Revisión de Pedidos" de la marca, aunque la mitad del uso es inventario.

## 24-11-2026 · Correcciones de la auditoría (parte 1)

Se corrigieron los errores críticos y altos del informe parcial de auditoría (7 de 30 agentes) y varios medios.

**El servidor ahora hace cumplir el proceso** (antes confiaba en lo que mandaba la app):
- Un documento nuevo nace siempre abierto, sin conteo, sin revisiones ni aprobación, aunque la API reciba otra cosa. Antes una QF podía crear un inventario ya "aprobado".
- Aprobar exige que no quede nada por revisar **y** una observación general de cierre, para todos los roles (también el administrador). La fecha de aprobación, la de fin del conteo y la de inicio de la revisión las pone el servidor; la de inicio de la revisión se guarda una sola vez.
- **Reabrir borra la aprobación, la observación del cierre y las revisiones**: al volver a cerrar, la QF revisa de nuevo. La QF reabre mientras no esté aprobado; el administrador también después. La app avisa antes ("Anular aprobación y reabrir").
- "Contó" queda a nombre de quien registró el conteo (último tramo), no de quien lo cerró; si lo cierra otra persona queda como `cerradoPor`.
- **Sucursal obligatoria con servidor**: QF y auxiliar deben tener sucursal, y todo pedido o inventario también. Un usuario sin sucursal no ve nada y un documento sin sucursal solo lo ve el administrador (antes ambos veían o quedaban visibles para todas las sucursales).
- El auxiliar ya no recibe los vencimientos leídos ni la observación del cierre; lo que envía no borra los vencimientos guardados.
- La QF ve en la bitácora solo lo de su sucursal (sus documentos y personas), no los inicios de sesión de otras.
- Tras aprobar no se pueden cambiar las evidencias.
- Cambiar la propia contraseña cierra las otras sesiones de esa persona.
- Con la sesión vencida, un cambio responde 401 (no 403) y trae un token nuevo; la app vuelve a pedir entrar sin recargar.
- Las revisiones pendientes se cuentan igual que en la app (sin truncar decimales).

**Conteo, sesión y varias tablets (app):**
- "Ver diferencias" de la QF ya **no cierra el conteo** del auxiliar: ofrece "Ver avance" (sin cerrar) o "Cerrar el conteo". En el avance no se puede revisar, sortear ni aprobar.
- **Dos tablets en el mismo documento ya no pierden registros**: si otra guardó antes, se une lo de ambas (lo que sumó cada una) y se vuelve a guardar. Si el conteo se cerró en otra tablet, se avisa.
- Lo pendiente de guardar queda copiado en el equipo: sobrevive a recargar, a la sesión vencida o a la falta de señal, y se guarda al volver a entrar (la misma persona). Al minimizar la app se guarda de inmediato.
- La bitácora pendiente de una persona ya no se registra a nombre de la siguiente que entra en la tablet.
- Con servidor y sin señal al abrir, la app avisa "Sin conexión con el servidor" en vez de pasar al modo sin servidor y pedir crear otro administrador.
- Al cerrar sesión se borra de la página lo que veía la persona anterior (reporte, listas).
- Sin servidor, la sesión guardada vence a los 30 minutos sin uso, igual que con servidor.
- Aprobar, cerrar y reabrir esperan la confirmación del servidor; si la rechaza, la tablet no queda "aprobada".

**Cálculos e importación:**
- El Excel se lee con sus números reales (no con el texto con formato): un costo con decimales ya no se multiplica por 1.000. Se leen bien la notación científica, los negativos entre paréntesis y "0,125".
- Un producto que llegó con otro lote se valoriza con el costo del producto del pedido (antes valía $0) y su vencimiento se guarda igual.
- El tiempo del conteo muestra como pausa el tiempo sin registros antes del cierre.
- Porcentajes: no muestran 100 % si falta algo.

**Otros:** observación obligatoria en cada revisión de producto; doble clic ya no crea documentos duplicados; el auxiliar no ve vencimientos en "varios lotes"; fechas inválidas muestran "—" en vez de romper el inicio; "Pedido aprobado" ya no dice "Inventario aprobado"; error de cámara en español; plural "1 producto"; la revisión aleatoria no ofrece grupos sin productos.

**Pruebas:** 22 pruebas nuevas en `smoke_api.sh` (75 en total) y una prueba de navegador nueva, `servidor/tests/navegador_auditoria.js` (17 comprobaciones con dos tablets, sesión vencida, bitácora, sin señal y reabrir).

**Pendiente de la auditoría:** los 23 agentes que no alcanzaron a correr (ver parte 2 para el resto).

## 20-11-2026 · Tiempo del conteo más claro

- La tarjeta **Tiempo del conteo** del reporte muestra: horario (con fecha), tiempo total, tiempo **contando** con el % del total, tiempo **en pausa** con cuántas pausas, y el **ritmo** (registros por minuto contando).
- La barra muestra tramos y pausas proporcionales al tiempo, con su duración escrita y la hora de inicio y fin.
- Debajo, una lista en orden con cada tramo y cada pausa (horario, duración, registros y quién), y se marca **la pausa más larga**.
- En el celular, la barra queda sin textos (no caben) y la lista se apila.

## 20-11-2026 · Corrección: costos con separador de miles

- Un Excel con costos con formato de moneda (por ejemplo "$ 3,990") se leía como **3,99** en vez de 3.990, y el reporte mostraba montos mil veces menores. Ahora un número con un solo separador seguido de exactamente 3 dígitos ("3.990", "3,990") o con separadores repetidos ("1.250.000") se lee como miles; "2,5" y "3.99" siguen siendo decimales.
- Se detectó al grabar la guía con el maestro de `ejemplos/`. Se agregó la prueba correspondiente.

## 20-11-2026 · Contar por foto (varios códigos a la vez)

- El botón **Foto** del conteo ahora lee **todos los códigos de una foto** (hasta 120). Si hay más de uno, muestra cuántas cajas de cada producto encontró y los códigos que no están en la lista (esos no se suman). Al tocar **Sumar al conteo** se registran todas; respeta "Unidades por escaneo". Queda en la bitácora ("Contó desde foto").
  - *Decisión:* cuenta cajas con código visible, no adivina cajas tapadas; por eso pide revisar antes de sumar.
- Probado con una foto de 9 etiquetas (5 Cefalmin, 3 Naproxeno, 1 desconocida): detectó las 9 y sumó bien.

## 20-11-2026 · Naproxeno (EAN 7800007176394)

- Se agrega **Naproxeno comprimidos** (EAN 7800007176394) al ejemplo de la app (maestro, inventario con 15 en el sistema y pedido con lote NX2501), a las planillas de `ejemplos/`, a la hoja de códigos para imprimir y a la página de prueba de cámara (que ahora cuenta cada producto por separado y muestra cualquier otro código leído).
  - Código confirmado con la **cámara del teléfono sobre una caja real**: **7800007176394** (el entregado a mano tenía 12 dígitos; faltaba un 0 en el medio).

## 20-11-2026 · Página de prueba de cámara (Cefalmin)

- Nueva `prueba-camara.html`: sin usuarios ni datos guardados. Abre la cámara y dice al tiro si leyó Cefalmin (EAN 7800038041210), en cuánto tiempo, y si leyó otro código. También acepta foto y DataMatrix GS1. Sirve para comprobar que la cámara de cada teléfono lee bien antes de usar la app.

## 20-11-2026 · Botón "Cargar ejemplo con Cefalmin"

- En la app real, con la lista vacía, el administrador puede cargar con un toque el maestro con costos, un inventario de CL0099 CENTRO y un pedido de ejemplo (Cefalmin con EAN real). Funciona con y sin servidor.

## 20-11-2026 · Limpieza antes de hacer público el repositorio

- Se reemplazaron las menciones a sucursales reales y a códigos de productos reales (en ejemplos de texto, pruebas y README) por datos ficticios (CL0099 CENTRO, etc.).
  - *Motivo:* el repositorio pasa a ser público para publicarlo con GitHub Pages (cámara en vivo con https). Se revisó todo el historial: nunca se subieron el reporte real ni el maestro real.

## 20-11-2026 · Planillas de ejemplo con Cefalmin (EAN real 7800038041210)

- Nueva carpeta `ejemplos/`: maestro, inventario (PDF formato SPOS y Excel), pedido (Excel y CSV) y hoja de códigos para imprimir.
- La demo usa el EAN real de Cefalmin, para poder escanear una caja real.
- Verificado: la app carga las cuatro planillas, y los 10 códigos de la hoja impresa se leen (incluido el DataMatrix con lote y vencimiento).

## 20-11-2026 · Demo: entrar con un toque y datos de ejemplo

- En la demo (solo con `REVISION_DEMO`), la pantalla de ingreso tiene botones **Administrador**, **QF** y **Auxiliar** para entrar con un toque.
- La demo trae listos un **maestro con costos**, un **inventario de CL0099 CENTRO** (9 productos, incluido Cefalmin) y un **pedido que llega** (con lotes y vencimientos). Los códigos EAN son válidos, para poder imprimirlos y escanearlos.
- El botón "Cargar pedido de ejemplo" de la app normal no cambia.

## 20-11-2026 · Publicación en Cloudflare Pages

- Nuevo `servidor/publicar-estatico.sh`: arma `_site` solo con los archivos de la app. Lo usan GitHub Pages y Cloudflare Pages.
- Nuevo `_headers`: cabeceras de seguridad y tipo `application/wasm` en Cloudflare.
  - *Motivo:* el repositorio es privado y GitHub Pages no se puede usar sin plan pago; Cloudflare Pages sí publica desde repositorios privados gratis. Pasos en `DEPLOY.md`.

## 20-11-2026 · Prueba con Cefalmin y ajuste de la cámara

- Prueba de punta a punta en el servidor con un producto Cefalmin de ejemplo (cámara en vivo, foto de DataMatrix, revisión y cierre de la QF): todo correcto.
- **Corrección:** al escanear con la cámara abierta, la pantalla bajaba hasta el producto contado y la cámara quedaba tapada bajo la barra superior. Ahora, con la cámara abierta, la pantalla no se mueve: el producto se marca y el aviso dice cuál fue.

## 17-11-2026 · Escáner nuevo: ZXing-C++ (WebAssembly)

- El escáner usa **zxing-wasm 3.1.5** (ZXing-C++) en lugar de html5-qrcode 2.3.8.
  - *Motivo:* html5-qrcode usa un ZXing antiguo en JavaScript que lee mal los DataMatrix y en iPhone no tiene alternativa. En 20 imágenes difíciles, el nuevo leyó 20 y el anterior 12.
  - *Decisión:* el lector va **incluido en la app** (`vendor/zxing/`, ~1 MB, verificado contra npm) para funcionar sin internet y no depender de un CDN.
- Cámara propia: alta resolución, lectura de la zona del recuadro, enfoque continuo y linterna.
- Un código cuenta **una vez mientras siga a la vista** (antes se repetía cada 1,5 s si la cámara se quedaba quieta sobre el código).
- Nuevo botón **Foto**: lee el código desde una foto si la cámara en vivo no está disponible.
- Apache entrega los `.wasm` con su tipo correcto; se quitó `unpkg.com` de la política de seguridad (ya no se usa).
- Ojo: los códigos de los archivos de ejemplo (`ejemplo-pedido.csv`, maestro de ejemplo) no tienen dígito verificador válido; sirven para escribir, pero no existen como códigos impresos reales.

## 17-11-2026 · Cierre con fecha de inicio, término y observación general

- Al **aprobar**, la QF escribe una **observación general del cierre** (obligatoria; puede ser "Sin observaciones").
  - *Decisión:* obligatoria, para que todo cierre deje constancia.
- El reporte muestra arriba: **inicio** del inventario (fecha y hora en que se empezó a contar), **término** (fecha y hora de aprobación), **quién cerró** y la observación. También en el Excel y en la bitácora.
- El servidor guarda la observación solo si viene de la QF o del administrador, y la recorta a 1000 caracteres.

## 17-11-2026 · Tiempos del proceso completo

- El reporte muestra **Tiempos del proceso**: PDF (o pedido) cargado → inicio del conteo → fin del conteo → inicio de la revisión de la QF → aprobado, con la espera o duración entre cada hito y el **total**. Lo pendiente se ve "en curso".
- Se guarda la hora en que la QF abre el reporte por primera vez (`revisionIni`) y queda en la bitácora ("Inició la revisión del conteo"). El servidor solo deja guardarla a la QF o al administrador.
- También va al Excel (hoja Resumen).
- Duraciones de 1 hora o más se muestran como "1 h" o "1 h 15 min".

## 17-11-2026 · Tiempo del conteo con tramos y pausas; "reporte de inventario"

- El reporte de la QF muestra el **tiempo del conteo**: inicio, fin, tiempo total, tiempo contando, cuántas **pausas** hubo y cuánto duró cada **tramo** (ej. 10 min, pausa, 4 min, pausa, 30 min), con una línea de tiempo.
  - *Decisión:* es pausa cuando pasan más de **5 minutos** sin registrar nada (`PAUSA_MIN`, se puede ajustar).
  - Va también al Excel (hoja "Tiempo del conteo") y a la bitácora ("Retomó el conteo tras una pausa").
- Los textos dicen **"reporte de inventario"** de SPOS en vez de "reporte de existencias" (pedido de Bastian).
- Las horas de los tramos se muestran en formato de 24 horas.

## 16-11-2026 · La QF carga el inventario desde SPOS

- La **QF** crea el inventario subiendo el reporte de inventario en PDF que descarga de **SPOS**. Antes lo hacía solo el administrador.
  - *Decisión de Bastian:* el inventario lo inicia la QF de la sucursal; el administrador queda para la configuración y los pedidos.
- La QF solo puede cargar reportes de **su sucursal**: la app y el servidor lo validan comparando el código (ej. CL0007), sin importar mayúsculas ni espacios.
- La QF puede **eliminar un inventario mal cargado** mientras nadie haya empezado a contar. El auxiliar nunca puede eliminar. Todo queda en la bitácora.
- Nuevas pruebas: 7 en la API (permisos de crear y eliminar) y una prueba de navegador del flujo completo.

## 16-11-2026 · Corrección: escaneo de DataMatrix en inventarios

- Al escanear una caja con DataMatrix (trae lote) en un inventario, el producto quedaba como "Lote distinto" y sin contar, porque los inventarios no tienen lote cargado. Ahora, si el producto no tiene lote en el documento, se cuenta normal.
- El auxiliar ya no ve el motivo "Lote distinto al enviado" en los productos que agrega (conteo a ciegas). El QF y el administrador sí lo ven.
- Se detectó al grabar la guía en video con la app real.
- El auxiliar ya no ve el precio de los productos en la lista del pedido (modo sin servidor; con servidor ya se quitaba).
- El vencimiento de cada producto se muestra en formato dd-mm-aaaa.
- **Vencimiento solo para la QF (auditora):** al auxiliar ya no se le avisa ni se le muestran vencimientos, y el servidor no se los envía. La fecha leída del código se guarda igual y la QF la ve en el reporte y el Excel.
  - *Decisión de Bastian:* el vencimiento es tarea de auditoría de la QF, no del conteo.
- En inventarios, el aviso al escanear ya no dice "lote verificado" cuando el producto no tiene lote contra el cual comparar.

## 16-11-2026 · Versión 1.0: servidor, vencimiento, privacidad y rendimiento

- **Modo con servidor (PHP + MySQL en Google Cloud).** Usuarios, documentos, fotos y bitácora quedan centralizados. Los permisos los valida el servidor, no solo la app.
  - *Decisión:* la app detecta sola si hay servidor. Así se mantiene la demo sin servidor y el código es uno solo.
  - *Decisión:* el auxiliar nunca recibe cantidades ni costos; el servidor los quita antes de enviar.
  - *Decisión:* la bitácora es de solo inserción (permisos de la base y triggers) y está encadenada con SHA-256. El usuario, la IP y el equipo los pone el servidor.
- **Alerta de vencimiento:** al escanear un código que trae vencimiento, si faltan 90 días o menos, avisa y queda en el reporte y en el Excel.
- **Privacidad (Ley 21.719):** aviso en el inicio de sesión, política de privacidad en el menú (plantilla, **revisar con abogado**) y exportación de los datos de un usuario.
- **Rendimiento con inventarios grandes:** la lista de conteo y el reporte se dibujan por tandas. En una tablet de gama media, abrir un conteo de 1.219 productos bajó de 3,2 s a 0,2 s, y el reporte de 1,8 s a 0,4 s. La lista de documentos es liviana (solo resumen) y la bitácora se filtra y pagina en el servidor.
- **Documentación de traspaso:** `CLAUDE.md`, `ARQUITECTURA.md`, `BASE_DE_DATOS.md`, `DEPLOY.md`, `ACCESOS.md` y este archivo.

## Revisión del QF y bitácora

- El QF revisa **todas** las desviaciones (cantidad correcta o corregida, más observación) y la app mide el tiempo por producto.
- Revisión aleatoria por estrato (caros, medios o baratos) y buscador en el reporte.
- **Aprobar** se bloquea si queda algo pendiente.
- Bitácora de todo: sesiones, documentos, cantidades, revisiones, filtros, exportaciones y aprobaciones, con verificación de integridad.

## Roles QF y auxiliar

- Conteo a ciegas para el auxiliar: sin totales y sin decir si está bien o mal.
- Reporte de desviaciones en orden ABC (80 / 15 / 5 % del valor).

## Inventarios, maestro y usuarios

- Módulo de inventario a partir del reporte de inventario en PDF y del maestro de materiales en Excel.
- Inicio de sesión con usuario y contraseña.

## Carga de pedidos y evidencia

- Carga desde Excel, CSV, Word, PDF y foto (OCR), con todo lo leído marcado para revisar.
- Evidencia por producto: motivo, nota y fotos.

## Diseño

- Estilo "Ejecutivo/Marino" elegido por Bastian: botones redondos, solo tema claro, Roboto y desplegables propios.
  - *Decisión:* se descartó el estilo bento porque no se veía profesional.

## Primera versión

- Conteo con buscador y cámara (códigos de barras y DataMatrix GS1 con lote).
- Reporte de diferencias "contado vs. debería ser" y exportación a Excel.
