import 'dotenv/config';
import Database from 'better-sqlite3';
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptField } from '../src/crypto.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(scriptDir, '..', 'lavina.db'));
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dryRun = args.includes('--dry-run') || !apply;
const backupIndex = args.indexOf('--backup');
const backupPath = backupIndex >= 0 ? args[backupIndex + 1] : null;

const db = new Database(databasePath, { readonly: dryRun });

const countValues = (table, fields) => {
  const rows = db.prepare(`SELECT id, ${fields.join(', ')} FROM ${table}`).all();
  let count = 0;
  for (const row of rows) {
    for (const field of fields) {
      if (row[field] != null && row[field] !== '' && !String(row[field]).startsWith('enc:v1:')) count++;
    }
  }
  return count;
};

const dryRunCount = () => {
  const users = countValues('users', ['phone', 'birth_date', 'wedding_date']);
  const orders = countValues('orders', ['ship_governorate', 'ship_city', 'ship_street', 'ship_phone']);
  console.log(`Would encrypt ${users + orders} fields (${users} user fields, ${orders} order fields)`);
};

if (dryRun) {
  dryRunCount();
  db.close();
  process.exit(0);
}

if (!backupPath) {
  console.error('Backup required: rerun with --backup <path>');
  db.close();
  process.exit(1);
}

const resolvedBackup = path.resolve(backupPath);
copyFileSync(databasePath, resolvedBackup);
for (const suffix of ['-wal', '-shm']) {
  const source = `${databasePath}${suffix}`;
  if (existsSync(source)) copyFileSync(source, `${resolvedBackup}${suffix}`);
}

db.close();
const writableDb = new Database(databasePath);
const fieldsByTable = {
  users: ['phone', 'birth_date', 'wedding_date'],
  orders: ['ship_governorate', 'ship_city', 'ship_street', 'ship_phone'],
};
let changed = 0;
const applyEncryption = writableDb.transaction(() => {
  for (const [table, fields] of Object.entries(fieldsByTable)) {
    const rows = writableDb.prepare(`SELECT id, ${fields.join(', ')} FROM ${table}`).all();
    for (const row of rows) {
      const updates = [];
      const values = [];
      for (const field of fields) {
        const value = row[field];
        if (value != null && value !== '' && !String(value).startsWith('enc:v1:')) {
          updates.push(`${field}=?`);
          values.push(encryptField(value));
          changed++;
        }
      }
      if (updates.length) writableDb.prepare(`UPDATE ${table} SET ${updates.join(', ')} WHERE id=?`).run(...values, row.id);
    }
  }
});
applyEncryption();
writableDb.close();
console.log(`Encrypted ${changed} fields`);
