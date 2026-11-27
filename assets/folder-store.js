(function (root, factory) {
  'use strict';
  const core = typeof module === 'object' && module.exports ? require('./core.js') : root.MerchCore;
  const api = factory(root, core);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MerchFolderStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root, Core) {
  'use strict';

  const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  const MAX_PRODUCT_IMAGES = 20;
  const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|gif|avif|svg)$/i;
  const LOCK_NAME = 'merch-atlas-data-folder-write';

  class StoreError extends Error {
    constructor(code, message, cause) {
      super(message);
      this.name = 'MerchFolderStoreError';
      this.code = code;
      if (cause) this.cause = cause;
    }
  }
  function copy(value) {
    return typeof root.structuredClone === 'function' ?
      root.structuredClone(value) : JSON.parse(JSON.stringify(value));
  }
  function imagePath(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    if (raw.length > 240 || /^[a-z][a-z0-9+.-]*:/i.test(raw) ||
        /^[\\/]/.test(raw) || /[\\:\u0000-\u001f\u007f]/.test(raw)) {
      throw new StoreError('INVALID_PATH', '圖片必須位於 data/images/ 內，不可使用網址或電腦的完整路徑。');
    }
    let path = raw;
    if (path.startsWith('./data/images/')) path = path.slice(14);
    else if (path.startsWith('data/images/')) path = path.slice(12);
    else if (path.startsWith('./')) path = path.slice(2);
    if (path.split('/').some(function (part) { return !part || part === '.' || part === '..'; }) ||
        !IMAGE_EXTENSIONS.test(path)) {
      throw new StoreError('INVALID_PATH', '圖片路徑格式不正確，請使用 data/images/ 內的圖片檔案。');
    }
    return path;
  }
  function imageKey(value) {
    return imagePath(value).normalize('NFC').toLowerCase();
  }
  function remoteUrl(value) {
    try {
      const url = new URL(String(value || ''));
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch (_) { return ''; }
  }
  function imageEntry(entry) {
    if (typeof entry === 'string') entry = {file: entry};
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.hasOwn(entry, 'upload')) {
      throw new StoreError('INVALID_DATA', '商品圖片格式不正確。');
    }
    const hasFile = typeof entry.file === 'string' && Boolean(entry.file.trim());
    const hasUrl = typeof entry.url === 'string' && Boolean(entry.url.trim());
    if (hasFile === hasUrl) throw new StoreError('INVALID_DATA', '每張圖片須包含一個檔名或網址。');
    let image;
    if (hasFile) image = {file: imagePath(entry.file)};
    else {
      const url = remoteUrl(entry.url);
      if (!url) throw new StoreError('INVALID_DATA', '圖片網址只接受 http 或 https。');
      image = {url: url};
    }
    if (entry.originalName) image.originalName = String(entry.originalName).slice(0, 240);
    return image;
  }
  function gallery(record) {
    let entries;
    if (Object.hasOwn(record, 'images')) {
      if (!Array.isArray(record.images)) throw new StoreError('INVALID_DATA', '商品圖片 images 必須是陣列。');
      entries = record.images;
    } else {
      let filename = Object.hasOwn(record, 'image') ? record.image : (record.imageFile || '');
      if (!filename && /^(?:\.\/)?data\/images\//.test(String(record.imageUrl || ''))) filename = record.imageUrl;
      filename = imagePath(filename);
      const image = filename ? {file: filename} : (remoteUrl(record.imageUrl) ? {url: remoteUrl(record.imageUrl)} : null);
      if (image && record.imageOriginalName) image.originalName = record.imageOriginalName;
      entries = image ? [image] : [];
    }
    if (entries.length > MAX_PRODUCT_IMAGES) {
      throw new StoreError('INVALID_DATA', '每件商品最多可放 ' + MAX_PRODUCT_IMAGES + ' 張圖片。');
    }
    return entries.map(imageEntry);
  }
  function localPaths(record) {
    const paths = new Map();
    gallery(record).forEach(function (image) {
      if (image.file && !paths.has(imageKey(image.file))) paths.set(imageKey(image.file), image.file);
    });
    return Array.from(paths.values());
  }
  function validateImage(file) {
    if (!file || typeof file.arrayBuffer !== 'function' ||
        !Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      throw new StoreError('INVALID_IMAGE', '請選擇 20 MB 以下、非空白的圖片檔案。');
    }
    const match = String(file.name || '').match(IMAGE_EXTENSIONS);
    if (!match || (file.type && !String(file.type).toLowerCase().startsWith('image/'))) {
      throw new StoreError('INVALID_IMAGE', '支援 JPG、PNG、WebP、GIF、AVIF 或 SVG 圖片。');
    }
    return match[1].toLowerCase();
  }
  function randomId() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
    if (root.crypto && typeof root.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      root.crypto.getRandomValues(bytes);
      return Array.from(bytes, function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
    }
    throw new StoreError('UNSUPPORTED', '瀏覽器無法產生圖片識別碼，請使用桌面版 Chrome 或 Edge。');
  }
  function isMissing(error) {
    return error && (error.name === 'NotFoundError' || error.code === 'ENOENT');
  }

  class FolderStore {
    constructor(handle, parser) {
      this.directoryHandle = handle;
      this._parser = parser;
      this._records = [];
      this._categories = [];
      this._snapshot = null;
      this._queue = Promise.resolve();
    }
    get records() { return copy(this._records); }
    get categories() { return copy(this._categories); }
    _result(warnings) { return {records: this.records, categories: this.categories, warnings: warnings || []}; }

    async _permission() {
      try {
        if (typeof this.directoryHandle.queryPermission !== 'function' ||
            await this.directoryHandle.queryPermission({mode: 'readwrite'}) !== 'granted') {
          throw new Error('Permission not granted');
        }
      } catch (error) {
        throw new StoreError('PERMISSION', 'data 資料夾尚未允許寫入，請重新連結資料夾並允許編輯。', error);
      }
    }
    _parse(raw) {
      let records;
      try {
        records = this._parser(copy(raw));
        if (!Array.isArray(records)) throw new Error('Expected array');
        const ids = new Set();
        records.forEach(function (record) {
          if (!record || typeof record !== 'object' || Array.isArray(record) ||
              typeof record.id !== 'string' || !record.id || ids.has(record.id)) {
            throw new Error('商品 ID 缺漏或重複。');
          }
          ids.add(record.id);
          record.images = gallery(record);
          delete record.image;
          delete record.imageFile;
          delete record.imageUrl;
          delete record.imageOriginalName;
        });
      } catch (error) {
        if (error instanceof StoreError) throw error;
        throw new StoreError('INVALID_DATA', '商品 JSON 格式不正確：' + error.message, error);
      }
      return copy(records);
    }
    _parseCatalog(raw) {
      try {
        const catalog = Core.parseCatalog(copy(raw));
        catalog.products = this._parse(catalog.products);
        return catalog;
      } catch (error) {
        if (error instanceof StoreError) throw error;
        throw new StoreError('INVALID_DATA', '分類與商品 JSON 格式不正確：' + error.message, error);
      }
    }
    _categoryName(value) {
      try { return Core.normalizeCategoryName(value); }
      catch (error) { throw new StoreError('INVALID_CATEGORY', error.message, error); }
    }
    _existingCategory(value) {
      const key = Core.categoryKey(this._categoryName(value));
      const found = this._categories.find(function (name) { return Core.categoryKey(name) === key; });
      if (!found) throw new StoreError('NOT_FOUND', '找不到這個分類，請重新讀取資料後再操作。');
      return found;
    }
    async _text() {
      const handle = await this.directoryHandle.getFileHandle('products.json');
      const file = await handle.getFile();
      return file.text();
    }
    async _fresh() {
      let text;
      try { text = await this._text(); }
      catch (error) {
        throw new StoreError('CONFLICT', 'products.json 已移動或無法讀取。請重新載入資料，確認後再儲存。', error);
      }
      if (text !== this._snapshot) {
        throw new StoreError('CONFLICT', 'products.json 已被其他視窗或程式修改。請重新載入資料後再編輯，避免覆蓋變更。');
      }
    }
    _serial(action) {
      const task = this._queue.then(function () {
        if (root.navigator && root.navigator.locks && typeof root.navigator.locks.request === 'function') {
          return root.navigator.locks.request(LOCK_NAME, {mode: 'exclusive'}, action);
        }
        return action();
      });
      this._queue = task.catch(function () {});
      return task;
    }
    async reload() {
      return this._serial(async () => {
        await this._permission();
        let text;
        try { text = await this._text(); }
        catch (error) {
          throw new StoreError('INVALID_FOLDER', '請選擇專案內含有 products.json 的 data 資料夾。', error);
        }
        let raw;
        try { raw = JSON.parse(text); }
        catch (error) {
          throw new StoreError('INVALID_DATA', 'products.json 不是有效的 JSON，尚未修改任何檔案。', error);
        }
        const catalog = this._parseCatalog(raw);
        this._records = catalog.products;
        this._categories = catalog.categories;
        this._snapshot = text;
        return this.records;
      });
    }
    async _imageHandle(path, create) {
      const valid = imagePath(path);
      if (!valid) throw new StoreError('INVALID_PATH', '圖片路徑不可空白。');
      const parts = valid.split('/');
      const leaf = parts.pop();
      let parent = await this.directoryHandle.getDirectoryHandle('images', {create: Boolean(create)});
      for (const part of parts) {
        parent = await parent.getDirectoryHandle(part, {create: Boolean(create)});
      }
      return {parent: parent, leaf: leaf};
    }
    async readImage(path) {
      const entry = await this._imageHandle(path, false);
      const handle = await entry.parent.getFileHandle(entry.leaf);
      return handle.getFile();
    }
    async _removeImage(path) {
      const entry = await this._imageHandle(path, false);
      await entry.parent.removeEntry(entry.leaf);
    }
    _isReferenced(path, records) {
      const key = imageKey(path);
      return records.some(function (record) {
        return gallery(record).some(function (image) { return image.file && imageKey(image.file) === key; });
      });
    }
    async _cleanup(path, afterCommit) {
      if (!path) return [];
      let text, records;
      try {
        text = await this._text();
        if (afterCommit && text !== this._snapshot) {
          return ['商品資料在清理圖片前又有變更，已保留 data/images/' + path + '。'];
        }
        records = this._parseCatalog(JSON.parse(text)).products;
        if (this._isReferenced(path, records)) return [];
      } catch (error) {
        return ['無法確認圖片是否仍被引用，已保留 data/images/' + path + '。'];
      }
      try { await this._removeImage(path); }
      catch (error) {
        if (!isMissing(error)) {
          return ['data/images/' + path + ' 未能刪除，請稍後手動清理。'];
        }
      }
      return [];
    }
    async _upload(file, id) {
      const extension = validateImage(file);
      const images = await this.directoryHandle.getDirectoryHandle('images', {create: true});
      const prefix = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || 'product';
      let filename;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = prefix + '-' + randomId() + '.' + extension;
        try {
          await images.getFileHandle(candidate);
        } catch (error) {
          if (!isMissing(error)) throw error;
          filename = candidate;
          break;
        }
      }
      if (!filename) throw new StoreError('WRITE_FAILED', '無法建立不重複的圖片檔名，請再試一次。');
      let writable;
      let created = false;
      try {
        const handle = await images.getFileHandle(filename, {create: true});
        created = true;
        writable = await handle.createWritable();
        await writable.write(file);
        await writable.close();
        return filename;
      } catch (error) {
        if (writable && typeof writable.abort === 'function') {
          try { await writable.abort(); } catch (_) {}
        }
        const warnings = created ? await this._cleanup(filename, false) : [];
        throw new StoreError('WRITE_FAILED',
          '圖片尚未完成寫入，商品資料未變更。' + (warnings.length ? ' ' + warnings.join(' ') : ''), error);
      }
    }
    async _writeRecords(records, categories) {
      const next = this._parseCatalog({schemaVersion: 2,
        categories: categories === undefined ? this._categories : categories,
        products: this._parse(records)});
      await this._fresh();
      const text = JSON.stringify(next, null, 2) + '\n';
      let writable;
      const warnings = [];
      try {
        const handle = await this.directoryHandle.getFileHandle('products.json');
        writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
      } catch (error) {
        if (writable && typeof writable.abort === 'function') {
          try { await writable.abort(); } catch (_) {}
        }
        // A close error can be ambiguous. Read before deciding whether a new
        // uploaded image may be removed, so a committed JSON never loses it.
        let actual;
        try { actual = await this._text(); } catch (_) {}
        if (actual !== text) {
          throw new StoreError('WRITE_FAILED', '商品資料未能完成儲存，請確認資料夾權限或磁碟空間後重試。', error);
        }
        warnings.push('商品資料已寫入，但瀏覽器回報檔案關閉異常；建議重新載入確認。');
      }
      this._snapshot = text;
      this._records = next.products;
      this._categories = next.categories;
      return warnings;
    }
    async saveProduct(record, options) {
      const settings = options || {};
      const supplied = copy(record);
      const hasGallery = Object.hasOwn(settings, 'images');
      let requested;
      if (hasGallery) {
        if (!Array.isArray(settings.images) || settings.images.length > MAX_PRODUCT_IMAGES) {
          throw new StoreError('INVALID_DATA', '每件商品最多可放 ' + MAX_PRODUCT_IMAGES + ' 張圖片，且圖片清單須為陣列。');
        }
        // Snapshot the requested order while retaining File objects themselves.
        requested = settings.images.map(function (entry) {
          return entry && typeof entry === 'object' ? Object.assign({}, entry) : entry;
        });
      } else if (settings.file) requested = [{upload: settings.file}];
      else if (settings.removeImage) requested = [];
      return this._serial(async () => {
        await this._permission();
        await this._fresh();
        const index = this._records.findIndex(function (item) { return item.id === supplied.id; });
        const previous = index >= 0 ? this._records[index] : null;
        const nextItem = Object.assign({}, previous || {}, supplied);
        nextItem.images = previous ? gallery(previous) : [];
        delete nextItem.image;
        delete nextItem.imageFile;
        delete nextItem.imageUrl;
        delete nextItem.imageOriginalName;
        const previousLocal = new Map();
        nextItem.images.forEach(function (image) {
          if (image.file) previousLocal.set(imageKey(image.file), image);
        });
        // Validate the full plan and record before writing any new image bytes.
        const plan = requested === undefined ? nextItem.images : requested.map(function (entry) {
          if (entry && typeof entry === 'object' && Object.hasOwn(entry, 'upload')) {
            if (Object.hasOwn(entry, 'file') || Object.hasOwn(entry, 'url')) {
              throw new StoreError('INVALID_DATA', '新增圖片不可同時指定既有檔名或網址。');
            }
            validateImage(entry.upload);
            return {upload: entry.upload};
          }
          const image = imageEntry(entry);
          if (image.file) {
            const existing = previousLocal.get(imageKey(image.file));
            if (!existing) {
              throw new StoreError('INVALID_DATA', '只能保留此商品既有的圖片；新圖片請使用上傳。');
            }
            // Keep the actual stored spelling on case-sensitive file systems.
            image.file = existing.file;
          }
          return image;
        });
        this._parse([nextItem]);
        const uploaded = [];
        let warnings = [];
        try {
          nextItem.images = [];
          for (const image of plan) {
            if (image.upload) {
              const path = await this._upload(image.upload, supplied.id);
              uploaded.push(path);
              nextItem.images.push({file: path, originalName: String(image.upload.name || '').slice(0, 240)});
            } else nextItem.images.push(copy(image));
          }
          const next = copy(this._records);
          if (index >= 0) next[index] = nextItem;
          else next.unshift(nextItem);
          warnings = await this._writeRecords(next);
        } catch (error) {
          for (const path of uploaded) {
            const cleanupWarnings = await this._cleanup(path, false);
            if (cleanupWarnings.length) error.message += ' ' + cleanupWarnings.join(' ');
          }
          throw error;
        }
        if (previous) {
          const retained = new Set(localPaths(nextItem).map(imageKey));
          for (const oldPath of localPaths(previous)) {
            if (!retained.has(imageKey(oldPath))) warnings = warnings.concat(await this._cleanup(oldPath, true));
          }
        }
        return this._result(warnings);
      });
    }
    async deleteProduct(id) {
      return this._serial(async () => {
        await this._permission();
        await this._fresh();
        const previous = this._records.find(function (item) { return item.id === id; });
        if (!previous) throw new StoreError('NOT_FOUND', '找不到這件商品，請重新載入資料。');
        const next = this._records.filter(function (item) { return item.id !== id; });
        let warnings = await this._writeRecords(next);
        for (const path of localPaths(previous)) warnings = warnings.concat(await this._cleanup(path, true));
        return this._result(warnings);
      });
    }
    async importRecords(raw) {
      // A complete backup restores its registry. Legacy arrays retain the
      // current registry and append referenced custom categories when saved.
      const legacy = Array.isArray(raw);
      const prepared = legacy ? this._parse(raw) : this._parseCatalog(raw);
      return this._serial(async () => {
        await this._permission();
        const warnings = legacy ? await this._writeRecords(prepared) :
          await this._writeRecords(prepared.products, prepared.categories);
        // Bulk import changes only JSON. It cannot infer which unreferenced
        // image files the user wants to retain for future products.
        return this._result(warnings);
      });
    }
    async addCategory(value) {
      const name = this._categoryName(value);
      return this._serial(async () => {
        await this._permission();
        await this._fresh();
        const key = Core.categoryKey(name);
        if (this._categories.some(function (category) { return Core.categoryKey(category) === key; })) {
          throw new StoreError('INVALID_CATEGORY', '已經有同名分類，請使用其他名稱。');
        }
        if (this._categories.length >= Core.MAX_CATEGORIES) {
          throw new StoreError('INVALID_CATEGORY', '最多可建立 ' + Core.MAX_CATEGORIES + ' 個分類。');
        }
        const warnings = await this._writeRecords(this._records, this._categories.concat(name));
        return this._result(warnings);
      });
    }
    async renameCategory(previousValue, nextValue) {
      const name = this._categoryName(nextValue);
      return this._serial(async () => {
        await this._permission();
        await this._fresh();
        const previous = this._existingCategory(previousValue);
        if (previous === name) return this._result([]);
        const oldKey = Core.categoryKey(previous);
        const nextKey = Core.categoryKey(name);
        if (this._categories.some(function (category) {
          return Core.categoryKey(category) === nextKey && Core.categoryKey(category) !== oldKey;
        })) throw new StoreError('INVALID_CATEGORY', '已經有同名分類，請使用其他名稱。');
        const categories = this._categories.map(function (category) {
          return Core.categoryKey(category) === oldKey ? name : category;
        });
        const records = copy(this._records);
        records.forEach(function (record) {
          record.categories = record.categories.map(function (category) {
            return Core.categoryKey(category) === oldKey ? name : category;
          });
        });
        const warnings = await this._writeRecords(records, categories);
        return this._result(warnings);
      });
    }
    async deleteCategory(value, replacementValue) {
      return this._serial(async () => {
        await this._permission();
        await this._fresh();
        const previous = this._existingCategory(value);
        const key = Core.categoryKey(previous);
        if (this._categories.length <= 1) {
          throw new StoreError('INVALID_CATEGORY', '請保留至少一個分類；可先新增分類再刪除。');
        }
        const used = this._records.some(function (record) {
          return record.categories.some(function (category) { return Core.categoryKey(category) === key; });
        });
        let replacement;
        if (used) {
          if (typeof replacementValue !== 'string' || !replacementValue.trim()) {
            throw new StoreError('INVALID_CATEGORY', '這個分類仍有商品使用，請選擇替代分類。');
          }
          try { replacement = this._existingCategory(replacementValue); }
          catch (error) { throw new StoreError('INVALID_CATEGORY', '請選擇有效的替代分類。', error); }
          if (Core.categoryKey(replacement) === key) {
            throw new StoreError('INVALID_CATEGORY', '替代分類不可選擇即將刪除的分類。');
          }
        }
        const categories = this._categories.filter(function (category) { return Core.categoryKey(category) !== key; });
        const records = copy(this._records);
        records.forEach(function (record) {
          const seen = new Set();
          record.categories = record.categories.map(function (category) {
            return Core.categoryKey(category) === key ? replacement : category;
          }).filter(function (category) {
            if (!category) return false;
            const categoryId = Core.categoryKey(category);
            if (seen.has(categoryId)) return false;
            seen.add(categoryId);
            return true;
          });
        });
        const warnings = await this._writeRecords(records, categories);
        return this._result(warnings);
      });
    }
  }

  async function open(handle, parser) {
    if (!handle || handle.kind !== 'directory' || handle.name !== 'data' ||
        typeof parser !== 'function') {
      throw new StoreError('INVALID_FOLDER', '請選擇專案內含有 products.json 的 data 資料夾。');
    }
    const store = new FolderStore(handle, parser);
    await store.reload();
    return store;
  }

  return {open: open, imagePath: imagePath, validateImage: validateImage, MAX_IMAGE_BYTES: MAX_IMAGE_BYTES, MAX_PRODUCT_IMAGES: MAX_PRODUCT_IMAGES};
});
