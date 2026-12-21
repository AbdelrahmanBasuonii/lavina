export const LIMITS = Object.freeze({
  sku: { max: 64 },
  name: { max: 150 },
  nameEn: { max: 150 },
  description: { max: 5000 },
  weight: { min: 0.01, max: 100000 },
  price: { min: 0.01, max: 10000000 },
  goldPrice: { min: 0.01, max: 1000000 },
  discount: { min: 0, max: 90 },
  makingValue: { min: 0, max: 1000000 },
  images: { productMax: 3, storeMax: 10 },
  phone: { minDigits: 8, maxDigits: 15 },
  address: { max: 300 },
  storeName: { max: 150 },
  openingHours: { max: 60 },
});

export const ENUMS = Object.freeze({
  itemTypes: ['ring', 'necklace', 'bracelet', 'earring', 'set', 'other'],
  karats: [18, 21, 24],
  productKinds: ['jewelry', 'ingot', 'coin'],
  pricingModes: ['manual', 'formula'],
  makingTypes: ['per_gram', 'fixed'],
  orderStatuses: ['confirmed', 'shipped', 'delivered', 'cancelled', 'returned'],
});

export const emptyProduct = () => ({
  sku: '',
  name: '',
  name_en: '',
  description: '',
  category_id: '',
  item_type: 'ring',
  karat: '',
  weight_g: '',
  price: '',
  discount_percent: 0,
  stock: 0,
  images: [],
  is_best_seller: false,
  is_new: true,
  is_active: true,
  product_kind: 'jewelry',
  pricing_mode: 'manual',
  making_type: 'per_gram',
  making_value: '',
});

export const emptyStore = () => ({
  name: '',
  address: '',
  phone: '',
  location_url: '',
  images: [],
  opening_hours: {},
});

export const productToForm = (item = {}) => ({
  sku: item.sku ?? '',
  name: item.name ?? '',
  name_en: item.name_en ?? '',
  description: item.description ?? '',
  category_id: item.category_id != null ? String(item.category_id) : '',
  item_type: item.item_type ?? 'other',
  karat: item.karat != null ? String(item.karat) : '',
  weight_g: item.weight_g != null ? String(item.weight_g) : '',
  price: item.price != null ? String(item.price) : '',
  discount_percent: item.discount_percent ?? 0,
  stock: item.stock ?? 0,
  images: Array.isArray(item.images) ? [...item.images] : [],
  is_best_seller: !!item.is_best_seller,
  is_new: !!item.is_new,
  is_active: item.is_active == null ? true : !!item.is_active,
  product_kind: item.product_kind ?? 'jewelry',
  pricing_mode: item.pricing_mode ?? 'manual',
  making_type: item.making_type ?? 'per_gram',
  making_value: item.making_value != null ? String(item.making_value) : '',
});

export const storeToForm = (item = {}) => ({
  name: item.name ?? '',
  address: item.address ?? '',
  phone: item.phone ?? '',
  location_url: item.location_url ?? '',
  images: Array.isArray(item.images) ? [...item.images] : [],
  opening_hours: item.opening_hours && typeof item.opening_hours === 'object'
    ? Object.fromEntries(Object.entries(item.opening_hours).map(([key, value]) => [key, String(value ?? '').trim()]))
    : {},
});

export const computeFormulaPrice = ({ weight_g, karat, making_type, making_value }, pricePerGram) => {
  if (![18, 21, 24].includes(Number(karat))) throw new Error('invalid karat');
  if (!Number.isFinite(Number(weight_g)) || Number(weight_g) <= 0) throw new Error('invalid weight');
  if (!['per_gram', 'fixed'].includes(making_type)) throw new Error('invalid making type');
  if (!Number.isFinite(Number(making_value)) || Number(making_value) < 0) throw new Error('invalid making value');
  if (!Number.isFinite(Number(pricePerGram)) || Number(pricePerGram) <= 0) throw new Error('invalid gold price');

  const weight = Number(weight_g);
  const making = Number(making_value);
  const gold = Number(pricePerGram);
  const value = making_type === 'per_gram'
    ? weight * (gold + making)
    : weight * gold + making;
  return Math.round(value * 100) / 100;
};

const cleanPhone = phone => String(phone ?? '').replace(/[\s-]/g, '');

export const validateProduct = (form = {}, { lang = 'ar', isEdit = false } = {}) => {
  const en = lang === 'en';
  const arOrEn = (ar, english) => en ? english : ar;
  const text = value => String(value ?? '').trim();
  const number = value => value === '' || value == null ? NaN : Number(value);
  const integer = value => Number.isInteger(number(value));

  if (!text(form.sku)) return arOrEn('كود المنتج مطلوب (حروف إنجليزية وأرقام و . _ - فقط، بحد أقصى 64)', 'SKU is required (English letters, numbers, dot, underscore or dash; max 64)');
  if (text(form.sku).length > LIMITS.sku.max || !/^[A-Za-z0-9._-]+$/.test(text(form.sku)))
    return arOrEn('كود المنتج مطلوب (حروف إنجليزية وأرقام و . _ - فقط، بحد أقصى 64)', 'SKU is required (English letters, numbers, dot, underscore or dash; max 64)');
  if (!text(form.name) || text(form.name).length > LIMITS.name.max || /[<>]/.test(text(form.name)))
    return arOrEn('اسم المنتج مطلوب (حتى 150 حرفًا ومن غير < >)', 'Product name is required (up to 150 characters, without < >)');
  if (text(form.name_en).length > LIMITS.nameEn.max || /[<>]/.test(text(form.name_en)))
    return arOrEn('اسم المنتج بالإنجليزية حتى 150 حرفًا ومن غير < >', 'English product name must be up to 150 characters without < >');
  if (!text(form.description) || text(form.description).length > LIMITS.description.max)
    return arOrEn('الوصف مطلوب (حتى 5000 حرف)', 'Description is required (up to 5000 characters)');
  if (form.category_id === '' || form.category_id == null || !Number.isInteger(number(form.category_id)))
    return arOrEn('اختر التصنيف', 'Choose a category');
  if (!ENUMS.itemTypes.includes(form.item_type))
    return arOrEn('نوع القطعة غير صالح', 'Invalid item type');
  if (!ENUMS.productKinds.includes(form.product_kind))
    return arOrEn('نوع المنتج غير صالح', 'Invalid product kind');
  if (!ENUMS.pricingModes.includes(form.pricing_mode))
    return arOrEn('نمط التسعير غير صالح', 'Invalid pricing mode');
  if (!ENUMS.makingTypes.includes(form.making_type))
    return arOrEn('نمط المصنعية غير صالح', 'Invalid making type');
  if (form.karat !== '' && form.karat != null && (!integer(form.karat) || number(form.karat) < 1 || number(form.karat) > 24))
    return arOrEn('العيار رقم صحيح من 1 إلى 24 أو فارغ', 'Karat must be an integer from 1 to 24 or empty');
  if (form.weight_g !== '' && form.weight_g != null) {
    const weight = number(form.weight_g);
    if (!Number.isFinite(weight) || weight < LIMITS.weight.min || weight > LIMITS.weight.max)
      return arOrEn('الوزن يجب أن يكون أكبر من صفر', 'Weight must be greater than zero');
  }
  if (form.pricing_mode === 'manual') {
    const price = number(form.price);
    if (!Number.isFinite(price) || price < LIMITS.price.min || price > LIMITS.price.max)
      return arOrEn('السعر مطلوب (من 0.01 إلى 10,000,000)', 'Price is required (from 0.01 to 10,000,000)');
  }
  if (form.product_kind === 'ingot' && form.pricing_mode === 'formula')
    return arOrEn('السبائك تُسعَّر يدويًا فقط', 'Ingots can only use manual pricing');
  if (form.pricing_mode === 'formula'
    && (![18, 21, 24].includes(number(form.karat)) || form.weight_g === '' || form.weight_g == null))
    return arOrEn('التسعير بالمعادلة يتطلب عيارًا (18 أو 21 أو 24) ووزنًا', 'Formula pricing requires karat 18, 21 or 24 and weight');
  const discount = number(form.discount_percent);
  if (!integer(form.discount_percent) || discount < LIMITS.discount.min || discount > LIMITS.discount.max)
    return arOrEn('الخصم من 0 إلى 90 وبدون كسور', 'Discount must be an integer from 0 to 90');
  const stock = number(form.stock);
  if (!integer(form.stock) || stock < 0)
    return arOrEn('المخزون رقم صحيح لا يقل عن صفر', 'Stock must be a whole number at least zero');
  const making = number(form.making_value);
  if (!Number.isFinite(making) || making < LIMITS.makingValue.min || making > LIMITS.makingValue.max)
    return arOrEn('المصنعية من 0 إلى 1,000,000', 'Making value must be from 0 to 1,000,000');
  if (!Array.isArray(form.images) || form.images.length > LIMITS.images.productMax)
    return arOrEn('الحد الأقصى 3 صور للمنتج', 'Maximum 3 product images');
  if (Array.isArray(form.images) && form.images.some(image => {
    if (!/^\/uploads\/[A-Za-z0-9._-]+$/.test(image)) {
      if (!/^https:\/\//.test(image)) return true;
      try { return new URL(image).protocol !== 'https:'; } catch { return true; }
    }
    return false;
  })) return arOrEn('صيغة إحدى صور المنتج غير صالحة', 'One of the product images is invalid');
  return '';
};

export const buildProductPayload = (form = {}) => {
  const payload = {
    sku: String(form.sku ?? '').trim(),
    name: String(form.name ?? '').trim(),
    name_en: String(form.name_en ?? '').trim(),
    description: String(form.description ?? '').trim(),
    category_id: Number(form.category_id),
    item_type: ['ingot', 'coin'].includes(form.product_kind) ? 'other' : form.item_type,
    karat: form.karat === '' || form.karat == null ? null : Number(form.karat),
    weight_g: form.weight_g === '' || form.weight_g == null ? null : Number(form.weight_g),
    discount_percent: Number(form.discount_percent),
    stock: Number(form.stock),
    images: Array.isArray(form.images) ? [...form.images] : [],
    is_best_seller: !!form.is_best_seller,
    is_new: !!form.is_new,
    is_active: !!form.is_active,
    product_kind: form.product_kind,
    pricing_mode: form.pricing_mode,
    making_type: form.making_type,
    making_value: Number(form.making_value),
  };
  if (form.pricing_mode === 'manual') payload.price = Number(form.price);
  return payload;
};

export const validateStore = (form = {}, lang = 'ar') => {
  const en = lang === 'en';
  const arOrEn = (ar, english) => en ? english : ar;
  const name = String(form.name ?? '').trim();
  const address = String(form.address ?? '').trim();
  if (!name || name.length > LIMITS.storeName.max || /[<>]/.test(name))
    return arOrEn('اسم المتجر مطلوب (حتى 150 حرفًا ومن غير < >)', 'Store name is required (up to 150 characters, without < >)');
  if (!address || address.length > LIMITS.address.max || /[<>]/.test(address))
    return arOrEn('العنوان مطلوب (حتى 300 حرف ومن غير < >)', 'Address is required (up to 300 characters, without < >)');
  const phone = cleanPhone(form.phone);
  if (phone && (!/^\+?\d+$/.test(phone)
    || phone.replace('+', '').length < LIMITS.phone.minDigits
    || phone.replace('+', '').length > LIMITS.phone.maxDigits))
    return arOrEn('رقم الهاتف غير صحيح', 'Invalid phone number');
  const location = String(form.location_url ?? '').trim();
  if (location) {
    try {
      const url = new URL(location);
      if (!['http:', 'https:'].includes(url.protocol))
        return arOrEn('رابط الموقع يجب أن يبدأ بـ http:// أو https://', 'Location URL must start with http:// or https://');
    } catch {
      return arOrEn('رابط الموقع غير صالح', 'Invalid location URL');
    }
  }
  if (!Array.isArray(form.images) || form.images.length > LIMITS.images.storeMax)
    return arOrEn('الحد الأقصى 10 صور للفرع', 'Maximum 10 store images');
  if (!form.opening_hours || typeof form.opening_hours !== 'object' || Array.isArray(form.opening_hours))
    return arOrEn('مواعيد العمل غير صالحة', 'Invalid opening hours');
  const entries = Object.entries(form.opening_hours);
  if (entries.length > 14) return arOrEn('عدد مفاتيح المواعيد غير صالح', 'Invalid number of opening-hours keys');
  for (const [, value] of entries) {
    const hours = String(value ?? '').trim();
    if (hours.length > LIMITS.openingHours.max || /[<>]/.test(hours))
      return arOrEn('مواعيد العمل حتى 60 حرفًا ومن غير < >', 'Opening hours must be up to 60 characters without < >');
  }
  return '';
};

export const buildStorePayload = (form = {}) => ({
  name: String(form.name ?? '').trim(),
  address: String(form.address ?? '').trim(),
  phone: cleanPhone(form.phone),
  location_url: String(form.location_url ?? '').trim(),
  images: Array.isArray(form.images) ? [...form.images] : [],
  opening_hours: Object.fromEntries(
    Object.entries(form.opening_hours || {}).map(([key, value]) => [key, String(value ?? '').trim()]),
  ),
});

export const validateGoldPrices = (inputs = {}, current = {}) => {
  const result = { error: '', prices: {}, changes: [] };
  const karats = ['18', '21', '24'];
  for (const karat of karats) {
    const raw = inputs[karat];
    if (raw === '' || raw == null) continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0 || value > LIMITS.goldPrice.max) {
      result.error = 'يجب أن يكون سعر الجرام أكبر من صفر وألا يتجاوز 1,000,000';
      return result;
    }
    result.prices[karat] = value;
  }
  if (!Object.keys(result.prices).length) {
    result.error = 'يجب تحديد عيار واحد على الأقل';
    return result;
  }
  for (const karat of Object.keys(result.prices)) {
    const oldValue = current[karat]?.price_per_gram;
    const old = oldValue == null ? null : Number(oldValue);
    const newValue = result.prices[karat];
    const percent = old && old > 0 ? ((newValue - old) / old) * 100 : null;
    result.changes.push({ karat: Number(karat), old, new: newValue, percent });
  }
  return result;
};

export const friendlyError = (message, lang = 'ar') => {
  const en = lang === 'en';
  const text = String(message ?? '').trim();
  if (!text) return '';
  if (text === 'Invalid' || text === 'Invalid input' || text === 'Required'
    || text.includes('Invalid enum value') || text.startsWith('Number must be'))
    return en ? 'Invalid value' : 'القيمة غير صالحة';
  const maxArray = text.match(/Array must contain at most (\d+)/);
  if (maxArray) return en ? `Maximum ${maxArray[1]} items` : `الحد الأقصى ${maxArray[1]} عناصر`;
  const maxString = text.match(/String must contain at most (\d+)/);
  if (maxString) return en ? `Maximum ${maxString[1]} characters` : `الحد الأقصى ${maxString[1]} حرفًا`;
  return text;
};
