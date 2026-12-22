import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileCartPrices } from '../src/utils/cart.js';

test('reconcileCartPrices refreshes item totals without changing quantity', () => {
  const cart = [{
    product: { id: 8, name: 'Gold ring', price: 1000, final_price: 900 },
    quantity: 2,
  }];
  const result = reconcileCartPrices(cart, [
    { id: 8, price: 1200, final_price: 1080 },
  ]);

  assert.equal(result.updated, true);
  assert.equal(result.cart[0].product.price, 1200);
  assert.equal(result.cart[0].product.final_price, 1080);
  assert.equal(result.cart[0].product.name, 'Gold ring');
  assert.equal(result.cart[0].quantity, 2);
});

test('reconcileCartPrices preserves the cart reference when prices are unchanged', () => {
  const cart = [{
    product: { id: 8, price: 1000, final_price: 900 },
    quantity: 1,
  }];
  const result = reconcileCartPrices(cart, [
    { id: 8, price: 1000, final_price: 900 },
  ]);

  assert.equal(result.updated, false);
  assert.equal(result.cart, cart);
});
