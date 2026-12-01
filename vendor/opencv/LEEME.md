# OpenCV.js 4.12.0 (modo "Mapa del rack")

Se usa solo en **Mapa del rack** (`mapa.js`): ubica cada imagen de la cámara dentro de la foto de lejos del rack (puntos ORB, flujo óptico y homografía). Se carga recién al abrir ese modo; el service worker lo guarda la primera vez para que después funcione sin internet.

| Archivo | Origen | Huella |
|---|---|---|
| `opencv.js` | `@techstark/opencv-js@4.12.0-release.1/dist/opencv.js` (es el `opencv.js` oficial de docs.opencv.org/4.12.0) | SHA-256 `bd0c3e6448043de04f6a64a12cb7b759f78c3ab8f7c35c9f2e0f71c88bb17103` |

- Descargado del registro oficial de npm; el paquete coincide con su integridad publicada (`sha512-LtTaph9v/HqLPXEg3m1xs2h7QJh10pUpuDT0nj8g77lelWnTwwQrehtd+fXElLOdrkqc4Fea6Z/sJBvEJLYPfw==`).
- Licencia: Apache 2.0 (ver `LICENSE`).
- Pesa unos 10,9 MB: por eso no se descarga al abrir la app, solo al usar el mapa.
- Para actualizar: bajar la nueva versión desde npm, verificar la integridad, reemplazar `opencv.js`, actualizar esta tabla y correr `servidor/tests/navegador_mapa.js`.
