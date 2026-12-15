import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, egp } from '../api.js';
import { useStore } from '../store.jsx';
import { productDescription, productName, t } from '../i18n.js';

export default function Product() {
  const { id } = useParams();
  const { addToCart, language } = useStore();
  const [p, setP] = useState(null);

  useEffect(() => {
    api(`/products/${id}`).then(setP).catch(() => setP(false));
  }, [id]);

  if (p === false) return <p className="wrap empty">{t('المنتج غير موجود.', language)}</p>;
  if (!p) return <p className="wrap empty">{t('جارٍ التحميل…', language)}</p>;
  const name = productName(p, language);
  return (
    <section className="wrap section pdp">
      <div className="pdp-img"><img src={p.images[0]} alt={name} /></div>
      <div className="pdp-info">
        <span className="brand">{t('لافينا', language)}</span>
        <h1>{name}</h1>
        <p className="price big">
          {p.discount_percent > 0 ? <><b className="sale">{egp(p.final_price)}</b><small>-{p.discount_percent}%</small><s>{egp(p.price)}</s></> : <b>{egp(p.price)}</b>}
        </p>
        <p>{productDescription(p, language)}</p>
        <dl className="specs">
          <dt>{t('كود المنتج', language)}</dt><dd dir="ltr">{p.sku}</dd>
          {p.karat && <><dt>{t('العيار', language)}</dt><dd>{p.karat} {t('قيراط', language)}</dd></>}
          {p.weight_g && <><dt>{t('الوزن التقريبي', language)}</dt><dd>{p.weight_g} {t('جرام', language)}</dd></>}
          <dt>{t('التوفر', language)}</dt><dd>{t(p.stock > 0 ? 'متوفر' : 'غير متوفر حاليًا', language)}</dd>
        </dl>
        <button className="btn dark full" disabled={p.stock < 1} onClick={() => addToCart(p)}>{t('أضف إلى السلة', language)}</button>
      </div>

    </section>
  );
}
