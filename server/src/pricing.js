// All prices are VAT-inclusive EGP. products.price is a cached value for formula products.
import { db } from './db.js';

export const computePrice = ({ weight_g, karat, making_type, making_value }, pricePerGram) => {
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

export const getCurrentGoldPrices = () => {
  const result = { 18: null, 21: null, 24: null };
  for (const karat of [18, 21, 24]) {
    const row = db.prepare(`SELECT karat,price_per_gram,effective_at
      FROM gold_prices WHERE karat=?
      ORDER BY effective_at DESC,id DESC LIMIT 1`).get(karat);
    if (row) result[karat] = { price_per_gram: row.price_per_gram, effective_at: row.effective_at };
  }
  return result;
};

export const recalcFormulaProducts = (karats) => {
  if (!Array.isArray(karats) || !karats.length) return 0;
  const current = getCurrentGoldPrices();
  let updated = 0;
  for (const karat of karats) {
    const gold = current[karat];
    const rows = db.prepare(`SELECT id,weight_g,karat,making_type,making_value
      FROM products WHERE product_kind='jewelry' AND karat=?`).all(karat);
    for (const row of rows) {
      db.prepare(`UPDATE products SET pricing_mode='formula',making_type='per_gram' WHERE id=?`).run(row.id);
      if (!gold) continue;
      if (!Number.isFinite(row.weight_g) || row.weight_g <= 0) continue;
      const price = computePrice({ ...row, making_type: 'per_gram' }, gold.price_per_gram);
      updated += db.prepare('UPDATE products SET price=? WHERE id=?').run(price, row.id).changes;
    }
  }
  return updated;
};
