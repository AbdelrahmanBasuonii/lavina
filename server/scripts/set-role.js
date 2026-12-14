import 'dotenv/config';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const valueAfter = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
};
const email = valueAfter('--email')?.trim().toLowerCase();
const role = valueAfter('--role');
if (!email || !['customer', 'admin', 'sub_admin'].includes(role)) {
  console.error('Usage: node scripts/set-role.js --email <email> --role <customer|admin|sub_admin>');
  process.exit(1);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(scriptDir, '..', 'lavina.db'));
const db = new Database(databasePath);
const user = db.prepare('SELECT id FROM users WHERE lower(email)=?').get(email);
if (!user) {
  db.close();
  console.error('User not found');
  process.exit(1);
}
try {
  const result = db.prepare('UPDATE users SET role=? WHERE id=?').run(role, user.id);
  if (!result.changes) throw new Error('Update failed');
  db.close();
  console.log('ok');
} catch {
  db.close();
  console.error('Role update rejected');
  process.exit(1);
}
