/* Pruebas de la lógica pura y del escritor de Excel. Ejecutar: node tests/test-core.js */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  parseNumber, detectDelimiter, parseDelimited, rowsToProducts, searchProducts,
  summarize, countKey, makeProduct, buildExportSheets, toCSV, formatNumber,
  normalizeCatalogList, fieldForHeader,
} from '../js/core.js';
import { writeWorkbook } from '../js/xlsx.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.error(`  FALLA  ${label}\n         esperado: ${JSON.stringify(expected)}\n         obtenido: ${JSON.stringify(actual)}`);
  } else {
    console.log(`  ok     ${label}`);
  }
}
function assert(label, cond) {
  if (cond) console.log(`  ok     ${label}`);
  else {
    failures++;
    console.error(`  FALLA  ${label}`);
  }
}

console.log('\n== parseNumber ==');
check('entero', parseNumber('450'), 450);
check('decimal con coma', parseNumber('320,5'), 320.5);
check('miles con punto y coma decimal', parseNumber('1.234,50'), 1234.5);
check('miles anglosajon', parseNumber('1,234.50'), 1234.5);
check('vacío', parseNumber(''), 0);
check('basura', parseNumber('n/d', 0), 0);
check('con unidad', parseNumber('12 uds'), 12);
check('punto decimal de Odoo', parseNumber('22.903'), 22.903);
check('entero grande sin separador', parseNumber('22903'), 22903);
check('decimal corto', parseNumber('1.5'), 1.5);
check('cero con decimales', parseNumber('0.500'), 0.5);
check('coma decimal', parseNumber('1,5'), 1.5);
check('un solo separador no agrupa miles', parseNumber('1.150'), 1.15);
check('separador repetido es de miles', parseNumber('1.234.567'), 1234567);
check('separador repetido con coma', parseNumber('1,234,567'), 1234567);
check('negativo decimal', parseNumber('-1.150'), -1.15);

console.log('\n== importación del CSV de ejemplo ==');
const csv = readFileSync(join(root, 'sample', 'catalogo-ejemplo.csv'), 'utf8');
check('separador detectado', detectDelimiter(csv), ';');
const rows = parseDelimited(csv);
check('filas (1 cabecera + 20)', rows.length, 21);
check('columnas', rows[1].length, 6);
check('comillas de pulgada intactas', rows[1][2], 'Tornillo autoperforante 8x1 1/2"');
check('última columna numérica', rows[20][5], '148,75');

const { products, skipped } = rowsToProducts(rows);
check('productos importados', products.length, 20);
check('filas descartadas', skipped, 0);
check('sin código de barras', products.filter((p) => !p.barcode).length, 10);
check('decimal con coma parseado', products.find((p) => p.code === 'FER-0019').theoretical, 320.5);
check('decimal 2', products.find((p) => p.code === 'FER-0020').theoretical, 148.75);
check('nombre con acentos', products.find((p) => p.code === 'FER-0011').name, 'Llave ajustable 10"');

console.log('\n== búsqueda ==');
check('por nombre', searchProducts(products, 'tornillo').length, 2);
check('por referencia exacta primero', searchProducts(products, 'fer-0007')[0].code, 'FER-0007');
check('por barcode exacto', searchProducts(products, '7591234567904')[0].code, 'FER-0011');
check('acentos ignorados', searchProducts(products, 'electric').length, 4);
check('plural distinto', searchProducts(products, 'electrico').length, 2);
check('multi token', searchProducts(products, 'disco corte').length, 2);
check('sin resultados', searchProducts(products, 'zzzz').length, 0);

console.log('\n== resumen y export ==');
const p1 = products[0];
const p2 = products[2]; // sin barcode
const counts = new Map();
counts.set(countKey('s1', p1.id), { key: countKey('s1', p1.id), sessionId: 's1', productId: p1.id, qty: 440, location: 'A-01', note: 'faltan 10', updatedAt: new Date().toISOString() });
counts.set(countKey('s1', p2.id), { key: countKey('s1', p2.id), sessionId: 's1', productId: p2.id, qty: 1200, location: 'A-02', note: '', updatedAt: new Date().toISOString() });

const stats = summarize(products, counts, 's1');
check('total', stats.total, 20);
check('contados', stats.counted, 2);
check('pendientes', stats.pending, 18);
check('con diferencia', stats.withDiff, 1);
check('diferencia neta', stats.sumDiff, -10);
check('sin código pendientes', stats.noBarcodePending, 9);

const sheets = buildExportSheets({ products, counts, session: { id: 's1', name: 'Conteo diciembre' } });
check('5 hojas', sheets.map((s) => s.name), ['Resumen', 'Conteo', 'Diferencias', 'Sin código', 'Catálogo']);
check('filas conteo', sheets[1].rows.length, 3);
check('solo 1 diferencia', sheets[2].rows.length, 2);
check('sin código', sheets[3].rows.length, 11);
check('catálogo completo', sheets[4].rows.length, 21);
check('celda numérica es number', typeof sheets[1].rows[1][5], 'number');

console.log('\n== encabezados reales de Odoo ==');
check('Cantidad a la mano', fieldForHeader('Cantidad a la mano'), 'theoretical');
check('Cantidad a mano', fieldForHeader('Cantidad a mano'), 'theoretical');
check('Unidad de medida', fieldForHeader('Unidad de medida'), 'uom');
check('Categoria del producto', fieldForHeader('Categoría del producto'), 'category');
check('columna de conteo no se confunde con categoria', fieldForHeader('Categoría del producto/# Productos'), null);
check('Referencia interna', fieldForHeader('Referencia interna'), 'code');
check('Nombre', fieldForHeader('Nombre'), 'name');

const exportOdoo = 'Referencia interna;Nombre;Unidad de medida;Cantidad a la mano\r\nABR023;"ABRAZADERA EMT 1 1/2"" DE 1 PATA";PZA;30\r\n';
const { products: exportados } = rowsToProducts(parseDelimited(exportOdoo));
check('export real: un producto', exportados.length, 1);
check('export real: cantidad parseada', exportados[0].theoretical, 30);
check('export real: nombre con pulgadas', exportados[0].name, 'ABRAZADERA EMT 1 1/2" DE 1 PATA');

console.log('\n== lista de catálogos del repositorio ==');
check('sin JSON usa el catálogo por defecto', normalizeCatalogList(null).map((c) => c.archivo), ['catalogo.csv']);
check('arreglo válido', normalizeCatalogList([{ nombre: 'Central', archivo: 'central.csv' }, { archivo: 'sucursal.csv' }]).map((c) => c.nombre), ['Central', 'sucursal.csv']);
check('forma { catalogos }', normalizeCatalogList({ catalogos: [{ nombre: 'X', archivo: 'x.csv', descripcion: 'd' }] })[0].descripcion, 'd');
check('arreglo vacío cae al respaldo', normalizeCatalogList([]).length, 1);
check('descarta rutas inseguras', normalizeCatalogList([{ archivo: '../../etc/passwd' }, { archivo: 'https://x/y.csv' }]).map((c) => c.archivo), ['catalogo.csv']);
check('quita barra inicial', normalizeCatalogList([{ archivo: '/catalogo.csv' }])[0].archivo, 'catalogo.csv');

console.log('\n== CSV de salida ==');
const out = toCSV([['a', 'b;c'], ['1', 'd"e']]);
assert('BOM al inicio', out.charCodeAt(0) === 0xfeff);
assert('escapa separador', out.includes('"b;c"'));
assert('escapa comilla', out.includes('"d""e"'));

console.log('\n== escritor XLSX ==');
const bytes = writeWorkbook(sheets);
assert('bytes generados', bytes.length > 2000);
check('firma ZIP', [bytes[0], bytes[1]], [0x50, 0x4b]);
mkdirSync(join(root, 'tmp'), { recursive: true });
writeFileSync(join(root, 'tmp', 'prueba.xlsx'), bytes);
console.log(`  ok     escrito tmp/prueba.xlsx (${bytes.length} bytes)`);

console.log('\n== formato ==');
check('miles es-VE', formatNumber(1234.5), '1.234,5');

console.log(failures === 0 ? '\nTODO OK\n' : `\n${failures} FALLAS\n`);
process.exit(failures === 0 ? 0 : 1);
