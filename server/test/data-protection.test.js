import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

const serverDir = path.resolve(import.meta.dirname, '..');
const tempDir = mkdtempSync(path.join(tmpdir(), 'lavina-data-'));
const databasePath = path.join(tempDir, 'lavina.db');
const uploadsDir = path.join(tempDir, 'uploads');
const adminEmail = 'admin@lavina.test';
const adminPassword = 'StrongAdmin!2026';
const jwtSecret = 'lavina-data-test-secret-at-least-32-characters';
const encryptionKey = randomBytes(32).toString('base64');
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_PATH: databasePath,
  UPLOADS_DIR: uploadsDir,
  JWT_SECRET: jwtSecret,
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

const register = (body) => fetch(`${baseUrl}/api/auth/register`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('user PII is encrypted at rest and plaintext is returned', async () => {
  const response = await register({
    first_name: 'O\'Brien',
    last_name: 'محمود',
    phone: '+20 10-1234-5678',
    birth_date: '1990-01-02',
    email: 'protected@lavina.test',
    password: 'StrongProtected!2026',
  });
  assert.equal(response.status, 201);
  const body = await response.json();

  const db = new Database(databasePath, { readonly: true });
  const row = db.prepare('SELECT phone,birth_date FROM users WHERE email=?').get('protected@lavina.test');
  db.close();
  assert.ok(row.phone.startsWith('enc:v1:'));
  assert.ok(row.birth_date.startsWith('enc:v1:'));
  assert.equal(row.phone.includes('+20'), false);
  assert.equal(row.birth_date.includes('1990-01-02'), false);

  const me = await fetch(`${baseUrl}/api/me`, { headers: { authorization: `Bearer ${body.token}` } });
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.phone, '01012345678');
  assert.equal(meBody.birth_date, '1990-01-02');
});

test('order shipping PII is encrypted at rest and returned plaintext', async () => {
  const loginResponse = await login('protected@lavina.test', 'StrongProtected!2026');
  assert.equal(loginResponse.status, 200);
  const { token } = await loginResponse.json();
  const productsResponse = await fetch(`${baseUrl}/api/products`);
  const products = await productsResponse.json();
  const product = products.find(item => item.karat == null);
  assert.ok(product, 'expected a product that does not require a gold price');

  const orderResponse = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [{ product_id: product.id, quantity: 1 }],
      governorate: 'القاهرة', city: 'مدينة نصر', street: 'شارع التجربة',
      phone: '+20 10-1234-5678', payment_method: 'cod',
    }),
  });
  assert.equal(orderResponse.status, 201);

  const db = new Database(databasePath, { readonly: true });
  const order = db.prepare('SELECT ship_governorate,ship_city,ship_street,ship_phone FROM orders ORDER BY id DESC LIMIT 1').get();
  db.close();
  for (const value of Object.values(order)) assert.ok(value.startsWith('enc:v1:'));

  const ordersResponse = await fetch(`${baseUrl}/api/orders`, { headers: { authorization: `Bearer ${token}` } });
  const [plainOrder] = await ordersResponse.json();
  assert.equal(plainOrder.ship_governorate, 'القاهرة');
  assert.equal(plainOrder.ship_city, 'مدينة نصر');
  assert.equal(plainOrder.ship_street, 'شارع التجربة');
  assert.equal(plainOrder.ship_phone, '01012345678');

  const adminLogin = await login(adminEmail, adminPassword);
  const adminToken = (await adminLogin.json()).token;
  const adminResponse = await fetch(`${baseUrl}/api/admin/orders`, { headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(adminResponse.status, 200);
  const adminOrders = await adminResponse.json();
  assert.equal(adminOrders[0].ship_governorate, 'القاهرة');
});

test('legacy plaintext user PII remains readable', async () => {
  const db = new Database(databasePath);
  db.prepare("UPDATE users SET phone=?,birth_date=? WHERE email=?").run('01098765432', '1985-03-04', 'protected@lavina.test');
  db.close();

  const loginResponse = await login('protected@lavina.test', 'StrongProtected!2026');
  const { token } = await loginResponse.json();
  const response = await fetch(`${baseUrl}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.phone, '01098765432');
  assert.equal(body.birth_date, '1985-03-04');
});

test('migration dry-run, backup apply, and idempotency', () => {
  const db = new Database(databasePath);
  db.prepare("UPDATE users SET phone=?,birth_date=? WHERE email=?").run('01055555555', '1988-06-07', 'protected@lavina.test');
  db.close();

  const dryOutput = execFileSync(process.execPath, ['scripts/encrypt-existing-data.js', '--dry-run'], { cwd: serverDir, env, encoding: 'utf8' });
  assert.match(dryOutput, /Would encrypt/);
  const dryDb = new Database(databasePath, { readonly: true });
  const before = dryDb.prepare('SELECT phone FROM users WHERE email=?').get('protected@lavina.test').phone;
  dryDb.close();
  assert.equal(before, '01055555555');

  assert.throws(() => execFileSync(process.execPath, ['scripts/encrypt-existing-data.js', '--apply'], { cwd: serverDir, env, stdio: 'pipe' }));

  const backupPath = path.join(tempDir, 'lavina-backup.db');
  execFileSync(process.execPath, ['scripts/encrypt-existing-data.js', '--apply', '--backup', backupPath], { cwd: serverDir, env, stdio: 'pipe' });
  const checkOutput = execFileSync(process.execPath, ['scripts/decrypt-check.js'], { cwd: serverDir, env, encoding: 'utf8' });
  assert.match(checkOutput, /OK /);

  const secondOutput = execFileSync(process.execPath, ['scripts/encrypt-existing-data.js', '--apply', '--backup', backupPath], { cwd: serverDir, env, encoding: 'utf8' });
  assert.match(secondOutput, /Encrypted 0 fields/);
});

test('missing and invalid encryption keys fail closed', async () => {
  for (const encryptionEnv of [{}, { ENCRYPTION_KEY: 'short' }]) {
    const childEnv = { ...env, PORT: '0', DOTENV_CONFIG_PATH: path.join(tempDir, 'missing.env'), ...encryptionEnv };
    delete childEnv.ENCRYPTION_KEY;
    if (encryptionEnv.ENCRYPTION_KEY) childEnv.ENCRYPTION_KEY = encryptionEnv.ENCRYPTION_KEY;
    const child = spawn(process.execPath, ['src/index.js'], { cwd: serverDir, env: childEnv, stdio: 'pipe' });
    const [exitCode] = await once(child, 'exit');
    assert.notEqual(exitCode, 0);
  }
});

test('tampered ciphertext produces generic 500 without key material', async () => {
  const db = new Database(databasePath);
  db.prepare("UPDATE users SET phone=? WHERE email=?").run('enc:v1:AAAA:BBBB:CCCC', 'protected@lavina.test');
  db.close();

  const response = await login('protected@lavina.test', 'StrongProtected!2026');
  assert.equal(response.status, 500);
  const text = await response.text();
  assert.equal(text.includes('AAAA'), false);
  assert.equal(text.includes(encryptionKey), false);
  assert.ok(text.includes('حدث خطأ'));
});

test('strict validation rejects unsafe names and accepts legitimate names', async () => {
  const unsafe = await register({ first_name: '<script>', last_name: 'Test', phone: '01011111111', email: 'unsafe@lavina.test', password: 'StrongUnsafe!2026' });
  assert.equal(unsafe.status, 400);

  const apostrophe = await register({ first_name: "O'Brien", last_name: 'محمد', phone: '01022223333', email: 'names@lavina.test', password: 'StrongNames!2026' });
  assert.equal(apostrophe.status, 201);

  const longPassword = await register({ first_name: 'Valid', last_name: 'User', phone: '01044445555', email: 'long@lavina.test', password: 'A'.repeat(129) });
  assert.equal(longPassword.status, 400);
});

test('admin URLs and images are allowlisted', async () => {
  const adminLogin = await login(adminEmail, adminPassword);
  const { token } = await adminLogin.json();

  const location = await fetch(`${baseUrl}/api/admin/stores`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: 'Lavina', address: 'Test address', location_url: 'javascript:alert(1)', images: [], opening_hours: {} }),
  });
  assert.equal(location.status, 400);

  const image = await fetch(`${baseUrl}/api/admin/stores`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: 'Lavina', address: 'Test address', location_url: 'https://maps.example.com', images: ['javascript:alert(1)'], opening_hours: {} }),
  });
  assert.equal(image.status, 400);
});

test('array query parameters and SQL-looking search terms stay safe', async () => {
  const arrayQuery = await fetch(`${baseUrl}/api/products?category[a]=1`);
  assert.notEqual(arrayQuery.status, 500);

  const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: "' OR 1=1 --", password: 'x' }),
  });
  assert.equal(loginResponse.status, 400);

  const search = await fetch(`${baseUrl}/api/products?q=${encodeURIComponent("' OR 1=1 --")}`);
  assert.notEqual(search.status, 500);
  const rows = await search.json();
  assert.ok(Array.isArray(rows));
});
