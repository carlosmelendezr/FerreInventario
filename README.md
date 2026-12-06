# Inventario Ferrelink

**App publicada:** <https://carlosmelendezr.github.io/FerreInventario/> — ábrela en Chrome Android e instálala desde el menú del navegador.

PWA (aplicación web instalable) para hacer **conteo físico de inventario** de los productos de Odoo, incluidos los que **no tienen código de barras**, buscándolos por nombre o referencia interna.

Todo se guarda **en el dispositivo** (IndexedDB). No hay servidor, no hay login, no sale ningún dato a internet. El resultado se exporta a un **Excel .xlsx** real con cinco hojas.

| Contar | Registrar cantidad |
|---|---|
| ![Pantalla de conteo](docs/contar.png) | ![Hoja de cantidad](docs/conteo.png) |

| Revisar productos | Exportar |
|---|---|
| ![Lista de productos](docs/productos.png) | ![Exportación](docs/exportar.png) |


---

## 1. Qué resuelve

| Problema | Solución en la app |
|---|---|
| El producto no tiene código de barras | Búsqueda por nombre, referencia interna o código; pestaña **Sin código** para atacarlos aparte |
| La señal del almacén es mala | Funciona sin conexión después de la primera carga |
| El conteo se pierde si se cierra el navegador | Cada cantidad se guarda al instante en IndexedDB |
| Hay que entregar el resultado en Excel | Genera `.xlsx` en el propio teléfono, sin librerías externas ni internet |
| Varios inventarios a la vez | Sesiones de conteo independientes |
| El catálogo cambia y hay que actualizarlo | Se sube el CSV al repositorio y la app lo descarga con un toque |

## 2. Flujo de trabajo

```
1. Ajustes → Importar catálogo   (CSV exportado de Odoo)
2. Contar → buscar / escanear → escribir cantidad → Guardar
3. Productos → revisar diferencias, corregir, agregar productos sueltos
4. Exportar → Descargar Excel (.xlsx)
5. (Opcional) Ajuste de inventario en Odoo con la hoja "Conteo"
```

### Detalles que conviene conocer

- **Conteo a ciegas** (Ajustes → Preferencias): oculta el stock teórico para que el operador no se deje influir.
- **Ubicación por defecto**: si todo el conteo es en el mismo pasillo, se rellena sola.
- **Sesiones**: cada sesión tiene sus propios conteos. Sirve para comparar dos conteos del mismo almacén o separar sucursales.
- **Borrar un conteo**: dentro de la hoja de cantidad, botón *Borrar*.

## 3. Cargar el catálogo

### Opción A — Desde el propio repositorio (la más cómoda)

La app descarga el catálogo publicado en el mismo sitio: **Ajustes → Catálogo de productos → Cargar del repositorio**.

![Ajustes: catálogo del repositorio](docs/ajustes.png)

Para actualizarlo basta reemplazar el archivo y hacer `push`:

```
data/catalogo.csv      ← tu exportación de Odoo (o cualquier CSV con encabezados)
data/catalogos.json    ← opcional: lista de catálogos disponibles
```

- Sin `data/catalogos.json`, el botón descarga `data/catalogo.csv`.
- Con el JSON, la app muestra un botón por catálogo (útil para varias sucursales o líneas de producto):

```json
[
  { "nombre": "Ferretería Centro", "archivo": "catalogo.csv", "descripcion": "Sucursal centro" },
  { "nombre": "Eléctrico", "archivo": "electrico.csv", "descripcion": "Solo materiales eléctricos" }
]
```

El service worker sirve `data/` **siempre desde la red** cuando hay conexión, así que un `push` se ve al instante en el teléfono; sin conexión usa la última copia descargada.

Para convertir un export nuevo de Odoo sin tocar el archivo a mano:

```bash
python tools/preparar-catalogo.py "C:\Users\...\Producto (product.template).csv"
```

Toma las columnas por nombre (el orden da igual), descarta la de categoría, escribe `data/catalogo.csv` en `;` con BOM y muestra cuántos productos son nuevos, cuántos desaparecieron y qué cantidades cambiaron.

Para dejar todo el inventario en cero (conteo inicial):

```bash
python tools/preparar-catalogo.py data/catalogo.csv --cero
```

Así cada producto arranca con teórico 0 y todo lo que se cuente queda como diferencia, que es lo que se quiere cuando se está levantando el inventario desde cero.

**Contenido actual:** los 631 productos del export de Odoo `Producto (product.template)`, con el **inventario a cero a propósito** (conteo inicial). Antes de ponerlo a cero el archivo traía 80.825 unidades en 508 productos; para volver a esa versión basta reconvertir el export original. Se conservaron las columnas `Referencia interna`, `Nombre`, `Unidad de medida` y `Cantidad a la mano`; se descartó la columna de categoría porque Odoo la exportó como *# Productos* (un número), no como nombre.

> Los 631 productos vienen **sin código de barras**: la columna existe en el export pero está vacía en Odoo. Si quieres poder escanear, exporta desde **Productos → Variantes** (`product.product`) agregando la columna `Código de barras`; el resto funciona igual.

### Opción B — Exportar desde Odoo y subirlo desde el teléfono

1. En Odoo: **Inventario → Productos → Productos**.
2. Seleccionar los productos (o todos) → **Acción → Exportar**.
3. Añadir estas columnas (el orden no importa, los nombres tampoco: se reconocen alias):

   | Campo de Odoo | Para qué sirve |
   |---|---|
   | `Referencia interna` (`default_code`) | Búsqueda y coincidencia principal |
   | `Código de barras` (`barcode`) | Escaneo y hoja "Sin código" |
   | `Nombre` (`name`) | Búsqueda por texto |
   | `UdM` / `Unidad de medida` | Se muestra junto a la cantidad |
   | `Categoría del producto` | Filtro visual y hoja de catálogo |
   | `Cantidad a mano` (`qty_available`) | Stock teórico para calcular diferencias |

4. Formato **CSV** (con coma o punto y coma, da igual: se detecta solo).
5. En la app: **Ajustes → Catálogo de productos → Elegir archivo CSV**.

También puedes **copiar las celdas desde Excel y pegarlas** en el desplegable *"o pegar texto"*: se detecta el tabulador.

> Al reimportar, los productos se **actualizan** (por referencia, código de barras o nombre) sin perder los conteos ya hechos. Los productos nuevos se agregan y los que desaparecen del CSV **no** se borran de la app.

### Opción C — API de Odoo

No está implementada para no pedir credenciales ni depender de la red. Si más adelante quieres que la app descargue el catálogo directamente (`search_read` sobre `product.product`), el punto de conexión está aislado en `js/app.js` → función `importText`.

## 4. Qué contiene el Excel

| Hoja | Contenido |
|---|---|
| **Resumen** | Sesión, fecha, avance, diferencias netas, productos sin código |
| **Conteo** | Solo lo contado: código, código de barras, producto, UdM, ubicación, contado, teórico, diferencia, nota, fecha |
| **Diferencias** | Lo mismo, filtrado y ordenado por magnitud de la diferencia |
| **Sin código** | Todos los productos sin código de barras y si ya se contaron |
| **Catálogo** | El catálogo completo tal como está en la app |

Las cantidades son celdas **numéricas** (no texto), con encabezado fijo y formato listo para filtrar.

### Llevarlo a Odoo

La hoja **Conteo** tiene las tres columnas que necesita un ajuste de inventario: producto/referencia, ubicación y cantidad contada. En Odoo:

1. **Inventario → Operaciones → Ajustes de inventario**.
2. Importar el archivo (o cargar las líneas a mano) usando *Cantidad contada*.
3. **Validar** el ajuste.

⚠️ El ajuste mueve stock real. Prueba primero con 2–3 líneas en una base de pruebas y revisa las diferencias antes de aplicar todo. La app **no** escribe en Odoo: solo prepara el archivo.

## 5. Probarla en la computadora

Requiere Node.js (para el servidor estático) o cualquier servidor de archivos:

```bash
node tools/serve.js 8137
```

Abrir <http://127.0.0.1:8137>. En Chrome/Edge aparece el botón de instalar en la barra de direcciones.

## 6. Instalarla en el teléfono (Android)

La app ya está publicada con **GitHub Pages** en <https://carlosmelendezr.github.io/FerreInventario/>, así que solo hay que:

1. Abrir esa dirección en **Chrome Android**.
2. Menú (⋮) → **Instalar aplicación** / *Agregar a la pantalla principal*.
3. Abrirla desde el icono: se ve a pantalla completa, funciona sin datos móviles y los conteos quedan en el teléfono.

El repositorio es <https://github.com/carlosmelendezr/FerreInventario>. Cada `push` a `main` republica el sitio automáticamente (Pages sirve la raíz de la rama, sin compilar nada).

Otras vías, si algún día hacen falta:

1. **Otro hosting estático** (Netlify Drop, Vercel, Cloudflare Pages): se sube la carpeta tal cual.
2. **Servidor local con HTTPS** en la misma red del almacén (el certificado autofirmado obliga a aceptar excepciones y algunos navegadores no la dejan instalar).
3. **APK** con [Capacitor](https://capacitorjs.com/): la app es HTML/CSS/JS puro, así que se envuelve sin cambios y queda 100% local sin depender de ningún dominio.

> Los datos **no viajan** al servidor que aloja los archivos: son archivos estáticos. El conteo vive en el navegador del teléfono.

## 7. Respaldos

- **Ajustes → Datos → Respaldo JSON**: descarga todo (productos, sesiones y conteos) en un archivo.
- **Restaurar**: reemplaza los datos del dispositivo por los del respaldo.
- El Excel también sirve de respaldo legible.

## 8. Estructura

```
index.html              interfaz (una sola página, vistas por secciones)
styles.css              estilos móvil primero, con modo oscuro
manifest.webmanifest    metadatos de instalación
sw.js                   service worker (caché sin conexión)
js/core.js              lógica pura: CSV, búsqueda, resumen, hojas de Excel
js/xlsx.js              escritor .xlsx propio (ZIP + OOXML, sin dependencias)
js/db.js                IndexedDB
js/app.js               interfaz y eventos
data/catalogo.csv       catálogo que descarga la app (reemplázalo por el tuyo)
data/catalogos.json     lista opcional de catálogos publicados
icons/                  iconos 192, 512 y apple-touch
sample/                 catálogo de ejemplo para probar
tools/serve.js          servidor estático local
tools/preparar-catalogo.py  convierte un export de Odoo al CSV publicado
tools/e2e.js            prueba de extremo a extremo vía DevTools Protocol
tests/test-core.js      pruebas de la lógica
```

Sin `npm install`, sin build, sin CDN: los archivos se sirven tal cual.

## 9. Pruebas

```bash
node tests/test-core.js
```

Verifica el parser de CSV, la búsqueda, el cálculo de diferencias, la generación de las hojas, la lista de catálogos publicados y la validez del ZIP/XLSX generado.

Para la prueba de navegador (requiere Chrome con `--remote-debugging-port=9222` y el servidor local arriba):

```bash
node tools/e2e.js http://127.0.0.1:8137/
```

Importa el catálogo, cuenta dos productos, recarga para comprobar la persistencia, abre la app sin conexión, descarga el Excel y vuelve a importar desde `data/catalogo.csv`. Guarda capturas en `tmp/e2e/`. Son 17 comprobaciones.

## 10. Límites conocidos

- **Sin conexión con Odoo**: el catálogo y el ajuste son manuales (CSV de ida y vuelta).
- **Un conteo por producto y sesión**: si el mismo producto está en dos ubicaciones y se quiere desglosar, hay que usar una sesión por ubicación.
- **Escaneo**: usa `BarcodeDetector` (Chrome/Edge Android). En navegadores sin esa API el botón avisa y queda la búsqueda por texto.
- **Cámara**: requiere HTTPS o `localhost`.
- **IndexedDB** puede borrarse si el usuario limpia los datos del sitio; conviene marcar el almacenamiento como persistente (lo pide el botón superior) y bajar respaldos.
