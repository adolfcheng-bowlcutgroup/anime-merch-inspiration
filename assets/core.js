(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MerchCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
'use strict';
const MATERIALS = ['金屬類', '壓克力類', '紙類', '3C類', '娃娃類', '服飾類', '包袋類', '其他'];
const COLORS = ['#d6e3dc', '#e7e1f2', '#f1e1d2', '#d9e7f1', '#f2dde1', '#e5ead5', '#deddeb', '#e4e5e1'];
const SYMBOLS = ['◇', '▣', '✳', '⌘', '○', '✦', '▤', '✿'];
const MAX_PRODUCT_IMAGES = 20;
const MAX_CATEGORIES = 100;
const LEGACY_CATEGORIES = {
  '服飾配件': ['服飾類'], '數位配件': ['3C類'], '包袋配件': ['包袋類']
};
function makeId() {
  return globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() :
    'product-' + Date.now() + '-' + Math.random().toString(36).slice(2);
}
function safeText(value, limit) {
  return String(value == null ? '' : value).slice(0, limit || 3000);
}
function safeUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch (_) { return ''; }
}

// Store a raw filename relative to data/images/, never a server-root URL.
// Encoding each segment at request time preserves spaces, Chinese, # and %.
function imageFilename(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (raw.length > 240) throw new Error('圖片檔名請控制在 240 個字元以內。');
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || /^[\\/]/.test(raw) ||
      /[\\:\u0000-\u001f\u007f]/.test(raw)) {
    throw new Error('請填 data/images/ 內的檔名，不要填網址或電腦的完整路徑。');
  }
  let path = raw;
  if (path.startsWith('./data/images/')) path = path.slice(14);
  else if (path.startsWith('data/images/')) path = path.slice(12);
  else if (path.startsWith('./')) path = path.slice(2);
  const parts = path.split('/');
  if (parts.some(function (part) { return !part || part === '.' || part === '..'; })) {
    throw new Error('請使用圖片資料夾內的檔名或子路徑，不可包含 .. 或空白路徑段。');
  }
  if (!/\.(jpe?g|png|webp|gif|avif|svg)$/i.test(path)) {
    throw new Error('請包含圖片副檔名：jpg、jpeg、png、webp、gif、avif 或 svg。');
  }
  return path;
}
function localImageUrl(filename, base) {
  const path = imageFilename(filename);
  if (!path) return '';
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return new URL('./data/images/' + encoded, base || document.baseURI).href;
}
function imageIdentity(image) {
  if (image && image.file) return 'file:' + imageFilename(image.file).normalize('NFC').toLowerCase();
  if (image && image.url) return 'url:' + safeUrl(image.url);
  return '';
}
function normalizeImages(record) {
  let images;
  if (Object.hasOwn(record, 'images')) {
    if (!Array.isArray(record.images)) throw new Error('商品圖片 images 必須是陣列。');
    images = record.images;
  } else {
    let filename = Object.hasOwn(record, 'image') ? record.image :
      (Object.hasOwn(record, 'imageFile') ? record.imageFile : '');
    if (!filename && /^(?:\.\/)?data\/images\//.test(String(record.imageUrl || ''))) {
      filename = record.imageUrl;
    }
    filename = imageFilename(filename);
    const legacyImage = filename ? {file: filename} :
      (safeUrl(record.imageUrl) ? {url: safeUrl(record.imageUrl)} : null);
    if (legacyImage && record.imageOriginalName) legacyImage.originalName = record.imageOriginalName;
    images = legacyImage ? [legacyImage] : [];
  }
  if (images.length > MAX_PRODUCT_IMAGES) {
    throw new Error('每件商品最多可放 ' + MAX_PRODUCT_IMAGES + ' 張圖片。');
  }
  return images.map(function (entry, index) {
    if (typeof entry === 'string') entry = {file: entry};
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('第 ' + (index + 1) + ' 張圖片格式不正確。');
    }
    const hasFile = typeof entry.file === 'string' && Boolean(entry.file.trim());
    const hasUrl = typeof entry.url === 'string' && Boolean(entry.url.trim());
    if (hasFile === hasUrl || Object.hasOwn(entry, 'upload')) {
      throw new Error('每張圖片須包含一個檔名 file 或網址 url。');
    }
    let image;
    if (hasFile) image = {file: imageFilename(entry.file)};
    else {
      const url = safeUrl(entry.url);
      if (!url) throw new Error('圖片網址只接受 http 或 https。');
      image = {url: url};
    }
    if (entry.originalName) image.originalName = safeText(entry.originalName, 240);
    return image;
  });
}
function normalize(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('每筆商品必須是物件。');
  }
  const name = safeText(record.name, 120).trim();
  if (!name) throw new Error('有商品缺少名稱。');
  let categories = Array.isArray(record.categories) ? record.categories :
    (record.category ? (LEGACY_CATEGORIES[record.category] || [record.category]) : []);
  categories = Array.from(new Set(categories.map(function (value) {
    return safeText(value, 40).trim();
  }).filter(Boolean)));
  if (categories.length > MAX_CATEGORIES) {
    throw new Error('每件商品最多可選擇 ' + MAX_CATEGORIES + ' 個分類。');
  }
  const item = {
    id: safeText(record.id, 100) || makeId(),
    name: name,
    categories: categories.length ? categories : ['其他'],
    images: normalizeImages(record),
    tags: (Array.isArray(record.tags) ? record.tags : []).map(function (tag) {
      return safeText(tag, 40).trim();
    }).filter(Boolean).slice(0, 20),
    strengths: safeText(record.strengths),
    createdAt: safeText(record.createdAt, 40) || new Date().toISOString(),
    updatedAt: safeText(record.updatedAt, 40) || new Date().toISOString()
  };
  // The removed form controls do not erase values in an existing collection.
  if (Object.hasOwn(record, 'adaptationIdea')) item.adaptationIdea = safeText(record.adaptationIdea);
  if (Object.hasOwn(record, 'sourceUrl')) item.sourceUrl = safeUrl(record.sourceUrl);
  ['brand', 'price', 'currency'].forEach(function (key) {
    if (Object.hasOwn(record, key)) item[key] = record[key];
  });
  return item;
}
function parseRecords(raw) {
  if (!Array.isArray(raw) || raw.length > 5000) {
    throw new Error('JSON 須為商品陣列，最多 5,000 筆。');
  }
  const ids = new Set();
  return raw.map(function (record, index) {
    let item;
    try { item = normalize(record); }
    catch (error) { throw new Error('第 ' + (index + 1) + ' 筆：' + error.message); }
    if (ids.has(item.id)) throw new Error('商品 ID 不可重複：' + item.id);
    ids.add(item.id);
    return item;
  });
}

function normalizeCategoryName(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('分類名稱須為文字，不可包含換行或控制字元。');
  }
  const name = value.trim().normalize('NFC');
  if (!name || name.length > 40) throw new Error('分類名稱請填寫 1–40 個字元。');
  return name;
}
function categoryKey(value) {
  return normalizeCategoryName(value).toLowerCase();
}
function parseCategories(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_CATEGORIES) {
    throw new Error('分類清單須保留至少 1 個分類，最多 ' + MAX_CATEGORIES + ' 個。');
  }
  const seen = new Set();
  return raw.map(function (value) {
    const name = normalizeCategoryName(value);
    const key = categoryKey(name);
    if (seen.has(key)) throw new Error('分類名稱不可重複：' + name);
    seen.add(key);
    return name;
  });
}
function parseCatalog(raw) {
  let source;
  if (Array.isArray(raw)) {
    // Legacy arrays do not store a registry. Seed it once at read time;
    // opening a collection alone never writes this migration to disk.
    source = {categories: MATERIALS, products: raw};
  } else if (raw && typeof raw === 'object' && raw.schemaVersion === 2) {
    source = raw;
  } else {
    throw new Error('JSON 須為舊版商品陣列，或 schemaVersion 為 2 的分類與商品資料。');
  }
  const categories = parseCategories(source.categories);
  const products = parseRecords(source.products);
  const names = new Map(categories.map(function (name) { return [categoryKey(name), name]; }));
  products.forEach(function (product) {
    const used = new Set();
    product.categories = product.categories.map(function (value) {
      const name = normalizeCategoryName(value);
      const key = categoryKey(name);
      if (!names.has(key)) {
        if (categories.length >= MAX_CATEGORIES) throw new Error('商品使用的分類超過 ' + MAX_CATEGORIES + ' 個。');
        categories.push(name);
        names.set(key, name);
      }
      return names.get(key);
    }).filter(function (name) {
      const key = categoryKey(name);
      if (used.has(key)) return false;
      used.add(key);
      return true;
    });
  });
  return {schemaVersion: 2, categories: categories, products: products};
}

return {MATERIALS, COLORS, SYMBOLS, MAX_PRODUCT_IMAGES, MAX_CATEGORIES, makeId, safeText, safeUrl, imageFilename, localImageUrl, imageIdentity, normalizeImages, normalize, parseRecords, normalizeCategoryName, categoryKey, parseCategories, parseCatalog};
});
