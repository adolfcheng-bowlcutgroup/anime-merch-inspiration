'use strict';

const Core = window.MerchCore;
const FolderStore = window.MerchFolderStore;
const $ = function (selector) { return document.querySelector(selector); };
const els = {
  cards: $('#cards'), dialog: $('#editorDialog'), form: $('#productForm'),
  fields: $('#editorFields'), upload: $('#imageUpload'), drop: $('#dropZone'),
  viewer: $('#viewerDialog'), gallery: $('#editorGallery'),
  categoryDialog: $('#categoryDialog'), categoryForm: $('#categoryForm')
};
const selected = new Set();
const supportsFolders = Boolean(window.isSecureContext && window.showDirectoryPicker);
const sharedView = new URLSearchParams(window.location.search).get('view') === '1';
const legacyKeys = ['merch-atlas-draft-v4', 'merch-atlas-draft-v3', 'merch-atlas-draft-v2', 'merch-atlas-draft-v1'];
let products = [], categoryNames = Core.MATERIALS.slice();
let published = {schemaVersion: 2, categories: Core.MATERIALS.slice(), products: []};
let folder = null, busy = false, sourceLoaded = false, management = false;
let categoryAction = 'add', categoryTarget = '';
let editorId = null, editorProduct = null, editorImages = [], editorReturnId = null;
let validatingImages = false, uploadVersion = 0, viewerId = null, viewerIndex = 0;
let imageCache = new Map(), assetVersion = 0, toastTimer, recoveredDraft = null;

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}
function canManage() { return Boolean(management && folder && !sharedView); }
function notice(message) {
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { $('#toast').classList.remove('show'); }, 5500);
}
function showNotice(message) {
  ['#loadNotice', '#viewerNotice'].forEach(function (id) {
    $(id).textContent = message;
    $(id).hidden = !message;
  });
}
function showEditorError(message) {
  $('#editorError').textContent = message;
  $('#editorError').hidden = !message;
}
function setBusy(value) {
  busy = value;
  updateControls();
}
function updateControls() {
  const editable = canManage();
  $('#modeToggle').hidden = sharedView;
  $('#modeToggle').disabled = busy;
  $('#modeToggle').textContent = management ? '切換瀏覽模式' : '管理商品';
  $('#managementActions').hidden = !management || sharedView;
  $('#connectBtn').disabled = busy || !supportsFolders;
  $('#connectBtn').textContent = folder ? '切換 data 資料夾' : '連結 data 資料夾';
  ['#addBtn', '#emptyAddBtn', '#reloadBtn', '#importBtn', '#recoverDraftBtn', '#manageCategoriesBtn'].forEach(function (id) {
    $(id).disabled = busy || !editable;
  });
  $('#emptyAddBtn').hidden = !editable;
  $('#exportBtn').disabled = busy || (!sourceLoaded && !folder);
  $('#disconnectBtn').hidden = !folder;
  $('#disconnectBtn').disabled = busy;
  $('#recoverDraftBtn').hidden = !recoveredDraft;
  $('#modeDot').className = 'mode-dot' + (busy ? ' busy' : (editable ? ' connected' : ''));
  $('#modeStatus').textContent = busy ? '正在處理資料，請稍候…' :
    (management ? (folder ? '管理模式 · 已連結本機 data 資料夾，點進商品後可選擇編輯。' :
      '管理模式 · 先連結本機 data 資料夾，即可新增與編輯。') :
      (folder ? '瀏覽模式 · 正在查看已連結的本機資料。' : '瀏覽模式 · 點選商品，查看圖片與商品特色。'));
  $('#dataMode').textContent = folder ? '● 本機 data 資料夾' :
    (sourceLoaded ? '● 網站資料' : '● 尚未載入網站資料');
  $('#supportNotice').hidden = !management || supportsFolders;
  els.fields.disabled = busy || !editable;
  els.drop.disabled = busy || validatingImages || !editable;
  $('#saveBtn').disabled = busy || validatingImages || !editable;
  $('#deleteBtn').hidden = !editable || !editorId;
  $('#deleteBtn').disabled = busy || validatingImages;
  $('#closeBtn').disabled = busy;
  $('#cancelBtn').disabled = busy;
  $('#saveBtn').textContent = busy ? '儲存中…' : '儲存商品';
  $('#viewerEditBtn').hidden = !editable;
  $('#viewerEditBtn').disabled = busy;
  $('#categoryFields').disabled = busy || !editable;
  ['#categorySaveBtn', '#categoryResetBtn', '#categoryCloseBtn', '#categoryDoneBtn'].forEach(function (id) {
    $(id).disabled = busy || !editable;
  });
  $('#categoryList').querySelectorAll('button').forEach(function (button) {
    button.disabled = busy || !editable || button.dataset.unavailable === 'true';
  });
  $('#categorySaveBtn').textContent = busy ? '儲存中…' :
    (categoryAction === 'delete' ? '確認刪除' : (categoryAction === 'rename' ? '儲存名稱' : '新增分類'));
  els.gallery.querySelectorAll('button').forEach(function (button) {
    button.disabled = busy || validatingImages || !editable || button.dataset.unavailable === 'true';
  });
}
function toggleMode() {
  if (busy || sharedView) return;
  management = !management;
  $('#dataTools').open = false;
  updateControls();
}
function clearImageCache() {
  assetVersion += 1;
  imageCache.forEach(function (promise) {
    promise.then(function (url) { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); }).catch(function () {});
  });
  imageCache.clear();
}
function imageSource(image) {
  if (!image) return Promise.resolve('');
  if (image.previewUrl) return Promise.resolve(image.previewUrl);
  if (!image.file) return Promise.resolve(Core.safeUrl(image.url));
  if (!folder) return Promise.resolve(Core.localImageUrl(image.file));
  const key = Core.imageFilename(image.file);
  if (!imageCache.has(key)) {
    const activeFolder = folder;
    const version = assetVersion;
    imageCache.set(key, activeFolder.readImage(key).then(function (file) {
      if (version !== assetVersion) throw new Error('圖片來源已切換。');
      return URL.createObjectURL(file);
    }));
  }
  return imageCache.get(key);
}
function mountImage(host, image, alt, lazy) {
  const token = {};
  const version = assetVersion;
  host._imageToken = token;
  function current() { return host.isConnected && host._imageToken === token && version === assetVersion; }
  function missing() {
    if (!current()) return;
    const existing = host.querySelector('img');
    if (existing) existing.remove();
    if (!host.querySelector('.image-missing')) host.append(node('span', 'image-missing', '圖片無法載入'));
  }
  imageSource(image).then(function (url) {
    if (!current()) return;
    if (!url) { missing(); return; }
    const img = document.createElement('img');
    img.alt = alt;
    img.loading = lazy ? 'lazy' : 'eager';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', function () { if (current()) img.classList.add('loaded'); });
    img.addEventListener('error', missing);
    img.src = url;
    host.append(img);
  }).catch(missing);
}
function placeholder(host, item) {
  const index = Math.max(0, categoryNames.indexOf(item.categories[0])) % Core.COLORS.length;
  host.style.background = Core.COLORS[index];
  const symbol = node('span', 'placeholder-symbol', Core.SYMBOLS[index]);
  symbol.setAttribute('aria-hidden', 'true');
  host.append(symbol);
}
function categories() {
  return categoryNames.slice();
}
function makeCard(item) {
  const article = node('article', 'card');
  article.dataset.productId = item.id;
  const link = node('button', 'card-open');
  link.type = 'button';
  link.setAttribute('aria-label', '查看商品：' + item.name + (item.images.length ? '，' + item.images.length + ' 張圖片' : ''));
  link.addEventListener('click', function () { if (!busy) openViewer(item.id); });
  const visual = node('span', 'card-visual');
  placeholder(visual, item);
  if (item.images.length) mountImage(visual, item.images[0], item.name + ' 封面', true);
  if (item.images.length > 1) visual.append(node('span', 'image-count-badge', item.images.length + ' 張圖片'));
  const body = node('span', 'card-body');
  const tags = node('span', 'material-tags');
  item.categories.forEach(function (c) { tags.append(node('span', '', c)); });
  body.append(tags, node('strong', 'card-title', item.name), node('span', 'card-desc', item.strengths || '尚未填寫商品特色'));
  if (item.tags.length) {
    const features = node('span', 'small-tags');
    item.tags.slice(0, 3).forEach(function (tag) { features.append(node('span', '', '#' + tag)); });
    body.append(features);
  }
  body.append(node('span', 'card-foot card-callout', '查看商品 →'));
  link.append(visual, body);
  article.append(link);
  return article;
}
function renderChips() {
  const host = $('#categoryChips');
  const active = document.activeElement;
  const focusCategory = host.contains(active) ? active.dataset.material : null;
  host.replaceChildren();
  [''].concat(categories()).forEach(function (category) {
    const pressed = category ? selected.has(category) : selected.size === 0;
    const button = node('button', 'chip' + (pressed ? ' active' : ''), category || '全部');
    button.type = 'button';
    button.dataset.material = category;
    button.setAttribute('aria-pressed', String(pressed));
    button.addEventListener('click', function () {
      if (!category) selected.clear();
      else if (selected.has(category)) selected.delete(category);
      else selected.add(category);
      render();
    });
    host.append(button);
  });
  if (focusCategory !== null) {
    const target = Array.from(host.children).find(function (button) { return button.dataset.material === focusCategory; });
    if (target) target.focus({preventScroll: true});
  }
}
function render() {
  renderChips();
  const query = $('#searchInput').value.trim().toLocaleLowerCase();
  const shown = products.filter(function (item) {
    const matches = !selected.size || item.categories.some(function (c) { return selected.has(c); });
    const text = [item.name, item.strengths].concat(item.tags, item.categories).join(' ').toLocaleLowerCase();
    return matches && (!query || text.includes(query));
  });
  shown.sort($('#sortFilter').value === 'name' ?
    function (a, b) { return a.name.localeCompare(b.name, 'zh-Hant'); } :
    function (a, b) { return b.updatedAt.localeCompare(a.updatedAt); });
  els.cards.replaceChildren.apply(els.cards, shown.map(makeCard));
  $('#emptyState').hidden = shown.length > 0;
  $('#resultCount').textContent = shown.length + ' 件商品';
  $('#resultLabel').textContent = selected.size ? Array.from(selected).join('、') : '所有商品';
  updateControls();
}
function resetFilters() {
  selected.clear();
  $('#searchInput').value = '';
}

function categoryUsage(name) {
  return products.filter(function (item) { return item.categories.includes(name); }).length;
}
function categoryError(message) {
  $('#categoryError').textContent = message;
  $('#categoryError').hidden = !message;
}
function categoryStatus(message) {
  $('#categoryStatus').textContent = message;
  $('#categoryStatus').hidden = !message;
}
function renderCategoryList() {
  const host = $('#categoryList');
  host.replaceChildren();
  categoryNames.forEach(function (name) {
    const row = node('li', 'category-row');
    const copy = node('div', 'category-row-copy');
    copy.append(node('strong', '', name), node('span', '', categoryUsage(name) + ' 件商品使用'));
    const actions = node('div', 'category-row-actions');
    const rename = node('button', 'text-button', '改名');
    rename.type = 'button';
    rename.setAttribute('aria-label', '修改分類名稱：' + name);
    rename.addEventListener('click', function () { setCategoryAction('rename', name); });
    const remove = node('button', 'text-button category-remove', '刪除');
    remove.type = 'button';
    remove.setAttribute('aria-label', '刪除分類：' + name);
    remove.dataset.unavailable = String(categoryNames.length <= 1);
    if (categoryNames.length <= 1) remove.title = '至少保留一個分類。';
    remove.addEventListener('click', function () { setCategoryAction('delete', name); });
    actions.append(rename, remove);
    row.append(copy, actions);
    host.append(row);
  });
  updateControls();
}
function setCategoryAction(action, target) {
  if (busy || !canManage()) return;
  categoryAction = action;
  categoryTarget = target || '';
  categoryError('');
  categoryStatus('');
  const deleting = action === 'delete';
  const count = deleting ? categoryUsage(categoryTarget) : 0;
  $('#categoryActionTitle').textContent = deleting ? '刪除「' + categoryTarget + '」' :
    (action === 'rename' ? '修改分類名稱' : '新增分類');
  $('#categoryNameField').hidden = deleting;
  $('#categoryNameInput').value = action === 'rename' ? categoryTarget : '';
  $('#categoryDeleteInfo').hidden = !deleting;
  $('#categoryReplacementField').hidden = !deleting || count === 0;
  $('#categoryResetBtn').hidden = action === 'add';
  $('#categorySaveBtn').className = 'button ' + (deleting ? 'danger' : 'primary');
  const replacement = $('#categoryReplacement');
  replacement.replaceChildren();
  const empty = node('option', '', '請選擇替代分類');
  empty.value = '';
  replacement.append(empty);
  categoryNames.filter(function (name) { return name !== categoryTarget; }).forEach(function (name) {
    const option = node('option', '', name);
    option.value = name;
    replacement.append(option);
  });
  replacement.value = '';
  $('#categoryDeleteSummary').textContent = count ?
    '目前有 ' + count + ' 件商品使用這個分類。請選擇替代分類，這些商品的其他分類與圖片都會保留。' :
    '目前沒有商品使用這個分類，可以直接刪除。';
  $('#categoryHint').textContent = deleting ?
    '確認後會刪除分類，商品與圖片仍會保留。至少需保留一個分類。' :
    (action === 'rename' ? '儲存後，使用這個分類的商品會一併更新名稱。' :
      '每個名稱最多 40 字，不可重複；可建立最多 ' + Core.MAX_CATEGORIES + ' 個分類。');
  updateControls();
  if (els.categoryDialog.open) {
    (deleting ? (count ? replacement : $('#categorySaveBtn')) : $('#categoryNameInput')).focus({preventScroll: true});
    els.categoryForm.scrollIntoView({block: 'nearest'});
  }
}
function openCategoryManager() {
  if (!canManage() || busy || els.dialog.open || els.viewer.open) return;
  renderCategoryList();
  setCategoryAction('add', '');
  els.categoryDialog.showModal();
  $('#categoryCloseBtn').focus({preventScroll: true});
}
async function saveCategory(event) {
  event.preventDefault();
  if (!canManage() || busy || !els.categoryDialog.open) return;
  categoryError('');
  categoryStatus('');
  const action = categoryAction;
  const target = categoryTarget;
  let name = '', replacement = '';
  try {
    if (action !== 'delete') name = Core.normalizeCategoryName($('#categoryNameInput').value);
    else {
      replacement = $('#categoryReplacement').value;
      if (categoryUsage(target) && !replacement) {
        throw new Error('請先選擇替代分類，再刪除使用中的分類。');
      }
    }
  } catch (error) {
    categoryError(error.message);
    (action === 'delete' ? $('#categoryReplacement') : $('#categoryNameInput')).focus();
    return;
  }
  let completed = false, result, message;
  setBusy(true);
  try {
    if (action === 'add') {
      result = await folder.addCategory(name);
      message = '已新增「' + name + '」，現在可用於篩選與新增商品。';
    } else if (action === 'rename') {
      result = await folder.renameCategory(target, name);
      message = '已將「' + target + '」改為「' + name + '」，商品分類已同步更新。';
    } else {
      result = await folder.deleteCategory(target, replacement || undefined);
      message = '已刪除「' + target + '」' + (replacement ? '，相關商品已改為「' + replacement + '」。' : '。');
    }
    if (selected.has(target)) {
      selected.delete(target);
      if (action === 'rename') selected.add(name);
      else if (replacement) selected.add(replacement);
    }
    acceptResult(result, message);
    renderCategoryList();
    completed = true;
  } catch (error) {
    categoryError(error.message || '分類尚未更新，請確認資料夾權限後再試。');
  } finally { setBusy(false); }
  if (completed) {
    setCategoryAction('add', '');
    categoryStatus(message + ((result.warnings || []).length ? ' ' + result.warnings.join(' ') : ''));
  }
}

function openViewer(id) {
  if (busy || els.categoryDialog.open) return;
  const item = products.find(function (product) { return product.id === id; });
  if (!item) return;
  viewerId = id;
  viewerIndex = 0;
  $('#viewerTitle').textContent = item.name;
  $('#viewerMaterials').replaceChildren.apply($('#viewerMaterials'), item.categories.map(function (category) {
    return node('span', '', category);
  }));
  $('#viewerTagsSection').hidden = !item.tags.length;
  $('#viewerTags').replaceChildren.apply($('#viewerTags'), item.tags.map(function (tag) { return node('span', '', '#' + tag); }));
  $('#viewerStrengths').textContent = item.strengths || '尚未填寫值得參考的地方。';
  $('#viewerStrengths').classList.toggle('empty-copy', !item.strengths);
  const source = Core.safeUrl(item.sourceUrl);
  $('#viewerReferenceSection').hidden = !source;
  $('#viewerSourceLink').hidden = !source;
  if (source) $('#viewerSourceLink').href = source;
  else $('#viewerSourceLink').removeAttribute('href');
  const thumbnails = $('#viewerThumbnails');
  thumbnails.replaceChildren();
  thumbnails.hidden = item.images.length < 2;
  item.images.forEach(function (image, index) {
    if (item.images.length < 2) return;
    const button = node('button', 'gallery-thumbnail');
    button.type = 'button';
    button.setAttribute('aria-label', '查看第 ' + (index + 1) + ' 張圖片' + (index === 0 ? '（封面）' : ''));
    const number = node('span', 'thumbnail-number', String(index + 1));
    button.append(number);
    button.addEventListener('click', function () { selectViewerImage(index, false); });
    thumbnails.append(button);
    mountImage(button, image, item.name + '，第 ' + (index + 1) + ' 張', false);
  });
  $('#viewerNavigation').hidden = item.images.length < 2;
  $('#viewerGalleryHint').hidden = item.images.length < 2;
  updateControls();
  if (!els.viewer.open) els.viewer.showModal();
  selectViewerImage(0, false);
  els.viewer.scrollTop = 0;
}
function selectViewerImage(index, focusThumbnail) {
  const item = products.find(function (product) { return product.id === viewerId; });
  if (!item || !els.viewer.open) return;
  const count = item.images.length;
  viewerIndex = count ? (index + count) % count : 0;
  const stage = $('#viewerStage');
  stage._imageToken = null;
  stage.replaceChildren();
  placeholder(stage, item);
  if (count) mountImage(stage, item.images[viewerIndex], item.name + '，第 ' + (viewerIndex + 1) + ' 張圖片', false);
  else stage.append(node('span', 'gallery-empty-label', '尚未加入商品圖片'));
  $('#viewerImageCount').textContent = count ? (viewerIndex + 1) + ' / ' + count : '';
  Array.from($('#viewerThumbnails').children).forEach(function (button, i) {
    button.classList.toggle('active', i === viewerIndex);
    button.setAttribute('aria-pressed', String(i === viewerIndex));
    if (i === viewerIndex) {
      if (focusThumbnail) button.focus({preventScroll: true});
      button.scrollIntoView({block: 'nearest', inline: 'nearest'});
    }
  });
}
function moveViewerImage(delta) {
  selectViewerImage(viewerIndex + delta, false);
}

function renderMaterials(values) {
  const host = $('#editorMaterials');
  host.replaceChildren();
  categories().forEach(function (material) {
    const label = node('label', 'material-choice');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'categories';
    input.value = material;
    input.checked = values.includes(material);
    input.addEventListener('change', function () { $('#materialError').hidden = true; });
    label.append(input, document.createTextNode(material));
    host.append(label);
  });
}
function releaseStagedImages() {
  uploadVersion += 1;
  editorImages.forEach(function (entry) {
    if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
  });
  editorImages = [];
  validatingImages = false;
  els.upload.value = '';
}
function openEditor(id) {
  if (busy || !canManage() || els.categoryDialog.open) return;
  const item = id ? products.find(function (product) { return product.id === id; }) : null;
  if (id && !item) return;
  const returnId = els.viewer.open ? id : null;
  if (els.viewer.open) els.viewer.close();
  releaseStagedImages();
  editorId = id || null;
  editorProduct = item;
  editorReturnId = returnId;
  editorImages = item ? item.images.map(function (image) { return Object.assign({key: Core.makeId()}, image); }) : [];
  els.form.reset();
  els.form.elements.name.setCustomValidity('');
  els.form.elements.sourceUrl.setCustomValidity('');
  $('#materialError').hidden = true;
  $('#imageError').hidden = true;
  showEditorError('');
  renderMaterials(item ? item.categories : []);
  $('#dialogTitle').textContent = item ? '編輯商品' : '新增商品';
  $('#dialogSubtitle').textContent = '加入圖片，記下值得參考的地方。';
  if (item) {
    ['name', 'tags', 'sourceUrl', 'strengths'].forEach(function (key) {
      els.form.elements[key].value = key === 'tags' ? item.tags.join(', ') : (item[key] || '');
    });
  }
  renderEditorGallery();
  updateControls();
  els.dialog.showModal();
  els.dialog.scrollTop = 0;
}
function renderEditorGallery(focusKey, action) {
  els.gallery.replaceChildren();
  editorImages.forEach(function (entry, index) {
    const tile = node('div', 'editor-image');
    tile.setAttribute('role', 'listitem');
    tile.dataset.imageKey = entry.key;
    const visual = node('div', 'editor-image-visual');
    visual.append(node('span', 'preview-placeholder', '◇'));
    const badge = node('span', 'editor-image-badge', index === 0 ? '封面' : String(index + 1));
    visual.append(badge);
    tile.append(visual);
    const filename = entry.upload ? entry.upload.name : (entry.originalName || entry.file || '既有外部圖片');
    const label = node('p', 'editor-image-name', filename);
    label.title = filename;
    tile.append(label);
    if (entry.upload) tile.append(node('span', 'pending-image-label', '新增 · 待儲存'));
    const controls = node('div', 'editor-image-controls');
    const definitions = [
      {action: 'cover', text: index === 0 ? '已為封面' : '設為封面', label: '將第 ' + (index + 1) + ' 張設為封面', unavailable: index === 0},
      {action: 'previous', text: '←', label: '將第 ' + (index + 1) + ' 張向前移動', unavailable: index === 0},
      {action: 'next', text: '→', label: '將第 ' + (index + 1) + ' 張向後移動', unavailable: index === editorImages.length - 1},
      {action: 'remove', text: '移除', label: '移除第 ' + (index + 1) + ' 張圖片', unavailable: false}
    ];
    definitions.forEach(function (definition) {
      const button = node('button', 'image-action image-action-' + definition.action, definition.text);
      button.type = 'button';
      button.dataset.action = definition.action;
      button.dataset.unavailable = String(definition.unavailable);
      button.setAttribute('aria-label', definition.label);
      button.addEventListener('click', function () { changeEditorImage(entry.key, definition.action); });
      controls.append(button);
    });
    tile.append(controls);
    els.gallery.append(tile);
    mountImage(visual, entry, '第 ' + (index + 1) + ' 張商品圖片預覽', false);
  });
  $('#editorGalleryStatus').textContent = validatingImages ? '正在檢查圖片，請稍候…' :
    (editorImages.length ? editorImages.length + ' / ' + Core.MAX_PRODUCT_IMAGES + ' 張圖片 · 第一張為封面，變更會在儲存後生效。' :
      '尚未加入圖片，商品會以色塊顯示。');
  updateControls();
  if (focusKey) {
    const tile = Array.from(els.gallery.children).find(function (element) { return element.dataset.imageKey === focusKey; });
    const target = tile && tile.querySelector('[data-action="' + action + '"]');
    if (target && !target.disabled) target.focus({preventScroll: true});
    else if (tile) tile.querySelector('[data-action="remove"]').focus({preventScroll: true});
    else els.drop.focus({preventScroll: true});
  }
}
function changeEditorImage(key, action) {
  if (!canManage() || busy || validatingImages) return;
  const index = editorImages.findIndex(function (image) { return image.key === key; });
  if (index < 0) return;
  const entry = editorImages[index];
  if (action === 'remove') {
    if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    editorImages.splice(index, 1);
    const remaining = editorImages[Math.min(index, editorImages.length - 1)];
    renderEditorGallery(remaining ? remaining.key : key, 'remove');
  } else {
    const next = action === 'cover' ? 0 : index + (action === 'previous' ? -1 : 1);
    if (next < 0 || next >= editorImages.length || next === index) return;
    editorImages.splice(index, 1);
    editorImages.splice(next, 0, entry);
    renderEditorGallery(key, action);
  }
  $('#imageError').hidden = true;
}
function decodeImage(url) {
  return new Promise(function (resolve, reject) {
    const image = new Image();
    const timer = setTimeout(function () {
      image.onload = null;
      image.onerror = null;
      image.src = '';
      reject(new Error('圖片讀取逾時，請換一張圖片。'));
    }, 12000);
    image.onload = function () { clearTimeout(timer); resolve(); };
    image.onerror = function () { clearTimeout(timer); reject(new Error('無法讀取圖片，請確認圖片格式正確。')); };
    image.src = url;
  });
}
async function stageImages(files) {
  if (!canManage() || busy || validatingImages || !els.dialog.open || !files.length) return;
  $('#imageError').hidden = true;
  const version = ++uploadVersion;
  const draft = [];
  let accepted = false;
  try {
    if (editorImages.length + files.length > Core.MAX_PRODUCT_IMAGES) {
      throw new Error('每件商品最多 ' + Core.MAX_PRODUCT_IMAGES + ' 張圖片；目前還可加入 ' +
        (Core.MAX_PRODUCT_IMAGES - editorImages.length) + ' 張。');
    }
    files.forEach(FolderStore.validateImage);
    validatingImages = true;
    updateControls();
    for (let i = 0; i < files.length; i += 1) {
      $('#editorGalleryStatus').textContent = '正在檢查圖片 ' + (i + 1) + ' / ' + files.length + '…';
      const entry = {key: Core.makeId(), upload: files[i], previewUrl: URL.createObjectURL(files[i])};
      draft.push(entry);
      try { await decodeImage(entry.previewUrl); }
      catch (error) { throw new Error(files[i].name + '：' + error.message); }
      if (version !== uploadVersion || !els.dialog.open) return;
    }
    editorImages.push.apply(editorImages, draft);
    accepted = true;
  } catch (error) {
    if (version !== uploadVersion || !els.dialog.open) return;
    $('#imageError').textContent = error.message + ' 這次選取的圖片尚未加入。';
    $('#imageError').hidden = false;
  } finally {
    if (!accepted) draft.forEach(function (entry) { URL.revokeObjectURL(entry.previewUrl); });
    if (version === uploadVersion && els.dialog.open) {
      validatingImages = false;
      renderEditorGallery();
    }
  }
}
function formRecord() {
  const data = new FormData(els.form);
  return Core.normalize(Object.assign({}, editorProduct || {}, {
    id: editorProduct ? editorProduct.id : Core.makeId(),
    name: data.get('name'),
    categories: data.getAll('categories'),
    images: editorProduct ? editorProduct.images : [],
    tags: String(data.get('tags') || '').split(/[,，、]/),
    sourceUrl: String(data.get('sourceUrl') || '').trim(),
    strengths: data.get('strengths'),
    createdAt: editorProduct ? editorProduct.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }));
}
function acceptResult(result, message) {
  products = result.records;
  categoryNames = result.categories.slice();
  selected.forEach(function (category) { if (!categoryNames.includes(category)) selected.delete(category); });
  clearImageCache();
  render();
  const warnings = result.warnings || [];
  showNotice(warnings.length ? '商品資料已更新。' + warnings.join(' ') : '');
  notice(warnings.length ? '商品資料已更新，另有圖片處理提示，請查看頁面說明。' : message);
}
function reportError(error, inEditor) {
  const message = error.message || '操作未完成，請確認資料夾權限後重試。';
  if (inEditor) showEditorError(message);
  else showNotice(message);
  notice(message);
}
async function connectFolder() {
  if (busy || !management || sharedView || !supportsFolders) return;
  setBusy(true);
  try {
    const handle = await window.showDirectoryPicker({id: 'merch-atlas-data', mode: 'readwrite'});
    const next = await FolderStore.open(handle, Core.parseRecords);
    clearImageCache();
    folder = next;
    products = folder.records;
    categoryNames = folder.categories;
    resetFilters();
    showNotice('');
    render();
    notice('已連結本機 data 資料夾，現在可以新增、上傳與編輯。');
  } catch (error) {
    if (error.name !== 'AbortError') reportError(error, false);
  } finally { setBusy(false); }
}
async function saveProduct(event) {
  event.preventDefault();
  if (!canManage() || busy || validatingImages) return;
  showEditorError('');
  const name = els.form.elements.name;
  name.setCustomValidity(name.value.trim() ? '' : '請填寫商品名稱。');
  const reference = els.form.elements.sourceUrl;
  reference.value = reference.value.trim();
  reference.setCustomValidity(reference.value && !Core.safeUrl(reference.value) ?
    '請輸入 http:// 或 https:// 開頭的完整網址，或保持空白。' : '');
  if (!els.form.reportValidity()) return;
  if (!els.form.querySelector('input[name="categories"]:checked')) {
    $('#materialError').hidden = false;
    $('#editorMaterials input').focus();
    return;
  }
  let record;
  try { record = formRecord(); } catch (error) { reportError(error, true); return; }
  const options = {images: editorImages.map(function (entry) {
    if (entry.upload) return {upload: entry.upload};
    const image = entry.file ? {file: entry.file} : {url: entry.url};
    if (entry.originalName) image.originalName = entry.originalName;
    return image;
  })};
  const isNew = !editorId;
  let saved = false;
  setBusy(true);
  try {
    const result = await folder.saveProduct(record, options);
    acceptResult(result, isNew ? '商品與圖片已儲存到本機 data 資料夾。' : '商品與圖片已更新。');
    editorReturnId = record.id;
    saved = true;
  } catch (error) { reportError(error, true); }
  finally { setBusy(false); }
  if (saved) els.dialog.close();
}
async function deleteProduct() {
  if (!canManage() || busy || validatingImages || !editorProduct) return;
  const message = '刪除「' + editorProduct.name + '」？\n' +
    '商品資料與不再被其他商品使用的本機圖片會一併刪除；共用圖片會保留。';
  if (!confirm(message)) return;
  const id = editorId;
  let deleted = false;
  setBusy(true);
  try {
    const result = await folder.deleteProduct(id);
    editorReturnId = null;
    acceptResult(result, '商品已刪除，未共用的本機圖片已清理。');
    deleted = true;
  } catch (error) { reportError(error, true); }
  finally { setBusy(false); }
  if (deleted) els.dialog.close();
}
async function readPublished() {
  const response = await fetch('./data/products.json', {cache: 'no-store'});
  if (!response.ok) throw new Error('無法讀取網站商品資料。請透過本機 HTTP 伺服器或 GitHub Pages 開啟。');
  const catalog = Core.parseCatalog(await response.json());
  published = catalog;
  sourceLoaded = true;
  return catalog;
}
async function reloadFolder() {
  if (!canManage() || busy) return;
  setBusy(true);
  try {
    const records = await folder.reload();
    clearImageCache();
    products = records;
    categoryNames = folder.categories;
    selected.forEach(function (category) { if (!categoryNames.includes(category)) selected.delete(category); });
    showNotice('');
    render();
    notice('已重新讀取本機 data 資料夾。');
  } catch (error) { reportError(error, false); }
  finally { setBusy(false); }
}
async function disconnectFolder() {
  if (!canManage() || busy) return;
  setBusy(true);
  clearImageCache();
  folder = null;
  try {
    const catalog = await readPublished();
    products = catalog.products;
    categoryNames = catalog.categories;
    showNotice('');
  } catch (_) {
    products = published.products;
    categoryNames = published.categories.slice();
    showNotice('已結束本機管理；網站資料未能重新載入，暫時顯示先前讀取的內容。');
  }
  resetFilters();
  render();
  setBusy(false);
}
function exportJson() {
  if (busy || !management || sharedView) return;
  const catalog = {schemaVersion: 2, categories: categoryNames, products: products};
  const url = URL.createObjectURL(new Blob([JSON.stringify(catalog, null, 2) + '\n'], {type: 'application/json;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'products.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  notice('已匯出商品與分類的 JSON 備份；圖片仍在 data/images/ 中。');
}
async function importRecords(records, fromDraft) {
  if (!canManage() || busy) return;
  const legacy = Array.isArray(records);
  const count = legacy ? records.length : records.products.length;
  const categoriesNote = legacy ? '保留目前分類，並加入匯入商品使用的新分類。' : '分類清單也會替換為備份中的設定。';
  if (!confirm('以' + (fromDraft ? '舊版瀏覽器草稿的 ' : '匯入的 ') + count +
    ' 筆商品取代本機資料？\n' + categoriesNote + '\n圖片檔案不會批次刪除；需要的圖片請另外保留在 data/images/。')) return;
  setBusy(true);
  try {
    const result = await folder.importRecords(records);
    resetFilters();
    acceptResult(result, '商品資料已寫入本機 data/products.json。');
  } catch (error) { reportError(error, false); }
  finally { setBusy(false); }
}
async function importFile(file) {
  if (!file || !canManage() || busy) return;
  const targetFolder = folder;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('商品 JSON 請控制在 20 MB 以下。');
    const raw = JSON.parse(await file.text());
    const records = Array.isArray(raw) ? Core.parseRecords(raw) : Core.parseCatalog(raw);
    if (folder !== targetFolder || busy || !canManage() || els.dialog.open || els.viewer.open || els.categoryDialog.open) {
      throw new Error('資料夾或操作狀態已變更，尚未匯入。請確認目前連結的資料夾後重新匯入。');
    }
    await importRecords(records, false);
  } catch (error) { reportError(error, false); }
  finally { $('#jsonInput').value = ''; }
}
function detectOldDraft() {
  try {
    for (const key of legacyKeys) {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        recoveredDraft = Core.parseRecords(JSON.parse(raw));
        break;
      }
    }
  } catch (_) { recoveredDraft = null; }
}
async function start() {
  if (sharedView) $('.brand').href = './index.html?view=1';
  $('#supportNotice').textContent = '目前可瀏覽商品。直接上傳與儲存到資料夾，請使用支援此功能的桌面 Chrome／Edge，並從 localhost 或 HTTPS 開啟。';
  if (!sharedView) detectOldDraft();
  updateControls();
  try {
    const catalog = await readPublished();
    if (!folder) {
      products = catalog.products;
      categoryNames = catalog.categories;
    }
  } catch (_) {
    if (!folder) showNotice(sharedView ?
      '網站商品資料尚未載入，請確認網站的 data/products.json 已發布。' :
      '網站商品資料尚未載入。請透過本機 HTTP 伺服器開啟，或進入管理商品並連結專案中的 data 資料夾。');
  }
  render();
}

$('#modeToggle').addEventListener('click', toggleMode);
$('#connectBtn').addEventListener('click', connectFolder);
$('#manageCategoriesBtn').addEventListener('click', openCategoryManager);
$('#categoryCloseBtn').addEventListener('click', function () { if (!busy) els.categoryDialog.close(); });
$('#categoryDoneBtn').addEventListener('click', function () { if (!busy) els.categoryDialog.close(); });
$('#categoryResetBtn').addEventListener('click', function () { setCategoryAction('add', ''); });
els.categoryForm.addEventListener('submit', saveCategory);
els.categoryDialog.addEventListener('cancel', function (event) { if (busy) event.preventDefault(); });
els.categoryDialog.addEventListener('close', function () {
  categoryAction = 'add';
  categoryTarget = '';
  categoryError('');
  categoryStatus('');
  updateControls();
});
$('#addBtn').addEventListener('click', function () { openEditor(); });
$('#emptyAddBtn').addEventListener('click', function () { openEditor(); });
$('#searchInput').addEventListener('input', render);
$('#sortFilter').addEventListener('change', render);
$('#viewerCloseBtn').addEventListener('click', function () { els.viewer.close(); });
$('#viewerBackBtn').addEventListener('click', function () { els.viewer.close(); });
$('#viewerEditBtn').addEventListener('click', function () { if (canManage()) openEditor(viewerId); });
$('#previousImageBtn').addEventListener('click', function () { moveViewerImage(-1); });
$('#nextImageBtn').addEventListener('click', function () { moveViewerImage(1); });
els.viewer.addEventListener('close', function () {
  viewerId = null;
  $('#viewerStage')._imageToken = null;
});
els.viewer.addEventListener('keydown', function (event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const item = products.find(function (product) { return product.id === viewerId; });
  if (!item || item.images.length < 2) return;
  event.preventDefault();
  selectViewerImage(viewerIndex + (event.key === 'ArrowLeft' ? -1 : 1), $('#viewerThumbnails').contains(document.activeElement));
});
$('#closeBtn').addEventListener('click', function () { if (!busy) els.dialog.close(); });
$('#cancelBtn').addEventListener('click', function () { if (!busy) els.dialog.close(); });
els.dialog.addEventListener('cancel', function (event) { if (busy) event.preventDefault(); });
els.dialog.addEventListener('close', function () {
  const returnId = editorReturnId;
  releaseStagedImages();
  editorId = null;
  editorProduct = null;
  editorReturnId = null;
  updateControls();
  if (returnId) openViewer(returnId);
});
els.form.addEventListener('submit', saveProduct);
els.form.elements.name.addEventListener('input', function () { this.setCustomValidity(''); });
els.form.elements.sourceUrl.addEventListener('input', function () { this.setCustomValidity(''); });
$('#deleteBtn').addEventListener('click', deleteProduct);
els.drop.addEventListener('click', function () { if (canManage() && !busy && !validatingImages) els.upload.click(); });
els.upload.addEventListener('change', function () {
  const files = Array.from(els.upload.files || []);
  els.upload.value = '';
  stageImages(files);
});
els.drop.addEventListener('dragover', function (event) {
  event.preventDefault();
  if (canManage() && !busy && !validatingImages) {
    event.dataTransfer.dropEffect = 'copy';
    els.drop.classList.add('dragging');
  }
});
els.drop.addEventListener('dragleave', function (event) {
  if (!els.drop.contains(event.relatedTarget)) els.drop.classList.remove('dragging');
});
els.drop.addEventListener('drop', function (event) {
  event.preventDefault();
  els.drop.classList.remove('dragging');
  stageImages(Array.from(event.dataTransfer.files || []));
});
document.addEventListener('dragover', function (event) {
  if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault();
});
document.addEventListener('drop', function (event) {
  if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault();
});
$('#reloadBtn').addEventListener('click', reloadFolder);
$('#disconnectBtn').addEventListener('click', disconnectFolder);
$('#exportBtn').addEventListener('click', exportJson);
$('#importBtn').addEventListener('click', function () { if (canManage() && !busy) $('#jsonInput').click(); });
$('#jsonInput').addEventListener('change', function () { importFile($('#jsonInput').files[0]); });
$('#recoverDraftBtn').addEventListener('click', function () { if (recoveredDraft) importRecords(recoveredDraft, true); });
$('#dataTools').addEventListener('click', function (event) {
  if (event.target.tagName === 'BUTTON') $('#dataTools').open = false;
});
document.addEventListener('click', function (event) {
  if (!$('#dataTools').contains(event.target)) $('#dataTools').open = false;
});
window.addEventListener('pagehide', function (event) {
  // A cached page retains its dialogs and DOM. Preserve the matching gallery
  // draft and Blob URLs so returning with Back cannot accidentally save [] .
  if (event.persisted) return;
  releaseStagedImages();
  clearImageCache();
});
start();
