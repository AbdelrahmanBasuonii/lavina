import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

const serverDir = path.resolve(import.meta.dirname, '..');
const tempDir = mkdtempSync(path.join(tmpdir(), 'lavina-reviews-removed-'));
const databasePath = path.join(tempDir, 'lavina.db');
const uploadsDir = path.join(tempDir, 'uploads');
const adminEmail = 'admin@lavina.test';
const adminPassword = 'StrongAdmin!2026';
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_PATH: databasePath,
  UPLOADS_DIR: uploadsDir,
  JWT_SECRET: 'lavina-reviews-test-secret-at-least-32-characters',
  ENCRYPTION_KEY: randomBytes(32).toString('base64'),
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

const waitForHealth = async url => {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch(`${url}/health`);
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
  await waitForHealth(baseUrl);
});

after(async () => {
  if (server && !server.killed) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
  rmSync(tempDir, { recursive: true, force: true });
});

const login = async (email, password) => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).token;
};

test('review routes are removed and fresh DB has no reviews table', async () => {
  const register = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ first_name: 'User', last_name: 'Test', phone: '01012345678', email: 'user@lavina.test', password: 'StrongUser!2026' }),
  });
  assert.equal(register.status, 201);
  const userToken = (await register.json()).token;

  assert.equal((await fetch(`${baseUrl}/api/products/1/reviews`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/products/1/reviews`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${userToken}` },
    body: JSON.stringify({ rating: 5, comment: 'test' }),
  })).status, 404);

  const adminToken = await login(adminEmail, adminPassword);
  const adminAuth = { authorization: `Bearer ${adminToken}` };
  assert.equal((await fetch(`${baseUrl}/api/admin/reviews`, { headers: adminAuth })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/admin/reviews/1`, { method: 'PATCH', headers: { ...adminAuth, 'content-type': 'application/json' }, body: JSON.stringify({ is_approved: true }) })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/admin/reviews/1`, { method: 'DELETE', headers: adminAuth })).status, 404);

  const products = await fetch(`${baseUrl}/api/products`);
  assert.equal(products.status, 200);
  const rows = await products.json();
  assert.ok(rows.length > 0);
  assert.equal(rows.every(row => !Object.hasOwn(row, 'rating_avg') && !Object.hasOwn(row, 'rating_count')), true);

  const product = await fetch(`${baseUrl}/api/products/${rows[0].id}`);
  assert.equal(product.status, 200);
  const productBody = await product.json();
  assert.equal(Object.hasOwn(productBody, 'rating_avg'), false);
  assert.equal(Object.hasOwn(productBody, 'rating_count'), false);

  const db = new Database(databasePath, { readonly: true });
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='reviews'").get();
  db.close();
  assert.equal(table, undefined);
});

test('server starts with a legacy reviews table and serves products', async () => {
  const legacyDir = mkdtempSync(path.join(tmpdir(), 'lavina-reviews-legacy-'));
  const legacyDbPath = path.join(legacyDir, 'lavina.db');
  const legacyDb = new Database(legacyDbPath);
  legacyDb.exec(readFileSync(path.join(serverDir, 'test', 'fixtures', 'legacy-schema.sql'), 'utf8'));
  legacyDb.prepare('INSERT INTO categories(slug,name_ar,name_en) VALUES (?,?,?)').run('gold', 'ذهب', 'Gold');
  const categoryId = legacyDb.prepare('SELECT id FROM categories WHERE slug=?').get('gold').id;
  legacyDb.prepare('INSERT INTO products(sku,name,description,category_id,item_type,price) VALUES (?,?,?,?,?,?)').run('LV-LEGACY', 'Legacy', 'Legacy product', categoryId, 'ring', 777);
  legacyDb.prepare('INSERT INTO users(first_name,last_name,phone,email,password_hash) VALUES (?,?,?,?,?)').run('Legacy', 'User', '01000000000', 'legacy@lavina.test', 'hash');
  const userId = legacyDb.prepare('SELECT id FROM users WHERE email=?').get('legacy@lavina.test').id;
  const productId = legacyDb.prepare('SELECT id FROM products WHERE sku=?').get('LV-LEGACY').id;
  legacyDb.prepare('INSERT INTO reviews(product_id,user_id,rating,comment,is_approved) VALUES (?,?,?,?,?)').run(productId, userId, 5, 'legacy review', 1);
  legacyDb.close();

  const port = await getFreePort();
  const legacyUrl = `http://127.0.0.1:${port}`;
  const legacyEnv = {
    ...env,
    DATABASE_PATH: legacyDbPath,
    UPLOADS_DIR: path.join(legacyDir, 'uploads'),
    PORT: String(port),
  };
  const legacyServer = spawn(process.execPath, ['src/index.js'], { cwd: serverDir, env: legacyEnv, stdio: 'pipe' });
  await waitForHealth(legacyUrl);
  const response = await fetch(`${legacyUrl}/api/products/${productId}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.price, 777);
  assert.equal(Object.hasOwn(body, 'rating_avg'), false);
  assert.equal(Object.hasOwn(body, 'rating_count'), false);

  legacyServer.kill('SIGTERM');
  await once(legacyServer, 'exit');
  rmSync(legacyDir, { recursive: true, force: true });
});
