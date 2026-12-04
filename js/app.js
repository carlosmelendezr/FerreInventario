/* ============================================================
   app.js — Lógica de la interfaz
   ============================================================ */

import * as core from './core.js';
import { writeWorkbook, toBlob } from './xlsx.js';
import * as db from './db.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  products: [],
  counts: new Map(),
  sessions: [],
  session: null,
  settings: { blind: false, defaultLocation: '', currentSessionId: null },
  view: 'count',
  query: '',
  countFilter: 'all',
  productFilter: 'all',
  productQuery: '',
  counting: null,
  editing: null,
  scanner: null,
};

/* ---------------- utilidades de interfaz ---------------- */

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function toast(message, ms = 2400) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function downloadText(text, filename, mime = 'text/csv;charset=utf-8') {
  download(new Blob([text], { type: mime }), filename);
}

/* ---------------- sesiones ---------------- */

async function createSession(name) {
  const session = {
    id: core.uuid(),
    name: name || 'Conteo ' + new Date().toLocaleDateString('es-VE'),
    startedAt: new Date().toISOString(),
  };
  await db.put('sessions', session);
  state.sessions.unshift(session);
  await setSession(session);
  return session;
}

async function setSession(session) {
  state.session = session;
  state.settings.currentSessionId = session.id;
  await db.setSetting('currentSessionId', session.id);
  state.counts = await loadCounts(session.id);
  renderAll();
}

async function loadCounts(sessionId) {
  const all = await db.getAll('counts');
  const map = new Map();
  for (const c of all) {
    if (c.sessionId === sessionId) map.set(c.key, c);
  }
  return map;
}

/* ---------------- arranque ---------------- */

async function init() {
  try {
    await db.openDB();
  } catch (err) {
    document.body.innerHTML = `<div class="empty" style="padding-top:80px"><strong>No se pudo abrir el almacenamiento local</strong>${esc(err.message)}<br><br>Prueba sin el modo privado del navegador.</div>`;
    return;
  }

  state.settings = await db.loadSettings(state.settings);
  state.products = await db.getAll('products');
  state.sessions = (await db.getAll('sessions')).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));

  if (!state.sessions.length) {
    const session = {
      id: core.uuid(),
      name: 'Conteo inicial',
      startedAt: new Date().toISOString(),
    };
    await db.put('sessions', session);
    state.sessions = [session];
  }

  state.session =
    state.sessions.find((s) => s.id === state.settings.currentSessionId) || state.sessions[0];
  await db.setSetting('currentSessionId', state.session.id);
  state.counts = await loadCounts(state.session.id);

  bindEvents();
  renderAll();
  registerServiceWorker();
}

/* ---------------- render ---------------- */

function renderAll() {
  renderHeader();
  renderCountList();
  renderProducts();
  renderExport();
  renderSettings();
}

function renderHeader() {
  const s = core.summarize(state.products, state.counts, state.session.id);

  $('#sessionLabel').textContent = state.session ? state.session.name : 'Sin sesión';
  $('#progressBar').style.width = (s.progress * 100).toFixed(1) + '%';

  $('#statsRow').innerHTML = `
    <span><b>${s.counted}</b> de ${s.total} contados</span>
    <span><b>${s.pending}</b> pendientes</span>
    ${s.withDiff ? `<span><b>${s.withDiff}</b> con diferencia</span>` : ''}
  `;

  const chipAll = $('#chipAll');
  const chipPending = $('#chipPending');
  const chipCounted = $('#chipCounted');
  const chipNoBarcode = $('#chipNoBarcode');
  if (chipAll) chipAll.textContent = s.total;
  if (chipPending) chipPending.textContent = s.pending;
  if (chipCounted) chipCounted.textContent = s.counted;
  if (chipNoBarcode) chipNoBarcode.textContent = s.noBarcode;
}

function countFor(product) {
  return core.getCount(state.counts, state.session.id, product.id);
}

function itemHtml(product) {
  const c = countFor(product);
  const diff = c ? core.round2(c.qty - product.theoretical) : null;
  const subParts = [];
  if (product.code) subParts.push(`<code>${esc(product.code)}</code>`);
  if (product.barcode) subParts.push(`<code>${esc(product.barcode)}</code>`);
  if (!product.barcode) subParts.push('<span class="badge muted">sin código</span>');
  if (product.uom) subParts.push(esc(product.uom));

  const right = c
    ? `<span class="item-qty">${esc(core.formatNumber(c.qty))}<span class="unit">${esc(product.uom || '')}</span></span>
       ${diff !== null && Math.abs(diff) > 0.0001 ? `<span class="item-diff ${diff > 0 ? 'pos' : 'neg'}">${diff > 0 ? '+' : ''}${esc(core.formatNumber(diff))}</span>` : ''}`
    : `<span class="badge warn">sin contar</span>
       ${state.settings.blind ? '' : `<span class="item-diff">teórico ${esc(core.formatNumber(product.theoretical))}</span>`}`;

  return `
    <div class="item ${c ? 'is-counted' : ''}">
      <button class="item-main" data-product="${esc(product.id)}">
        <span class="item-title">${esc(product.name)}</span>
        <span class="item-sub">${subParts.join('')}</span>
      </button>
      <div class="item-right">${right}</div>
    </div>`;
}

function renderCountList() {
  const container = $('#results');
  if (!container) return;

  if (!state.products.length) {
    container.innerHTML = `
      <div class="empty">
        <strong>El catálogo está vacío</strong>
        Puedes descargarlo del repositorio o cargar un CSV desde el teléfono.
        <br><br>
        <button class="btn primary" data-repo-import>Descargar del repositorio</button>
        <br><br>
        <button class="btn ghost" data-goto="settings">Ir a Ajustes</button>
      </div>`;
    return;
  }

  let list = core.searchProducts(state.products, state.query, 3000);

  if (state.countFilter === 'pending') list = list.filter((p) => !countFor(p));
  if (state.countFilter === 'counted') list = list.filter((p) => countFor(p));
  if (state.countFilter === 'nobarcode') list = list.filter((p) => !p.barcode);

  if (!list.length) {
    container.innerHTML = state.query
      ? `<div class="empty"><strong>Sin resultados</strong>No hay productos que coincidan con «${esc(state.query)}».</div>`
      : `<div class="empty"><strong>Todo contado</strong>No quedan productos pendientes en esta sesión.</div>`;
    return;
  }

  const limite = 120;
  const visibles = list.slice(0, limite);
  container.innerHTML =
    visibles.map(itemHtml).join('') +
    (list.length > limite
      ? `<p class="muted" style="text-align:center;padding:10px">Mostrando ${limite} de ${list.length}. Escribe para buscar el resto.</p>`
      : '');
}

function productItemHtml(product) {
  const c = countFor(product);
  const diff = c ? core.round2(c.qty - product.theoretical) : null;

  const badges = [];
  if (c) badges.push(`<span class="badge ok">contado ${esc(core.formatNumber(c.qty))}</span>`);
  if (diff !== null && Math.abs(diff) > 0.0001) {
    badges.push(`<span class="badge ${diff > 0 ? 'ok' : 'danger'}">${diff > 0 ? '+' : ''}${esc(core.formatNumber(diff))}</span>`);
  }
  if (!product.barcode) badges.push('<span class="badge muted">sin código</span>');

  return `
    <div class="item">
      <div class="item-main" data-product="${esc(product.id)}" role="button" tabindex="0">
        <span class="item-title">${esc(product.name)}</span>
        <span class="item-sub">
          ${product.code ? `<code>${esc(product.code)}</code>` : '<code>—</code>'}
          ${product.category ? `<span>${esc(product.category)}</span>` : ''}
          ${badges.join('')}
        </span>
      </div>
      <button class="edit-btn" data-edit="${esc(product.id)}" aria-label="Editar ${esc(product.name)}">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
      </button>
    </div>`;
}

function renderProducts() {
  const container = $('#productList');
  if (!container) return;

  const q = state.productQuery;
  let list = q ? core.searchProducts(state.products, q, 5000) : state.products.slice().sort((a, b) => core.fold(a.name).localeCompare(core.fold(b.name), 'es'));

  switch (state.productFilter) {
    case 'pending': list = list.filter((p) => !countFor(p)); break;
    case 'counted': list = list.filter((p) => countFor(p)); break;
    case 'diff': list = list.filter((p) => { const c = countFor(p); return c && Math.abs(c.qty - p.theoretical) > 0.0001; }); break;
    case 'nobarcode': list = list.filter((p) => !p.barcode); break;
    default: break;
  }

  if (!state.products.length) {
    container.innerHTML = `<div class="empty"><strong>Sin productos</strong>Importa el catálogo o agrega uno con el botón +.</div>`;
    return;
  }

  if (!list.length) {
    container.innerHTML = `<div class="empty"><strong>Nada que mostrar</strong>Ningún producto cumple este filtro.</div>`;
    return;
  }

  const limited = list.slice(0, 200);
  container.innerHTML =
    limited.map(productItemHtml).join('') +
    (list.length > limited.length
      ? `<p class="muted" style="text-align:center;padding:10px">Mostrando ${limited.length} de ${list.length}. Afina el filtro para ver el resto.</p>`
      : '');
}

function renderExport() {
  const grid = $('#kpiGrid');
  if (!grid) return;
  const s = core.summarize(state.products, state.counts, state.session.id);

  grid.innerHTML = `
    <div class="kpi"><div class="kpi-label">Contados</div><div class="kpi-value">${s.counted}<small> / ${s.total}</small></div></div>
    <div class="kpi"><div class="kpi-label">Pendientes</div><div class="kpi-value">${s.pending}</div></div>
    <div class="kpi"><div class="kpi-label">Diferencias</div><div class="kpi-value">${s.withDiff}</div></div>
    <div class="kpi"><div class="kpi-label">Sin código</div><div class="kpi-value">${s.noBarcode}</div></div>
  `;
}

function renderSettings() {
  const info = $('#sessionInfo');
  if (!info) return;

  const s = core.summarize(state.products, state.counts, state.session.id);
  info.textContent = `${state.session.name} · ${s.counted} de ${s.total} productos contados · ${s.withDiff} con diferencia.`;

  const select = $('#sessionSelect');
  select.innerHTML = state.sessions
    .map((x) => `<option value="${esc(x.id)}" ${x.id === state.session.id ? 'selected' : ''}>${esc(x.name)}</option>`)
    .join('');

  $('#optBlind').checked = !!state.settings.blind;
  $('#optLocation').value = state.settings.defaultLocation || '';

  renderRepoList();
}

async function updateStorageInfo() {
  const el = $('#storageInfo');
  if (!el) return;
  const est = await db.estimateStorage();
  if (!est) {
    el.textContent = 'El navegador no informa el uso de almacenamiento.';
    return;
  }
  const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
  el.textContent = `Usado ${mb(est.usage)} de ${mb(est.quota)} disponibles. Almacenamiento ${persisted ? 'protegido' : 'no protegido'}.`;
}

/* ---------------- hojas (sheets) ---------------- */

function openSheet(id) {
  const el = document.getElementById(id);
  if (!el) return;
  $('#sheetBackdrop').hidden = false;
  el.hidden = false;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => el.classList.add('open'));
}

function closeSheet(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('open');
  setTimeout(() => {
    el.hidden = true;
    if (!$('.sheet.open')) {
      $('#sheetBackdrop').hidden = true;
      document.body.style.overflow = '';
    }
  }, 270);
}

function openCount(product) {
  state.counting = product;
  const existing = countFor(product);

  $('#csName').textContent = product.name;
  const meta = [];
  if (product.code) meta.push('Ref. ' + product.code);
  if (product.uom) meta.push(product.uom);
  if (product.category) meta.push(product.category);
  $('#csMeta').textContent = meta.join(' · ') || 'Sin referencia';

  const theo = core.formatNumber(product.theoretical);
  $('#csTheoretical').innerHTML = state.settings.blind && !existing
    ? 'Conteo a ciegas: el stock teórico está oculto.'
    : `Stock teórico en Odoo: <b>${theo} ${esc(product.uom || '')}</b>${existing ? ' · ya contado en esta sesión' : ''}`;

  $('#csQty').value = existing ? existing.qty : '';
  $('#csLocation').value = (existing && existing.location) || product.location || state.settings.defaultLocation || '';
  $('#csNote').value = (existing && existing.note) || '';
  $('#csDelete').hidden = !existing;

  openSheet('countSheet');
  setTimeout(() => {
    const input = $('#csQty');
    input.focus();
    input.select();
  }, 320);
}

function openProductSheet(product) {
  state.editing = product || null;

  $('#psTitle').textContent = product ? 'Editar producto' : 'Nuevo producto';
  $('#psName').value = product ? product.name : '';
  $('#psCode').value = product ? product.code : '';
  $('#psBarcode').value = product ? product.barcode : '';
  $('#psUom').value = product ? product.uom : '';
  $('#psTheoretical').value = product ? product.theoretical : 0;
  $('#psCategory').value = product ? product.category : '';
  $('#psLocation').value = product ? product.location : '';
  $('#psDelete').hidden = !product;

  openSheet('productSheet');
  setTimeout(() => $('#psName').focus(), 320);
}

/* ---------------- acciones de conteo ---------------- */

async function saveCount() {
  const product = state.counting;
  if (!product) return;

  const raw = $('#csQty').value.trim();
  if (raw === '') {
    toast('Escribe la cantidad contada');
    $('#csQty').focus();
    return;
  }

  const qty = core.parseNumber(raw, NaN);
  if (!Number.isFinite(qty)) {
    toast('Cantidad no válida');
    return;
  }

  const key = core.countKey(state.session.id, product.id);
  const record = {
    key,
    sessionId: state.session.id,
    productId: product.id,
    qty,
    location: $('#csLocation').value.trim(),
    note: $('#csNote').value.trim(),
    updatedAt: new Date().toISOString(),
  };

  await db.put('counts', record);
  state.counts.set(key, record);

  closeSheet('countSheet');
  renderAll();
  toast(`${product.name}: ${core.formatNumber(qty)} guardado`);

  if (navigator.vibrate) navigator.vibrate(30);
}

async function deleteCount() {
  const product = state.counting;
  if (!product) return;
  const key = core.countKey(state.session.id, product.id);
  if (!state.counts.has(key)) return;

  await db.del('counts', key);
  state.counts.delete(key);
  closeSheet('countSheet');
  renderAll();
  toast('Conteo borrado');
}

async function saveProduct() {
  const name = $('#psName').value.trim();
  if (!name) {
    toast('El nombre es obligatorio');
    $('#psName').focus();
    return;
  }

  const base = state.editing || {};
  const product = core.makeProduct({
    id: base.id,
    name,
    code: $('#psCode').value.trim(),
    barcode: $('#psBarcode').value.trim(),
    uom: $('#psUom').value.trim(),
    theoretical: core.parseNumber($('#psTheoretical').value, 0),
    category: $('#psCategory').value.trim(),
    location: $('#psLocation').value.trim(),
    createdAt: base.createdAt,
  });

  await db.put('products', product);

  if (state.editing) {
    const i = state.products.findIndex((p) => p.id === product.id);
    if (i >= 0) state.products[i] = product;
  } else {
    state.products.push(product);
  }

  closeSheet('productSheet');
  renderAll();
  toast(state.editing ? 'Producto actualizado' : 'Producto agregado');
}

async function removeProduct() {
  const product = state.editing;
  if (!product) return;
  if (!confirm(`¿Eliminar «${product.name}» del catálogo? Se borrarán también sus conteos.`)) return;

  await db.del('products', product.id);
  const allCounts = await db.getAll('counts');
  for (const c of allCounts) {
    if (c.productId === product.id) await db.del('counts', c.key);
  }

  state.products = state.products.filter((p) => p.id !== product.id);
  state.counts = await loadCounts(state.session.id);

  closeSheet('productSheet');
  renderAll();
  toast('Producto eliminado');
}

/* ---------------- importación ---------------- */

async function importText(text, label) {
  if (!text || !text.trim()) {
    toast('El archivo está vacío');
    return;
  }

  let result;
  try {
    const rows = core.parseDelimited(text);
    result = core.rowsToProducts(rows);
  } catch (err) {
    toast(err.message, 4200);
    return;
  }

  const incoming = result.products;
  if (!incoming.length) {
    toast('No se encontraron productos en el archivo', 3600);
    return;
  }

  const merged = core.upsertProducts(state.products, incoming);
  await db.putMany('products', merged.products);
  state.products = merged.products;

  renderAll();
  toast(
    `${label || 'Importado'}: ${incoming.length} productos · ${merged.added} nuevos · ${merged.updated} actualizados`,
    4200
  );
}

async function handleFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    await importText(text, file.name);
  } catch (err) {
    toast('No se pudo leer el archivo: ' + err.message, 4000);
  }
}

/* ---------------- catálogo publicado en el repositorio ---------------- */

const CATALOG_DIR = 'data/';
let repoCatalogs = null;

/** Lee data/catalogos.json; si no existe, usa data/catalogo.csv. */
async function loadRepoCatalogs(force = false) {
  if (repoCatalogs && !force) return repoCatalogs;
  try {
    const res = await fetch(CATALOG_DIR + 'catalogos.json', { cache: 'no-cache' });
    const json = res.ok ? await res.json() : null;
    repoCatalogs = core.normalizeCatalogList(json);
  } catch {
    repoCatalogs = core.normalizeCatalogList(null);
  }
  return repoCatalogs;
}

/** Usa el primer catálogo publicado (botón principal de Ajustes y del inicio). */
async function importFirstRepoCatalog() {
  const list = await loadRepoCatalogs();
  const first = list[0] || { archivo: 'catalogo.csv', nombre: '' };
  return importFromRepo(first.archivo, first.nombre);
}

async function importFromRepo(archivo, nombre) {
  const file = archivo || 'catalogo.csv';

  if (!navigator.onLine) {
    toast('Sin conexión: el catálogo del repositorio no se puede descargar ahora', 4200);
    return;
  }

  toast('Descargando ' + file + '…', 1600);

  try {
    const res = await fetch(CATALOG_DIR + file, { cache: 'no-cache' });
    if (!res.ok) {
      throw new Error(
        res.status === 404
          ? `no existe ${CATALOG_DIR}${file} en el repositorio`
          : 'el servidor respondió ' + res.status
      );
    }
    const text = await res.text();
    if (!text.trim()) throw new Error('el archivo está vacío');
    await importText(text, nombre || file);
  } catch (err) {
    toast('No se pudo cargar el catálogo: ' + err.message, 5200);
  }
}

async function renderRepoList() {
  const container = $('#repoList');
  if (!container) return;

  const list = await loadRepoCatalogs();
  const hint = $('#repoHint');

  if (list.length <= 1) {
    container.innerHTML = '';
    if (hint) hint.innerHTML = `Archivo <code>${esc(CATALOG_DIR + (list[0] || { archivo: 'catalogo.csv' }).archivo)}</code> del repositorio.`;
    return;
  }

  if (hint) hint.textContent = 'Catálogos publicados en el repositorio:';
  container.innerHTML = list
    .map(
      (item) => `
      <button class="repo-item" data-repo-file="${esc(item.archivo)}" data-repo-name="${esc(item.nombre)}">
        <span class="repo-text">
          <span class="repo-name">${esc(item.nombre)}</span>
          <span class="repo-desc">${esc(item.descripcion || CATALOG_DIR + item.archivo)}</span>
        </span>
        <svg class="repo-arrow" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
      </button>`
    )
    .join('');
}

/* ---------------- exportación ---------------- */

function buildSheets() {
  return core.buildExportSheets({
    products: state.products,
    counts: state.counts,
    session: state.session,
  });
}

function exportXlsx() {
  if (!state.products.length) {
    toast('No hay productos para exportar');
    return;
  }
  try {
    const bytes = writeWorkbook(buildSheets());
    download(toBlob(bytes), `Inventario_${core.fileStamp()}.xlsx`);
    toast('Excel generado en el dispositivo', 3000);
  } catch (err) {
    toast('Error al generar Excel: ' + err.message, 5000);
  }
}

function exportCsv() {
  if (!state.products.length) {
    toast('No hay productos para exportar');
    return;
  }
  const sheets = buildSheets();
  const conteo = sheets.find((s) => s.name === 'Conteo');
  downloadText(core.toCSV(conteo.rows), `Inventario_${core.fileStamp()}.csv`);
  toast('CSV generado');
}

async function backupJson() {
  const payload = {
    app: 'ferrelink-inventario',
    version: 1,
    exportedAt: new Date().toISOString(),
    products: state.products,
    sessions: state.sessions,
    counts: await db.getAll('counts'),
    settings: await db.loadSettings({}),
  };
  downloadText(JSON.stringify(payload, null, 2), `Respaldo_inventario_${core.fileStamp()}.json`, 'application/json');
  toast('Respaldo descargado');
}

async function restoreJson(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.products)) throw new Error('Formato no reconocido');
    if (!confirm(`Se reemplazarán los datos actuales por los del respaldo (${data.products.length} productos). ¿Continuar?`)) return;

    await db.clear('products');
    await db.clear('counts');
    await db.clear('sessions');
    await db.putMany('products', data.products || []);
    if (Array.isArray(data.counts) && data.counts.length) await db.putMany('counts', data.counts);
    if (Array.isArray(data.sessions) && data.sessions.length) {
      await db.putMany('sessions', data.sessions);
    } else {
      await db.put('sessions', { id: core.uuid(), name: 'Conteo restaurado', startedAt: new Date().toISOString() });
    }

    state.products = await db.getAll('products');
    state.sessions = (await db.getAll('sessions')).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    state.session = state.sessions.find((s) => s.id === state.settings.currentSessionId) || state.sessions[0];
    await db.setSetting('currentSessionId', state.session.id);
    state.counts = await loadCounts(state.session.id);

    renderAll();
    toast('Respaldo restaurado');
  } catch (err) {
    toast('No se pudo restaurar: ' + err.message, 4500);
  }
}

async function wipeAll() {
  if (!confirm('Se borrarán TODOS los productos, conteos y sesiones de este dispositivo. Esta acción no se puede deshacer.')) return;
  await db.clear('products');
  await db.clear('counts');
  await db.clear('sessions');
  state.products = [];
  state.counts = new Map();
  state.sessions = [];
  await createSession('Conteo inicial');
  renderAll();
  toast('Datos borrados');
}

/* ---------------- escáner ---------------- */

async function startScanner() {
  if (!('BarcodeDetector' in window)) {
    toast('Este navegador no soporta escaneo. Usa la búsqueda por texto.', 4000);
    return;
  }

  let detector;
  try {
    const supported = await window.BarcodeDetector.getSupportedFormats();
    const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'].filter((f) => supported.includes(f));
    detector = new BarcodeDetector({ formats: wanted.length ? wanted : supported });
  } catch {
    detector = new BarcodeDetector();
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
  } catch (err) {
    toast('No se pudo abrir la cámara: ' + err.message, 4000);
    return;
  }

  const overlay = $('#scanner');
  const video = $('#scanVideo');
  video.srcObject = stream;
  overlay.hidden = false;
  await video.play().catch(() => {});

  let stopped = false;
  let timer = null;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    overlay.hidden = true;
    state.scanner = null;
  };

  const tick = async () => {
    if (stopped) return;
    try {
      const codes = await detector.detect(video);
      if (codes && codes.length) {
        const value = String(codes[0].rawValue || '').trim();
        if (value) {
          stop();
          if (navigator.vibrate) navigator.vibrate(60);
          handleScanned(value);
          return;
        }
      }
    } catch {
      /* fotograma ilegible: se reintenta */
    }
    timer = setTimeout(tick, 280);
  };

  state.scanner = { stop };
  navigator.vibrate && navigator.vibrate(15);
  timer = setTimeout(tick, 400);
}

function handleScanned(value) {
  const target = core.fold(value);
  const match = state.products.find((p) => core.fold(p.barcode) === target) ||
    state.products.find((p) => core.fold(p.code) === target);

  if (match) {
    openCount(match);
    return;
  }

  $('#search').value = value;
  state.query = value;
  renderCountList();
  toast(`Código ${value} no está en el catálogo`, 3600);
}

/* ---------------- navegación ---------------- */

function setView(view) {
  state.view = view;
  $$('.view').forEach((el) => el.classList.toggle('is-active', el.id === 'view-' + view));
  $$('.tab').forEach((el) => el.classList.toggle('is-active', el.dataset.view === view));
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (view === 'settings') updateStorageInfo();
}

/* ---------------- eventos ---------------- */

function bindEvents() {
  /* navegación */
  $$('.tab').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));
  document.addEventListener('click', (e) => {
    const goto = e.target.closest('[data-goto]');
    if (goto) setView(goto.dataset.goto);

    const repo = e.target.closest('[data-repo-import]');
    if (repo) importFirstRepoCatalog();
  });

  /* búsqueda principal */
  const search = $('#search');
  let searchTimer = null;
  search.addEventListener('input', () => {
    $('#btnClearSearch').hidden = !search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = search.value.trim();
      renderCountList();
    }, 110);
  });
  $('#btnClearSearch').addEventListener('click', () => {
    search.value = '';
    $('#btnClearSearch').hidden = true;
    state.query = '';
    renderCountList();
    search.focus();
  });

  /* filtros de la vista contar */
  $$('#countChips .chip').forEach((chip) =>
    chip.addEventListener('click', () => {
      state.countFilter = chip.dataset.countFilter;
      $$('#countChips .chip').forEach((c) => c.classList.toggle('is-active', c === chip));
      renderCountList();
    })
  );

  /* resultados de conteo */
  $('#results').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-product]');
    if (!btn) return;
    const product = state.products.find((p) => p.id === btn.dataset.product);
    if (product) openCount(product);
  });

  /* vista productos */
  $('#productChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-product-filter]');
    if (!chip) return;
    state.productFilter = chip.dataset.productFilter;
    $$('#productChips .chip').forEach((c) => c.classList.toggle('is-active', c === chip));
    renderProducts();
  });

  const searchProducts = $('#searchProducts');
  let productTimer = null;
  searchProducts.addEventListener('input', () => {
    clearTimeout(productTimer);
    productTimer = setTimeout(() => {
      state.productQuery = searchProducts.value.trim();
      renderProducts();
    }, 110);
  });

  $('#productList').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit]');
    if (edit) {
      const product = state.products.find((p) => p.id === edit.dataset.edit);
      if (product) openProductSheet(product);
      return;
    }
    const main = e.target.closest('[data-product]');
    if (main) {
      const product = state.products.find((p) => p.id === main.dataset.product);
      if (product) openProductSheet(product);
    }
  });

  $('#btnAddProduct').addEventListener('click', () => openProductSheet(null));

  /* hoja de conteo */
  $('#csSave').addEventListener('click', saveCount);
  $('#csDelete').addEventListener('click', deleteCount);

  $$('#countSheet [data-step]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const input = $('#csQty');
      const current = core.parseNumber(input.value, 0);
      input.value = core.round2(current + Number(btn.dataset.step));
    })
  );

  $$('#countSheet [data-add]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const input = $('#csQty');
      const current = core.parseNumber(input.value, 0);
      input.value = core.round2(current + Number(btn.dataset.add));
    })
  );

  $('#csQty').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveCount();
    }
  });

  /* hoja de producto */
  $('#psSave').addEventListener('click', saveProduct);
  $('#psDelete').addEventListener('click', removeProduct);

  /* cerrar hojas */
  $$('[data-close-sheet]').forEach((btn) =>
    btn.addEventListener('click', () => closeSheet(btn.dataset.closeSheet))
  );
  $('#sheetBackdrop').addEventListener('click', () => {
    $$('.sheet.open').forEach((s) => closeSheet(s.id));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.sheet.open').forEach((s) => closeSheet(s.id));
      if (state.scanner) state.scanner.stop();
    }
  });

  /* escáner */
  $('#btnScan').addEventListener('click', startScanner);
  $('#btnCloseScan').addEventListener('click', () => state.scanner && state.scanner.stop());

  /* exportar */
  $('#btnExportXlsx').addEventListener('click', exportXlsx);
  $('#btnExportCsv').addEventListener('click', exportCsv);

  /* ajustes */
  $('#btnNewSession').addEventListener('click', async () => {
    const name = prompt('Nombre de la nueva sesión de conteo:', 'Conteo ' + new Date().toLocaleDateString('es-VE'));
    if (name === null) return;
    await createSession(name.trim() || 'Conteo');
    toast('Sesión creada');
  });

  $('#btnRenameSession').addEventListener('click', async () => {
    const name = prompt('Nuevo nombre de la sesión:', state.session.name);
    if (name === null) return;
    state.session.name = name.trim() || state.session.name;
    await db.put('sessions', state.session);
    renderAll();
  });

  $('#sessionSelect').addEventListener('change', async (e) => {
    const session = state.sessions.find((s) => s.id === e.target.value);
    if (session) {
      await setSession(session);
      toast('Sesión: ' + session.name);
    }
  });

  $('#fileImport').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    await handleFile(file);
    e.target.value = '';
  });

  $('#btnRepoImport').addEventListener('click', () => importFirstRepoCatalog());

  $('#repoList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-repo-file]');
    if (!btn) return;
    importFromRepo(btn.dataset.repoFile, btn.dataset.repoName);
  });

  $('#btnPasteImport').addEventListener('click', async () => {
    const text = $('#pasteArea').value;
    if (!text.trim()) {
      toast('Pega primero las celdas');
      return;
    }
    await importText(text, 'Pegado');
    $('#pasteArea').value = '';
  });

  $('#optBlind').addEventListener('change', async (e) => {
    state.settings.blind = e.target.checked;
    await db.setSetting('blind', state.settings.blind);
    renderAll();
  });

  $('#optLocation').addEventListener('change', async (e) => {
    state.settings.defaultLocation = e.target.value.trim();
    await db.setSetting('defaultLocation', state.settings.defaultLocation);
    toast('Ubicación por defecto guardada');
  });

  $('#btnBackup').addEventListener('click', backupJson);
  $('#fileRestore').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    await restoreJson(file);
    e.target.value = '';
  });
  $('#btnWipe').addEventListener('click', wipeAll);

  $('#btnStorage').addEventListener('click', async () => {
    const ok = await db.requestPersistence();
    await updateStorageInfo();
    toast(ok ? 'Almacenamiento protegido contra borrado' : 'Usa Ajustes → Datos para revisar el almacenamiento');
  });

  window.addEventListener('offline', () => toast('Sin conexión: el inventario sigue funcionando', 3000));
  window.addEventListener('online', () => toast('Conexión restablecida', 2000));
}

/* ---------------- service worker ---------------- */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (!location.protocol.startsWith('http')) return;
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------------- arranque ---------------- */

init();
