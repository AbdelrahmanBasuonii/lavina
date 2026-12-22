import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { encryptField, encryptFields, decryptFields } from './crypto.js';
import { computePrice, getCurrentGoldPrices, recalcFormulaProducts } from './pricing.js';

const GOLD_KARATS = [18, 21, 24];
recalcFormulaProducts(GOLD_KARATS);

const app = express();
app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
const allowedOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);
if (process.env.NODE_ENV === 'production') {
  const missingConfig = [];
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) missingConfig.push('JWT_SECRET (at least 32 characters)');
  if (!allowedOrigins.length) missingConfig.push('CLIENT_ORIGIN');
  if (!process.env.API_PUBLIC_URL && !process.env.RENDER_EXTERNAL_URL && !process.env.RAILWAY_PUBLIC_DOMAIN) missingConfig.push('API_PUBLIC_URL');
  if (missingConfig.length) throw new Error(`Missing production configuration: ${missingConfig.join(', ')}`);
}
const configuredSecret = process.env.JWT_SECRET;
const SECRET = process.env.NODE_ENV === 'production'
  ? configuredSecret
  : configuredSecret && configuredSecret.length >= 32
    ? configuredSecret
    : randomBytes(48).toString('hex');
if (process.env.NODE_ENV !== 'production' && (!configuredSecret || configuredSecret.length < 32)) {
  console.warn('JWT_SECRET غير مضبوط أو قصير؛ رموز الدخول ستصبح غير صالحة بعد إعادة التشغيل، اضبط JWT_SECRET في server/.env');
}
const googleClient = new OAuth2Client();
// TRUST_PROXY is the proxy hop count (Render/Railway) used to identify real client IPs.
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));
const authLimiterOptions = {
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'محاولات كثيرة، حاول مرة أخرى لاحقًا' }),
};
const loginLimiter = rateLimit({ ...authLimiterOptions, windowMs: 15 * 60 * 1000, max: 10, skipSuccessfulRequests: true });
const registerLimiter = rateLimit({ ...authLimiterOptions, windowMs: 60 * 60 * 1000, max: 20 });
const googleLimiter = rateLimit({ ...authLimiterOptions, windowMs: 15 * 60 * 1000, max: 30 });
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || !allowedOrigins.length || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin is not allowed by CORS'));
  },
}));
app.use(express.json({ limit: '8mb' }));
const railwayPublicUrl = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : '';
const apiPublicUrl = (process.env.API_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || railwayPublicUrl).replace(/\/+$/, '');
const uploadsDir = path.resolve(process.env.UPLOADS_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'uploads'));
app.use('/uploads', express.static(uploadsDir));
const publicAssetUrl = value => value?.startsWith('/uploads/') && apiPublicUrl
  ? `${apiPublicUrl}${value}`
  : value;

// ---------- input helpers ----------
const cleanText = (max) => z.string().trim()
  .transform(value => value.normalize('NFC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ''))
  .pipe(z.string().max(max));
const plainText = (max) => cleanText(max)
  .refine(value => !value.includes('<') && !value.includes('>'), 'يحتوي النص على رموز غير مسموحة');
const nameText = (max) => plainText(max)
  .refine(value => /^[\p{L}\p{M}\s'.-]+$/u.test(value), 'يحتوي النص على رموز غير مسموحة');
const phoneText = z.string().trim()
  .transform(value => value.replace(/[\s()-]/g, ''))
  .transform(value => {
    if (value.startsWith('+20')) return `0${value.slice(3)}`;
    if (value.startsWith('20') && /^20\d{10}$/.test(value)) return `0${value.slice(2)}`;
    return value;
  })
  .refine(value => /^01\d{9}$/.test(value), 'رقم الهاتف يجب أن يتكون من 11 رقمًا ويبدأ بـ 01');
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'تاريخ الميلاد غير صالح')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }, 'تاريخ الميلاد غير صالح');
const birthDate = calendarDate.refine((value) => value <= new Date().toISOString().slice(0, 10), 'تاريخ الميلاد غير صالح');
const imageValue = z.string().refine((value) => {
  if (/^\/uploads\/[^A-Za-z0-9._-]/.test(value)) return false;
  if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(value)) return true;
  if (!/^https:\/\//.test(value)) return false;
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}, 'صيغة الصورة غير صالحة');
const qs = (value, max) => typeof value === 'string' ? value.slice(0, max) : undefined;

// ---------- helpers ----------
const sign = (u) => jwt.sign({ id: u.id, role: u.role }, SECRET, { expiresIn: '7d', algorithm: 'HS256' });
const publicUser = (user) => {
  if (!user) return user;
  const { password_hash, ...u } = user;
  return { ...decryptFields(u, ['phone', 'birth_date', 'wedding_date']), avatar_url: publicAssetUrl(u.avatar_url) };
};
const auth = (req, res, next) => {
  const h = req.headers.authorization?.split(' ')[1];
  try { req.user = jwt.verify(h, SECRET, { algorithms: ['HS256'] }); next(); }
  catch { res.status(401).json({ error: 'سجّل الدخول للمتابعة' }); }
};
const dbUserRole = (req, res, next, allowedRoles) => {
  const user = db.prepare('SELECT role FROM users WHERE id=?').get(req.user.id);
  if (!user) return res.status(401).json({ error: 'سجّل الدخول للمتابعة' });
  if (!allowedRoles.includes(user.role)) return res.status(403).json({ error: 'غير مصرح' });
  req.user.role = user.role;
  next();
};
const adminOnly = (req, res, next) => dbUserRole(req, res, next, ['admin']);
const staffOnly = (req, res, next) => dbUserRole(req, res, next, ['admin', 'sub_admin']);
const validate = (schema) => (req, res, next) => {
  const r = schema.safeParse(req.body);
  if (!r.success) return res.status(400).json({ error: r.error.issues[0].message });
  req.body = r.data; next();
};
const validId = (param) => (req, res, next) => {
  const value = req.params[param];
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0)
    return res.status(400).json({ error: 'معرّف غير صالح' });
  next();
};
const shapeProduct = (p) => {
  const { pricing_mode, making_type, making_value, ...publicProduct } = p;
  const goldRate = p.product_kind === 'jewelry' && GOLD_KARATS.includes(p.karat)
    && Number.isFinite(p.weight_g) && p.weight_g > 0
    ? getCurrentGoldPrices()[p.karat]
    : null;
  const price = goldRate
    ? computePrice({ ...p, making_type: 'per_gram' }, goldRate.price_per_gram)
    : p.price;
  return {
    ...publicProduct,
    price,
    images: JSON.parse(p.images).map(publicAssetUrl),
    final_price: Math.round(price * (100 - p.discount_percent)) / 100,
  };
};
const shapeAdminProduct = (p) => ({
  ...p,
  images: JSON.parse(p.images).map(publicAssetUrl),
  final_price: Math.round(p.price * (100 - p.discount_percent)) / 100,
});
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
const PRODUCT_SELECT = `
  SELECT p.*, c.slug AS category_slug, c.name_ar AS category_name, c.name_en AS category_name_en
  FROM products p JOIN categories c ON c.id=p.category_id`;

const normalizeSearch = (value) => value
  .toLocaleLowerCase()
  .normalize('NFD')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ى/g, 'ي')
  .replace(/ة/g, 'ه')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

const editDistance = (left, right, cutoff) => {
  if (Math.abs(left.length - right.length) > cutoff) return cutoff + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
  let beforePrevious = null;
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= right.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      if (beforePrevious && i > 1 && j > 1
        && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        current[j] = Math.min(current[j], beforePrevious[j - 2] + 1);
      }
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > cutoff) return cutoff + 1;
    beforePrevious = previous;
    previous = current;
  }
  return previous[right.length];
};

const searchScore = (product, terms) => {
  const fields = [product.name, product.name_en, product.sku, product.category_name, product.category_name_en, product.description]
    .filter(Boolean)
    .map(normalizeSearch);
  const words = [...new Set(fields.flatMap(field => field.split(' ')).filter(Boolean))];
  let matchedTerms = 0;
  let score = 0;

  for (const term of terms) {
    const maxDistance = term.length >= 7 ? 2 : term.length >= 3 ? 1 : 0;
    let best = 0;
    for (const field of fields) {
      if (field === term) best = Math.max(best, 100);
      else if (field.includes(term)) best = Math.max(best, 85);
    }
    for (const word of words) {
      if (word === term) best = Math.max(best, 100);
      else if (word.includes(term) || term.includes(word)) best = Math.max(best, 78);
      else if (maxDistance) {
        const distance = editDistance(term, word, maxDistance);
        if (distance <= maxDistance) best = Math.max(best, 70 - distance * 10);
      }
    }
    if (best) {
      matchedTerms++;
      score += best;
    }
  }
  return { matchedTerms, score };
};

// ---------- auth ----------
const commonPasswords = new Set([
  '12345678', '123456789', '1234567890', 'password', 'password1', 'qwertyui',
  '11111111', '00000000', 'iloveyou', 'admin123', 'abc12345', 'letmein',
  'welcome', 'monkey', 'dragon', 'football', 'baseball', 'qwerty123',
  'loveme', 'sunshine', 'princess', 'starwars', 'passw0rd', 'zaq12wsx',
  'qwerty1', '1q2w3e4r', '11223344', '87654321', 'lavina123', 'abcdefgh',
]);
const registerSchema = z.object({
  title: z.enum(['male', 'female', 'السيد', 'السيدة', 'الآنسة'])
    .transform(value => ({ 'السيد': 'male', 'السيدة': 'female', 'الآنسة': 'female' }[value] || value))
    .optional(),
  first_name: nameText(60).refine(value => value.length > 0, 'الاسم الأول مطلوب'),
  last_name: nameText(60).refine(value => value.length > 0, 'الاسم الأخير مطلوب'),
  birth_date: birthDate.optional(),
  phone: phoneText,
  email: z.string().trim().toLowerCase().max(254).email('البريد الإلكتروني غير صحيح'),
  password: z.string().min(8, 'كلمة المرور 8 أحرف على الأقل').max(128)
    .refine(value => !commonPasswords.has(value.toLowerCase()), 'كلمة المرور شائعة وسهلة التخمين، اختر كلمة أقوى'),
  wedding_date: calendarDate.optional(),
  newsletter: z.boolean().optional(),
}).superRefine((value, ctx) => {
  const password = value.password.toLowerCase();
  if (password === value.email.toLowerCase() || password === value.phone.toLowerCase()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'كلمة المرور شائعة وسهلة التخمين، اختر كلمة أقوى' });
  }
});
app.post('/api/auth/register', registerLimiter, validate(registerSchema), (req, res) => {
  const b = req.body;
  if (db.prepare('SELECT 1 FROM users WHERE lower(email)=?').get(b.email))
    return res.status(409).json({ error: 'البريد الإلكتروني مسجّل بالفعل' });
  const info = db.prepare(`INSERT INTO users (title,first_name,last_name,birth_date,phone,email,password_hash,wedding_date,newsletter)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(b.title ?? null, b.first_name, b.last_name, encryptField(b.birth_date ?? null), encryptField(b.phone),
    b.email, bcrypt.hashSync(b.password, 10), encryptField(b.wedding_date ?? null), b.newsletter === false ? 0 : 1);
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
  res.status(201).json({ token: sign(user), user: publicUser(user) });
});
app.post('/api/auth/login', loginLimiter, validate(z.object({
  email: z.string().trim().toLowerCase().max(254).email('البريد الإلكتروني غير صحيح'),
  password: z.string().max(128),
})), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE lower(email)=?').get(req.body.email);
  if (!user || !bcrypt.compareSync(req.body.password, user.password_hash))
    return res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' });
  res.json({ token: sign(user), user: publicUser(user) });
});
app.post('/api/auth/google', googleLimiter, async (req, res) => {
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const credential = req.body?.credential;
    if (!clientId || typeof credential !== 'string' || !credential) throw new Error('Invalid Google credential');

    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: clientId });
    const payload = ticket.getPayload();
    if (!payload?.email || payload.email_verified !== true) throw new Error('Unverified Google email');

    const googleEmail = payload.email.trim().toLowerCase();
    let user = db.prepare('SELECT * FROM users WHERE lower(email)=?').get(googleEmail);
    if (!user) {
      const nameParts = (payload.name || '').trim().split(/\s+/);
      const firstName = payload.given_name || nameParts.shift() || 'Google';
      const lastName = payload.family_name || nameParts.join(' ');
      const result = db.prepare(`INSERT INTO users (first_name,last_name,phone,email,password_hash)
        VALUES (?,?,?,?,?)`).run(firstName, lastName, '', googleEmail,
        bcrypt.hashSync(randomBytes(32).toString('hex'), 10));
      user = db.prepare('SELECT * FROM users WHERE id=?').get(result.lastInsertRowid);
    }

    res.json({ token: sign(user), user: publicUser(user) });
  } catch (error) {
    if (error?.message === 'decryption failed') throw error;
    res.status(401).json({ error: 'فشل تسجيل الدخول بجوجل' });
  }
});
app.get('/api/me', auth, (req, res) =>
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id))));
const profileSchema = z.object({
  first_name: nameText(60).refine(value => value.length > 0, 'الاسم الأول مطلوب').optional(),
  last_name: nameText(60).refine(value => value.length > 0, 'الاسم الأخير مطلوب').optional(),
  phone: phoneText.optional(),
  birth_date: birthDate.nullable().optional(),
  current_password: z.string().min(1).max(128).optional(),
  new_password: z.string().min(8, 'كلمة المرور 8 أحرف على الأقل').max(128)
    .refine(value => !commonPasswords.has(value.toLowerCase()), 'كلمة المرور شائعة وسهلة التخمين، اختر كلمة أقوى')
    .optional(),
}).superRefine((value, ctx) => {
  if (Boolean(value.current_password) !== Boolean(value.new_password)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['new_password'], message: 'أدخل كلمة المرور الحالية والجديدة' });
  }
});
app.put('/api/me', auth, validate(profileSchema), (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'الحساب غير موجود' });
  const b = req.body;
  if (b.new_password && !bcrypt.compareSync(b.current_password, user.password_hash))
    return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });
  const existingPhone = decryptFields({ phone: user.phone }, ['phone']).phone;
  if (b.new_password && (b.new_password.toLowerCase() === user.email.toLowerCase()
    || b.new_password.toLowerCase() === existingPhone.toLowerCase()
    || (b.phone && b.new_password.toLowerCase() === b.phone.toLowerCase()))) {
    return res.status(400).json({ error: 'كلمة المرور شائعة وسهلة التخمين، اختر كلمة أقوى' });
  }

  const updates = [];
  const values = [];
  for (const field of ['first_name', 'last_name']) {
    if (b[field] !== undefined) { updates.push(`${field}=?`); values.push(b[field]); }
  }
  if (b.phone !== undefined) { updates.push('phone=?'); values.push(encryptField(b.phone)); }
  if (b.birth_date !== undefined) { updates.push('birth_date=?'); values.push(encryptField(b.birth_date || null)); }
  if (b.new_password) { updates.push('password_hash=?'); values.push(bcrypt.hashSync(b.new_password, 10)); }
  if (updates.length) db.prepare(`UPDATE users SET ${updates.join(',')} WHERE id=?`).run(...values, req.user.id);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)));
});

const saveImage = async data => {
  const match = typeof data === 'string'
    ? data.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match) return { error: 'صيغة الصورة غير مدعومة' };
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > 5 * 1024 * 1024)
    return { error: 'حجم الصورة يجب ألا يتجاوز 5 ميجابايت' };
  const extension = match[1] === 'jpeg' ? 'jpg' : match[1];
  const filename = `${randomUUID()}.${extension}`;
  await mkdir(uploadsDir, { recursive: true });
  await writeFile(path.join(uploadsDir, filename), buffer, { flag: 'wx' });
  return { path: `/uploads/${filename}` };
};

app.post('/api/me/avatar', auth, async (req, res) => {
  let image;
  try { image = await saveImage(req.body?.data); }
  catch (error) {
    console.error('Profile image upload failed:', error);
    return res.status(500).json({ error: 'تعذر حفظ الصورة' });
  }
  if (image.error) return res.status(400).json({ error: image.error });
  db.prepare('UPDATE users SET avatar_url=? WHERE id=?').run(image.path, req.user.id);
  res.status(201).json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)));
});

// ---------- catalog ----------
app.get('/api/categories', (_req, res) =>
  res.json(db.prepare('SELECT * FROM categories ORDER BY sort').all()));

app.get('/api/products', (req, res) => {
  if ((req.query.category != null && typeof req.query.category !== 'string')
    || (req.query.type != null && typeof req.query.type !== 'string')
    || (req.query.sort != null && typeof req.query.sort !== 'string')
    || (typeof req.query.category === 'string' && req.query.category.length > 50)
    || (typeof req.query.type === 'string' && req.query.type.length > 50)
    || (typeof req.query.sort === 'string' && req.query.sort.length > 50))
    return res.status(400).json({ error: 'معرّف غير صالح' });
  const category = qs(req.query.category, 50);
  const type = qs(req.query.type, 50);
  const q = qs(req.query.q, 100);
  const sort = qs(req.query.sort, 50);
  const best = req.query.best;
  const isNew = req.query.isNew;
  const sale = req.query.sale;
  const limit = req.query.limit || 40;
  const where = ['p.is_active=1'], args = [];
  const searchTerms = typeof q === 'string' ? normalizeSearch(q).split(/\s+/).filter(Boolean) : [];
  if (category) { where.push('c.slug=?'); args.push(category); }
  if (type) { where.push('p.item_type=?'); args.push(type); }
  if (best) where.push('p.is_best_seller=1');
  if (isNew) where.push('p.is_new=1');
  if (sale) where.push('p.discount_percent>0');
  const sortOrder = { price_asc: 'p.price ASC', price_desc: 'p.price DESC', newest: 'p.created_at DESC, p.id DESC' }[sort];
  const pageSize = Math.max(1, Math.min(Number(limit) || 40, 100));
  let rows = db.prepare(`${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${sortOrder || 'p.id ASC'}`)
    .all(...args);
  if (searchTerms.length) {
    const exactSkuMatches = typeof q === 'string'
      ? rows.filter(product => normalizeSearch(product.sku) === normalizeSearch(q.trim()))
      : [];
    rows = exactSkuMatches.length ? exactSkuMatches : rows
      .map(product => ({ product, ...searchScore(product, searchTerms) }))
      .filter(result => result.matchedTerms > 0)
      .sort((a, b) => sortOrder
        ? 0
        : b.matchedTerms - a.matchedTerms || b.score - a.score || a.product.id - b.product.id)
      .map(result => result.product);
  }
  rows = rows.slice(0, pageSize);
  res.json(rows.map(shapeProduct));
});
app.get('/api/products/:id', validId('id'), (req, res) => {
  const p = db.prepare(`${PRODUCT_SELECT} WHERE p.id=?`).get(req.params.id);
  if (!p) return res.status(404).json({ error: 'المنتج غير موجود' });
  res.json(shapeProduct(p));
});

// ---------- wishlist ----------
app.get('/api/wishlist', auth, (req, res) =>
  res.json(db.prepare(`${PRODUCT_SELECT} JOIN wishlist w ON w.product_id=p.id WHERE w.user_id=?`)
    .all(req.user.id).map(shapeProduct)));
app.put('/api/wishlist/:productId', validId('productId'), auth, (req, res) => {
  db.prepare('INSERT OR IGNORE INTO wishlist (user_id,product_id) VALUES (?,?)').run(req.user.id, req.params.productId);
  res.json({ ok: true });
});
app.delete('/api/wishlist/:productId', validId('productId'), auth, (req, res) => {
  db.prepare('DELETE FROM wishlist WHERE user_id=? AND product_id=?').run(req.user.id, req.params.productId);
  res.json({ ok: true });
});

// ---------- orders (cart lives on the client; prices are re-read on the server) ----------
const orderSchema = z.object({
  items: z.array(z.object({ product_id: z.number().int(), quantity: z.number().int().min(1).max(10) })).min(1).max(50),
  governorate: plainText(100).refine(value => value.length > 0, 'المحافظة مطلوبة'), city: plainText(100).refine(value => value.length > 0, 'المدينة مطلوبة'), street: plainText(200).refine(value => value.length > 0, 'العنوان مطلوب'), phone: phoneText,
  payment_method: z.enum(['fawry', 'instapay', 'cod']),
});
app.post('/api/orders', auth, validate(orderSchema), (req, res) => {
  const b = req.body;
  const currentGoldPrices = getCurrentGoldPrices();
  const tx = db.transaction(() => {
    const mergedItems = new Map();
    for (const it of b.items) {
      mergedItems.set(it.product_id, (mergedItems.get(it.product_id) || 0) + it.quantity);
    }
    let subtotal = 0; const lines = [];
    for (const [productId, quantity] of mergedItems) {
      const p = db.prepare('SELECT * FROM products WHERE id=? AND is_active=1').get(productId);
      if (!p) throw new Error('منتج غير متاح');
      if (p.stock < quantity) throw new Error(`الكمية المطلوبة غير متوفرة: ${p.name}`);
      let currentPrice = p.price;
      if (p.product_kind === 'jewelry' && GOLD_KARATS.includes(p.karat)) {
        const gold = currentGoldPrices[p.karat];
        if (!gold) throw new Error('سعر الذهب غير محدد لهذا العيار');
        currentPrice = computePrice({ ...p, making_type: 'per_gram' }, gold.price_per_gram);
      }
      const unit = Math.round(currentPrice * (100 - p.discount_percent)) / 100;
      subtotal += unit * quantity;
      lines.push({ p, unit, qty: quantity });
    }
    const encryptedAddress = encryptFields(b, ['governorate', 'city', 'street', 'phone']);
    const o = db.prepare(`INSERT INTO orders (user_id,payment_method,subtotal,shipping,total,ship_governorate,ship_city,ship_street,ship_phone)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(req.user.id, b.payment_method, subtotal, 0, subtotal,
      encryptedAddress.governorate, encryptedAddress.city, encryptedAddress.street, encryptedAddress.phone);
    for (const l of lines) {
      db.prepare('INSERT INTO order_items (order_id,product_id,name,unit_price,quantity) VALUES (?,?,?,?,?)')
        .run(o.lastInsertRowid, l.p.id, l.p.name, l.unit, l.qty);
      const result = db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?').run(l.qty, l.p.id, l.qty);
      if (result.changes === 0) throw new Error(`الكمية المطلوبة غير متوفرة: ${l.p.name}`);
    }
    return { id: o.lastInsertRowid, total: subtotal };
  });
  try { res.status(201).json(tx()); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/orders', auth, (req, res) => {
  const orders = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(req.user.id);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id=?');
  res.json(orders.map(o => ({
    ...decryptFields(o, ['ship_governorate', 'ship_city', 'ship_street', 'ship_phone']),
    items: items.all(o.id),
  })));
});

// ---------- admin ----------
app.get('/api/admin/gold-prices', auth, adminOnly, (_req, res) => {
  const currentRows = getCurrentGoldPrices();
  const current = {
    18: currentRows[18],
    21: currentRows[21],
    24: currentRows[24],
  };
  const history = db.prepare(`SELECT g.id,g.karat,g.price_per_gram,g.effective_at,
      u.first_name AS updated_by
    FROM gold_prices g LEFT JOIN users u ON u.id=g.created_by
    ORDER BY g.effective_at DESC,g.id DESC LIMIT 100`).all();
  res.json({ current, history });
});

const goldPricesSchema = z.object({
  prices: z.object({
    18: z.number().positive().max(1000000).optional(),
    21: z.number().positive().max(1000000).optional(),
    24: z.number().positive().max(1000000).optional(),
  }).refine(value => Object.keys(value).length > 0, 'يجب تحديد عيار واحد على الأقل'),
  confirm_large_change: z.boolean().optional(),
});
app.post('/api/admin/gold-prices', auth, adminOnly, validate(goldPricesSchema), (req, res) => {
  const submitted = req.body.prices;
  const confirmed = req.body.confirm_large_change === true;
  const current = getCurrentGoldPrices();
  const karats = [];
  for (const karat of [18, 21, 24]) {
    if (!Object.prototype.hasOwnProperty.call(submitted, karat)) continue;
    const newPrice = submitted[String(karat)] ?? submitted[karat];
    const existing = current[karat];
    if (existing && !confirmed) {
      const relative = Math.abs(newPrice - existing.price_per_gram) / existing.price_per_gram;
      if (relative > 0.15)
        return res.status(409).json({ error: 'التغيير في سعر الجرام كبير (أكثر من 15%)، أكّد التغيير للمتابعة' });
    }
    karats.push(karat);
  }

  const update = db.transaction(() => {
    const insert = db.prepare(`INSERT INTO gold_prices (karat,price_per_gram,created_by)
      VALUES (?,?,?)`);
    for (const karat of karats) {
      const newPrice = submitted[String(karat)] ?? submitted[karat];
      insert.run(karat, newPrice, req.user.id);
    }
    const recalculated = recalcFormulaProducts(karats);
    return recalculated;
  });
  const recalculated = update();
  res.status(201).json({ ok: true, recalculated_products: recalculated });
});

app.get('/api/admin/orders', auth, staffOnly, (_req, res) => {
  const orders = db.prepare(`SELECT o.*, u.first_name, u.last_name, u.email
    FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id DESC`).all();
  const items = db.prepare(`SELECT oi.*, p.sku, p.karat, p.weight_g, p.images
    FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?`);
  res.json(orders.map(order => ({
    ...decryptFields(order, ['ship_governorate', 'ship_city', 'ship_street', 'ship_phone']),
    items: items.all(order.id).map(item => ({
      ...item,
      images: item.images ? JSON.parse(item.images).map(publicAssetUrl) : [],
    })),
  })));
});
app.patch('/api/admin/orders/:id', validId('id'), auth, staffOnly,
  validate(z.object({ status: z.enum(['confirmed', 'shipped', 'delivered', 'cancelled', 'returned']) })),
  (req, res) => {
    const order = db.prepare('SELECT id,status FROM orders WHERE id=?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'الطلب غير موجود' });
    if (order.status === 'cancelled' && req.body.status !== 'cancelled')
      return res.status(409).json({ error: 'لا يمكن إعادة تفعيل طلب ملغي' });
    if (order.status === 'pending' && !['confirmed', 'cancelled'].includes(req.body.status))
      return res.status(409).json({ error: 'يجب الموافقة على الطلب أو رفضه أولًا' });
    const update = db.transaction(() => {
      if (req.body.status === 'cancelled' && order.status !== 'cancelled') {
        const lines = db.prepare('SELECT product_id,quantity FROM order_items WHERE order_id=?').all(order.id);
        const restoreStock = db.prepare('UPDATE products SET stock=stock+? WHERE id=?');
        lines.forEach(line => restoreStock.run(line.quantity, line.product_id));
      }
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(req.body.status, order.id);
    });
    update();
    res.json({ ok: true });
  });

const productSchema = z.object({
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/).optional(),
  name: plainText(150).refine(value => value.length > 0, 'اسم المنتج مطلوب'), name_en: plainText(150).optional(), description: cleanText(5000).refine(value => value.length > 0, 'الوصف مطلوب'),
  description_en: cleanText(5000).optional(),
  category_id: z.number().int(), item_type: z.enum(['ring', 'necklace', 'bracelet', 'earring', 'set', 'other']),
  karat: z.number().int().min(1).max(24).nullable().optional(),
  weight_g: z.number().positive().max(100000).nullable().optional(),
  price: z.number().positive().max(10000000).optional(), discount_percent: z.number().int().min(0).max(90).default(0),
  stock: z.number().int().min(0).default(0), images: z.array(imageValue).max(3).default([]),
  is_best_seller: z.boolean().default(false), is_new: z.boolean().default(false),
  is_active: z.boolean().default(true),
  product_kind: z.enum(['jewelry', 'ingot', 'coin']).default('jewelry'),
  pricing_mode: z.enum(['manual', 'formula']).default('manual'),
  making_type: z.enum(['per_gram', 'fixed']).default('per_gram'),
  making_value: z.number().min(0).max(1000000).default(0),
}).superRefine((value, ctx) => {
  const goldJewelry = value.product_kind === 'jewelry' && GOLD_KARATS.includes(value.karat);
  if (!goldJewelry && value.pricing_mode === 'manual' && value.price === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['price'], message: 'السعر مطلوب' });
  }
  if (value.pricing_mode === 'formula' && value.product_kind === 'ingot') {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pricing_mode'], message: 'السبائك تُسعَّر يدويًا فقط' });
  }
  if ((goldJewelry || value.pricing_mode === 'formula')
    && (!GOLD_KARATS.includes(value.karat) || !value.weight_g || value.weight_g <= 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['karat'], message: 'التسعير بالمعادلة يتطلب عيارًا (18 أو 21 أو 24) ووزنًا' });
  }
});
app.get('/api/admin/products', auth, adminOnly, (_req, res) =>
  res.json(db.prepare(`${PRODUCT_SELECT} ORDER BY p.id DESC`).all().map(shapeAdminProduct)));
app.post('/api/admin/products', auth, staffOnly, validate(productSchema), (req, res) => {
  const b = req.body;
  const goldJewelry = b.product_kind === 'jewelry' && GOLD_KARATS.includes(b.karat);
  const pricingMode = goldJewelry ? 'formula' : b.pricing_mode;
  const makingType = goldJewelry ? 'per_gram' : b.making_type;
  let price = b.price;
  if (pricingMode === 'formula') {
    const gold = getCurrentGoldPrices()[b.karat];
    if (!gold) return res.status(409).json({ error: 'سعر الدهب غير محدد لهذا العيار' });
    price = computePrice({ ...b, making_type: makingType }, gold.price_per_gram);
  }
  const createProduct = db.transaction(() => {
    const { next_id } = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM products').get();
    let sequence = next_id;
    let sku;
    do {
      sku = `LV-${String(sequence).padStart(5, '0')}`;
      sequence += 1;
    } while (db.prepare('SELECT 1 FROM products WHERE sku=?').get(sku));
    return db.prepare(`INSERT INTO products (sku,name,name_en,description,description_en,category_id,item_type,karat,weight_g,price,discount_percent,stock,images,is_best_seller,is_new,is_active,product_kind,pricing_mode,making_type,making_value)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sku, b.name, b.name_en ?? null, b.description, b.description_en?.trim() || null, b.category_id, b.item_type,
      b.karat ?? null, b.weight_g ?? null, price, b.discount_percent, b.stock, JSON.stringify(b.images), +b.is_best_seller, +b.is_new, +b.is_active,
      b.product_kind, pricingMode, makingType, b.making_value);
  });
  const i = createProduct();
  res.status(201).json({ id: i.lastInsertRowid });
});
app.put('/api/admin/products/:id', validId('id'), auth, adminOnly, validate(productSchema), (req, res) => {
  const b = req.body;
  const existing = db.prepare('SELECT sku FROM products WHERE id=?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'المنتج غير موجود' });
  const sku = b.sku ?? existing.sku;
  const goldJewelry = b.product_kind === 'jewelry' && GOLD_KARATS.includes(b.karat);
  const pricingMode = goldJewelry ? 'formula' : b.pricing_mode;
  const makingType = goldJewelry ? 'per_gram' : b.making_type;
  let price = b.price;
  if (pricingMode === 'formula') {
    const gold = getCurrentGoldPrices()[b.karat];
    if (!gold) return res.status(409).json({ error: 'سعر الدهب غير محدد لهذا العيار' });
    price = computePrice({ ...b, making_type: makingType }, gold.price_per_gram);
  }
  const result = db.prepare(`UPDATE products SET sku=?,name=?,name_en=?,description=?,description_en=?,category_id=?,item_type=?,karat=?,weight_g=?,price=?,discount_percent=?,stock=?,images=?,is_best_seller=?,is_new=?,is_active=?,product_kind=?,pricing_mode=?,making_type=?,making_value=? WHERE id=?`)
    .run(sku, b.name, b.name_en ?? null, b.description, b.description_en?.trim() || null, b.category_id, b.item_type, b.karat ?? null, b.weight_g ?? null,
      price, b.discount_percent, b.stock, JSON.stringify(b.images), +b.is_best_seller, +b.is_new, +b.is_active,
      b.product_kind, pricingMode, makingType, b.making_value, req.params.id);
  if (!result.changes) return res.status(404).json({ error: 'المنتج غير موجود' });
  res.json({ ok: true });
});
app.delete('/api/admin/products/:id', validId('id'), auth, adminOnly, (req, res) => {
  const result = db.prepare('UPDATE products SET is_active=0 WHERE id=?').run(req.params.id); // soft delete keeps order history valid
  if (!result.changes) return res.status(404).json({ error: 'المنتج غير موجود' });
  res.json({ ok: true });
});

app.post('/api/admin/uploads', auth, staffOnly, async (req, res) => {
  let image;
  try {
    image = await saveImage(req.body?.data);
  } catch (error) {
    console.error('Image upload failed:', error);
    return res.status(500).json({ error: 'تعذر حفظ الصورة' });
  }
  if (image.error) return res.status(400).json({ error: image.error });
  res.status(201).json({ url: publicAssetUrl(image.path) });
});

const storeSchema = z.object({
  name: plainText(150).refine(value => value.length > 0, 'اسم المتجر مطلوب'), address: plainText(300).refine(value => value.length > 0, 'العنوان مطلوب'), phone: phoneText.optional().or(z.literal('')),
  location_url: z.string().trim().or(z.literal('')).optional()
    .refine((value) => {
      if (!value) return true;
      try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
    }, 'رابط غير صالح'),
  images: z.array(imageValue).max(10).default([]),
});
const shapeStore = store => ({
  ...store,
  images: JSON.parse(store.images || '[]').map(publicAssetUrl),
  image: publicAssetUrl(store.image),
  opening_hours: JSON.parse(store.opening_hours || '{}'),
});
app.get('/api/admin/stores', auth, adminOnly, (_req, res) => {
  const store = db.prepare('SELECT * FROM stores ORDER BY id LIMIT 1').get();
  res.json(store ? [shapeStore(store)] : []);
});
app.post('/api/admin/stores', auth, adminOnly, validate(storeSchema), (req, res) => {
  return res.status(409).json({ error: 'يسمح بفرع واحد فقط' });
});
app.put('/api/admin/stores/:id', validId('id'), auth, adminOnly, validate(storeSchema), (req, res) => {
  const b = req.body;
  const result = db.prepare(`UPDATE stores SET name=?,address=?,phone=?,images=?,image=?,location_url=?
    WHERE id=?`).run(b.name, b.address, b.phone ?? '', JSON.stringify(b.images), b.images[0] ?? '',
    b.location_url ?? '', req.params.id);
  if (!result.changes) return res.status(404).json({ error: 'الفرع غير موجود' });
  res.json({ ok: true });
});
app.delete('/api/admin/stores/:id', validId('id'), auth, adminOnly, (req, res) => {
  return res.status(409).json({ error: 'لا يمكن حذف الفرع الوحيد' });
});
app.get('/api/stores', (_req, res) => {
  const store = db.prepare('SELECT * FROM stores ORDER BY id LIMIT 1').get();
  res.json(store ? [shapeStore(store)] : []);
});

app.use((_req, res) => res.status(404).json({ error: 'غير موجود' }));
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error?.type === 'entity.parse.failed')
    return res.status(400).json({ error: 'بيانات JSON غير صالحة' });
  if (error?.message === 'Origin is not allowed by CORS')
    return res.status(403).json({ error: 'غير مسموح' });
  if (process.env.NODE_ENV !== 'test') console.error(error);
  res.status(error?.status >= 400 && error?.status < 600 ? error.status : 500)
    .json({ error: 'حدث خطأ في الخادم' });
});

app.listen(process.env.PORT || 4000, () => console.log('Lavina API on :' + (process.env.PORT || 4000)));
