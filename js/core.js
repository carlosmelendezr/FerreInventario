/* ============================================================
   core.js — Lógica pura (sin DOM, sin red, sin dependencias)
   Se puede probar con Node directamente.
   ============================================================ */

/* ---------- utilidades básicas ---------- */

export function uuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function nowISO() {
  return new Date().toISOString();
}

/** Minúsculas, sin acentos, sin dobles espacios. Sirve para comparar y buscar. */
export function fold(s) {
  return String(s == null ? '' : s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Clave de encabezado: "Código de Barras" -> "codigo de barras" */
export function normalizeKey(h) {
  return fold(h).replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Número tolerante: "1.234,50", "1,234.50", "12 uds" -> 1234.5
 *
 * Criterio, sin adivinar el país:
 *  - Con los dos separadores, el último es el decimal.
 *  - Con un solo separador, es decimal ("22.903" son veintidós milésimas y
 *    "1,5" es uno y medio). Odoo exporta con punto decimal, así que adivinar
 *    "miles" aquí convertiría 22,903 kg en 22.903 kg.
 *  - Si el separador se repite (1.234.567 / 1,234,567) son separadores de miles.
 */
export function parseNumber(value, fallback = 0) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;

  let s = String(value).trim().replace(/\s|uds?\.?$/gi, '');
  if (!s) return fallback;

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');

  if (hasComma && hasDot) {
    // El último separador es el decimal
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (hasComma || hasDot) {
    const sep = hasComma ? ',' : '.';
    const partes = s.split(sep);
    if (partes.length > 2) {
      s = partes.join('');
    } else {
      s = s.replace(sep, '.');
    }
  }

  const n = Number(s.replace(/[^0-9.\-+]/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** 1234.5 -> "1.234,5" (formato es-VE / es-ES) */
export function formatNumber(n, maxDecimals = 2) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('es-VE', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  });
}

/* ---------- CSV / texto delimitado ---------- */

/** Detecta el separador contando apariciones fuera de comillas en la cabecera. */
export function detectDelimiter(text) {
  const candidates = [';', '\t', ',', '|'];
  const firstLine = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.trim()) || '';
  let best = ',';
  let bestCount = 0;
  for (const d of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = d;
    }
  }
  return best;
}

/** Parser RFC4180 tolerante (comillas, comillas escapadas, saltos dentro de campo). */
export function parseDelimited(text, delimiter) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const d = delimiter || detectDelimiter(src);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    // Solo abre comillas al inicio del campo: así una pulgada (8x1 1/2")
    // o un texto con comillas sueltas no rompe la fila.
    if (ch === '"' && field === '') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === d) {
      row.push(field);
      field = '';
      i++;
      continue;
    }
    if (ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  row.push(field);
  rows.push(row);

  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

/* ---------- importación de catálogo ---------- */

export const FIELD_ALIASES = {
  code: [
    'default code', 'referencia interna', 'referencia', 'codigo', 'codigo interno',
    'codigo producto', 'ref', 'sku', 'internal reference', 'articulo', 'clave',
  ],
  barcode: [
    'barcode', 'codigo de barras', 'ean', 'ean13', 'ean 13', 'upc', 'gtin',
    'codigo barra', 'barra',
  ],
  name: [
    'name', 'nombre', 'producto', 'descripcion', 'nombre del producto',
    'descripcion del producto', 'product name', 'nombre producto', 'detalle',
  ],
  uom: ['uom', 'udm', 'unidad', 'unidad de medida', 'uom id', 'unidad medida', 'medida'],
  category: ['categ', 'categoria', 'categoria id', 'category', 'familia', 'rubro', 'categoria del producto', 'categoria de producto'],
  theoretical: [
    'qty available', 'cantidad a mano', 'cantidad a la mano', 'cantidad en mano',
    'cantidad a la mano total', 'qty on hand', 'cantidad disponible', 'cantidad',
    'stock', 'existencia', 'existencias', 'on hand', 'disponible', 'saldo',
    'cantidad en stock',
  ],
  location: ['ubicacion', 'location', 'almacen', 'deposito', 'estante', 'pasillo'],
  notes: ['notas', 'note', 'observaciones', 'comentario'],
};

const ALIAS_LOOKUP = (() => {
  const map = Object.create(null);
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    for (const alias of aliases) {
      const k = normalizeKey(alias);
      if (!(k in map)) map[k] = field;
    }
  }
  return map;
})();

export function fieldForHeader(header) {
  return ALIAS_LOOKUP[normalizeKey(header)] || null;
}

/**
 * Convierte filas crudas (matriz) en productos.
 * Lanza Error si no reconoce la fila de encabezados.
 */
export function rowsToProducts(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { products: [], skipped: 0, headers: [] };
  }

  const rawHeaders = rows[0].map((h) => String(h || '').trim());
  const mapped = rawHeaders.map(fieldForHeader);
  const recognised = mapped.filter(Boolean);

  if (!recognised.includes('name') && !recognised.includes('code') && !recognised.includes('barcode')) {
    throw new Error(
      'No se reconoció la fila de encabezados. Se esperaba al menos una columna de Nombre, Referencia o Código de barras.'
    );
  }

  const products = [];
  let skipped = 0;
  const seen = new Set();

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const item = {};

    for (let c = 0; c < mapped.length; c++) {
      const field = mapped[c];
      if (!field) continue;
      const value = row[c] == null ? '' : String(row[c]).trim();
      if (value !== '' && item[field] == null) item[field] = value;
    }

    const name = (item.name || '').trim();
    const code = (item.code || '').trim();
    const barcode = (item.barcode || '').trim();

    if (!name && !code && !barcode) {
      skipped++;
      continue;
    }

    const product = makeProduct({
      name: name || code || barcode,
      code,
      barcode,
      uom: item.uom || '',
      category: item.category || '',
      theoretical: item.theoretical != null ? parseNumber(item.theoretical) : 0,
      location: item.location || '',
      notes: item.notes || '',
    });

    const dedupeKey = product.code ? 'c:' + fold(product.code) : product.barcode ? 'b:' + fold(product.barcode) : 'n:' + fold(product.name);
    if (seen.has(dedupeKey)) {
      skipped++;
      continue;
    }
    seen.add(dedupeKey);
    products.push(product);
  }

  return { products, skipped, headers: rawHeaders };
}

/** Catálogo por defecto cuando el repositorio no publica data/catalogos.json */
export const DEFAULT_REPO_CATALOG = [{ nombre: 'Catálogo del repositorio', archivo: 'catalogo.csv', descripcion: '' }];

/**
 * Normaliza la lista publicada en data/catalogos.json.
 * Acepta tanto un arreglo como { catalogos: [...] }.
 * Descarta rutas absolutas y saltos de directorio por seguridad.
 */
export function normalizeCatalogList(json, fallback = DEFAULT_REPO_CATALOG) {
  const raw = Array.isArray(json) ? json : json && Array.isArray(json.catalogos) ? json.catalogos : null;
  if (!raw) return fallback.slice();

  const clean = raw
    .filter((item) => item && typeof item.archivo === 'string')
    .map((item) => {
      const archivo = item.archivo.trim().replace(/^\/+/, '');
      if (!archivo || archivo.includes('..') || /^[a-z]+:/i.test(archivo)) return null;
      return {
        nombre: String(item.nombre || archivo).trim() || archivo,
        archivo,
        descripcion: String(item.descripcion || '').trim(),
      };
    })
    .filter(Boolean);

  return clean.length ? clean : fallback.slice();
}

export function makeProduct(input = {}) {
  const ts = nowISO();
  return {
    id: input.id || uuid(),
    name: String(input.name || '').trim() || '(sin nombre)',
    code: String(input.code || '').trim(),
    barcode: String(input.barcode || '').trim(),
    uom: String(input.uom || '').trim(),
    category: String(input.category || '').trim(),
    theoretical: Number.isFinite(Number(input.theoretical)) ? Number(input.theoretical) : 0,
    location: String(input.location || '').trim(),
    notes: String(input.notes || '').trim(),
    createdAt: input.createdAt || ts,
    updatedAt: ts,
  };
}

/**
 * Fusiona el catálogo entrante con el existente usando código, barcode o nombre.
 * Conserva el id existente para no perder los conteos ya hechos.
 */
export function upsertProducts(existing, incoming) {
  const byKey = new Map();
  const index = (p) => {
    if (p.code) byKey.set('c:' + fold(p.code), p);
    if (p.barcode) byKey.set('b:' + fold(p.barcode), p);
    byKey.set('n:' + fold(p.name), p);
  };
  existing.forEach(index);

  let added = 0;
  let updated = 0;
  const result = existing.map((p) => ({ ...p }));

  for (const inc of incoming) {
    const match =
      (inc.code && byKey.get('c:' + fold(inc.code))) ||
      (inc.barcode && byKey.get('b:' + fold(inc.barcode))) ||
      byKey.get('n:' + fold(inc.name));

    if (match) {
      const target = result.find((p) => p.id === match.id);
      if (!target) continue;
      target.name = inc.name || target.name;
      target.code = inc.code || target.code;
      target.barcode = inc.barcode || target.barcode;
      target.uom = inc.uom || target.uom;
      target.category = inc.category || target.category;
      target.location = inc.location || target.location;
      target.theoretical = inc.theoretical !== 0 ? inc.theoretical : target.theoretical;
      target.updatedAt = nowISO();
      updated++;
    } else {
      const created = { ...inc, id: inc.id || uuid() };
      result.push(created);
      index(created);
      added++;
    }
  }

  return { products: result, added, updated };
}

/* ---------- búsqueda ---------- */

/**
 * Búsqueda por referencia, código de barras y nombre.
 * Devuelve los productos ordenados por relevancia.
 */
export function searchProducts(products, query, limit = 60) {
  const q = fold(query);
  if (!q) {
    return products
      .slice()
      .sort((a, b) => fold(a.name).localeCompare(fold(b.name), 'es'))
      .slice(0, limit);
  }

  const tokens = q.split(' ').filter(Boolean);
  const scored = [];

  for (const p of products) {
    const code = fold(p.code);
    const barcode = fold(p.barcode);
    const name = fold(p.name);
    const category = fold(p.category);

    let score = Infinity;

    if (barcode === q || code === q) score = 0;
    else if (code.startsWith(q) || barcode.startsWith(q)) score = 1;
    else if (code.includes(q) || barcode.includes(q)) score = 2;
    else if (name.startsWith(q)) score = 3;
    else if (name.split(' ').some((w) => w.startsWith(q))) score = 4;
    else if (name.includes(q)) score = 5;
    else if (category.includes(q)) score = 6;
    else if (tokens.length > 1 && tokens.every((t) => name.includes(t) || code.includes(t) || barcode.includes(t))) score = 7;

    if (score !== Infinity) {
      // Desempate: productos sin contar primero, luego por nombre
      scored.push({ p, score });
    }
  }

  scored.sort((a, b) => a.score - b.score || fold(a.p.name).localeCompare(fold(b.p.name), 'es'));
  return scored.slice(0, limit).map((s) => s.p);
}

/* ---------- conteos ---------- */

export function countKey(sessionId, productId) {
  return sessionId + '|' + productId;
}

export function getCount(counts, sessionId, productId) {
  return counts.get(countKey(sessionId, productId)) || null;
}

/** Resumen del estado de la sesión. */
export function summarize(products, counts, sessionId) {
  let counted = 0;
  let withDiff = 0;
  let sumDiff = 0;
  let noBarcode = 0;
  let noBarcodePending = 0;
  let units = 0;

  for (const p of products) {
    const c = getCount(counts, sessionId, p.id);
    if (!p.barcode) {
      noBarcode++;
      if (!c) noBarcodePending++;
    }
    if (c) {
      counted++;
      units += c.qty;
      const diff = round2(c.qty - p.theoretical);
      if (Math.abs(diff) > 0.0001) {
        withDiff++;
        sumDiff = round2(sumDiff + diff);
      }
    }
  }

  return {
    total: products.length,
    counted,
    pending: products.length - counted,
    withDiff,
    sumDiff,
    units: round2(units),
    noBarcode,
    noBarcodePending,
    progress: products.length ? counted / products.length : 0,
  };
}

/* ---------- exportación ---------- */

function localStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fileStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/**
 * Construye las hojas del libro de Excel como datos puros.
 * Cada hoja: { name, rows: [[...]], widths?: number[], freeze?: boolean }
 */
export function buildExportSheets({ products, counts, session, generatedAt = new Date() }) {
  const sessionId = session ? session.id : 'default';
  const stats = summarize(products, counts, sessionId);
  const rowsConteo = [];
  const rowsDiff = [];

  const sorted = products
    .slice()
    .sort((a, b) => fold(a.name).localeCompare(fold(b.name), 'es'));

  for (const p of sorted) {
    const c = getCount(counts, sessionId, p.id);
    const qty = c ? c.qty : null;
    const diff = c ? round2(c.qty - p.theoretical) : null;
    const row = [
      p.code || '',
      p.barcode || '',
      p.name,
      p.uom || '',
      (c && c.location) || p.location || '',
      qty === null ? '' : qty,
      p.theoretical,
      diff === null ? '' : diff,
      (c && c.note) || '',
      c ? localStamp(new Date(c.updatedAt)) : '',
    ];
    if (c) rowsConteo.push(row);
    if (c && Math.abs(diff) > 0.0001) rowsDiff.push(row);
  }

  rowsDiff.sort((a, b) => Math.abs(b[7]) - Math.abs(a[7]));

  const header = ['Código', 'Código de barras', 'Producto', 'UdM', 'Ubicación', 'Contado', 'Teórico', 'Diferencia', 'Nota', 'Actualizado'];
  const widths = [16, 18, 46, 8, 18, 10, 10, 10, 32, 18];

  const rowsSinCodigo = products
    .filter((p) => !p.barcode)
    .sort((a, b) => fold(a.name).localeCompare(fold(b.name), 'es'))
    .map((p) => {
      const c = getCount(counts, sessionId, p.id);
      return [p.code || '', p.name, p.uom || '', p.theoretical, c ? c.qty : '', c ? 'Contado' : 'Pendiente'];
    });

  const rowsCatalogo = sorted.map((p) => [p.code || '', p.barcode || '', p.name, p.category || '', p.uom || '', p.theoretical, p.location || '']);

  const resumen = [
    ['INVENTARIO FERRELINK'],
    [''],
    ['Sesión', (session && session.name) || 'Sin nombre'],
    ['Generado', localStamp(generatedAt)],
    [''],
    ['Productos en catálogo', stats.total],
    ['Productos contados', stats.counted],
    ['Pendientes', stats.pending],
    ['Avance', Number((stats.progress * 100).toFixed(1)) + '%'],
    [''],
    ['Con diferencia', stats.withDiff],
    ['Diferencia neta (unidades)', stats.sumDiff],
    ['Unidades contadas', stats.units],
    [''],
    ['Productos sin código de barras', stats.noBarcode],
    ['Sin código y sin contar', stats.noBarcodePending],
  ];

  return [
    { name: 'Resumen', rows: resumen, widths: [40, 26], freeze: false },
    { name: 'Conteo', rows: [header, ...rowsConteo], widths, freeze: true },
    { name: 'Diferencias', rows: [header, ...rowsDiff], widths, freeze: true },
    { name: 'Sin código', rows: [['Código', 'Producto', 'UdM', 'Teórico', 'Contado', 'Estado'], ...rowsSinCodigo], widths: [16, 46, 8, 10, 10, 12], freeze: true },
    { name: 'Catálogo', rows: [['Código', 'Código de barras', 'Producto', 'Categoría', 'UdM', 'Teórico', 'Ubicación'], ...rowsCatalogo], widths: [16, 18, 46, 26, 8, 10, 18], freeze: true },
  ];
}

/** CSV con BOM y separador configurable, listo para Excel en español. */
export function toCSV(rows, delimiter = ';') {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    if (s.includes('"') || s.includes(delimiter) || s.includes('\n') || s.includes('\r')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  };
  const body = rows.map((r) => r.map(esc).join(delimiter)).join('\r\n');
  return '\uFEFF' + body;
}
