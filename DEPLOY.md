# Despliegue

La app funciona de dos formas:

| Modo | Dónde vive la información | Para qué |
|---|---|---|
| **Sin servidor** (GitHub Pages o demo) | En cada tablet (navegador) | Probar, o una sucursal sola |
| **Con servidor** (Google Cloud) | En la base de datos central | Uso real: varias sucursales, la central ve todo, bitácora inalterable |

La app detecta sola si hay servidor (`api/estado.php`). No hay que cambiar nada en el código.

## 1. Sin servidor: GitHub Pages

1. En GitHub: **Settings → Pages → Source: GitHub Actions**.
2. Cada merge a `main` publica la app en `https://<usuario>.github.io/revisionsucursal/`.

## 1b. Sin servidor: Cloudflare Pages (sirve con repositorio privado, gratis)

1. En Cloudflare: **Workers & Pages → Create → Pages → Connect to Git** y autoriza el repositorio `revisionsucursal` (puede ser privado).
2. Configuración de compilación:
   - **Production branch:** `main`
   - **Framework preset:** None
   - **Build command:** `bash servidor/publicar-estatico.sh`
   - **Build output directory:** `_site`
3. **Save and Deploy.** Queda en `https://<nombre-del-proyecto>.pages.dev` y se republica sola con cada cambio en `main`.

El script `servidor/publicar-estatico.sh` copia solo los archivos de la app (sin PHP, SQL, pruebas ni documentación). `_headers` agrega las cabeceras de seguridad y el tipo correcto del lector `.wasm`.

## 2. Con servidor: Google Cloud (Cloud Run + Cloud SQL)

Requisitos: proyecto de Google Cloud con facturación, `gcloud` instalado y la región `southamerica-west1` (Santiago).

### 2.1 Base de datos (Cloud SQL para MySQL 8)

```bash
gcloud sql instances create revision-db --database-version=MYSQL_8_0 --region=southamerica-west1 --tier=db-g1-small --no-assign-ip --network=default
gcloud sql databases create revision --instance=revision-db --charset=utf8mb4 --collation=utf8mb4_unicode_ci
```

Crear las tablas y el usuario de la app (desde Cloud Shell con `gcloud sql connect revision-db --user=root`):

1. Ejecutar `servidor/sql/01_esquema.sql` en la base `revision`.
2. Editar `servidor/sql/02_usuario_app.sql`, cambiar `CAMBIAR_CLAVE` por una clave larga y aleatoria, y ejecutarlo. **No guardar esa clave en el repositorio.**

**Si la base ya existía (actualizar a la versión de diciembre de 2026, "Fase 1"):** antes de publicar el código nuevo, ejecutar `servidor/sql/03_fase1.sql` (crea `documentos_eliminados` y `limites`) y los dos permisos que trae comentados al inicio (`GRANT SELECT, INSERT ON documentos_eliminados` y `GRANT SELECT, INSERT, UPDATE, DELETE ON limites`). Es solo agregar: no cambia ni borra nada. Sin esas tablas, eliminar un documento y los topes de frecuencia responden error 500.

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
  --set-env-vars=DB_SOCKET=/cloudsql/PROYECTO:southamerica-west1:revision-db,DB_NAME=revision,DB_USER=revision_app \
  --set-secrets=DB_PASS=revision-db-pass:latest \
  --allow-unauthenticated --min-instances=0 --max-instances=4
```

`--allow-unauthenticated` permite abrir la app desde las tablets; el acceso a los datos lo controla el inicio de sesión de la app. `--max-instances` también limita el gasto si alguien satura la app.

La app ya trae sus propios topes (ver 2.6). **Recomendado para producción, con costo mensual:** poner delante un balanceador HTTPS externo con **Cloud Armor**:

1. Crear el balanceador con un NEG sin servidor que apunte al servicio `revision` (consola: *Network services → Load balancing → Create → Application Load Balancer (HTTP/S)*).
2. En Cloud Armor, una política con regla de tope por IP (por ejemplo, `rate-based-ban` de 300 solicitudes por minuto) y las reglas preconfiguradas de OWASP en modo vista previa primero.
3. Cerrar la URL directa de Cloud Run para que solo se entre por el balanceador:
   `gcloud run services update revision --region=southamerica-west1 --ingress=internal-and-cloud-load-balancing`
4. **La IP cambia de origen:** con el balanceador, la petición llega desde redes de Google (`35.191.0.0/16` y `130.211.0.0/22`). Agregarlas en `servidor/apache.conf` (`RemoteIPInternalProxy 169.254.0.0/16 35.191.0.0/16 130.211.0.0/22`), publicar de nuevo y revisar la IP en la bitácora (2.4).

### 2.4 Primera vez

Abrir la URL de Cloud Run: la app pide **crear el administrador**. Después, desde el menú de usuario: **Usuarios**, **Maestro de productos** y **Subir costos**.

**Revisar la IP en la bitácora (después de cada cambio de `apache.conf`):** entrar desde una tablet y abrir la bitácora. En "Inicio de sesión", la IP debe ser la pública de la sucursal, no una `169.254.…`.

- Si aparece `169.254.…` (o cualquier IP interna de Google), el balanceador usa otra red: agregarla en `RemoteIPInternalProxy` de `servidor/apache.conf`.
- Mientras tanto, el bloqueo por IP queda desactivado solo (para no bloquear a todos). Siguen activos el bloqueo por usuario y el tope por cuenta.
- La configuración solo confía en el balanceador: una IP escrita a mano en `X-Forwarded-For` se ignora (probado con Apache 2.4 y `mod_remoteip`).

### 2.5 Respaldos

```bash
gcloud sql instances patch revision-db --backup-start-time=03:00 --enable-point-in-time-recovery
```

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
| Guardar documentos | 600 por minuto por persona | 429 (la tablet guarda y reintenta sola) |
| Fotos de evidencia | 200 por minuto por persona; 150 fotos y 250 MB por documento | 429 / 413 |
| Bitácora desde la tablet | 10.000 eventos por hora por persona | 429 (la tablet reintenta) |
| Guía de despacho (Acepta) | 30 por minuto por persona | 429 |
| Inicio de sesión | 120 por minuto por equipo (o red IPv6 /64), más los bloqueos por cuenta y por equipo | 429 |

Los excesos quedan una vez en la bitácora ("Demasiadas solicitudes"). Las visitas sin iniciar sesión no crean filas en `sesiones`.
## 3. Pruebas antes de cada publicación

**En GitHub (automático):** `.github/workflows/pruebas.yml` corre todas las pruebas (API y navegador, con y sin servidor) en cada pull request y antes de publicar la demo; si una falla, la demo no se publica. Conviene, en **Settings** del repositorio:

- **Branches → Branch protection** (o *Rulesets*) en la rama principal: exigir pull request y que pase "Pruebas"; sin push forzado.
- **Code security → Secret scanning** y **Push protection**: avisan o bloquean si se sube una clave.
- **Dependabot alerts** y **Dependabot security updates** (las librerías de `vendor/` se revisan a mano, ver `vendor/LEEME.md`).

**En local:**

```bash
# Base local de pruebas (nunca en producción)
bash servidor/tests/reset_db_local.sh
DB_USER=revision_app DB_PASS=clave_local_pruebas php -S 127.0.0.1:8780 -t . &
BASE=http://127.0.0.1:8780 bash servidor/tests/smoke_api.sh   # debe decir "0 con falla"
# Después de cambiar apache.conf o la CSP: la app servida por Apache con las cabeceras reales
bash servidor/tests/apache_local.sh && BASE=http://localhost:8798 node servidor/tests/navegador_librerias.js; bash servidor/tests/apache_local.sh stop
```

## 4. Cómo volver atrás

- **Cloud Run:** `gcloud run services update-traffic revision --to-revisions=REVISION_ANTERIOR=100` (lista con `gcloud run revisions list`).
- **Base de datos:** restaurar el respaldo automático desde la consola de Cloud SQL.
- **App en GitHub Pages:** revertir el merge en GitHub y se republica sola.
