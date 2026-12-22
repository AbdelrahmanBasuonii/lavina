import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

const serverDir = path.resolve(import.meta.dirname, '..');
const tempDir = mkdtempSync(path.join(tmpdir(), 'lavina-pricing-'));
const databasePath = path.join(tempDir, 'lavina.db');
const uploadsDir = path.join(tempDir, 'uploads');
const adminEmail = 'admin@lavina.test';
const adminPassword = 'StrongAdmin!2026';
const encryptionKey = randomBytes(32).toString('base64');
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_PATH: databasePath,
  UPLOADS_DIR: uploadsDir,
  JWT_SECRET: 'lavina-pricing-test-secret-at-least-32-characters',
  ENCRYPTION_KEY: encryptionKey,
  ADMIN_EMAIL: adminEmail,
  ADMIN_PASSWORD: adminPassword,
};

let server;
let baseUrl;

const getFreePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(error => error ? reject(error) : resolve(port));
  });
});

const waitForHealth = async () => {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Server did not become healthy');
};

before(async () => {
  execFileSync(process.execPath, ['src/seed.js'], { cwd: serverDir, env, stdio: 'pipe' });
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['src/index.js'], {
    cwd: serverDir,
    env: { ...env, PORT: String(port) },
    stdio: 'pipe',
  });
  await waitForHealth();
});

after(async () => {
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
  rmSync(tempDir, { recursive: true, force: true });
});

const login = (email, password) => fetch(`${baseUrl}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
});

const adminLogin = async () => {
  const response = await login(adminEmail, adminPassword);
  assert.equal(response.status, 200);
  return (await response.json()).token;
};

const adminRequest = async (pathName, options = {}) => {
  const token = await adminLogin();
  return fetch(`${baseUrl}${pathName}`, {
    ...options,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...options.headers },
  });
};

const productBody = (overrides = {}) => ({
  sku: `LV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
  name: 'منتج اختبار',
  name_en: 'Test product',
  description: 'وصف اختبار',
  category_id: 1,
  item_type: 'ring',
  karat: null,
  weight_g: null,
  price: 100,
  discount_percent: 0,
  stock: 20,
  images: [],
  is_best_seller: false,
  is_new: false,
  is_active: true,
  ...overrides,
});

test('formula math supports per-gram and fixed making values', async () => {
  process.env.DATABASE_PATH = databasePath;
  process.env.ENCRYPTION_KEY = encryptionKey;
  const { computePrice } = await import('../src/pricing.js');
  assert.equal(computePrice({ weight_g: 5, karat: 21, making_type: 'per_gram', making_value: 150 }, 4000), 20750);
  assert.equal(computePrice({ weight_g: 5, karat: 21, making_type: 'fixed', making_value: 500 }, 4000), 20500);
  assert.equal(computePrice({ weight_g: 1.234, karat: 18, making_type: 'fixed', making_value: 2.345 }, 100.555), 126.43);
  const dbModule = await import('../src/db.js');
  dbModule.db.close();
});

test('formula validation, ingots, missing gold prices and manual compatibility', async () => {
  const ingot = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(productBody({ product_kind: 'ingot', pricing_mode: 'formula', karat: 21, weight_g: 5 })) });
  assert.equal(ingot.status, 400);

  const missingFormulaData = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(productBody({ pricing_mode: 'formula', karat: null, weight_g: null })) });
  assert.equal(missingFormulaData.status, 400);

  const noGold = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(productBody({ pricing_mode: 'formula', karat: 21, weight_g: 5, making_value: 150 })) });
  assert.equal(noGold.status, 409);

  const manual = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(productBody({ price: 1234 })) });
  assert.equal(manual.status, 201);
  const manualDb = new Database(databasePath, { readonly: true });
  const manualId = (await manual.json()).id;
  const row = manualDb.prepare('SELECT sku,price,pricing_mode,product_kind FROM products WHERE id=?').get(manualId);
  manualDb.close();
  assert.match(row.sku, /^LV-\d{5}$/);
  assert.equal(row.price, 1234);
  assert.equal(row.pricing_mode, 'manual');
});

test('gold prices drive gold product prices, update history and determine order totals', async () => {
  const gold21 = await adminRequest('/api/admin/gold-prices', { method: 'POST', body: JSON.stringify({ prices: { 21: 4000 } }) });
  assert.equal(gold21.status, 201);
  assert.equal((await gold21.json()).recalculated_products >= 0, true);

  const automaticGold = productBody({ sku: 'LV-AUTO-21', karat: 21, weight_g: 5, making_value: 150 });
  delete automaticGold.price;
  const formula21 = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(automaticGold) });
  assert.equal(formula21.status, 201);
  const formulaId = (await formula21.json()).id;
  const automaticGold2 = productBody({ sku: 'LV-AUTO-21-B', karat: 21, weight_g: 3, making_value: 25 });
  delete automaticGold2.price;
  const formula22 = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(automaticGold2) });
  assert.equal(formula22.status, 201);
  const formulaId2 = (await formula22.json()).id;
  const manualProduct = await adminRequest('/api/admin/products', { method: 'POST', body: JSON.stringify(productBody({ price: 777 })) });
  assert.equal(manualProduct.status, 201);
  const manualId = (await manualProduct.json()).id;

  const history = await adminRequest('/api/admin/gold-prices');
  assert.equal(history.status, 200);
  const historyBody = await history.json();
  assert.equal(historyBody.current['21'].price_per_gram, 4000);
  assert.ok(historyBody.history.some(row => row.karat === 21));

  const update = await adminRequest('/api/admin/gold-prices', { method: 'POST', body: JSON.stringify({ prices: { 21: 4200 } }) });
  assert.equal(update.status, 201);

  const publicProduct = await fetch(`${baseUrl}/api/products/${formulaId}`);
  const publicBody = await publicProduct.json();
  assert.equal(publicBody.price, 21750);
  assert.equal(publicBody.pricing_mode, undefined);
  assert.equal(publicBody.making_type, undefined);
  assert.equal(publicBody.making_value, undefined);

  const adminProducts = await adminRequest('/api/admin/products');
  const rows = await adminProducts.json();
  assert.ok(rows.some(row => row.id === formulaId && row.pricing_mode === 'formula'));
  assert.ok(rows.some(row => row.id === formulaId2 && row.price === 12675 && row.making_type === 'per_gram'));
  assert.ok(rows.some(row => row.id === manualId && row.price === 777 && row.pricing_mode === 'manual'));
  const staleCache = new Database(databasePath);
  staleCache.prepare('UPDATE products SET price=1 WHERE id=?').run(formulaId);
  staleCache.close();

  const register = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ first_name: 'Buyer', last_name: 'Test', phone: '01098765432', email: 'buyer@lavina.test', password: 'StrongBuyer!2026' }),
  });
  assert.equal(register.status, 201);
  const userToken = (await register.json()).token;
  const order = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${userToken}` },
    body: JSON.stringify({ items: [{ product_id: formulaId, quantity: 2 }], governorate: 'Cairo', city: 'Cairo', street: 'Test Street', phone: '01098765432', payment_method: 'cod' }),
  });
  assert.equal(order.status, 201);
  const orderBody = await order.json();
  assert.equal(orderBody.total, 43500);
});

test('large gold changes require confirmation and write nothing otherwise', async () => {
  const first = await adminRequest('/api/admin/gold-prices', { method: 'POST', body: JSON.stringify({ prices: { 24: 3000 } }) });
  assert.equal(first.status, 201);
  const blocked = await adminRequest('/api/admin/gold-prices', { method: 'POST', body: JSON.stringify({ prices: { 24: 4000 } }) });
  assert.equal(blocked.status, 409);

  const db = new Database(databasePath, { readonly: true });
  const count = db.prepare('SELECT COUNT(*) AS count FROM gold_prices WHERE karat=24').get().count;
  db.close();
  assert.equal(count, 1);

  const confirmed = await adminRequest('/api/admin/gold-prices', { method: 'POST', body: JSON.stringify({ prices: { 24: 4000 }, confirm_large_change: true }) });
  assert.equal(confirmed.status, 201);
});

test('sub_admin staff access and DB-verified role changes', async () => {
  const register = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ first_name: 'Staff', last_name: 'User', phone: '01012345670', email: 'staff@lavina.test', password: 'StrongStaff!2026' }),
  });
  assert.equal(register.status, 201);
  const initial = await register.json();

  const db = new Database(databasePath);
  db.prepare('UPDATE users SET role=? WHERE lower(email)=?').run('sub_admin', 'staff@lavina.test');
  db.close();

  const loginResponse = await login('staff@lavina.test', 'StrongStaff!2026');
  assert.equal(loginResponse.status, 200);
  const token = (await loginResponse.json()).token;
  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  assert.equal((await fetch(`${baseUrl}/api/admin/orders`, { headers: auth })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/admin/products`, { headers: auth })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/admin/gold-prices`, { headers: auth })).status, 403);

  const postProduct = await fetch(`${baseUrl}/api/admin/products`, { method: 'POST', headers: auth, body: JSON.stringify(productBody({ sku: 'LV-SUBADMIN' })) });
  assert.equal(postProduct.status, 201);

  const demoteDb = new Database(databasePath);
  demoteDb.prepare('UPDATE users SET role=? WHERE lower(email)=?').run('customer', 'staff@lavina.test');
  demoteDb.close();
  assert.equal((await fetch(`${baseUrl}/api/admin/orders`, { headers: auth })).status, 403);

  const deleteDb = new Database(databasePath);
  const userId = deleteDb.prepare('SELECT id FROM users WHERE lower(email)=?').get('staff@lavina.test').id;
  deleteDb.prepare('DELETE FROM users WHERE id=?').run(userId);
  deleteDb.close();
  assert.equal((await fetch(`${baseUrl}/api/admin/orders`, { headers: auth })).status, 401);
  assert.ok(initial.token);
});

test('legacy database gains columns and migration scripts are safe', async () => {
  const legacyDir = mkdtempSync(path.join(tmpdir(), 'lavina-legacy-'));
  const legacyDbPath = path.join(legacyDir, 'lavina.db');
  const legacyDb = new Database(legacyDbPath);
  legacyDb.exec(readFileSync(path.join(serverDir, 'test', 'fixtures', 'legacy-schema.sql'), 'utf8'));
  legacyDb.prepare('INSERT INTO categories(slug,name_ar,name_en) VALUES (?,?,?)').run('gold', 'ذهب', 'Gold');
  const categoryId = legacyDb.prepare('SELECT id FROM categories WHERE slug=?').get('gold').id;
  legacyDb.prepare('INSERT INTO products(sku,name,description,category_id,item_type,price) VALUES (?,?,?,?,?,?)').run('LV-LEGACY', 'Legacy Gold', 'Legacy', categoryId, 'ring', 777);
  legacyDb.prepare('INSERT INTO users(first_name,last_name,phone,email,password_hash) VALUES (?,?,?,?,?)').run('Legacy', 'User', '01000000000', 'legacy@lavina.test', 'hash');
  legacyDb.close();

  const legacyEnv = { ...env, DATABASE_PATH: legacyDbPath, UPLOADS_DIR: path.join(legacyDir, 'uploads') };
  const dry = execFileSync(process.execPath, ['scripts/migrate-users-role.js', '--dry-run'], { cwd: serverDir, env: legacyEnv, encoding: 'utf8' });
  assert.match(dry, /migration needed|already migrated/);
  assert.throws(() => execFileSync(process.execPath, ['scripts/migrate-users-role.js', '--apply'], { cwd: serverDir, env: legacyEnv, stdio: 'pipe' }));

  const backup = path.join(legacyDir, 'backup.db');
  execFileSync(process.execPath, ['scripts/migrate-users-role.js', '--apply', '--backup', backup], { cwd: serverDir, env: legacyEnv, stdio: 'pipe' });
  execFileSync(process.execPath, ['scripts/set-role.js', '--email', 'LEGACY@LAVINA.TEST', '--role', 'sub_admin'], { cwd: serverDir, env: legacyEnv, stdio: 'pipe' });
  const second = execFileSync(process.execPath, ['scripts/migrate-users-role.js', '--dry-run'], { cwd: serverDir, env: legacyEnv, encoding: 'utf8' });
  assert.match(second, /already migrated/);

  const legacyPort = await getFreePort();
  const legacyBase = `http://127.0.0.1:${legacyPort}`;
  const legacyServer = spawn(process.execPath, ['src/index.js'], {
    cwd: serverDir,
    env: { ...legacyEnv, PORT: String(legacyPort), ENCRYPTION_KEY: encryptionKey },
    stdio: 'pipe',
  });
  let legacyHealthy = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      if ((await fetch(`${legacyBase}/health`)).ok) { legacyHealthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(legacyHealthy, true);

  const migratedDb = new Database(legacyDbPath, { readonly: true });
  const productColumns = migratedDb.prepare('PRAGMA table_info(products)').all().map(row => row.name);
  assert.ok(productColumns.includes('product_kind'));
  assert.ok(productColumns.includes('pricing_mode'));
  assert.equal(migratedDb.prepare('SELECT price FROM products WHERE sku=?').get('LV-LEGACY').price, 777);
  assert.ok(migratedDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='gold_prices'").get());
  migratedDb.close();
  legacyServer.kill('SIGTERM');
  await once(legacyServer, 'exit');
  rmSync(legacyDir, { recursive: true, force: true });
});
