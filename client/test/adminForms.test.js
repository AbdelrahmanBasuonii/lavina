import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyProduct,
  emptyStore,
  productToForm,
  storeToForm,
  computeFormulaPrice,
  validateProduct,
  buildProductPayload,
  validateStore,
  buildStorePayload,
  validateGoldPrices,
  friendlyError,
} from '../src/utils/adminForms.js';

const baseProduct = () => ({
  ...emptyProduct(),
  sku: 'RING-1',
  name: 'خاتم',
  description: 'وصف',
  category_id: '1',
  price: '100',
  stock: '0',
  making_value: '0',
});

test('formula productToForm/buildProductPayload round-trip preserves formula fields', () => {
  const item = {
    ...baseProduct(),
    price: 20500,
    final_price: 20500,
    id: 9,
    category_name: 'خواتم',
    product_kind: 'jewelry',
    pricing_mode: 'formula',
    making_type: 'fixed',
    making_value: 500,
    karat: 21,
    weight_g: 5,
  };
  const form = productToForm(item);
  const payload = buildProductPayload(form);
  assert.equal(payload.pricing_mode, 'formula');
  assert.equal(payload.making_type, 'fixed');
  assert.equal(payload.making_value, 500);
  assert.equal(payload.product_kind, 'jewelry');
  assert.equal('price' in payload, false);
});

test('sku required, format and boundary', () => {
  assert.equal(validateProduct({ ...baseProduct(), sku: '' }), 'كود المنتج مطلوب (حروف إنجليزية وأرقام و . _ - فقط، بحد أقصى 64)');
  assert.equal(validateProduct({ ...baseProduct(), sku: 'bad sku' }).length > 0, true);
  assert.equal(validateProduct({ ...baseProduct(), sku: 'خاتم' }).length > 0, true);
  assert.equal(validateProduct({ ...baseProduct(), sku: 'A'.repeat(64) }), '');
  assert.equal(validateProduct({ ...baseProduct(), sku: 'A'.repeat(65) }).length > 0, true);
});

test('name and name_en validation', () => {
  assert.equal(validateProduct({ ...baseProduct(), name: '' }).includes('اسم المنتج مطلوب'), true);
  assert.equal(validateProduct({ ...baseProduct(), name: 'A'.repeat(150) }), '');
  assert.equal(validateProduct({ ...baseProduct(), name: 'A'.repeat(151) }).length > 0, true);
  assert.equal(validateProduct({ ...baseProduct(), name: '<bad>' }).length > 0, true);
  assert.equal(validateProduct({ ...baseProduct(), name_en: 'A'.repeat(151) }).length > 0, true);
  assert.equal(validateProduct({ ...baseProduct(), name_en: '<bad>' }).length > 0, true);
});

test('description validation', () => {
  assert.equal(validateProduct({ ...baseProduct(), description: '' }).includes('الوصف مطلوب'), true);
  assert.equal(validateProduct({ ...baseProduct(), description: 'A'.repeat(5000) }), '');
  assert.equal(validateProduct({ ...baseProduct(), description: 'A'.repeat(5001) }).length > 0, true);
});

test('category and item type validation', () => {
  assert.equal(validateProduct({ ...baseProduct(), category_id: '' }), 'اختر التصنيف');
  assert.equal(validateProduct({ ...baseProduct(), category_id: '1' }), '');
  assert.equal(validateProduct({ ...baseProduct(), item_type: 'invalid' }).length > 0, true);
});

test('manual price boundaries', () => {
  assert.equal(validateProduct({ ...baseProduct(), price: '0.01' }), '');
  assert.equal(validateProduct({ ...baseProduct(), price: '0' }).includes('السعر مطلوب'), true);
  assert.equal(validateProduct({ ...baseProduct(), price: '10000000' }), '');
  assert.equal(validateProduct({ ...baseProduct(), price: '10000001' }).length > 0, true);
});

test('discount boundaries', () => {
  assert.equal(validateProduct({ ...baseProduct(), discount_percent: 90 }), '');
  assert.equal(validateProduct({ ...baseProduct(), discount_percent: 91 }).includes('الخصم'), true);
  assert.equal(validateProduct({ ...baseProduct(), discount_percent: 1.5 }).length > 0, true);
});

test('stock integer and non-negative', () => {
  assert.equal(validateProduct({ ...baseProduct(), stock: 0 }), '');
  assert.equal(validateProduct({ ...baseProduct(), stock: -1 }).includes('المخزون'), true);
  assert.equal(validateProduct({ ...baseProduct(), stock: 1.2 }).length > 0, true);
});

test('weight boundaries', () => {
  assert.equal(validateProduct({ ...baseProduct(), weight_g: '0' }).includes('الوزن'), true);
  assert.equal(validateProduct({ ...baseProduct(), weight_g: '0.01' }), '');
  assert.equal(validateProduct({ ...baseProduct(), weight_g: '100000' }), '');
  assert.equal(validateProduct({ ...baseProduct(), weight_g: '100000.01' }).length > 0, true);
});

test('karat boundaries and formula requirements', () => {
  assert.equal(validateProduct({ ...baseProduct(), karat: '1' }), '');
  assert.equal(validateProduct({ ...baseProduct(), karat: '24' }), '');
  assert.equal(validateProduct({ ...baseProduct(), karat: '25' }).length > 0, true);
  const formula = { ...baseProduct(), pricing_mode: 'formula', karat: '21', weight_g: '5', making_value: '150' };
  assert.equal(validateProduct(formula), '');
  assert.equal(validateProduct({ ...formula, karat: '22' }).includes('المعادلة'), true);
  assert.equal(validateProduct({ ...formula, weight_g: '' }).includes('المعادلة'), true);
});

test('making value, ingot and images validation', () => {
  assert.equal(validateProduct({ ...baseProduct(), making_value: '0' }), '');
  assert.equal(validateProduct({ ...baseProduct(), making_value: '1000000' }), '');
  assert.equal(validateProduct({ ...baseProduct(), making_value: '-1' }).includes('المصنعية'), true);
  assert.equal(validateProduct({ ...baseProduct(), product_kind: 'ingot', pricing_mode: 'formula' }).includes('السبائك'), true);
  assert.equal(validateProduct({ ...baseProduct(), images: ['/uploads/a.jpg', '/uploads/b.jpg', '/uploads/c.jpg'] }).includes('الحد الأقصى'), false);
  assert.equal(validateProduct({ ...baseProduct(), images: ['/uploads/a.jpg', '/uploads/b.jpg', '/uploads/c.jpg', '/uploads/d.jpg'] }).includes('الحد الأقصى'), true);
});

test('image URL validation', () => {
  assert.equal(validateProduct({ ...baseProduct(), images: ['/uploads/a.jpg'] }), '');
  assert.equal(validateProduct({ ...baseProduct(), images: ['https://example.com/a.jpg'] }), '');
  assert.equal(validateProduct({ ...baseProduct(), images: ['http://example.com/a.jpg'] }).length > 0, true);
});

test('formula price vectors and rounding', () => {
  assert.equal(computeFormulaPrice({ weight_g: 5, karat: 21, making_type: 'per_gram', making_value: 150 }, 4000), 20750);
  assert.equal(computeFormulaPrice({ weight_g: 5, karat: 21, making_type: 'fixed', making_value: 500 }, 4000), 20500);
  assert.equal(computeFormulaPrice({ weight_g: 1.005, karat: 18, making_type: 'fixed', making_value: 0.1 }, 1), 1.11);
});

test('store payload strips unknown keys and cleans phone', () => {
  const payload = buildStorePayload({
    id: 5,
    name: ' فرع ',
    address: ' عنوان ',
    phone: '+20 12-345-678',
    location_url: ' https://maps.example.com ',
    images: ['/uploads/a.jpg'],
    image: '/uploads/a.jpg',
    opening_hours: { saturday: ' 10:00 - 22:00 ' },
  });
  assert.deepEqual(payload, {
    name: 'فرع',
    address: 'عنوان',
    phone: '+2012345678',
    location_url: 'https://maps.example.com',
    images: ['/uploads/a.jpg'],
    opening_hours: { saturday: '10:00 - 22:00' },
  });
});

test('store validation rejects ftp URLs and 61-char hours', () => {
  assert.equal(validateStore({ ...emptyStore(), name: 'فرع', address: 'عنوان', location_url: 'ftp://example.com' }).length > 0, true);
  assert.equal(validateStore({
    ...emptyStore(),
    name: 'فرع',
    address: 'عنوان',
    location_url: '',
    opening_hours: { saturday: '1'.repeat(61) },
  }).includes('مواعيد العمل'), true);
  assert.equal(validateStore({ ...emptyStore(), name: 'فرع', address: 'عنوان', phone: '12345678' }), '');
});

test('gold prices validation', () => {
  assert.equal(validateGoldPrices({}, {}).error, 'يجب تحديد عيار واحد على الأقل');
  assert.equal(validateGoldPrices({ '21': '0' }, {}).error.length > 0, true);
  assert.equal(validateGoldPrices({ '21': '-1' }, {}).error.length > 0, true);
  assert.equal(validateGoldPrices({ '21': '1000001' }, {}).error.length > 0, true);
  const result = validateGoldPrices({ '18': '', '21': '4100', '24': '' }, {
    '21': { price_per_gram: 4000 },
  });
  assert.equal(result.error, '');
  assert.equal(result.changes[0].karat, 21);
  assert.equal(result.changes[0].old, 4000);
  assert.equal(result.changes[0].new, 4100);
  assert.equal(result.changes[0].percent, 2.5);
});

test('friendlyError maps common zod errors', () => {
  assert.equal(friendlyError('Invalid'), 'القيمة غير صالحة');
  assert.equal(friendlyError('Array must contain at most 3'), 'الحد الأقصى 3 عناصر');
  assert.equal(friendlyError('String must contain at most 150', 'ar'), 'الحد الأقصى 150 حرفًا');
  assert.equal(friendlyError('server specific message'), 'server specific message');
  assert.equal(storeToForm({ opening_hours: { saturday: ' 10:00 ' } }).opening_hours.saturday, '10:00');
});
