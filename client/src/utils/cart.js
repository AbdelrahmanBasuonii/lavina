export const reconcileCartPrices = (cart, latestProducts) => {
  const latestById = new Map(latestProducts.map(product => [product.id, product]));
  let updated = false;
  const nextCart = cart.map(item => {
    const latest = latestById.get(item.product.id);
    if (!latest || (latest.price === item.product.price && latest.final_price === item.product.final_price))
      return item;
    updated = true;
    return {
      ...item,
      product: { ...item.product, price: latest.price, final_price: latest.final_price },
    };
  });
  return { cart: updated ? nextCart : cart, updated };
};
