# 01 · Resumen ejecutivo

Fecha: 28-12-2026. Alcance: todo el repositorio `revisionsucursal` (rama `ccr-0c4907b3-s710t3`), en un entorno local de pruebas (MariaDB 10.11, PHP 8.3, Chromium/Playwright, Apache con `servidor/apache.conf`). **No se tocó producción** (Cloud Run / Cloud SQL): no hay acceso desde aquí.

## Objetivo del proyecto (reconstruido desde el código)

App web para farmacias en Chile, pensada para tres roles:

- **Auxiliar:** recibe pedidos y cuenta inventarios **a ciegas**. Nunca recibe las cantidades ni los costos del sistema.
- **Químico Farmacéutico (QF):** revisa **todas** las diferencias más una muestra al azar, deja una observación por cada una y aprueba.
- **Administrador:** configura todo y crea los pedidos.

Además, una **bitácora encadenada (SHA-256) que no se puede editar** deja trazabilidad de quién hizo qué. Funciona con servidor (PHP + MySQL en Google Cloud) y sin servidor (demo en el navegador).

## Estado inicial (antes de esta revisión)

Ya venía de 4 fases de auditoría de seguridad (Fases 0 a 3, todas publicadas en la demo). En esta revisión se encontró lo siguiente:

- **2 fallas funcionales de severidad media:**
  - un choque de guardado entre dos tablets podía descartar lo contado;
  - la bitácora de la QF era lenta con mucho volumen (hasta 3,5 s).
- **3 fallas menores:**
  - una foto que el servidor no deja borrar desaparecía sin aviso;
  - un lote de bitácora rechazado se reenviaba para siempre;
  - un intento de ver la bitácora se perdía.
- **Política de privacidad inexacta:** prometía "2 años" para datos que no tienen proceso de borrado.
- **41 diferencias entre documentación y código.**
- **Pruebas del mapa del rack y del modo AR fuera de la integración continua.**
- Restos de código sin uso.

## Estado final

- Todas las fallas anteriores quedaron **corregidas, con una prueba automática que las detecta** si vuelven (ver `04` y `05`).
- Resultados de las pruebas:
  - API: 238 comprobaciones;
  - navegador: 23 pruebas de recuperación y 58 del proceso completo con servidor;
  - mapa del rack, AR, ciego, colores, precios, guía, contingencia, sello y depuración: ver `05` con resultados y registros.
- La documentación coincide con el código (41 puntos corregidos).
- Las pruebas del mapa del rack y del modo AR se agregaron a GitHub Actions.

## Resultado general

Los procesos principales funcionan de punta a punta y están **validados con pruebas automáticas en navegador real y contra la base**:

- carga de inventario (PDF de SPOS, Excel, Word, XML) y de pedido (guía de despacho XML/PDF, Excel);
- conteo a ciegas, con pistola, cámara y mapa del rack;
- revisión de la QF y aprobación;
- reporte y Excel;
- bitácora y verificación de la cadena;
- contingencia sin conexión.

Lo que **no se puede validar desde aquí** está en `09_PENDIENTES_REALES.md`:

- publicar en Cloud Run;
- programar el sello diario y la depuración en Google Cloud;
- probar con ARCore en una tablet real;
- que un abogado revise la política de privacidad;
- que la empresa fije los plazos de conservación y el objetivo de respaldo.
