import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(dir, '..', 'lavina.db'));
const db = new Database(databasePath, { readonly: true, fileMustExist: true });

const duplicates = db.prepare(`
  SELECT lower(trim(email)) AS email, COUNT(*) AS count
  FROM users
  WHERE email IS NOT NULL AND trim(email) <> ''
  GROUP BY lower(trim(email))
  HAVING COUNT(*) > 1
  ORDER BY email
`).all();

console.log(JSON.stringify(duplicates, null, 2));
db.close();
