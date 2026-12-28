# 09 · Pendientes reales

Solo lo que no se pudo completar por falta de acceso, por depender de terceros o por necesitar una decisión o autorización. Todo lo que se podía resolver en el código está hecho y probado.

| # | Pendiente | Por qué no se pudo hacer aquí | Qué se necesita y de quién | Cómo validarlo |
|---|---|---|---|---|
| 1 | **Publicar en Cloud Run** las Fases 2, 3 y esta revisión | No hay acceso al proyecto de Google Cloud desde este entorno | Responsable de Google Cloud, en este orden: (1) respaldo de Cloud SQL; (2) `04_fase2.sql` y `GRANT SELECT ON revision.bitacora_tramos TO 'revision_app'@'%'`; (3) `SETUP_TOKEN` en Secret Manager; (4) publicar la imagen con los parámetros de `DEPLOY.md` | `curl https://…/api/estado.php`; entrar con cada rol; la bitácora muestra "Servidor: …" |
| 2 | Programar el **sello diario** (Cloud Scheduler → `api/sellar.php`) y el **trabajo de conservación** (`servidor/depurar.php`) | Mismo motivo | Seguir `DEPLOY.md` 2.7 y 2.8: bucket, `SELLO_TOKEN`, la tarea programada y el trabajo en simulación | El bucket recibe un archivo `sellos/…json` por día; el trabajo en simulación informa qué archivaría |
| 3 | **Modo AR en una tablet real** con ARCore | Aquí no hay hardware; se probó con ARCore simulado | Una persona con una tablet Android con ARCore, frente a un rack | Contar un rack conocido y comparar con el conteo manual |
| 4 | **Cámara y pistola físicas** en las tablets de las sucursales | Se probaron con cámara simulada y teclado simulado | Prueba en una sucursal piloto | Contar un pedido real de prueba con la pistola y con la cámara |
| 5 | **Revisión legal** de la política de privacidad (Ley 19.628 / 21.719) y datos de contacto del responsable | Requiere un abogado y datos de la empresa | Abogado de la empresa | Completar `[completar correo o área responsable]` en `showPrivacy()` (`app.js`) |
| 6 | **Plazo de conservación** de documentos aprobados y fotos, y si se usa `depurar.php --documentos` | Es una decisión de la empresa (y legal) | Gerencia o abogado | Reemplazar `[plazo a definir por la empresa]` en la política y programar el trabajo |
| 7 | **Objetivo de respaldo** (RPO 5 min / RTO 4 h propuesto) y prueba de restauración | Decisión de la empresa; requiere Google Cloud | Responsable de Google Cloud | Restaurar una copia en una instancia de prueba y medir el tiempo |
| 8 | **Enlace real de Acepta** para la guía de despacho | Sin acceso a Acepta desde aquí; se probó con XML y PDF de ejemplo y con las reglas de dominio | Administrador con una guía real | Pegar el enlace de una guía real en "Guía de despacho" |
| 9 | **Segunda persona con acceso** a Google Cloud y GitHub | Decisión de la empresa | Dueño del proyecto | `ACCESOS.md` con dos responsables |
| 10 | **Fusionar las propuestas de Dependabot** (si abre alguna) | Cambian versiones de acciones o de la imagen; no se fusionan sin autorización | Dueño del repositorio | Las pruebas de GitHub deben pasar en cada propuesta |
