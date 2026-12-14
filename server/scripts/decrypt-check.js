import 'dotenv/config';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptField } from '../src/crypto.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(scriptDir, '..', 'lavina.db'));
const db = new Database(databasePath, { readonly: true });

const fieldsByTable = {
  users: ['phone', 'birth_date', 'wedding_date'],
  orders: ['ship_governorate', 'ship_city', 'ship_street', 'ship_phone'],
};
let checked = 0;
let failures = 0;

for (const [table, fields] of Object.entries(fieldsByTable)) {
  const rows = db.prepare(`SELECT id, ${fields.join(', ')} FROM ${table}`).all();
  for (const row of rows) {
    for (const field of fields) {
      const value = row[field];
      if (value != null && value !== '' && String(value).startsWith('enc:v1:')) {
        checked++;
        try {
          decryptField(value);
        } catch {
          failures++;
        }
      }
    }
  }
}

db.close();
if (failures) console.log(`FAILED ${failures} values`);
else console.log(`OK ${checked} values`);
