import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';

const serverDir = path.resolve(import.meta.dirname, '..');
const tempDir = mkdtempSync(path.join(tmpdir(), 'lavina-security-'));
const databasePath = path.join(tempDir, 'lavina.db');
const uploadsDir = path.join(tempDir, 'uploads');
const adminEmail = 'admin@lavina.test';
const adminPassword = 'StrongAdmin!2026';
const jwtSecret = 'lavina-security-test-secret-at-least-32-characters';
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

const login = async (email, password) => fetch(`${baseUrl}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
});

test('registration accepts male and female titles', async () => {
  for (const [title, phone, email] of [
    ['male', '01012345671', 'male@lavina.test'],
    ['female', '01012345672', 'female@lavina.test'],
  ]) {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title, first_name: 'Test', last_name: 'User', phone, email,
        password: 'StrongGender!2026',
      }),
    });
    assert.equal(response.status, 201);
    const { user } = await response.json();
    assert.equal(user.title, title);
  }
});

test('users can update profile details and change password only with the current password', async () => {
  const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      first_name: 'Profile', last_name: 'User', phone: '01012345678',
      email: 'profile@lavina.test', password: 'InitialProfile!2026',
    }),
  });
  assert.equal(registerResponse.status, 201);
  const { token } = await registerResponse.json();
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };

  const rejectedChange = await fetch(`${baseUrl}/api/me`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ current_password: 'wrong-password', new_password: 'UpdatedProfile!2026' }),
  });
  assert.equal(rejectedChange.status, 401);

  const profileChange = await fetch(`${baseUrl}/api/me`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      first_name: 'Updated', last_name: 'Account', phone: '01012345679',
      current_password: 'InitialProfile!2026', new_password: 'UpdatedProfile!2026',
    }),
  });
  assert.equal(profileChange.status, 200);
  const updatedUser = await profileChange.json();
  assert.equal(updatedUser.first_name, 'Updated');
  assert.equal(updatedUser.last_name, 'Account');
  assert.equal(updatedUser.phone, '01012345679');
  assert.equal('password_hash' in updatedUser, false);

  const newPasswordLogin = await login('profile@lavina.test', 'UpdatedProfile!2026');
  assert.equal(newPasswordLogin.status, 200);
});

test('users can upload a profile photo', async () => {
  const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      first_name: 'Photo', last_name: 'User', phone: '01012345677',
      email: 'photo@lavina.test', password: 'PhotoProfile!2026',
    }),
  });
  assert.equal(registerResponse.status, 201);
  const { token } = await registerResponse.json();
  const response = await fetch(`${baseUrl}/api/me/avatar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ data: 'data:image/png;base64,aGVsbG8=' }),
  });
  assert.equal(response.status, 201);
  const user = await response.json();
  assert.match(user.avatar_url, /^\/uploads\/[A-Za-z0-9._-]+\.png$/);
});

test('duplicate stock is rejected after merging duplicate cart items', async () => {
  const loginResponse = await login(adminEmail, adminPassword);
  assert.equal(loginResponse.status, 200);
  const { token } = await loginResponse.json();

  const response = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [{ product_id: 1, quantity: 8 }, { product_id: 1, quantity: 8 }],
      governorate: 'Cairo', city: 'Cairo', street: 'Test Street', phone: '01000000000',
      payment_method: 'cod',
    }),
  });
  assert.equal(response.status, 400);
});

test('dev-secret bearer token is rejected', async () => {
  const response = await fetch(`${baseUrl}/api/me`, {
    headers: { authorization: 'Bearer dev-secret' },
  });
  assert.equal(response.status, 401);
});

test('admin authentication works and regular users are forbidden', async () => {
  const loginResponse = await login(adminEmail.toUpperCase(), adminPassword);
  assert.equal(loginResponse.status, 200);
  const { token } = await loginResponse.json();

  const adminResponse = await fetch(`${baseUrl}/api/admin/orders`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(adminResponse.status, 200);

  const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      first_name: 'User', last_name: 'Test', phone: '01012345678',
      email: 'user@lavina.test', password: 'StrongUser!2026',
    }),
  });
  assert.equal(registerResponse.status, 201);
  const userToken = (await registerResponse.json()).token;
  const forbiddenResponse = await fetch(`${baseUrl}/api/admin/orders`, {
    headers: { authorization: `Bearer ${userToken}` },
  });
  assert.equal(forbiddenResponse.status, 403);
});

test('duplicate normalized email returns 409', async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      first_name: 'Admin', last_name: 'Duplicate', phone: '01022222222',
      email: adminEmail.toUpperCase(), password: 'StrongUnique!2026',
    }),
  });
  assert.equal(response.status, 409);
});

test('common password 12345678 returns 400', async () => {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      first_name: 'Weak', last_name: 'Password', phone: '01033333333',
      email: 'weak@lavina.test', password: '12345678',
    }),
  });
  assert.equal(response.status, 400);
});

test('security headers are present and x-powered-by is absent', async () => {
  const response = await fetch(`${baseUrl}/health`);
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.ok(response.headers.get('x-content-type-options'));
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin');
});

test('malformed ids and nonexistent ids return 400 and 404', async () => {
  const malformed = await fetch(`${baseUrl}/api/products/not-a-number`);
  assert.equal(malformed.status, 400);

  const missing = await fetch(`${baseUrl}/api/products/999999`);
  assert.equal(missing.status, 404);
});

test('malformed JSON returns 400', async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{',
  });
  assert.equal(response.status, 400);
});

test('the 11th failed login attempt is rate limited', async () => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await login('rate-limit@lavina.test', 'WrongPassword!2026');
    assert.equal(response.status, 401);
  }
  const eleventh = await login('rate-limit@lavina.test', 'WrongPassword!2026');
  assert.equal(eleventh.status, 429);
});
