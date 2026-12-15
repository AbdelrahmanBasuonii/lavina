import 'dotenv/config';
import Database from 'better-sqlite3';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(scriptDir, '..', 'lavina.db'));
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dryRun = args.includes('--dry-run') || !apply;
const backupIndex = args.indexOf('--backup');
const backupPath = backupIndex >= 0 ? args[backupIndex + 1] : null;
const exportIndex = args.indexOf('--export');
const exportPath = exportIndex >= 0 ? args[exportIndex + 1] : null;

const db = new Database(databasePath);
const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='reviews'").get();
if (!table) {
  db.close();
  console.log('already removed');
  process.exit(0);
}

const rowCount = db.prepare('SELECT COUNT(*) AS count FROM reviews').get().count;
console.log(`reviews table exists; ${rowCount} rows`);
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

if (exportPath) {
  const rows = db.prepare(`SELECT id,product_id,user_id,rating,comment,is_approved,created_at
    FROM reviews`).all();
  const escapeCell = value => {
    let text = value == null ? '' : String(value);
    if (/^[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const csv = [
    ['id', 'product_id', 'user_id', 'rating', 'comment', 'is_approved', 'created_at'].join(','),
    ...rows.map(row => [row.id, row.product_id, row.user_id, row.rating, row.comment, row.is_approved, row.created_at]
      .map(escapeCell).join(',')),
  ].join('\n');
  writeFileSync(path.resolve(exportPath), csv, 'utf8');
}

try {
  const drop = db.transaction(() => {
    db.exec('DROP TABLE IF EXISTS reviews');
    const violations = db.pragma('foreign_key_check');
    if (violations.length) throw new Error('foreign key check failed');
  });
  drop();
  db.close();
  console.log(`removed reviews table; ${rowCount} rows`);
} catch {
  db.close();
  console.error('drop failed');
  process.exit(1);
}
