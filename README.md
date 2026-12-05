# Lector

Lector de libros para iPad con aspecto de tinta electrónica. Se usa desde Safari → Compartir → Añadir a pantalla de inicio.

Abre EPUB, PDF, MOBI, AZW3, FB2, TXT y CBZ sin DRM. Los libros se quedan en el dispositivo: no hay cuentas, servidores, anuncios ni analíticas.

## Piezas de terceros (en `vendor/`)
- [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT), commit 78914ae
- [pdf.js](https://github.com/mozilla/pdf.js) 4.10.38 (Apache-2.0)
- zip.js (BSD-3-Clause) y fflate (MIT), incluidos en foliate-js

## Al cambiar la app
Sube el número de `CACHE` en `sw.js` para que los dispositivos reciban la versión nueva.
