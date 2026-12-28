# 06 · Auditoría de seguridad

Base: auditoría UPA-15 previa (Fases 0 a 3, todas corregidas y publicadas en la demo; detalle en `CAMBIOS.md`) más esta revisión. El informe técnico con detalle de explotación **no se guarda en este repositorio público**. Aquí van los controles, cómo se probaron y lo que queda.

Las pruebas son controladas: base local desechable y peticiones a `127.0.0.1`. No se probó contra producción.

## Controles revisados y cómo se probaron

| Tema | Control en el código | Prueba (repetible) |
|---|---|---|
| Inyección SQL | Siempre `q($sql, $params)`; listas `IN` armadas solo con `?` | smoke "Pruebas de seguridad controladas": comillas, `UNION`, `OR 1=1` en los filtros de la bitácora (200, sin registros de más); `%` y `_` se buscan literales. Revisión del UNION nuevo: sin texto del usuario en el SQL |
| XSS | `esc()` en todo HTML generado; CSP sin `unsafe-inline` en scripts | navegador_fase0 3 y 4 (nombre con HTML, enlace `#p=` armado); navegador_completo (XSS) |
| CSRF | Encabezado `X-CSRF-Token` en todo lo que cambia datos | smoke "POST sin token CSRF es rechazado" (403) |
| SSRF | `api/guia.php` solo acepta `*.acepta.com/v01/…` | smoke: otro sitio, dominio parecido, otra ruta y red interna, todos rechazados |
| Path traversal / LFI | Los ids van a la base como parámetros, nunca a rutas de archivo; Apache no sirve `servidor/` | smoke: foto y documento con id `../` responden 404 |
| IDOR / control de acceso | `can_see_doc`, `same_branch`, `require_role` en el servidor | smoke: auxiliar y QF de otra sucursal no ven ni cambian; auxiliar no aprueba, no ve la bitácora y no recibe cantidades, costos ni vencimientos. Esta revisión: la bitácora de la QF con UNION no trae nada de otra sucursal (pruebas nuevas, total = SQL) |
| Escalamiento de privilegios / asignación masiva | `CAMPOS_CONTEO`/`CAMPOS_QF`, `limpiar_campos()`, lista blanca al crear | smoke "El auxiliar no pudo registrar revisiones / cambiar cantidades del sistema" |
| Sesiones | En la base, id como SHA-256, regenerado al entrar, vencen a las 14 h y por inactividad, cookie HttpOnly/Secure/SameSite | smoke: id elegido por el cliente no se guarda; cambiar la clave cierra las otras sesiones |
| Contraseñas | Argon2id (o bcrypt 12), mínimo 8, lista de claves comunes; PBKDF2 600.000 sin servidor | smoke (clave común y corta rechazadas); imagen Docker con Argon2id (Fase 3) |
| Fuerza bruta / límites | Bloqueo por cuenta+IP, por IP y por cuenta; `frenar()` 429; topes de tamaño 413 | smoke "Tras 5 intentos queda bloqueado"; topes |
| Subida de archivos | Tipo por contenido (JPG/PNG/WebP), sin metadatos, máx. 5 MB, 150 por documento | smoke "Rechaza archivo que no es foto", "sin metadatos", "Máximo 150 fotos" |
| Exposición de datos y errores | Error 500 con un número de referencia, sin detalle interno | smoke "Un error del servidor responde un solo JSON con número de referencia" |
| Secretos | Variables de entorno y Secret Manager; nada en el código | gitleaks sin hallazgos (ver `05`) |
| CSP, cabeceras, CORS | CSP igual en `index.html`, `apache.conf` y `_headers`; sin CORS abierto | navegador_librerias y librerias_apache (CSP real de Apache, sin pedidos a otros sitios) |
| Dependencias | Todo en `vendor/` con SHA-256; OSV mensual; Dependabot | `avisos_dependencias.sh` (corre en CI cada mes) |
| Bitácora (integridad) | Solo inserción, triggers, cadena SHA-256, sello externo | prueba_sello_depurar (30): reescritura y borrado detectados |
| Condiciones de carrera | Versión en el `UPDATE`; candado en la bitácora | **Esta revisión (H-02):** el choque en el `UPDATE` ya no descarta datos. Reproducido con 8 procesos. El nuevo 409 revisa de nuevo que la persona pueda ver el documento |

## Correcciones de esta revisión con efecto en seguridad

- **H-02 (integridad de datos):** un choque de guardado ya no pierde lo contado. Además, el documento que se devuelve se revisa con `can_see_doc`, por si en ese instante cambió de sucursal.
- **H-04:** un intento de ver la bitácora sin permiso queda registrado en el servidor en vez de perderse.
- **H-05 (Ley 21.719):** la política de privacidad ya no promete un plazo que el sistema no cumple.

## Riesgos residuales (conocidos y aceptados o fuera de alcance)

1. **Modo sin servidor (demo):**
   - no hay control de acceso real: los datos quedan en el navegador;
   - el enlace del pedido lleva las cantidades comprimidas, no cifradas.

   Por eso aparece el aviso fijo de "no ingresar datos reales". Para datos reales hay que usar el modo con servidor.
2. **Modo AR:** si WebXR no avisa que perdió el seguimiento, un salto de más de unos 2,5 cm podría contar una caja dos veces. Es una limitación conocida del modo beta.
3. **Producción:** no se pudo verificar la configuración real de Cloud Run, Cloud SQL, el balanceador ni IAM (ver `09`).
4. **OCR:** tesseract.js se carga desde jsdelivr (con SRI y rutas fijas en la CSP). Si el CDN falla, solo deja de funcionar la lectura de fotos de hojas.
5. **Pruebas de penetración** de terceros, carga sostenida con muchos usuarios a la vez sobre Cloud Run y una revisión legal: no se hicieron aquí.
