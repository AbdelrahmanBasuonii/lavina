import 'dotenv/config';
import Database from 'better-sqlite3';
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(scriptDir, '..', 'lavina.db'));
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dryRun = args.includes('--dry-run') || !apply;
const backupIndex = args.indexOf('--backup');
const backupPath = backupIndex >= 0 ? args[backupIndex + 1] : null;

const db = new Database(databasePath);
const tableRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
if (!tableRow) {
  db.close();
  console.error('users table not found');
  process.exit(1);
}
if (String(tableRow.sql).includes('sub_admin')) {
  db.close();
  console.log('already migrated');
  process.exit(0);
}

const countBefore = db.prepare('SELECT COUNT(*) AS count, MAX(id) AS maxId FROM users').get();
console.log(`migration needed; ${countBefore.count} users`);
if (dryRun) {
  db.close();
  process.exit(0);
}

if (!backupPath) {
  db.close();
  console.error('Backup required: rerun with --apply --backup <path>');
  process.exit(1);
}

const resolvedBackup = path.resolve(backupPath);
copyFileSync(databasePath, resolvedBackup);
for (const suffix of ['-wal', '-shm']) {
  const source = `${databasePath}${suffix}`;
  if (existsSync(source)) copyFileSync(source, `${resolvedBackup}${suffix}`);
}

const indexRows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='users' AND sql IS NOT NULL").all();
db.pragma('foreign_keys = OFF');
const rebuild = db.transaction(() => {
  db.exec(`CREATE TABLE users_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    birth_date TEXT,
    phone TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    wedding_date TEXT,
    newsletter INTEGER NOT NULL DEFAULT 1,
    role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin','sub_admin')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.prepare(`INSERT INTO users_new
    (id,title,first_name,last_name,birth_date,phone,email,password_hash,wedding_date,newsletter,role,created_at)
    SELECT id,title,first_name,last_name,birth_date,phone,email,password_hash,wedding_date,newsletter,role,created_at
    FROM users`).run();
  db.exec('DROP TABLE users');
  db.exec('ALTER TABLE users_new RENAME TO users');
  for (const index of indexRows) db.exec(index.sql);

  const violations = db.pragma('foreign_key_check');
  if (violations.length) throw new Error('foreign key check failed');

  const countAfter = db.prepare('SELECT COUNT(*) AS count, MAX(id) AS maxId FROM users').get();
  if (countAfter.count !== countBefore.count || countAfter.maxId !== countBefore.maxId)
    throw new Error('row count or max id changed');
});

try {
  rebuild();
  db.pragma('foreign_keys = ON');
  db.close();
  console.log(`migrated ${countBefore.count} users`);
} catch (error) {
  db.pragma('foreign_keys = ON');
  db.close();
  console.error(error.message === 'foreign key check failed' ? 'migration failed' : 'migration failed');
  process.exit(1);
}
