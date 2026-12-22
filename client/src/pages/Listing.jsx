import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useStore } from '../store.jsx';
import ProductCard from '../components/ProductCard.jsx';
import { categoryName, t } from '../i18n.js';

const TYPE_LABEL = { necklace: 'سلاسل وقلادات', ring: 'خواتم', bracelet: 'أساور', earring: 'أقراط' };

export default function Listing() {
  const { slug } = useParams();
  const [sp, setSp] = useSearchParams();
  const { token, language, wish: wishIds } = useStore();
  const [items, setItems] = useState(null);
  const [title, setTitle] = useState('كل المجوهرات');
  const [wishlistError, setWishlistError] = useState('');
  const wishlistRefreshRef = useRef(null);
  const sort = sp.get('sort') || '', type = sp.get('type') || '', q = sp.get('q') || '';
  const sale = sp.get('sale'), wish = sp.get('wish');

  useEffect(() => {
    setItems(null);
    if (slug === 'silver-925') {
      setItems([]);
      return;
    }
    if (wish) {
      setTitle(t('قائمة أمنياتي', language));
      let active = true;
      let requestPending = false;
      const refreshWishlist = async () => {
        if (!active || requestPending) return;
        requestPending = true;
        try {
          const products = await api('/wishlist', { token });
          if (active) {
            setItems(products);
            setWishlistError('');
          }
        } catch (error) {
          if (active) {
            setWishlistError(error.message);
            setItems(current => current === null ? [] : current);
          }
        } finally {
          requestPending = false;
        }
      };
      wishlistRefreshRef.current = refreshWishlist;
      const refreshWhenVisible = () => {
        if (document.visibilityState === 'visible') refreshWishlist();
      };
      refreshWhenVisible();
      const timer = window.setInterval(refreshWhenVisible, 15000);
      window.addEventListener('focus', refreshWhenVisible);
      document.addEventListener('visibilitychange', refreshWhenVisible);
      return () => {
        active = false;
        window.clearInterval(timer);
        window.removeEventListener('focus', refreshWhenVisible);
        document.removeEventListener('visibilitychange', refreshWhenVisible);
        if (wishlistRefreshRef.current === refreshWishlist) wishlistRefreshRef.current = null;
      };
    }
    setWishlistError('');
    const qs = new URLSearchParams({ ...(slug && { category: slug }), ...(type && { type }), ...(q && { q }), ...(sort && { sort }), ...(sale && { sale: 1 }) });
    api('/products?' + qs).then(setItems).catch(() => setItems([]));
    if (slug) api('/categories').then(c => {
      const category = c.find(x => x.slug === slug);
      setTitle(category ? categoryName(category, language) : '');
    }).catch(() => {});
    else setTitle(q ? `${t('نتائج البحث:', language)} ${q}` : sale ? t('التخفيضات', language) : type ? t(TYPE_LABEL[type], language) : t('كل المجوهرات', language));
  }, [slug, type, q, sort, sale, wish, wishIds, token, language]);

  if (slug === 'silver-925') return <p className="wrap empty">{t('الصفحة غير موجودة.', language)}</p>;

  return (
    <section className="wrap section">
      <div className="list-head">
        <h1>{title}</h1>
        <select value={sort} onChange={e => { const n = new URLSearchParams(sp); e.target.value ? n.set('sort', e.target.value) : n.delete('sort'); setSp(n); }} aria-label={t('الترتيب', language)}>
          <option value="">{t('الأكثر صلة', language)}</option><option value="newest">{t('الأحدث', language)}</option>
          <option value="price_asc">{t('السعر: الأقل أولاً', language)}</option><option value="price_desc">{t('السعر: الأعلى أولاً', language)}</option>
        </select>
      </div>
      {wish && wishlistError && <p className="error" role="alert">
        {t(wishlistError, language)}{' '}
        <button type="button" className="wishlist-retry" onClick={() => wishlistRefreshRef.current?.()}>
          {t('إعادة المحاولة', language)}
        </button>
      </p>}
      {items === null ? <p className="empty">{t('جارٍ التحميل…', language)}</p>
        : items.length === 0 ? <p className="empty">{t('لا توجد منتجات مطابقة. جرّب تصنيفًا آخر أو كلمة بحث مختلفة.', language)}</p>
        : <div className="grid">{items.map(p => <ProductCard key={p.id} p={p} />)}</div>}
    </section>
  );
}
