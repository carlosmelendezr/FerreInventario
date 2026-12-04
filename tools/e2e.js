/* Prueba de extremo a extremo con Chrome DevTools Protocol (sin dependencias).
   Requiere un Chrome headless con --remote-debugging-port=9222 ya iniciado.

   Uso: node tools/e2e.js [http://127.0.0.1:8137/]
*/

import { writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const URL_APP = process.argv[2] || 'http://127.0.0.1:8137/';
const OUT = resolve(process.env.E2E_OUT || 'tmp/e2e');
const DARK = process.argv.includes('--dark');
const DOWNLOADS = join(OUT, 'downloads-' + Date.now());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(path) {
  const res = await fetch('http://127.0.0.1:9222' + path);
  return res.json();
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.logs = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else res(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        this.logs.push('console.' + msg.params.type + ': ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        this.logs.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
      }
      if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        this.logs.push('log: ' + msg.params.entry.text);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, reject) => {
      this.pending.set(id, { resolve: res, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  }

  async waitFor(expression, { timeout = 8000, interval = 120, label = expression } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await this.eval(expression)) return true;
      } catch { /* reintenta */ }
      await sleep(interval);
    }
    throw new Error('Tiempo de espera agotado: ' + label);
  }

  async shot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(data, 'base64'));
    console.log('  captura  ' + name);
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(DOWNLOADS, { recursive: true });

  const version = await http('/json/version');
  const browser = new CDP(await new WebSocket(version.webSocketDebuggerUrl).opened());
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true }).catch(() => {});

  const targets = await http('/json/list');
  const page = targets.find((t) => t.type === 'page');
  const cdp = new CDP(await new WebSocket(page.webSocketDebuggerUrl).opened());

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  if (DARK) {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  }

  // Base limpia para que la prueba sea repetible.
  const origin = new URL(URL_APP).origin;
  await cdp.send('Storage.clearDataForOrigin', {
    origin,
    storageTypes: 'indexeddb,local_storage,cache_storage,service_workers',
  }).catch(() => {});

  await cdp.send('Page.navigate', { url: URL_APP });
  await cdp.waitFor('document.readyState === "complete"');
  await cdp.waitFor('!document.querySelector("#sessionLabel").textContent.includes("Cargando")', { label: 'inicio de la app' });

  const checks = [];
  const ok = (label, cond, extra = '') => {
    checks.push({ label, cond });
    console.log(`  ${cond ? 'ok    ' : 'FALLA '} ${label}${extra ? ' — ' + extra : ''}`);
  };

  console.log('\n1) Arranque');
  ok('sin error de página', !(await cdp.eval('document.documentElement.getAttribute("data-error")')));
  ok('sesión mostrada', (await cdp.eval('document.querySelector("#sessionLabel").textContent')).length > 0);
  await cdp.shot('01-vacio.png');

  console.log('\n2) Importar catálogo (pegado)');
  const csv = await (await import('node:fs/promises')).readFile('sample/catalogo-ejemplo.csv', 'utf8');
  await cdp.eval(`(() => {
    document.querySelector('[data-view="settings"]').click();
    const ta = document.querySelector('#pasteArea');
    ta.value = ${JSON.stringify(csv)};
    document.querySelector('#btnPasteImport').click();
    return true;
  })()`);
  await cdp.waitFor('document.querySelector("#toast").textContent.includes("productos")', { label: 'toast de importación' });
  const toast = await cdp.eval('document.querySelector("#toast").textContent');
  ok('importación reportada', /20 productos/.test(toast), toast);
  ok('20 productos en la cabecera', (await cdp.eval('document.querySelector("#statsRow").textContent')).includes('20'));

  console.log('\n3) Buscar y contar');
  await cdp.eval(`document.querySelector('[data-view="count"]').click()`);
  await cdp.eval(`(() => { const s = document.querySelector('#search'); s.value = 'tornillo'; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(300);
  let items = await cdp.eval('document.querySelectorAll("#results .item").length');
  ok('2 resultados para "tornillo"', items === 2, 'items=' + items);

  await cdp.eval(`document.querySelectorAll("#results .item-main")[0].click()`);
  await cdp.waitFor('document.querySelector("#countSheet").classList.contains("open")', { label: 'hoja de conteo' });
  await sleep(350);
  await cdp.shot('02-hoja-conteo.png');

  await cdp.eval(`(() => { const q = document.querySelector('#csQty'); q.value = '440'; document.querySelector('#csLocation').value = 'A-01'; document.querySelector('#csNote').value = 'faltan 10'; document.querySelector('#csSave').click(); return true; })()`);
  await sleep(600);
  const counted = await cdp.eval('document.querySelector("#statsRow").textContent');
  ok('progreso 1 de 20', /1\s*de 20/.test(counted.replace(/\s+/g, ' ')), counted.replace(/\s+/g, ' '));

  await cdp.eval(`(() => { const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(300);
  await cdp.eval(`(() => { const s = document.querySelector('#search'); s.value = 'clavo'; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(300);
  await cdp.eval(`document.querySelectorAll("#results .item-main")[0].click()`);
  await sleep(700);
  await cdp.eval(`(() => { document.querySelector('#csQty').value = '1150'; document.querySelector('#csSave').click(); return true; })()`);
  await sleep(600);
  await cdp.shot('03-lista-contados.png');

  console.log('\n4) Escaneo simulado por código de barras');
  await cdp.eval(`(() => { const s = document.querySelector('#search'); s.value = '7591234567907'; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(300);
  items = await cdp.eval('document.querySelectorAll("#results .item").length');
  ok('búsqueda por código de barras', items >= 1, 'items=' + items);
  await cdp.eval(`(() => { const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);

  console.log('\n5) Vistas');
  await cdp.eval(`document.querySelector('[data-view="products"]').click()`);
  await sleep(400);
  ok('lista de productos', (await cdp.eval('document.querySelectorAll("#productList .item").length')) === 20);
  await cdp.shot('04-productos.png');

  await cdp.eval(`document.querySelector('[data-view="export"]').click()`);
  await sleep(400);
  const kpis = await cdp.eval('document.querySelector("#kpiGrid").textContent.replace(/\\s+/g," ")');
  ok('KPIs calculados', /2 \/ 20/.test(kpis), kpis);
  await cdp.shot('05-exportar.png');

  console.log('\n6) Exportar Excel');
  await cdp.eval(`document.querySelector('#btnExportXlsx').click()`);
  let file = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const files = readdirSync(DOWNLOADS).filter((f) => f.endsWith('.xlsx') && !f.endsWith('.crdownload'));
    if (files.length) { file = join(DOWNLOADS, files[0]); break; }
  }
  ok('archivo .xlsx descargado', !!file, file || 'no apareció');
  if (file) {
    const { statSync } = await import('node:fs');
    ok('archivo con contenido', statSync(file).size > 3000, statSync(file).size + ' bytes');
  }

  console.log('\n7) Ajustes');
  await cdp.eval(`document.querySelector('[data-view="settings"]').click()`);
  await sleep(500);
  await cdp.shot('06-ajustes.png');

  console.log('\n8) Persistencia tras recargar');
  await cdp.send('Page.navigate', { url: URL_APP });
  await cdp.waitFor('document.readyState === "complete"');
  await cdp.waitFor('!document.querySelector("#sessionLabel").textContent.includes("Cargando")');
  await sleep(500);
  const after = await cdp.eval('document.querySelector("#statsRow").textContent.replace(/\\s+/g," ")');
  ok('los datos sobreviven a la recarga', /2\s*de 20/.test(after), after);
  await cdp.shot('07-tras-recargar.png');

  console.log('\n9) Sin conexión (service worker)');
  await sleep(1500); // deja que el service worker termine de instalarse
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await cdp.send('Page.navigate', { url: URL_APP });
  await cdp.waitFor('document.readyState === "complete"', { label: 'carga sin red' });
  await cdp.waitFor('!document.querySelector("#sessionLabel").textContent.includes("Cargando")', { label: 'inicio sin red' });
  const offlineStats = await cdp.eval('document.querySelector("#statsRow").textContent.replace(/\\s+/g," ")');
  ok('la app abre sin conexión', /2\s*de 20/.test(offlineStats), offlineStats);
  await cdp.shot('08-sin-conexion.png');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

  console.log('\n10) Catálogo publicado en el repositorio');
  await cdp.send('Page.navigate', { url: URL_APP });
  await cdp.waitFor('document.readyState === "complete"');
  await cdp.waitFor('!document.querySelector("#sessionLabel").textContent.includes("Cargando")');
  await cdp.eval(`(() => {
    document.querySelector('[data-view="settings"]').click();
    document.querySelector('#btnRepoImport').click();
    return true;
  })()`);
  await cdp.waitFor('document.querySelector("#toast").textContent.includes("productos")', { label: 'importación desde el repositorio' });
  const repoToast = await cdp.eval('document.querySelector("#toast").textContent');

  // Se calcula lo esperado leyendo el propio CSV publicado, sin números fijos.
  const { readFileSync } = await import('node:fs');
  const core = await import('../js/core.js');
  const repoProducts = core.rowsToProducts(core.parseDelimited(readFileSync('data/catalogo.csv', 'utf8'))).products;
  const sampleProducts = core.rowsToProducts(core.parseDelimited(csv)).products;
  const expectedTotal = core.upsertProducts(sampleProducts, repoProducts).products.length;

  ok('descarga y aplica data/catalogo.csv', repoToast.includes(`${repoProducts.length} productos`), repoToast);

  const statsNow = (await cdp.eval('document.querySelector("#statsRow").textContent')).replace(/\s+/g, ' ');
  ok('total esperado tras importar', new RegExp(`2\\s*de ${expectedTotal}`).test(statsNow), `${statsNow} (esperado 2 de ${expectedTotal})`);

  // La lista pagina a 120: se comprueba el aviso y luego un producto concreto.
  await cdp.eval(`(() => { document.querySelector('[data-view="count"]').click(); const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(400);

  if (expectedTotal > 120) {
    const aviso = (await cdp.eval('document.querySelector("#results").textContent')).replace(/\s+/g, ' ');
    ok('la lista avisa cuando está paginada', new RegExp(`Mostrando 120 de ${expectedTotal}`).test(aviso), aviso.slice(-80));
  }

  const top = repoProducts.slice().sort((a, b) => b.theoretical - a.theoretical)[0];
  await cdp.eval(`(() => { const s = document.querySelector('#search'); s.value = ${JSON.stringify(top.code)}; s.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(400);
  const primero = (await cdp.eval('(() => { const el = document.querySelector("#results .item"); return el ? el.textContent.replace(/\\s+/g, " ").trim() : ""; })()')).trim();
  const esperado = 'teórico ' + core.formatNumber(top.theoretical);
  ok('el stock teórico coincide con el CSV', primero.includes(esperado), `${primero.slice(0, 90)} | buscado: ${esperado} (${top.code})`);
  await cdp.shot('09-repositorio.png');

  // Reimportar el mismo archivo no debe duplicar nada ni tocar los conteos.
  await cdp.eval(`(() => { document.querySelector('[data-view="settings"]').click(); document.querySelector('#btnRepoImport').click(); return true; })()`);
  await cdp.waitFor(
    `/\\d+ productos · 0 nuevos · \\d+ actualizados/.test(document.querySelector('#toast').textContent)`,
    { label: 'reimportación idempotente', timeout: 15000 }
  );
  const secondToast = await cdp.eval('document.querySelector("#toast").textContent');
  const statsAgain = (await cdp.eval('document.querySelector("#statsRow").textContent')).replace(/\s+/g, ' ');
  ok('reimportar no duplica', /(\d+) productos · 0 nuevos · \d+ actualizados/.test(secondToast), secondToast);
  ok('el total no cambia al reimportar', new RegExp(`2\\s*de ${expectedTotal}`).test(statsAgain), statsAgain);

  const manifestOk = await cdp.eval(`fetch('data/catalogos.json').then((r) => r.ok && r.headers.get('content-type').includes('json')).catch(() => false)`);
  ok('data/catalogos.json se sirve como JSON', manifestOk === true);

  if (cdp.logs.length) {
    console.log('\nMensajes de consola:');
    for (const line of cdp.logs) console.log('  ' + line);
  }

  const failed = checks.filter((c) => !c.cond);
  console.log(`\n${checks.length - failed.length}/${checks.length} comprobaciones OK`);
  if (failed.length) {
    console.log('FALLARON: ' + failed.map((f) => f.label).join(', '));
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
}

/* WebSocket con promesa de apertura */
WebSocket.prototype.opened = function () {
  if (this.readyState === 1) return Promise.resolve(this);
  return new Promise((res, rej) => {
    this.addEventListener('open', () => res(this), { once: true });
    this.addEventListener('error', () => rej(new Error('No se pudo conectar al navegador')), { once: true });
  });
};

main().catch((err) => {
  console.error('\nFALLO: ' + err.message);
  process.exit(1);
});
