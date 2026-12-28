# Revisión de pedidos en sucursal

App web para revisar el pedido que llega a la sucursal sin buscar producto por producto en una hoja impresa.

## Cómo funciona

1. **Central – cargar el pedido.** Sube el pedido en **Excel, CSV, Word (.docx) o PDF**, pega las filas desde Excel o saca una **foto de la hoja**. Columnas: código de barras, producto, lote, precio, cantidad y, opcional, vencimiento. Hay ejemplos en `ejemplo-pedido.csv`, `ejemplo-pedido.docx` y `ejemplo-pedido.pdf`.
   - Word y PDF: se lee la tabla del documento. Si el Word no tiene tabla, se lee línea por línea y se marca para revisar.
   - Foto: la app endereza la imagen, borra las líneas de la tabla y lee el texto. Todo lo leído queda **en amarillo para revisar** y cada dato se puede corregir antes de guardar.
   - La sucursal abre lo recibido con **Abrir pedido recibido** (archivo .pedido) o con el enlace.
2. **Enviar a la sucursal.** Botón *Compartir enlace* (WhatsApp, correo) o *Descargar archivo*. El pedido viaja comprimido. La app no le muestra las cantidades a la sucursal, pero **sin servidor van dentro del enlace** (comprimidas, no cifradas). Para un conteo a ciegas real, usar el modo con servidor.
3. **Sucursal – contar.** Abre el enlace y cuenta lo que trae la cubeta:
   - Buscador por nombre, código o lote.
   - **📷 Escanear** con la cámara del celular: cada lectura suma 1 (o las unidades que indiques por escaneo, útil para cajas).
   - Si el código es **DataMatrix / GS1-128** (los que traen lote y vencimiento), la app **lee el lote y verifica** que sea el del pedido. Si no coincide, lo registra como “Lote distinto”. Solo la QF y el administrador reciben el aviso en el momento; el auxiliar ve solo “registrado”.
   - Si el producto viene en varios lotes y el código no trae lote, pregunta cuál es.
   - Productos que llegaron pero no estaban en el pedido se registran como sobrantes.
   - También sirve un lector de código de barras USB/Bluetooth: se escanea en el buscador.
   - El avance se guarda en el celular; se puede cerrar y seguir después.
   - **Evidencia:** el botón de cámara de cada producto permite indicar un motivo (dañado, vencido, lote distinto…), escribir una nota y sacar o subir fotos.
4. **Terminar conteo.** Quien cuenta (auxiliar) ve solo “Conteo finalizado”. La QF o el administrador tocan **Ver diferencias** y ven lo contado vs. lo que debería ser (el selector *Qué mostrar* permite ver todos los productos):

   | Producto | Lote | Llegó | Debería ser | Dif. |
   |---|---|---|---|---|
   | Paracetamol 500 mg | L2405A | 20 und | 30 und | −10 |

   Se puede exportar a Excel/CSV, imprimir o compartir el resumen por WhatsApp. Si se reabre el conteo, queda registrado.

## Pedidos desde la guía de despacho electrónica

En **Nuevo pedido → Guía de despacho** se pega el enlace de Acepta de la guía o la lista de guías copiada del portal (se crea un pedido por guía, para su sucursal). También se puede subir el XML ("vista XML" de Acepta). La app toma la sucursal, los productos, las cantidades, los lotes y los vencimientos, y pone el código de barras desde el maestro. Una guía ya cargada no se repite. Ejemplo con datos ficticios: `ejemplos/guia-despacho-ejemplo.xml`.

## Recepción a ciegas

En **Menú → Ajustes del conteo → Recepción de pedidos**, el administrador elige **Con lista** o **A ciegas**.

- **A ciegas**, la guía se sube igual, pero quien recibe no ve qué trae: solo escanea, y la pantalla muestra lo que va escaneando. No avisa si un producto no venía o si el lote es distinto, ni pregunta nombre o lote: todo se confirma igual ("… — escaneados 1").
- Al terminar, la QF (y el administrador) ve el detalle completo comparado con la guía: lo que no llegó, lo que faltó, lo que sobró y los lotes distintos.
- Solo aplica a pedidos; los inventarios siguen igual.

## Consultar precio

En el inicio, **Consultar precio** (para todos los roles). Se escanea el código de barras con la pistola, la cámara o una foto, o se escribe el código o el nombre. La app muestra el producto y su **precio de venta** en grande, y también lee el DataMatrix de los medicamentos.

- El administrador carga los precios en **Menú → Maestro de productos → Subir precios de venta (Excel)**: una planilla con el código de barras (o Material) y el Precio venta. Ejemplo: `ejemplos/precios-venta-ejemplo.xlsx`. También sirve una columna "Precio venta" o "PVP" dentro del mismo maestro.
- El precio de venta es distinto del **costo** (el de "Subir costos", usado para el ABC). El costo, y el lote y vencimiento del código, solo los ven la QF y el administrador. El auxiliar ve solo el precio de venta.

## Colores para ordenar lo recibido

Al recibir un pedido (o contar un inventario), encender **Colores** en la pantalla de conteo. Cada producto queda en uno de 6 colores: Verde, Amarillo, Morado, Azul, Rojo o Naranjo. Se usa con una caja dividida en 6 de esos colores: al escanear, aparece una franja grande con el color ("AMARILLO · CEFALMIN") y el producto se deja en esa división.

- La app reparte los colores sola y en partes parecidas (con 50 productos, unos 8 o 9 por color).
- El mismo producto sale siempre del mismo color en los pedidos siguientes. Con servidor, todas las tablets ven los mismos colores.
- **Resumen por color** muestra qué va en cada división y cuánto se contó.
- Los colores no significan nada. Son solo para agrupar y ordenar más rápido después.

## Usuarios e inicio de sesión

- La primera vez la app pide crear el **administrador** (nombre, usuario y contraseña).
- El administrador crea usuarios desde el menú de usuario → **Usuarios**, con tres roles:
  - **Administrador:** configura el sistema (usuarios, maestro y costos), carga los pedidos que se despachan a las sucursales y reabre conteos (también los aprobados).
  - **QF:** carga el inventario de su sucursal (reporte de inventario de SPOS en PDF), ve el reporte de desviaciones en orden ABC, hace el recuento, aprueba y reabre el conteo mientras no esté aprobado.
  - A cada QF y auxiliar se le asigna su **sucursal** (ej. `CL0099 CENTRO`): solo ve y carga documentos de esa sucursal.
  - **Auxiliar:** solo digita cantidades. No ve cantidades del sistema, ni totales, ni si lo que digita coincide. Al finalizar recibe solo un "Conteo finalizado".
- Las contraseñas nunca se guardan en texto (ver Seguridad).
- **Con servidor**, los usuarios son los mismos en todas las tablets. **Sin servidor**, viven en cada equipo: para copiarlos a otra tablet, menú → **Exportar configuración** y, en la otra, **Importar configuración**.

## Flujo de un inventario

1. **QF:** descarga desde **SPOS** el reporte de inventario de su sucursal en PDF y lo sube en **Nuevo inventario**. La app lee la sucursal, la fecha y cada producto con su cantidad del sistema, y le agrega el código de barras desde el maestro (que carga el administrador). Si el reporte es de otra sucursal, no lo deja crear. Si se equivocó de archivo, puede eliminar el inventario mientras nadie haya empezado a contar.
2. **Auxiliar:** cuenta a ciegas (escaneando o digitando) y finaliza.
3. **QF:** abre el **Reporte de desviaciones**, ordenado por **clase ABC** (A = desviaciones que suman el 80 % del valor, B = siguiente 15 %, C = resto) y **revisa cada desviación**: marca si la cantidad contada es correcta (la diferencia es real) o la corrige, y deja una observación. La app mide cuánto tiempo estuvo revisando cada producto.
   - **Revisión aleatoria:** elige al azar N productos de los más caros, de costo medio o de los más baratos (incluidos los que no tuvieron diferencia) para recontarlos.
   - **Buscador:** encuentra cualquier producto del documento para revisarlo.
   - **Aprobar** solo se habilita cuando todas las desviaciones y la muestra aleatoria están revisadas.
   - **Si quien aprueba también contó:** en **Ajustes del conteo** el administrador elige **Con aviso** (por defecto: puede aprobar y el reporte y la bitácora lo marcan; útil con una sola QF en la sucursal) u **Otra persona** (quien registró cantidades no puede aprobar ese documento; lo aprueba otra QF o el administrador).

Sin costos cargados, el orden ABC y los grupos aleatorios se calculan por unidades (la app lo avisa).

## Planillas de ejemplo (`ejemplos/`)

Para probar sin datos reales. Cefalmin (**7800038041210**) y Naproxeno (**7800007176394**) usan sus códigos reales; los demás productos son ficticios (EAN válidos). Los precios de `precios-venta-ejemplo.xlsx` son inventados.

| Archivo | Para qué |
|---|---|
| `maestro-ejemplo.xlsx` | Maestro de productos: material, nombre, categoría, unidad, EAN y costo (Menú → Maestro de productos). |
| `inventario-ejemplo-spos.pdf` | Reporte de inventario con el formato de SPOS, sucursal CL0099 CENTRO (Nuevo inventario, como QF). |
| `inventario-ejemplo.xlsx` | El mismo inventario en Excel. |
| `pedido-ejemplo.xlsx` / `.csv` | Pedido que llega: código, producto, lote, precio, cantidad y vencimiento (Nuevo pedido). |
| `guia-despacho-ejemplo.xml` / `.pdf` | Guía de despacho electrónica ficticia (XML y PDF como los de Acepta) para Nuevo pedido. |
| `inventario-ejemplo.docx` / `.xml` | El mismo inventario en Word y XML (Nuevo inventario). |
| `codigos-para-imprimir.pdf` | Hoja A4 con el EAN-13 de cada producto y un DataMatrix GS1 de Cefalmin (lote CF2411, vence 31-01-2027) para probar la cámara. |

Para probar solo la cámara, sin usuarios: `prueba-camara.html` (dice al tiro si leyó Cefalmin o Naproxeno y en cuánto tiempo).

## Escáner de códigos

El escáner usa **ZXing-C++** (WebAssembly), incluido en la app (`vendor/zxing/`):

- Lee **EAN-13/8, UPC, Code 128/39/93, ITF, Codabar, GS1 DataBar, DataMatrix (con lote y vencimiento) y QR**, también códigos pequeños, inclinados, borrosos o con poco contraste.
- Funciona igual en **iPhone/iPad, Android y computador**, y **sin internet** (queda guardado en el equipo).
- Lee solo lo que está dentro del **recuadro** de la cámara. Un código cuenta **una vez mientras siga a la vista**: para sumar otra caja igual, se saca del recuadro y se vuelve a mostrar (o se usa *Unidades por escaneo*).
- **Foto:** si la cámara en vivo no abre o un código cuesta, el botón *Foto* lee el código desde una foto. Si la foto muestra **varias cajas**, lee todos los códigos, dice cuántas cajas hay de cada producto y las suma al conteo después de confirmar. Si una caja muestra su EAN y su DataMatrix, cuenta 1.
- Linterna, si el equipo la tiene.

En pruebas con 20 imágenes difíciles (códigos chicos, rotados, borrosos y de bajo contraste), el lector actual leyó 20 de 20; el anterior (html5-qrcode) leía 12 de 20.

## Mapa del rack (contar un mini-rack pasando la cámara)

Para contar un mini-rack completo sin repetir cajas, en el conteo se toca **Mapa del rack**:

El administrador elige su uso en **Mi cuenta → Ajustes del conteo**:
- **Solo guía** (por defecto): el mapa marca en verde lo ya revisado para no pasar de nuevo, y no suma nada. Se cuenta con la pistola Bluetooth (funciona con el mapa abierto) o escaneando, como siempre. El botón final dice "Terminar".
- **Guía y cuenta**: además cuenta cada caja con el código a la vista y la suma al terminar (pasos de abajo).


1. **Foto de lejos** del rack completo. Es el **mapa**: no se lee ningún código en ella, sirve para saber dónde se está.
2. **Pasar la cámara de cerca** (a unos 20 cm), despacio, repisa por repisa. La app ubica cada imagen dentro del mapa:
   - lo ya revisado se pinta de **verde** y lo que falta queda **gris**;
   - cada caja leída aparece numerada en su lugar. **Dos cajas iguales en distinto lugar son dos cajas; la misma caja vista otra vez no se vuelve a contar**, aunque se pase de nuevo por la repisa.
3. **Terminar y sumar**: muestra cuántas cajas de cada producto se contaron y, al confirmar, las suma al conteo (queda en la bitácora como "Contó con mapa del rack").

Requisitos y límites:
- Cada caja debe mostrar su **código hacia el frente** (EAN o DataMatrix). Las cajas tapadas o con el código de lado no se ven: se cuentan aparte (pistola, buscador o + / −).
- La foto de lejos debe mostrar el **rack completo**, derecha y con luz. Si una parte no sale en la foto, esa parte no se puede ubicar.
- Si se pasa muy rápido, algunas cajas pueden quedar sin contar (nunca se cuentan de más): se ven sin número o en zona gris, y basta con volver a pasar por ahí.
- Las fotos y el video **no se guardan ni salen de la tablet**.
- El motor usa **OpenCV.js** (`vendor/opencv/`, ~11 MB, Apache 2.0) en un hilo aparte (`mapa-worker.js`). Se descarga la primera vez que se abre el mapa y queda guardado para usarlo sin internet.

Probado con racks simulados (`servidor/tests/mapa_escena.py`): 16 de 16 cajas, también con 8 cajas idénticas seguidas, mapa inclinado y pasando dos veces, sin ninguna caja de más. **Falta probarlo con racks y cámaras reales.**

### Modo AR (beta, tablets Android)

En tablets **Android con ARCore** (Chrome), dentro del Mapa del rack aparece **Modo AR (beta)**. Funciona como el seguimiento de un visor VR: la tablet sabe en todo momento dónde está, así que **no necesita la foto de lejos**.

1. Apuntar al rack y tocar **Fijar rack** (la tablet reconoce el plano del rack).
2. Pasar la tablet frente a las repisas: cada caja leída queda ubicada en el rack en centímetros. Sobre la imagen real se pinta en verde lo revisado y se marca cada caja contada.
3. **Terminar y sumar**.

- Si la tablet pierde el seguimiento (se tapa la cámara, poca luz), **deja de contar** y pide volver a pasar por una zona ya contada con productos distintos para reubicarse; así no se duplican cajas.
- Corrige sola pequeños desvíos de posición al volver a pasar por cajas ya contadas.
- En iPad no existe (Safari no tiene realidad aumentada web): allí se usa el mapa con foto.
- **Beta:** probado solo con un ARCore simulado (`servidor/tests/navegador_ar_simulado.js`: 15 de 16, ninguna de más) y con la matemática (`ar_matematica.js`). **Falta probarlo en una tablet Android real.**

## Tiempo del conteo

En el reporte, la QF ve cuánto se demoró el conteo y cómo se repartió el tiempo:

- **Inicio, fin y tiempo total**, y cuánto de ese tiempo se estuvo **contando**.
- **Pausas:** el administrador fija en **Ajustes del conteo** cuántos minutos sin registrar se consideran pausa (1 a 30, por defecto 5). Pasado ese tiempo, solo esos primeros minutos cuentan como trabajo y el resto es pausa. Se ve cuántas hubo y cuánto duró cada una.
- **Tramos:** por ejemplo, *Tramo 1 · 09:00–09:10 · 10 min* → *Pausa de 4 min* → *Tramo 2 · 09:14–09:44 · 30 min*, con una línea de tiempo y quién contó cada tramo.

Esto también queda en el Excel (hoja *Tiempo del conteo*) y en la bitácora.

Además, **Tiempos del proceso** muestra todo el recorrido de punta a punta, con la hora de cada hito y cuánto pasó entre ellos:

*PDF cargado 08:50 → (espera 20 min) → inicio del conteo 09:10 → (conteo 10 min) → fin 09:20 → (espera de revisión 30 min) → la QF empieza a revisar 09:50 → (revisión 15 min) → aprobado 10:05 · **Total 1 h 15 min***

Mientras no termina, los pasos que faltan aparecen "en curso" o "pendiente". También va al Excel (hoja *Resumen*).

**Cierre del inventario:** al aprobar, la QF escribe una **observación general** (obligatoria; si no hay nada que destacar, "Sin observaciones"). En el reporte queda arriba: **inicio** (fecha y hora en que se empezó a contar), **término** (fecha y hora de la aprobación), **quién cerró** y la observación. También va al Excel y a la bitácora.

## Bitácora

Menú de usuario → **Bitácora** (administrador y QF), o el botón **Bitácora** del reporte para ver solo ese documento. Registra quién, qué, cuándo (hora de Santiago) y en qué equipo: inicios de sesión (también los fallidos y bloqueos), documentos abiertos, cada cantidad registrada, finalización, apertura del reporte, cada revisión de producto con su tiempo, revisiones aleatorias, búsquedas, filtros, exportaciones, aprobaciones, reaperturas, evidencias y cambios de usuarios, maestro y costos. Se filtra por usuario, acción, documento, fechas y texto, y se exporta a Excel.

- Los registros no se pueden editar ni borrar desde la app. Cada uno guarda la huella (hash SHA-256) del anterior: **Verificar integridad** detecta si alguien alteró o borró registros (con millones de registros se revisa por partes, sin cortarse).
- **Sello** (administrador, con servidor): el número y el hash del último registro, guardado fuera del sistema. Una tarea diaria lo publica en un almacenamiento que nadie puede borrar (DEPLOY.md, 2.7) y también se puede descargar. **Verificar con estos sellos** detecta lo que la cadena sola no ve: que se borraron los últimos registros o que alguien con acceso a la base rehízo la cadena.
- Se conserva 2 años: lo más antiguo se archiva por tramos verificados (`servidor/depurar.php`, DEPLOY.md 2.8) y la verificación sigue la cadena desde el último tramo.
- No guarda contraseñas ni datos sensibles. Al iniciar sesión se informa a los usuarios que su actividad queda registrada.

## Seguridad

- **Con servidor:** las contraseñas (8 caracteres o más) se guardan con Argon2id; las antiguas se actualizan solas al entrar. El primer administrador solo se crea con la clave de instalación (`SETUP_TOKEN`). La sesión vence además a las 14 horas de haber entrado. Hay bloqueo de 5 minutos tras 5 intentos fallidos desde un mismo equipo (por usuario e IP, así nadie puede bloquear a otra persona desde otro lugar) de 15 minutos para una IP con 20 intentos fallidos en cualquier cuenta y de 15 minutos para una cuenta con 30 fallidos desde cualquier lugar, cierre de sesión tras 30 minutos sin uso, cookie de sesión protegida (HttpOnly, SameSite, Secure) y token CSRF. Los permisos se validan en el servidor: el auxiliar nunca recibe cantidades ni costos, y aprobar exige que todo esté revisado. La bitácora no se puede modificar ni borrar, ni siquiera desde la base de datos (triggers y permisos mínimos); la hora la pone el servidor y la tablet no puede escribir sus hitos ("Servidor: …"). Un documento aprobado no se puede cambiar sin reabrirlo.
- Con servidor, además: las fotos de evidencia se guardan sin metadatos (ubicación, equipo); el id de sesión se guarda como hash en la base; si dos tablets escriben el total del mismo producto, queda el último total (no la suma) y la segunda tablet recibe aviso.
- **Sin servidor:** las contraseñas se cifran con PBKDF2 (600.000 iteraciones; las antiguas se actualizan al entrar) en el equipo. Sirve para una tablet compartida, pero alguien con conocimientos técnicos y acceso físico a la tablet podría borrar los datos del navegador.
- En los dos modos hay política de seguridad de contenido (CSP). Las librerías van incluidas en la app (`vendor/`), sin depender de un CDN; solo el lector de fotos se descarga, con verificación de integridad (SRI). Las exportaciones a Excel/CSV neutralizan fórmulas escondidas.
- Con servidor: quién contó, quién revisó y a qué hora lo registra el servidor. Eliminar un documento deja una copia recuperable. Hay topes de tamaño y frecuencia (ver DEPLOY.md).
- La fuente (Roboto) va incluida en la app: no se pide nada a Google Fonts, así que la IP de las tablets no llega a terceros (salvo el lector de fotos, que se baja la primera vez). La app no se abre dentro de un marco de otra página.
- **Demo sin servidor:** muestra arriba un aviso fijo de que es para probar. **No ingresar datos reales** (maestro, reportes de SPOS, guías): quedan solo en el navegador, sin respaldo ni control central.

## Si el servidor no responde (conteo de contingencia)

Si al abrir la app el servidor no responde, aparece **Sin conexión con el servidor** con dos opciones: **Reintentar** o **Contar sin conexión**.

- Se escanea igual (pistola, cámara o foto) y cada lectura queda guardada en la tablet, aunque se apague o se recargue. Es a ciegas: solo se ven los códigos leídos y cuántas veces.
- Se anota quién cuenta (nombre y apellido). **Deshacer último** quita la última lectura.
- Cuando vuelve la conexión (**Reintentar conexión**), se entra con el usuario y la app ofrece sumar ese conteo a un pedido o inventario **abierto de la sucursal**. Las cantidades se suman a lo ya contado; lo que no está en el documento queda como agregado. Queda en la bitácora ("Subió conteo de contingencia") a nombre de quien entró, con el nombre declarado y el rango de horas. En el reporte, ese tramo dice "sin conexión (hora de la tablet)", porque sus horas las puso el reloj de la tablet.
- Si no hay un documento abierto, el conteo sigue guardado en la tablet hasta que se cree uno. También se puede descartar (queda en la bitácora).

## Vencimiento (lo audita la QF)

Si el código escaneado (DataMatrix GS1) trae fecha de vencimiento y faltan **90 días o menos**, la app la guarda sin avisarle al auxiliar, para no distraer el conteo a ciegas. La **QF** la ve en el reporte ("Vence pronto" o "Vencido") y en el Excel (columna *Vencimiento leído*). Si escanea el administrador o la QF, la app sí avisa en el momento.

## Privacidad (Ley 21.719)

- En el inicio de sesión se avisa que la actividad queda registrada, con un enlace a la **Política de privacidad** (también en el menú de usuario).
- El administrador puede **descargar los datos de un usuario** (Usuarios → Datos) cuando una persona los pida.
- La política es una **plantilla: debe revisarla un abogado** antes del uso real (plazo de conservación, responsable y canal de contacto).

## Maestro de productos

Menú de usuario → **Maestro de productos** → subir el Excel (columnas *Material*, *Texto breve de material*, *Unidad medida base*, *Código EAN/UPC*). Con **Subir costos** se agrega un Excel con *Material* (o código de barras) y *Precio* o *Costo*, usado para el orden ABC. Con el maestro, al escanear el código de barras de una caja la app sabe qué producto es, también en pedidos.

## Inventarios

1. **Nuevo inventario** (QF) → subir el **reporte de inventario de SPOS** (PDF o Excel). La app lee la sucursal, la fecha y cada producto con su código, nombre, categoría y cantidad del sistema, y le agrega el código de barras desde el maestro.
2. La sucursal cuenta **sin ver las cantidades del sistema**: escaneando, buscando por nombre o código de material, con filtro por categoría. Si escanea algo que no figura en el reporte, la app muestra el nombre desde el maestro y lo registra como sobrante.
3. Al cerrar: **Contado vs Sistema** por producto (faltante, sobrante, no encontrado, no figura en sistema), con exportación a Excel (material, código de barras, categoría).

Probado con un reporte de inventario real de una sucursal (más de 1.200 productos y 6 categorías): la gran mayoría de los productos se puede escanear con el maestro.

## Evidencia con fotos

<img src="docs/capturas/evidencia-dialogo.png" width="420"> <img src="docs/capturas/evidencia-diferencias.png" width="420">

El motivo, la nota y las fotos salen en el reporte de diferencias, en el Excel (columnas Motivo, Nota y Fotos) y al **Compartir** se adjuntan las fotos cuando el equipo lo permite (WhatsApp, correo). Al **Imprimir** el reporte las fotos también aparecen. Las fotos se achican (máx. 1280 px). Con servidor se guardan en el servidor, sin metadatos, y la copia de la tablet se borra al cerrar sesión. Sin servidor, quedan solo en el equipo.

## Carga desde una foto

<img src="docs/capturas/carga-foto.png" width="520">

## Diseño

Estilo **Ejecutivo/Marino**: barra azul marino, azul corporativo, tablas ordenadas, íconos de línea y botones redondos. Siempre tema claro, letra Roboto, desplegables propios con buscador, fechas dd-mm-aaaa (hora de Santiago) y montos en pesos chilenos.

<img src="docs/capturas/cel-ejecutivo-4-conteo.png" width="260">

## Instalar en la tablet (funciona sin internet)

Abrir la página en Chrome/Safari → menú → **Agregar a pantalla de inicio**. Queda como app con ícono propio y, después de abrirla una vez con internet, se puede contar sin conexión.

Al cerrar el conteo se registra **quién contó** y la hora de inicio y cierre (aparece en el resumen, en el Excel y en el mensaje de WhatsApp).

## Proceso completo (vista en tablet)

> Las capturas son de una versión anterior (noviembre 2026): algunos botones cambiaron de nombre o de lugar. Los nombres del texto son los actuales.

### 1. Central: cargar y enviar el pedido
**Paso 1.** Inicio: lista de pedidos. Botón **Nuevo pedido** (administrador).

<img src="docs/capturas/01-inicio.png" width="420">
**Paso 2.** Se sube el Excel/CSV. La central ve producto, lote, precio y cantidad. **Guardar pedido**.

<img src="docs/capturas/02-central-carga-pedido.png" width="420">
**Paso 3.** Pedido guardado. **Compartir enlace** (WhatsApp/correo) o **Descargar archivo** para la sucursal.

<img src="docs/capturas/03-central-enviar.png" width="420">

### 2. Sucursal: contar lo que llegó
**Paso 4.** La sucursal abre el enlace y toca **Contar pedido** (en un inventario, **Contar inventario**).

<img src="docs/capturas/04-sucursal-abre-enlace.png" width="420">
**Paso 5.** Lista de productos **sin las cantidades enviadas**; todo empieza en 0.

<img src="docs/capturas/05-sucursal-conteo-sin-cantidades.png" width="420">
**Paso 6.** Buscador: al escribir "para" aparece el Paracetamol. Se suma con + / − o escribiendo la cantidad.

<img src="docs/capturas/06-sucursal-buscador.png" width="420">
**Paso 7.** **Escanear** con la cámara: cada lectura suma 1 (o las *unidades por escaneo*) y avisa qué producto contó.

<img src="docs/capturas/07-sucursal-camara-escaneo.png" width="420">
**Paso 8.** Código DataMatrix/GS1 con lote: la app lee el lote y confirma que es el correcto.

<img src="docs/capturas/08-sucursal-datamatrix-lote-ok.png" width="420">
**Paso 9.** Lote distinto al del pedido: queda registrado como diferencia. La alerta roja con sonido solo la ven la QF y el administrador.

<img src="docs/capturas/09-sucursal-lote-incorrecto.png" width="420">
**Paso 10.** Mismo producto en varios lotes y código sin lote: la app pregunta cuál es.

<img src="docs/capturas/10-sucursal-elegir-lote.png" width="420">
**Paso 11.** Avance: verde = contado, naranja = llegó y no estaba en el pedido.

<img src="docs/capturas/11-sucursal-conteo-avanzado.png" width="420">
**Paso 12.** **Terminar conteo**: avisa cuántos productos quedan en 0 y cierra el conteo. El auxiliar ve solo “Conteo finalizado”.

<img src="docs/capturas/12-sucursal-confirmar-fin.png" width="420">

### 3. Resultado: diferencias
**Paso 13.** La QF o el administrador tocan **Ver diferencias**: **Llegó** vs **Debería ser** (ej. Paracetamol 20 und / 30 und → −10).

<img src="docs/capturas/13-diferencias.png" width="420">
**Paso 14.** En el selector *Qué mostrar*, la opción *Todos los productos* muestra también los correctos.

<img src="docs/capturas/14-diferencias-todo.png" width="420">
**Paso 15.** Tablet en horizontal. Exportar a Excel/CSV, imprimir o compartir por WhatsApp.

<img src="docs/capturas/15-diferencias-horizontal.png" width="420">

## Publicación

- **Demo sin servidor (GitHub Pages):** en GitHub, **Settings → Pages → Source: GitHub Actions**. Cada cambio en la rama principal (hoy `ccr-0c4907b3-s710t3`) se publica solo, si pasan las pruebas automáticas (API y navegador, con y sin servidor, incluidos el mapa del rack y AR). Solo se publican los archivos de la app, no el servidor ni la documentación.
- **Uso real con servidor (Google Cloud Run + Cloud SQL):** paso a paso en [`DEPLOY.md`](DEPLOY.md).
- La cámara solo funciona con `https://` o en `localhost`.

## Para quien siga con el desarrollo

- [`CLAUDE.md`](CLAUDE.md): stack, reglas de negocio y zonas peligrosas.
- [`ARQUITECTURA.md`](ARQUITECTURA.md), [`BASE_DE_DATOS.md`](BASE_DE_DATOS.md), [`DEPLOY.md`](DEPLOY.md), [`ACCESOS.md`](ACCESOS.md) y [`CAMBIOS.md`](CAMBIOS.md).
- Probar en local: `python3 -m http.server` (sin servidor). Para el modo con servidor, ver "Pruebas" en `DEPLOY.md`.

## Rendimiento

Probado con 50 inventarios de 1.219 productos y 100.000 registros de bitácora, en una tablet de gama media simulada: abrir un conteo tarda 0,2 s, registrar un escaneo 0,1 s, abrir el reporte del QF 0,4 s y cualquier consulta al servidor menos de 0,14 s. Las listas largas se muestran por tandas al bajar en la pantalla.

## Limitaciones actuales

- **Sin servidor**, los datos se guardan en cada tablet y la central recibe el resultado por Excel o WhatsApp. Con servidor todo queda centralizado.
- Los códigos EAN-13 normales no traen lote ni vencimiento; para verificarlos automáticamente hace falta el DataMatrix/GS1 de la caja.
- Leer fotos de hojas (OCR) requiere internet la primera vez (se descarga el lector, ~15 MB). Word y PDF van incluidos en la app. Las fotos de hojas se leen bien si están derechas, enfocadas y con buena luz; siempre conviene revisar.
- Word antiguo (.doc) no se lee: hay que guardarlo como .docx.
- Los costos de prueba son ficticios: falta el archivo real de costos para el orden ABC por valor.
