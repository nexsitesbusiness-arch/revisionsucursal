# Despliegue

La app funciona de dos formas:

| Modo | Dónde vive la información | Para qué |
|---|---|---|
| **Sin servidor** (GitHub Pages o demo) | En cada tablet (navegador) | Probar, o una sucursal sola |
| **Con servidor** (Google Cloud) | En la base de datos central | Uso real: varias sucursales, la central ve todo, bitácora inalterable |

La app detecta sola si hay servidor (`api/estado.php`). No hay que cambiar nada en el código.

## 1. Sin servidor: GitHub Pages

1. En GitHub: **Settings → Pages → Source: GitHub Actions**.
2. Cada cambio en la **rama principal** del repositorio publica la app en `https://<usuario>.github.io/revisionsucursal/`, si pasan las pruebas. Hoy la rama principal es `ccr-0c4907b3-s710t3` (la que GitHub muestra por defecto); También se publica con cada cambio en `main` (`.github/workflows/pages.yml`).
3. La demo muestra arriba un aviso fijo: es para probar, sin respaldo ni control central. **No ingresar datos reales** (maestro, reportes de SPOS, guías).

## 1b. Sin servidor: Cloudflare Pages (sirve con repositorio privado, gratis)

1. En Cloudflare: **Workers & Pages → Create → Pages → Connect to Git** y autoriza el repositorio `revisionsucursal` (puede ser privado).
2. Configuración de compilación:
   - **Production branch:** la rama principal del repositorio (hoy `ccr-0c4907b3-s710t3`)
   - **Framework preset:** None
   - **Build command:** `bash servidor/publicar-estatico.sh`
   - **Build output directory:** `_site`
3. **Save and Deploy.** Queda en `https://<nombre-del-proyecto>.pages.dev` y se republica sola con cada cambio en esa rama.

El script `servidor/publicar-estatico.sh` copia solo los archivos de la app (sin PHP, SQL, pruebas ni documentación). `_headers` agrega las cabeceras de seguridad y el tipo correcto del lector `.wasm`.

## 2. Con servidor: Google Cloud (Cloud Run + Cloud SQL)

Requisitos: proyecto de Google Cloud con facturación, `gcloud` instalado y la región `southamerica-west1` (Santiago).

### 2.1 Base de datos (Cloud SQL para MySQL 8)

```bash
# Acceso privado a servicios en la red (una vez por proyecto; lo pide Cloud SQL con IP privada)
gcloud compute addresses create google-managed-services-default --global --purpose=VPC_PEERING --prefix-length=16 --network=default
gcloud services vpc-peerings connect --service=servicenetworking.googleapis.com --ranges=google-managed-services-default --network=default
gcloud sql instances create revision-db --database-version=MYSQL_8_0 --region=southamerica-west1 --tier=db-g1-small \
  --no-assign-ip --network=default --deletion-protection
gcloud sql databases create revision --instance=revision-db --charset=utf8mb4 --collation=utf8mb4_unicode_ci
```

`--deletion-protection` evita borrar la instancia por error (hay que quitarla a propósito antes). *Estos comandos siguen la documentación de Google; no se probaron contra un proyecto real.*

Crear las tablas y el usuario de la app (desde Cloud Shell con `gcloud sql connect revision-db --user=root`):

1. Ejecutar `servidor/sql/01_esquema.sql` en la base `revision`.
2. Ejecutar `servidor/sql/04_fase2.sql` (tramos archivados de la bitácora y su regla de borrado). Usa `DELIMITER`, así que va con el cliente `mysql`.
3. Editar `servidor/sql/02_usuario_app.sql`, cambiar `CAMBIAR_CLAVE` por una clave larga y aleatoria, y ejecutarlo. **No guardar esa clave en el repositorio.**
   - El usuario se crea como `'revision_app'@'%'`. Con Cloud Run la conexión entra por el conector de Cloud SQL: después de la primera conexión, revisar en Cloud Shell con `SELECT user, host FROM mysql.user;` y `SHOW PROCESSLIST;` desde dónde llega, y si se quiere, acotar el host del usuario a ese origen. Con IP privada y sin IP pública, la base ya no es alcanzable desde internet.

**Si la base ya existía (actualizar a la versión de diciembre de 2026, "Fase 1"):** antes de publicar el código nuevo, ejecutar `servidor/sql/03_fase1.sql` (crea `documentos_eliminados` y `limites`) y los dos permisos que trae comentados al inicio (`GRANT SELECT, INSERT ON documentos_eliminados` y `GRANT SELECT, INSERT, UPDATE, DELETE ON limites`). Es solo agregar: no cambia ni borra nada. Sin esas tablas, eliminar un documento y los topes de frecuencia responden error 500.

**Actualizar a la "Fase 2" (sello y conservación de la bitácora):** después de un respaldo, ejecutar `servidor/sql/04_fase2.sql` con el cliente `mysql` y el usuario administrador, y luego `GRANT SELECT ON revision.bitacora_tramos TO 'revision_app'@'%';`. Crea la tabla `bitacora_tramos` y cambia el trigger que impide borrar la bitácora: sigue sin poder borrarse nada, salvo un tramo ya archivado y verificado por `servidor/depurar.php` (ver 2.8). No toca los registros existentes. **Sin este paso, la verificación de la bitácora responde error 500.**

La IP privada (`--no-assign-ip`) evita que la base quede expuesta a internet.

### 2.2 Clave en Secret Manager

```bash
printf '%s' 'LA_CLAVE_DEL_PASO_ANTERIOR' | gcloud secrets create revision-db-pass --data-file=-
```

### 2.3 Publicar en Cloud Run

Primero, una **cuenta de servicio propia** con solo lo que necesita (no la cuenta por defecto de Compute, que tiene permisos de editor sobre todo el proyecto):

```bash
gcloud iam service-accounts create revision-run --display-name="App revisión (Cloud Run)"
SA=revision-run@PROYECTO.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding PROYECTO --member=serviceAccount:$SA --role=roles/cloudsql.client
gcloud secrets add-iam-policy-binding revision-db-pass --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
```

Luego publicar con esa cuenta:

```bash
gcloud run deploy revision --source . --region=southamerica-west1 \
  --service-account=$SA \
  --add-cloudsql-instances=PROYECTO:southamerica-west1:revision-db \
  --network=default --subnet=default --vpc-egress=private-ranges-only \
  --set-env-vars=DB_SOCKET=/cloudsql/PROYECTO:southamerica-west1:revision-db,DB_NAME=revision,DB_USER=revision_app \
  --set-secrets=DB_PASS=revision-db-pass:latest,SETUP_TOKEN=revision-setup-token:latest \
  --allow-unauthenticated --min-instances=0 --max-instances=4
```

- `--network/--subnet/--vpc-egress` (salida directa a la VPC) dejan que Cloud Run llegue a la base por su IP privada.
- `SETUP_TOKEN` es la **clave de instalación**: mientras no exista el primer administrador, solo quien la conoce puede crearlo (así nadie se adelanta al abrir la URL pública). Crearla antes del primer despliegue: `openssl rand -hex 24 | tr -d '\n' | gcloud secrets create revision-setup-token --data-file=-`, dar acceso a la cuenta de servicio igual que con `revision-db-pass` y leerla una vez con `gcloud secrets versions access latest --secret=revision-setup-token` para crear el administrador. Sin `SETUP_TOKEN`, o con menos de 16 caracteres, no se pide (solo para pruebas locales): usar siempre la generada con `openssl rand -hex 24`.
- La imagen solo copia los archivos de la app (`.dockerignore` es una lista de lo permitido); un archivo dejado por error en la carpeta no se publica. Los archivos quedan de `root`, solo lectura para Apache.

`--allow-unauthenticated` permite abrir la app desde las tablets; el acceso a los datos lo controla el inicio de sesión de la app. `--max-instances` también limita el gasto si alguien satura la app.

La app ya trae sus propios topes (ver 2.6). **Recomendado para producción, con costo mensual:** poner delante un balanceador HTTPS externo con **Cloud Armor**:

1. Crear el balanceador con un NEG sin servidor que apunte al servicio `revision` (consola: *Network services → Load balancing → Create → Application Load Balancer (HTTP/S)*).
2. En Cloud Armor, una política con regla de tope por IP (por ejemplo, `rate-based-ban` de 300 solicitudes por minuto) y las reglas preconfiguradas de OWASP en modo vista previa primero.
3. Cerrar la URL directa de Cloud Run para que solo se entre por el balanceador:
   `gcloud run services update revision --region=southamerica-west1 --ingress=internal-and-cloud-load-balancing`
4. **La IP cambia de origen:** con el balanceador, la petición llega desde redes de Google (`35.191.0.0/16` y `130.211.0.0/22`). Agregarlas en `servidor/apache.conf` (`RemoteIPInternalProxy 169.254.0.0/16 35.191.0.0/16 130.211.0.0/22`), publicar de nuevo y revisar la IP en la bitácora (2.4).

### 2.4 Primera vez

Abrir la URL de Cloud Run: la app pide **crear el administrador** y la **clave de instalación** (`SETUP_TOKEN`, ver 2.3). Después, desde el menú de usuario: **Usuarios**, **Maestro de productos** y **Subir costos**.

**Revisar la IP en la bitácora (después de cada cambio de `apache.conf`):** entrar desde una tablet y abrir la bitácora. En "Inicio de sesión", la IP debe ser la pública de la sucursal, no una `169.254.…`.

- Si aparece `169.254.…` (o cualquier IP interna de Google), el balanceador usa otra red: agregarla en `RemoteIPInternalProxy` de `servidor/apache.conf`.
- Mientras tanto, se desactivan solos el bloqueo por IP y el tope de 120 intentos por minuto (para no bloquear a todos). Siguen activos el bloqueo por usuario y el tope por cuenta.
- La configuración solo confía en el balanceador: una IP escrita a mano en `X-Forwarded-For` se ignora (probado con Apache 2.4 y `mod_remoteip`).

### 2.5 Respaldos

```bash
gcloud sql instances patch revision-db --backup-start-time=03:00 --enable-point-in-time-recovery --retained-backups-count=30
```

- **Objetivo propuesto (a confirmar por la empresa):** perder como máximo 5 minutos de datos (RPO, lo da la recuperación a un momento dado) y volver a funcionar en menos de 4 horas (RTO). Mientras tanto, las tablets cuentan sin conexión (conteo de contingencia). **Probar una restauración** en una instancia aparte al menos una vez al año y anotar cuánto tardó: un respaldo que nunca se restauró no está probado.
- **Copia fuera de la instancia:** los respaldos automáticos se borran si se elimina la instancia (por eso `--deletion-protection`). Para una copia independiente, exportar una vez al mes a un bucket con retención: `gcloud sql export sql revision-db gs://BUCKET-RESPALDOS/revision-$(date +%Y%m).sql.gz --database=revision`.

- **Los respaldos son confidenciales:** traen los hashes de las contraseñas, las sesiones abiertas y todos los documentos. Guardarlos solo en buckets con acceso restringido. Para una copia manual (`mysqldump`), dejar fuera las sesiones: `--ignore-table=revision.sesiones` (al restaurar, todos vuelven a iniciar sesión).
- **Restaurar un volcado en Cloud SQL:** `mysqldump --triggers` escribe `DEFINER=root@localhost` en los triggers de la bitácora y Cloud SQL puede rechazarlo. Quitarlo antes de importar: `sed -E 's/DEFINER=`[^`]+`@`[^`]+`//g' respaldo.sql > respaldo-sin-definer.sql`, y después revisar que los triggers existan (`SHOW TRIGGERS LIKE 'bitacora';`). Con la restauración desde la consola (respaldo automático) no hace falta.

**Recuperar un documento eliminado:** al eliminar, el servidor guarda una copia completa en `documentos_eliminados` (la app no puede borrarla) y las fotos quedan en `evidencias`. Para devolverlo, desde Cloud Shell con un usuario administrador de la base (no el de la app):

```sql
SELECT n, id, nombre, sucursal, eliminado_por, FROM_UNIXTIME(eliminado_en_ms/1000) FROM documentos_eliminados ORDER BY n DESC LIMIT 20;
INSERT INTO documentos (id, tipo, nombre, sucursal, estado, datos, resumen, creado_en)
  SELECT id, tipo, nombre, sucursal, estado, datos, NULL, NOW() FROM documentos_eliminados WHERE n = NUMERO;
```

Con el resumen en `NULL`, la lista lo calcula desde los datos del documento. Anotar en la bitácora (desde la app, como administrador) que se recuperó y por qué.

### 2.6 Topes que trae la app

| Qué | Tope | Respuesta |
|---|---|---|
| Tamaño de una solicitud | 2 MB (documentos 16 MB, maestro 30 MB) | 413 |
| Documento o maestro guardado | `max_allowed_packet` de la base menos 1 MB (64 MB en MySQL 8 de Cloud SQL; 16 MB en MariaDB local). No bajarlo de 32 MB en producción | 413 (la tablet conserva lo contado) |
| Cantidades | entre 0 y 10.000.000; la tablet avisa si se pasa (el servidor guarda lo mismo que ve la tablet) | — |
| Exportar la bitácora | por páginas de 5.000; hasta 300.000 registros por archivo (con filtro de fechas para más) | — |
| Guardar documentos | 600 por minuto por persona | 429 (la tablet guarda y reintenta sola) |
| Fotos de evidencia | 200 por minuto por persona; 150 fotos y 250 MB por documento | 429 / 413 |
| Bitácora desde la tablet | 10.000 eventos por hora por persona | 429 (la tablet reintenta) |
| Guía de despacho (Acepta) | 30 por minuto por persona | 429 |
| Inicio de sesión | 120 por minuto por equipo (o red IPv6 /64), solo si la IP es la del cliente; más los bloqueos por cuenta y por equipo | 429 |
| Contraseñas | 8 caracteres o más, no las comunes, distinta de la actual; se guardan con Argon2id | 400 |
| Sesión | se cierra a los 30 min sin uso y a las 14 horas de haber entrado | 401 |

Los excesos quedan una vez en la bitácora ("Demasiadas solicitudes"). Las visitas sin iniciar sesión no crean filas en `sesiones`.

**Al publicar esta versión todos vuelven a iniciar sesión una vez:** el id de sesión ahora se guarda como hash en la base (quien lea la tabla o un respaldo no puede usar las sesiones), así que las sesiones abiertas antes dejan de valer.

Las **fotos de evidencia** se guardan sin metadatos (ubicación GPS, modelo del equipo, fecha): el servidor los quita sin volver a comprimir la imagen.

Los errores del servidor responden con un **número de referencia** ("Referencia: …"). En los registros de Cloud Run (Logging), buscar `ref=ESE_NUMERO`: ahí está el usuario, la ruta y el detalle.

### 2.7 Sello diario de la bitácora (recomendado)

La bitácora está encadenada (cada registro lleva el hash del anterior): si alguien cambia un registro, la verificación lo detecta. Pero alguien con acceso directo a la base podría **borrar los últimos registros** o **rehacer toda la cadena** y la verificación no lo notaría. Para eso está el **sello**: el número y el hash del último registro, guardado afuera, donde nadie lo pueda cambiar.

1. Un bucket con **retención bloqueada** (nadie, ni el dueño del proyecto, puede borrar ni cambiar un objeto antes del plazo):
   ```bash
   gcloud storage buckets create gs://BUCKET-SELLOS --location=southamerica-west1 --uniform-bucket-level-access --retention-period=730d
   gcloud storage buckets add-iam-policy-binding gs://BUCKET-SELLOS --member=serviceAccount:$SA --role=roles/storage.objectCreator
   # Cuando esté probado (NO se puede deshacer):
   gcloud storage buckets update gs://BUCKET-SELLOS --lock-retention-period
   ```
   La cuenta de servicio solo puede **crear** objetos ahí (no leer, borrar ni reemplazar).
2. Una clave para la tarea diaria: `openssl rand -hex 32 | tr -d '\n' | gcloud secrets create revision-sello-token --data-file=-` y dar acceso a la cuenta de servicio.
3. Publicar con `--update-env-vars=SELLO_BUCKET=BUCKET-SELLOS --update-secrets=SELLO_TOKEN=revision-sello-token:latest`. Sin estas variables, `api/sellar.php` no existe (404).
4. La tarea diaria (Cloud Scheduler) llama a `api/sellar.php` con la clave en el encabezado:
   ```bash
   gcloud scheduler jobs create http revision-sello --location=southamerica-west1 --schedule="50 23 * * *" --time-zone=America/Santiago \
     --uri=https://URL-DE-LA-APP/api/sellar.php --http-method=POST --headers=X-Sello-Token=LA_CLAVE_DEL_PASO_2
   ```
   (La clave queda en la configuración de la tarea: solo deben ver Cloud Scheduler quienes administran el proyecto.)
   Cada sello queda como `sellos/AAAA-MM-DD_HHMMSS_nN.json` y en la bitácora ("Servidor: sello de la bitácora publicado").
5. **Verificar:** en la app, **Bitácora → Sello → Verificar con estos sellos** y elegir uno o varios sellos descargados del bucket. Si alguno no coincide, la app dice si se borraron los últimos registros o si la cadena fue reescrita. El administrador también puede **Descargar sello actual** y guardarlo por su cuenta (por ejemplo, enviarlo por correo a la gerencia).

### 2.8 Conservación: 2 años (bitácora por tramos)

La política de privacidad dice que la bitácora se conserva 2 años. Como la bitácora no se puede borrar ni cambiar, lo más antiguo se **archiva por tramos**: `servidor/depurar.php` escribe los registros del tramo en un archivo (con sus hash), revisa que la cadena esté sana, sube el archivo al bucket y recién entonces los borra de la base. La verificación de la app sigue la cadena desde el último tramo (`bitacora_tramos` guarda el primer y último número, los hash y la huella del archivo).

1. Un usuario de base **solo para esto** (no el de la app), con una clave en Secret Manager (`revision-depurar-pass`):
   ```sql
   CREATE USER 'revision_depurar'@'%' IDENTIFIED BY 'CLAVE_LARGA';
   GRANT SELECT, INSERT, DELETE ON revision.bitacora TO 'revision_depurar'@'%';
   GRANT SELECT, INSERT ON revision.bitacora_tramos TO 'revision_depurar'@'%';
   GRANT SELECT, DELETE ON revision.documentos_eliminados TO 'revision_depurar'@'%';
   GRANT SELECT, DELETE ON revision.evidencias TO 'revision_depurar'@'%';
   GRANT SELECT, DELETE ON revision.documentos TO 'revision_depurar'@'%';
   GRANT SELECT, UPDATE ON revision.usuarios TO 'revision_depurar'@'%';
   GRANT SELECT, DELETE ON revision.sesiones TO 'revision_depurar'@'%';
   GRANT SELECT, DELETE ON revision.limites TO 'revision_depurar'@'%';
   GRANT SELECT, DELETE ON revision.intentos_login TO 'revision_depurar'@'%';
   ```
   Aun con `DELETE`, el trigger solo deja borrar registros de un tramo ya archivado, con más de 700 días, y si el script lo pide. Así, ni con este usuario se puede borrar lo reciente inventando un tramo.
   El script archiva de a 100.000 registros por tramo; cada archivo se escribe, se asegura en el disco y se vuelve a leer antes de borrar, y el tramo y el borrado van en una sola transacción (si algo falla, la base queda como estaba).
2. Un **trabajo de Cloud Run** con la misma imagen, una vez al mes. Se crea primero en simulación (sin `--ejecutar`) para ver qué haría:
   ```bash
   gcloud run jobs create revision-depurar --region=southamerica-west1 --image=IMAGEN_DEL_SERVICIO --service-account=$SA \
     --network=default --subnet=default --vpc-egress=private-ranges-only --set-cloudsql-instances=PROYECTO:southamerica-west1:revision-db \
     --set-env-vars=DB_SOCKET=/cloudsql/PROYECTO:southamerica-west1:revision-db,DB_NAME=revision,DB_USER=revision_depurar \
     --set-secrets=DB_PASS=revision-depurar-pass:latest \
     --command=php --args=servidor/depurar.php,--archivos=/tmp,--bucket=BUCKET-SELLOS
   gcloud run jobs execute revision-depurar --region=southamerica-west1
   ```
   Revisado lo que haría (en el registro del trabajo), activarlo de verdad:
   ```bash
   gcloud run jobs update revision-depurar --region=southamerica-west1 --args=servidor/depurar.php,--ejecutar,--archivos=/tmp,--bucket=BUCKET-SELLOS
   ```
   (`IMAGEN_DEL_SERVICIO`: la que muestra `gcloud run services describe revision --region=southamerica-west1 --format='value(spec.template.spec.containers[0].image)'`.)
3. Qué más limpia: copias de documentos eliminados de más de 2 años **con sus fotos**, usuarios eliminados (se anonimizan nombre, usuario y sucursal; la clave ya se borró al eliminarlos), sesiones, topes e intentos de inicio de sesión vencidos. Los **documentos aprobados** solo si se agrega `--documentos` (decisión de la empresa: pueden tener otro plazo legal).
4. **Revisar un tramo archivado:** bajar el archivo del bucket (`tramos/bitacora_DESDE-HASTA_AAAAMMDD-HHMMSS.jsonl`) y correr `php servidor/depurar.php --verificar-archivo=ARCHIVO` con acceso a la base: revisa la cadena del archivo y que coincida con lo guardado en `bitacora_tramos`.

Todo queda en la bitácora ("Servidor: tramo de la bitácora archivado", "Servidor: depuración por plazo de conservación").

### 2.9 Actualizar la imagen base (una vez al mes)

El `Dockerfile` fija la imagen de PHP por su huella (`@sha256:…`), así cada construcción usa la misma. Dependabot (`.github/dependabot.yml`) propone una actualización al mes; si no aparece, actualizarla a mano:

```bash
docker pull mirror.gcr.io/library/php:8.3-apache
docker image inspect mirror.gcr.io/library/php:8.3-apache --format '{{index .RepoDigests 0}}'   # copiar la huella al Dockerfile
```

Después, correr las pruebas (sección 3) y publicar. Para revisar fallas conocidas de la imagen, activar el escaneo de vulnerabilidades de Artifact Registry (`gcloud services enable containerscanning.googleapis.com`) y construir con Cloud Build en Artifact Registry. PHP 8.3 tiene parches de seguridad hasta el 31-12-2027: planificar el paso a 8.4 antes.

Las librerías de `vendor/` se revisan solas una vez al mes contra la base de avisos OSV (`.github/workflows/avisos.yml`, inventario en `vendor/sbom.cdx.json`). Si GitHub avisa que esa revisión falló, hay un aviso nuevo que revisar.

## 3. Pruebas antes de cada publicación

**En GitHub (automático):** `.github/workflows/pruebas.yml` corre las pruebas de API y navegador, con y sin servidor (incluidos el mapa del rack y el modo AR simulado), en cada pull request y antes de publicar la demo; si una falla, la demo no se publica. Conviene, en **Settings** del repositorio:

- **Branches → Branch protection** (o *Rulesets*) en la rama principal: exigir pull request y que pase "Pruebas"; sin push forzado.
- **Code security → Secret scanning** y **Push protection**: avisan o bloquean si se sube una clave.
- **Dependabot alerts** y **Dependabot security updates** (las de `vendor/` las revisa `.github/workflows/avisos.yml` contra OSV una vez al mes; la actualización es manual, ver `vendor/LEEME.md`).

**En local:**

```bash
# Base local de pruebas (nunca en producción)
bash servidor/tests/reset_db_local.sh
DB_USER=revision_app DB_PASS=clave_local_pruebas php -S 127.0.0.1:8780 -t . &
BASE=http://127.0.0.1:8780 bash servidor/tests/smoke_api.sh   # debe decir "0 con falla"
bash servidor/tests/reset_db_local.sh && BASE=http://127.0.0.1:8780 bash servidor/tests/prueba_sello_depurar.sh   # sello, tramos y clave de instalación
# Después de cambiar apache.conf o la CSP: la app servida por Apache con las cabeceras reales
bash servidor/tests/apache_local.sh && BASE=http://localhost:8798 node servidor/tests/navegador_librerias.js; bash servidor/tests/apache_local.sh stop
```

## 4. Cómo volver atrás

- **Cloud Run:** `gcloud run services update-traffic revision --to-revisions=REVISION_ANTERIOR=100` (lista con `gcloud run revisions list`).
- **Base de datos:** restaurar el respaldo automático desde la consola de Cloud SQL.
- **App en GitHub Pages:** revertir el merge en GitHub y se republica sola.
