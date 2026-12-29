'use strict';

(() => {
  const DB_NAME = 'electrostock-db';
  const DB_VERSION = 1;
  const PRODUCT_STORE = 'products';
  const MOVEMENT_STORE = 'movements';
  const CATEGORY_STORAGE_KEY = 'electrostock_custom_categories';
  const PRODUCT_CATEGORIES = [
    'Téléphone',
    'Pochette',
    'Écouteurs',
    'Chargeur',
    'Clavier',
    'Protection écran',
    'Tablette',
    'Montre connectée',
    'Câble',
    'Batterie externe',
    'Haut-parleur',
    'Autre'
  ];
  const INACTIVITY_LIMIT = 5 * 60 * 1000;
  const BACKUP_INTERVAL = 7 * 24 * 60 * 60 * 1000;
  const LICENSE_PUBLIC_KEY = Object.freeze({
    kty: 'RSA',
    alg: 'RS256',
    use: 'sig',
    ext: true,
    key_ops: ['verify'],
    n: 'vcRnnF_xDCg6VDKuphSc0FIXXHNKP1Z0bvhou0xnW6GhqR7mMk0Xjxth0yqUEgYnHM0OVKw1Ez6lWA_exLFlBHJeh4TCxb-z66RPnMe-9HJtf2o0XxDs9sUYk5xQ3ho2p6GnTegoVg_wo23AZXcI3DMpCRDjC3wZtpmA-Vm2vLxbymutgXSnqt2X7Dp_4xH8hT2wonJxh0JvMtqKsmcRPBPFBRz7KXyNRcykO6UYNieIEIK4sDvJOnCePQe5OE-P7zI6h5Hh1OgxIG5Q3e2rQRbYUB0gcXd0XVdhvMkwoF5t6UtLmLe7t2husxXMsH0LmIeH7JoYmlWTplPwEhrVEQ',
    e: 'AQAB'
  });
  const LICENSE_CONTEXT = 'ElectroStock-offline-license-v1';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const screens = ['activation-screen', 'setup-screen', 'login-screen', 'recovery-screen', 'recovery-code-screen', 'main-screen'];
  const panes = { stock: 'stock-pane', movement: 'movement-pane', new: 'new-pane' };
  let db;
  let products = [];
  let movements = [];
  let saleCart = [];
  let categoryTargetSelectId = 'product-category';
  let movementType = 'in';
  let activeTab = 'stock';
  let currentEditId = null;
  let editPhotoData = null;
  let newPhotoData = null;
  let lockTimer = null;
  let lastActivityAt = Date.now();
  let toastTimer = null;
  let sellerClicks = [];
  let sellerPrivateKey = null;
  let sellerKeyLoadRequest = 0;
  let sellerSigningRequest = 0;
  let pricesHidden = false;
  let lowStockOnly = false;

  const storage = {
    get(key, fallback = '') {
      try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : value;
      } catch (error) {
        console.error('Impossible de lire le stockage local.', error);
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(key, value);
      } catch (error) {
        console.error('Impossible d’enregistrer dans le stockage local.', error);
        throw new Error('Le stockage de cet appareil est indisponible ou saturé.');
      }
    }
  };

  function getCustomCategories() {
    try {
      const saved = JSON.parse(storage.get(CATEGORY_STORAGE_KEY, '[]'));
      if (!Array.isArray(saved)) return [];
      return saved.filter(category => typeof category === 'string')
        .map(category => category.trim().slice(0, 40))
        .filter(category => category && !PRODUCT_CATEGORIES.some(item => item.toLocaleLowerCase('fr') === category.toLocaleLowerCase('fr')))
        .filter((category, index, all) => all.findIndex(item => item.toLocaleLowerCase('fr') === category.toLocaleLowerCase('fr')) === index)
        .slice(0, 100);
    } catch (error) {
      console.warn('Les catégories personnalisées ne peuvent pas être lues.', error);
      return [];
    }
  }

  function saveCustomCategories(categories) {
    const builtInNames = PRODUCT_CATEGORIES.map(category => category.toLocaleLowerCase('fr'));
    const unique = categories
      .filter(category => typeof category === 'string')
      .map(category => category.trim().slice(0, 40))
      .filter(category => category && !builtInNames.includes(category.toLocaleLowerCase('fr')))
      .filter((category, index, all) => all.findIndex(item => item.toLocaleLowerCase('fr') === category.toLocaleLowerCase('fr')) === index)
      .slice(0, 100);
    storage.set(CATEGORY_STORAGE_KEY, JSON.stringify(unique));
  }

  function productCategory(product) {
    const category = typeof product.category === 'string' ? product.category.trim().slice(0, 40) : '';
    return category || 'Autre';
  }

  function refreshCategoryOptions(preferredSelectId, preferredValue) {
    const names = [...PRODUCT_CATEGORIES, ...getCustomCategories(), ...products.map(productCategory)];
    const categories = names.filter((category, index, all) =>
      all.findIndex(item => item.toLocaleLowerCase('fr') === category.toLocaleLowerCase('fr')) === index);
    ['#product-category', '#edit-category'].forEach(selector => {
      const select = $(selector);
      if (!select) return;
      const selected = selector.slice(1) === preferredSelectId
        ? preferredValue
        : select.value || 'Autre';
      select.replaceChildren(...categories.map(category => {
        const option = document.createElement('option');
        option.value = category;
        option.textContent = category;
        return option;
      }));
      select.value = categories.includes(selected) ? selected : 'Autre';
    });
  }

  function showScreen(id) {
    screens.forEach(screenId => $(`#${screenId}`).classList.toggle('hidden', screenId !== id));
    if (id === 'main-screen') startInactivityTimer();
    else clearTimeout(lockTimer);
  }

  function showMessage(selector, message, success = false) {
    const element = $(selector);
    element.textContent = message;
    element.classList.toggle('success-message', success);
  }

  function showToast(message, action = null) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.toggle('has-action', Boolean(action));
    if (action) {
      const button = document.createElement('button');
      button.className = 'toast-action';
      button.type = 'button';
      button.textContent = 'Reçu WhatsApp';
      button.addEventListener('click', () => {
        action();
        toast.classList.remove('is-visible');
      });
      toast.append(button);
    }
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3200);
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function formatInteger(value) {
    const amount = Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
    return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(amount);
  }

  function formatMoney(value) {
    return `${formatInteger(value)} FCFA`;
  }

  function formatDate(value, includeTime = true) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Date inconnue';
    return new Intl.DateTimeFormat('fr-FR', includeTime
      ? { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }
      : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
  }

  function getDeviceCode() {
    let code = storage.get('electrostock_device_code');
    if (!/^ELEC-\d{4}$/.test(code)) {
      const number = Math.floor(Math.random() * 9000) + 1000;
      code = `ELEC-${number}`;
      storage.set('electrostock_device_code', code);
    }
    return code;
  }

  function licenseMessage(deviceCode) {
    return `${LICENSE_CONTEXT}\n${deviceCode}`;
  }

  function base64UrlToBytes(value) {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  }

  function bytesToBase64Url(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  async function importLicensePublicKey() {
    if (!globalThis.crypto || !crypto.subtle) {
      throw new Error('La vérification cryptographique n’est pas disponible. Ouvrez ElectroStock depuis son site sécurisé (HTTPS).');
    }
    return crypto.subtle.importKey(
      'jwk',
      LICENSE_PUBLIC_KEY,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
  }

  async function verifyLicense(value, deviceCode) {
    const token = String(value).replace(/\s+/g, '');
    const match = token.match(/^ES1-([A-Za-z0-9_-]+)$/i);
    if (!match || !/^ELEC-\d{4}$/.test(deviceCode)) return false;

    let signature;
    try {
      signature = base64UrlToBytes(match[1]);
    } catch (error) {
      return false;
    }
    if (signature.length !== 256) return false;

    const publicKey = await importLicensePublicKey();
    return crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      publicKey,
      signature,
      new TextEncoder().encode(licenseMessage(deviceCode))
    );
  }

  async function sha256(value) {
    if (!globalThis.crypto || !crypto.subtle) {
      throw new Error('Le hachage sécurisé n’est pas disponible. Ouvrez l’application dans un navigateur compatible et sécurisé.');
    }
    const bytes = new TextEncoder().encode(String(value));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(PRODUCT_STORE)) database.createObjectStore(PRODUCT_STORE, { keyPath: 'id' });
        if (!database.objectStoreNames.contains(MOVEMENT_STORE)) database.createObjectStore(MOVEMENT_STORE, { keyPath: 'id', autoIncrement: true });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Impossible d’ouvrir la base de données.'));
      request.onblocked = () => reject(new Error('Fermez les autres onglets ElectroStock puis réessayez.'));
    });
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Erreur de base de données.'));
    });
  }

  function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('La modification n’a pas pu être enregistrée.'));
      transaction.onabort = () => reject(transaction.error || new Error('La modification a été annulée.'));
    });
  }

  async function readAll(storeName) {
    const transaction = db.transaction(storeName, 'readonly');
    const result = await requestResult(transaction.objectStore(storeName).getAll());
    await transactionDone(transaction);
    return result;
  }

  async function loadData() {
    [products, movements] = await Promise.all([readAll(PRODUCT_STORE), readAll(MOVEMENT_STORE)]);
    products.sort((a, b) => String(a.name).localeCompare(String(b.name), 'fr'));
    movements.sort((a, b) => Number(b.date) - Number(a.date) || Number(b.id) - Number(a.id));
    renderAll();
  }

  function photoMarkup(photo, extraClass = '') {
    if (photo) return `<span class="product-photo ${extraClass}"><img src="${escapeHTML(photo)}" alt="" loading="lazy"></span>`;
    return '<span class="product-photo ' + extraClass + '" aria-hidden="true">▧</span>';
  }

  function purchaseCostForSale(movement, product) {
    if (Object.prototype.hasOwnProperty.call(movement, 'purchaseUnitCost')) {
      const savedCost = Number(movement.purchaseUnitCost);
      return Number.isFinite(savedCost) && savedCost > 0 ? savedCost : null;
    }
    const legacyCost = Number(product && product.purchasePrice);
    return Number.isFinite(legacyCost) && legacyCost > 0 ? legacyCost : null;
  }

  function productProfitTotals() {
    const productById = new Map(products.map(product => [String(product.id), product]));
    const totals = new Map();
    movements.forEach(movement => {
      if (movement.type !== 'out') return;
      const product = productById.get(String(movement.productId));
      const purchaseCost = purchaseCostForSale(movement, product);
      const salePrice = Number(movement.unitPrice);
      if (!product || purchaseCost === null || !Number.isFinite(salePrice)) return;
      const key = String(product.id);
      const total = totals.get(key) || { profit: 0, salesWithCost: 0 };
      total.profit += (salePrice - purchaseCost) * Number(movement.quantity || 0);
      total.salesWithCost += 1;
      totals.set(key, total);
    });
    return totals;
  }

  function renderProducts() {
    const query = $('#stock-search').value.trim().toLocaleLowerCase('fr');
    const profits = productProfitTotals();
    const filtered = products.filter(product => {
      const matchesQuery = [product.name, product.model, product.location, productCategory(product)]
        .some(value => String(value || '').toLocaleLowerCase('fr').includes(query));
      return matchesQuery && (!lowStockOnly || Number(product.quantity) <= 3);
    });
    const list = $('#product-list');
    list.innerHTML = filtered.map(product => {
      const quantity = Number(product.quantity) || 0;
      const stockClass = quantity === 0 ? 'stock-zero' : quantity <= 5 ? 'stock-low' : 'stock-good';
      const purchaseLabel = pricesHidden && product.purchasePrice > 0
        ? 'Achat : •••• FCFA'
        : product.purchasePrice > 0 ? `Achat : ${formatMoney(product.purchasePrice)}` : 'Prix d’achat non renseigné';
      const profit = profits.get(String(product.id));
      const profitLabel = !profit
        ? 'Bénéfice cumulé : ---'
        : `Bénéfice cumulé : ${pricesHidden ? '•••• FCFA' : formatMoney(profit.profit)}`;
      return `<article class="product-card" data-product-id="${escapeHTML(product.id)}">
        ${photoMarkup(product.photo)}
        <div class="product-main"><strong title="${escapeHTML(product.name)}">${escapeHTML(product.name)}</strong><span class="product-category">${escapeHTML(productCategory(product))}</span><small>${purchaseLabel}</small><small class="product-profit">${profitLabel}</small></div>
        <div class="location-column">${product.location ? `<span class="location-badge">⌖ ${escapeHTML(product.location)}</span>` : '<span class="location-empty">Emplacement —</span>'}</div>
        <div class="stock-number ${stockClass}"><strong>${quantity}</strong><span>en stock</span></div>
        <div class="product-actions"><button class="quick-movement" type="button" data-action="movement" title="Arrivage / vente" aria-label="Enregistrer un mouvement pour ${escapeHTML(product.name)}">⇄</button><button type="button" data-action="edit" title="Modifier ${escapeHTML(product.name)}" aria-label="Modifier ${escapeHTML(product.name)}">✎</button><button class="delete-product" type="button" data-action="delete" title="Supprimer ${escapeHTML(product.name)}" aria-label="Supprimer ${escapeHTML(product.name)}">×</button></div>
      </article>`;
    }).join('');
    $('#empty-stock').classList.toggle('hidden', products.length > 0 || query.length > 0);
    $('#product-list').classList.toggle('hidden', products.length === 0);
    if (products.length && !filtered.length) {
      list.innerHTML = lowStockOnly
        ? '<div class="empty-state"><h3>Aucun article à recommander</h3><p>Aucun article ne se trouve actuellement à 3 unités ou moins.</p></div>'
        : '<div class="empty-state"><h3>Aucun résultat</h3><p>Essayez un autre nom, modèle ou emplacement.</p></div>';
      list.classList.remove('hidden');
    }

    const quantity = products.reduce((sum, product) => sum + (Number(product.quantity) || 0), 0);
    const value = products.reduce((sum, product) => sum + (Number(product.purchasePrice) > 0
      ? Number(product.purchasePrice) * (Number(product.quantity) || 0) : 0), 0);
    $('#reference-count').textContent = new Intl.NumberFormat('fr-FR').format(products.length);
    $('#quantity-count').textContent = new Intl.NumberFormat('fr-FR').format(quantity);
    $('#stock-value').textContent = pricesHidden ? '•••• FCFA' : formatMoney(value);
    $('#low-stock-count').textContent = String(products.filter(product => Number(product.quantity) <= 3).length);
    $('#low-stock-toggle').classList.toggle('is-active', lowStockOnly);
    $('#low-stock-toggle').setAttribute('aria-pressed', String(lowStockOnly));
  }

  function renderMovementProductSelect(selectedId) {
    const select = $('#movement-product');
    const previous = selectedId || select.value;
    const query = $('#movement-product-search').value.trim().toLocaleLowerCase('fr');
    const filteredProducts = products.filter(product =>
      [product.name, product.model, product.category, product.location]
        .some(value => String(value || '').toLocaleLowerCase('fr').includes(query)));
    const placeholder = !products.length
      ? 'Ajoutez d’abord un article'
      : filteredProducts.length ? 'Choisissez un article' : 'Aucun produit trouvé';
    select.innerHTML = `<option value="">${placeholder}</option>${filteredProducts.map(product =>
      `<option value="${escapeHTML(product.id)}">${escapeHTML(product.name)} · Stock : ${Number(product.quantity) || 0}</option>`
    ).join('')}`;
    const previousIsVisible = filteredProducts.some(product => String(product.id) === String(previous));
    if (previousIsVisible) select.value = String(previous);
    else if (!query && filteredProducts.length) select.value = String(filteredProducts[0].id);
    else select.value = '';
    renderSelectedProduct();
  }

  function renderSelectedProduct() {
    const product = products.find(item => String(item.id) === $('#movement-product').value);
    const preview = $('#selected-product-preview');
    if (!product) {
      preview.innerHTML = '<span class="product-photo" aria-hidden="true">▧</span><div><strong>Aucun article</strong><small>Ajoutez un article pour enregistrer un mouvement.</small></div>';
      return;
    }
    preview.innerHTML = `${photoMarkup(product.photo)}<div><strong>${escapeHTML(product.name)}</strong><small>Stock actuel : ${Number(product.quantity) || 0} unité(s)</small></div>`;
    if (movementType === 'in') $('#arrival-price').value = product.purchasePrice > 0 ? String(product.purchasePrice) : '';
    updateSaleSummary();
  }

  function renderMovements() {
    const list = $('#movement-list');
    const latest = movements.slice(0, 10);
    list.innerHTML = latest.map(movement => {
      const isSale = movement.type === 'out';
      const totalText = isSale && Number(movement.total) >= 0 ? formatMoney(movement.total) : `${Number(movement.quantity) || 0} unité(s)`;
      const receiptButton = isSale
        ? `<button class="receipt-button" type="button" data-receipt-id="${escapeHTML(movement.id)}" aria-label="Reçu WhatsApp pour ${escapeHTML(movement.productName || 'article')}">↗ Reçu WhatsApp</button>`
        : '';
      const cancelButton = `<button class="cancel-movement-button" type="button" data-cancel-movement="${escapeHTML(movement.id)}" aria-label="Annuler ${isSale ? 'la vente' : 'l’arrivage'} de ${escapeHTML(movement.productName || 'article')}">Annuler</button>`;
      const customerLabel = isSale && movement.customerName ? ` · Client : ${escapeHTML(movement.customerName)}` : '';
      return `<article class="movement-row"><span class="movement-symbol ${isSale ? 'out' : 'in'}">${isSale ? '−' : '+'}</span><div class="movement-description"><strong>${escapeHTML(movement.productName || 'Article supprimé')}</strong><small>${isSale ? 'Vente' : 'Arrivage'}${customerLabel} · ${formatDate(movement.date)}</small></div><span class="movement-amount">${isSale ? 'Vente' : 'Entrée'}<strong>${escapeHTML(totalText)}</strong>${receiptButton}${cancelButton}</span></article>`;
    }).join('');
    $('#empty-movements').classList.toggle('hidden', latest.length > 0);
  }

  function renderDailySummary() {
    const now = new Date();
    const todaySales = movements.filter(movement => {
      if (movement.type !== 'out') return false;
      const date = new Date(movement.date);
      return date.getFullYear() === now.getFullYear()
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate();
    });
    const salesTotal = todaySales.reduce((sum, movement) => {
      const total = movement.total !== null && movement.total !== undefined
        ? Number(movement.total)
        : Number(movement.unitPrice || 0) * Number(movement.quantity || 0);
      return sum + (Number.isFinite(total) ? total : 0);
    }, 0);
    const productById = new Map(products.map(product => [String(product.id), product]));
    let estimatedProfit = 0;
    let salesWithCost = 0;
    todaySales.forEach(movement => {
      const product = productById.get(String(movement.productId));
      const purchaseCost = purchaseCostForSale(movement, product);
      if (product && purchaseCost !== null && Number.isFinite(Number(movement.unitPrice))) {
        estimatedProfit += (Number(movement.unitPrice) - purchaseCost) * Number(movement.quantity || 0);
        salesWithCost += 1;
      }
    });
    $('#daily-sales').textContent = formatMoney(salesTotal);
    $('#daily-profit').textContent = pricesHidden
      ? '•••• FCFA'
      : salesWithCost ? formatMoney(estimatedProfit) : '---';
  }

  function renderAll() {
    refreshCategoryOptions();
    renderProducts();
    renderMovementProductSelect();
    renderMovements();
    renderDailySummary();
    updateBackupReminder();
  }

  function updateCounterModeButton() {
    $('#price-mode-icon').textContent = pricesHidden ? '🙈' : '👁️';
    $('#counter-mode-toggle').setAttribute('aria-pressed', String(pricesHidden));
    $('#counter-mode-toggle').setAttribute('aria-label', pricesHidden ? 'Afficher les prix d’achat' : 'Masquer les prix d’achat');
  }

  function setPricesHidden(hidden) {
    storage.set('electrostock_prices_hidden', String(hidden));
    pricesHidden = hidden;
    updateCounterModeButton();
    renderProducts();
    renderDailySummary();
    updateSaleSummary();
  }

  function openWhatsAppReceipt(movement) {
    const saleItems = movement.saleId
      ? movements.filter(item => item.type === 'out' && item.saleId === movement.saleId)
      : [movement];
    const lines = saleItems.map(item => {
      const quantity = Number(item.quantity) || 0;
      const unitPrice = Number(item.unitPrice) || 0;
      const total = item.total !== null && item.total !== undefined
        ? Number(item.total)
        : unitPrice * quantity;
      return [
        `Article : ${item.productName || 'Article'}`,
        `Quantité : ${quantity} x ${formatInteger(unitPrice)} FCFA`,
        `Sous-total : ${formatMoney(total)}`
      ].join('\n');
    });
    const totalPaid = saleItems.reduce((sum, item) => {
      const itemTotal = item.total !== null && item.total !== undefined
        ? Number(item.total)
        : (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0);
      return sum + (Number.isFinite(itemTotal) ? itemTotal : 0);
    }, 0);
    const receipt = [
      `🧾 REÇU DE VENTE - ${storage.get('electrostock_shop_name', 'ElectroStock')}`,
      `Date : ${formatDate(movement.date || saleItems[0]?.date)}`,
      ...(saleItems[0]?.customerName ? [`Client : ${saleItems[0].customerName}`] : []),
      ...lines,
      `Total payé : ${formatMoney(totalPaid)}`,
      'Merci pour votre confiance !'
    ].join('\n');
    const url = `https://wa.me/?text=${encodeURIComponent(receipt)}`;
    const whatsappWindow = window.open(url, '_blank');
    if (whatsappWindow) whatsappWindow.opener = null;
    else window.location.assign(url);
  }

  function updateBackupReminder() {
    const lastBackup = Number(storage.get('electrostock_last_backup', '0'));
    const dismissed = storage.get('electrostock_backup_dismissed', '') === 'true';
    $('#backup-reminder').classList.toggle('hidden', dismissed || (lastBackup > 0 && Date.now() - lastBackup < BACKUP_INTERVAL));
  }

  function switchTab(tab) {
    if (!panes[tab]) return;
    activeTab = tab;
    Object.entries(panes).forEach(([key, paneId]) => $(`#${paneId}`).classList.toggle('hidden', key !== tab));
    $$('.nav-item').forEach(button => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const titles = {
      stock: ['VUE D’ENSEMBLE', 'Votre stock'],
      movement: ['GESTION DES MOUVEMENTS', 'Arrivage / vente'],
      new: ['INVENTAIRE', 'Nouvel article']
    };
    $('#page-eyebrow').textContent = titles[tab][0];
    $('#page-title').innerHTML = `${titles[tab][1]}<span class="period">.</span>`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function startInactivityTimer() {
    clearTimeout(lockTimer);
    if (!$('#main-screen').classList.contains('hidden')) {
      lastActivityAt = Date.now();
      lockTimer = setTimeout(lockApp, INACTIVITY_LIMIT);
    }
  }

  function lockApp() {
    clearTimeout(lockTimer);
    $('#login-password').value = '';
    showScreen('login-screen');
    showMessage('#login-message', 'Session verrouillée pour votre sécurité.', true);
  }

  function escapeIfActive() {
    if (!$('#main-screen').classList.contains('hidden')) {
      lastActivityAt = Date.now();
      clearTimeout(lockTimer);
      lockTimer = setTimeout(lockApp, INACTIVITY_LIMIT);
    }
  }

  async function compressPhoto(file) {
    if (!file || !file.type.startsWith('image/')) throw new Error('Sélectionnez un fichier image valide.');
    const image = await new Promise((resolve, reject) => {
      const imageElement = new Image();
      const objectUrl = URL.createObjectURL(file);
      imageElement.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(imageElement);
      };
      imageElement.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Cette image ne peut pas être ouverte.'));
      };
      imageElement.src = objectUrl;
    });
    const scale = Math.min(1, 400 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Le traitement de photo n’est pas disponible sur cet appareil.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(result => {
      if (result) resolve(result);
      else reject(new Error('La compression de la photo a échoué.'));
    }, 'image/jpeg', 0.7));
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Impossible de lire la photo compressée.'));
      reader.readAsDataURL(blob);
    });
  }

  async function handlePhotoInput(input, updatePreview) {
    const file = input.files && input.files[0];
    if (!file) return null;
    try {
      const data = await compressPhoto(file);
      updatePreview(data);
      return data;
    } catch (error) {
      showToast(error.message || 'Impossible de traiter cette photo.');
      input.value = '';
      return null;
    }
  }

  function updatePhotoPreview(data, imageSelector, placeholderSelector, removeSelector) {
    const image = $(imageSelector);
    const placeholder = $(placeholderSelector);
    image.classList.toggle('hidden', !data);
    placeholder.classList.toggle('hidden', Boolean(data));
    image.src = data || '';
    $(removeSelector).classList.toggle('hidden', !data);
  }

  function readInteger(input, label, allowZero = false) {
    const value = input.value.trim();
    if (value === '' || !/^\d+$/.test(value)) throw new Error(`${label} doit être un nombre entier.`);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < (allowZero ? 0 : 1)) {
      throw new Error(`${label} doit être ${allowZero ? 'positif ou égal à zéro' : 'supérieur à zéro'}.`);
    }
    return number;
  }

  async function saveProduct(product) {
    const transaction = db.transaction(PRODUCT_STORE, 'readwrite');
    transaction.objectStore(PRODUCT_STORE).put(product);
    await transactionDone(transaction);
    await loadData();
  }

  async function addMovement(product, type, quantity, salePrice, purchasePrice) {
    const transaction = db.transaction([PRODUCT_STORE, MOVEMENT_STORE], 'readwrite');
    const productStore = transaction.objectStore(PRODUCT_STORE);
    const movementStore = transaction.objectStore(MOVEMENT_STORE);
    const current = await requestResult(productStore.get(product.id));
    if (!current) {
      transaction.abort();
      throw new Error('Cet article n’existe plus. Actualisez la page et réessayez.');
    }
    if (type === 'out' && quantity > Number(current.quantity)) {
      transaction.abort();
      throw new Error(`Stock insuffisant : il reste ${Number(current.quantity) || 0} unité(s).`);
    }
    const previousPurchasePrice = Number(current.purchasePrice) > 0 ? Number(current.purchasePrice) : null;
    const purchaseUnitCost = type === 'out' && previousPurchasePrice !== null ? previousPurchasePrice : null;
    current.quantity = Number(current.quantity) + (type === 'in' ? quantity : -quantity);
    current.updatedAt = Date.now();
    if (type === 'in' && purchasePrice !== null) current.purchasePrice = purchasePrice;
    productStore.put(current);
    const movement = {
      productId: current.id,
      productName: current.name,
      type,
      quantity,
      unitPrice: type === 'out' ? salePrice : (purchasePrice === null ? null : purchasePrice),
      total: type === 'out' ? salePrice * quantity : (purchasePrice === null ? null : purchasePrice * quantity),
      ...(type === 'out' ? { purchaseUnitCost } : {}),
      ...(type === 'in' && purchasePrice !== null
        ? { previousPurchasePrice }
        : {}),
      date: Date.now()
    };
    movementStore.add(movement);
    await transactionDone(transaction);
    return movement;
  }

  async function cancelMovement(movementId) {
    const id = Number(movementId);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Ce mouvement ne peut pas être annulé.');
    const movement = movements.find(item => Number(item.id) === id);
    if (!movement) throw new Error('Ce mouvement n’existe plus. Actualisez la page puis réessayez.');

    const isSale = movement.type === 'out';
    const product = products.find(item => String(item.id) === String(movement.productId));
    const quantity = Number(movement.quantity);
    if (product && !isSale && quantity > Number(product.quantity || 0)) {
      throw new Error('Impossible d’annuler cet arrivage : le stock actuel est inférieur à la quantité à retirer.');
    }

    const effect = product
      ? isSale
        ? `Le stock de « ${product.name} » augmentera de ${quantity} unité(s).`
        : `Le stock de « ${product.name} » diminuera de ${quantity} unité(s).`
      : 'L’article a été supprimé : seul le mouvement de l’historique sera retiré.';
    const cannotRestoreOldPrice = !isSale
      && movement.unitPrice !== null
      && movement.unitPrice !== undefined
      && !Object.prototype.hasOwnProperty.call(movement, 'previousPurchasePrice');
    const priceNote = cannotRestoreOldPrice
      ? '\nLe prix d’achat de cet ancien mouvement ne peut pas être restauré automatiquement.'
      : !isSale && Object.prototype.hasOwnProperty.call(movement, 'previousPurchasePrice')
        ? '\nLe prix d’achat précédent sera restauré s’il n’a pas été modifié par un arrivage plus récent.'
        : '';
    if (!window.confirm(`Confirmer l’annulation de cette ${isSale ? 'vente' : 'entrée de stock'} de ${quantity} unité(s) ?\n${effect}${priceNote}`)) return false;

    const transaction = db.transaction([PRODUCT_STORE, MOVEMENT_STORE], 'readwrite');
    const completed = transactionDone(transaction);
    const productStore = transaction.objectStore(PRODUCT_STORE);
    const movementStore = transaction.objectStore(MOVEMENT_STORE);
    const savedMovement = await requestResult(movementStore.get(id));
    if (!savedMovement) {
      transaction.abort();
      await completed.catch(() => {});
      throw new Error('Ce mouvement a déjà été annulé. Actualisez la page.');
    }
    const current = await requestResult(productStore.get(savedMovement.productId));
    if (current) {
      const currentQuantity = Number(current.quantity) || 0;
      if (savedMovement.type === 'in' && Number(savedMovement.quantity) > currentQuantity) {
        transaction.abort();
        await completed.catch(() => {});
        throw new Error('Impossible d’annuler cet arrivage : le stock a changé et ne permet plus cette annulation.');
      }
      current.quantity = currentQuantity + (savedMovement.type === 'out'
        ? Number(savedMovement.quantity)
        : -Number(savedMovement.quantity));
      current.updatedAt = Date.now();

      const hasPreviousPrice = Object.prototype.hasOwnProperty.call(savedMovement, 'previousPurchasePrice');
      const savedMovements = hasPreviousPrice ? await requestResult(movementStore.getAll()) : [];
      const laterPriceUpdate = savedMovements.some(item =>
        Number(item.id) !== id
        && String(item.productId) === String(savedMovement.productId)
        && item.type === 'in'
        && (Number(item.date) > Number(savedMovement.date)
          || (Number(item.date) === Number(savedMovement.date) && Number(item.id) > Number(savedMovement.id)))
        && item.unitPrice !== null
        && item.unitPrice !== undefined);
      if (savedMovement.type === 'in'
        && hasPreviousPrice
        && !laterPriceUpdate
        && Number(current.purchasePrice || 0) === Number(savedMovement.unitPrice)) {
        if (savedMovement.previousPurchasePrice === null) delete current.purchasePrice;
        else current.purchasePrice = savedMovement.previousPurchasePrice;
      }
      productStore.put(current);
    }
    movementStore.delete(id);
    await completed;
    await loadData();
    return true;
  }

  function updateSaleSummary() {
    const product = products.find(item => String(item.id) === $('#movement-product').value);
    const salePrice = Number($('#sale-price').value) || 0;
    const quantity = Number($('#movement-quantity').value) || 0;
    $('#sale-total').textContent = formatMoney(salePrice * quantity);
    const warning = $('#loss-warning');
    if (product && Number(product.purchasePrice) > 0 && $('#sale-price').value !== '' && salePrice < Number(product.purchasePrice)) {
      const loss = Number(product.purchasePrice) - salePrice;
      warning.textContent = pricesHidden
        ? '⚠️ Prix inférieur au coût d’achat'
        : `⚠️ Attention : Prix inférieur au prix d'achat (Achat : ${formatMoney(product.purchasePrice)} — Perte de ${formatMoney(loss)}/unité).`;
      warning.classList.remove('hidden');
    } else {
      warning.textContent = '';
      warning.classList.add('hidden');
    }
  }

  function renderSaleCart() {
    const panel = $('#sale-cart-panel');
    panel.classList.toggle('hidden', movementType !== 'out');
    const lines = $('#sale-cart-list');
    lines.innerHTML = saleCart.map((item, index) => {
      const lineTotal = item.quantity * item.unitPrice;
      return `<article class="sale-cart-line">
        <div><strong>${escapeHTML(item.productName)}</strong><small>${item.quantity} × ${formatMoney(item.unitPrice)}</small></div>
        <strong>${formatMoney(lineTotal)}</strong>
        <button class="cart-remove-button" type="button" data-remove-cart-index="${index}" aria-label="Retirer ${escapeHTML(item.productName)} du panier">×</button>
      </article>`;
    }).join('');
    const totalQuantity = saleCart.reduce((sum, item) => sum + item.quantity, 0);
    $('#sale-cart-empty').classList.toggle('hidden', saleCart.length > 0);
    $('#sale-cart-count').textContent = `${saleCart.length} ligne(s) · ${totalQuantity} unité(s)`;
    $('#sale-cart-total').textContent = formatMoney(saleCart.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0));
    $('#complete-sale').disabled = saleCart.length === 0;
    $('#clear-sale-cart').disabled = saleCart.length === 0;
  }

  function addCurrentSaleToCart() {
    const product = products.find(item => String(item.id) === $('#movement-product').value);
    if (!product) throw new Error('Sélectionnez un article.');
    const quantity = readInteger($('#movement-quantity'), 'La quantité');
    const unitPrice = readInteger($('#sale-price'), 'Le prix de vente', true);
    const alreadySelected = saleCart
      .filter(item => String(item.productId) === String(product.id))
      .reduce((sum, item) => sum + item.quantity, 0);
    const requestedQuantity = alreadySelected + quantity;
    if (requestedQuantity > Number(product.quantity)) {
      throw new Error(`Stock insuffisant pour « ${product.name} » : ${Number(product.quantity) || 0} unité(s) disponible(s), ${alreadySelected} déjà dans le panier.`);
    }
    const existingLine = saleCart.find(item =>
      String(item.productId) === String(product.id) && item.unitPrice === unitPrice);
    if (existingLine) existingLine.quantity += quantity;
    else saleCart.push({ productId: product.id, productName: product.name, quantity, unitPrice });
    renderSaleCart();
    $('#movement-quantity').value = '';
    $('#sale-price').value = '';
    showMessage('#movement-message', '');
    updateSaleSummary();
    showToast(`${product.name} ajouté à la vente.`);
  }

  async function completeSale() {
    if (!saleCart.length) return;
    const saleId = makeId();
    const quantityByProduct = new Map();
    saleCart.forEach(item => {
      const key = String(item.productId);
      quantityByProduct.set(key, (quantityByProduct.get(key) || 0) + item.quantity);
    });
    const total = saleCart.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    const customerName = $('#sale-customer-name').value.trim();
    const confirmationLines = saleCart.map(item =>
      `• ${item.productName} : ${item.quantity} × ${formatMoney(item.unitPrice)} = ${formatMoney(item.quantity * item.unitPrice)}`);
    const customerConfirmation = customerName ? `Client : ${customerName}\n` : '';
    if (!window.confirm(`Confirmer cette vente de ${formatMoney(total)} ?\n${customerConfirmation}\n${confirmationLines.join('\n')}`)) return;

    const transaction = db.transaction([PRODUCT_STORE, MOVEMENT_STORE], 'readwrite');
    const completed = transactionDone(transaction);
    const productStore = transaction.objectStore(PRODUCT_STORE);
    const movementStore = transaction.objectStore(MOVEMENT_STORE);
    let currentProducts;
    try {
      currentProducts = await Promise.all(Array.from(quantityByProduct.keys(), id => requestResult(productStore.get(id))));
    } catch (error) {
      transaction.abort();
      await completed.catch(() => {});
      throw error;
    }
    const currentById = new Map(currentProducts.filter(Boolean).map(product => [String(product.id), product]));
    for (const [productId, requestedQuantity] of quantityByProduct) {
      const current = currentById.get(productId);
      if (!current) {
        transaction.abort();
        await completed.catch(() => {});
        throw new Error('Un article du panier n’existe plus. Actualisez la page puis réessayez.');
      }
      if (requestedQuantity > Number(current.quantity || 0)) {
        transaction.abort();
        await completed.catch(() => {});
        throw new Error(`Stock insuffisant pour « ${current.name} » : il reste ${Number(current.quantity) || 0} unité(s).`);
      }
      current.quantity = Number(current.quantity) - requestedQuantity;
      current.updatedAt = Date.now();
      productStore.put(current);
    }

    const date = Date.now();
    const movementsToSave = saleCart.map(item => {
      const current = currentById.get(String(item.productId));
      const purchaseUnitCost = Number(current.purchasePrice) > 0 ? Number(current.purchasePrice) : null;
      return {
        productId: current.id,
        productName: current.name,
        type: 'out',
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        total: item.quantity * item.unitPrice,
        purchaseUnitCost,
        ...(customerName ? { customerName } : {}),
        saleId,
        date
      };
    });
    try {
      await Promise.all(movementsToSave.map(movement => requestResult(movementStore.add(movement))));
      await completed;
    } catch (error) {
      await completed.catch(() => {});
      throw error;
    }
    saleCart = [];
    renderSaleCart();
    await loadData();
    $('#movement-quantity').value = '';
    $('#sale-price').value = '';
    $('#sale-customer-name').value = '';
    showMessage('#movement-message', '');
    showToast(`Vente validée : ${formatMoney(total)}.`, () => openWhatsAppReceipt({ saleId, date }));
  }

  function openCategoryDialog(selectId) {
    categoryTargetSelectId = selectId;
    $('#category-name').value = '';
    showMessage('#category-message', '');
    $('#category-dialog').showModal();
    $('#category-name').focus();
  }

  function setMovementType(type) {
    movementType = type;
    $('#type-in').classList.toggle('is-active', type === 'in');
    $('#type-out').classList.toggle('is-active', type === 'out');
    $('#sale-fields').classList.toggle('hidden', type !== 'out');
    $('#arrival-fields').classList.toggle('hidden', type !== 'in');
    $('#validate-movement').innerHTML = type === 'in'
      ? 'Valider l’arrivage <span aria-hidden="true">→</span>'
      : 'Ajouter à la vente <span aria-hidden="true">＋</span>';
    $('#movement-quantity').value = '';
    showMessage('#movement-message', '');
    renderSelectedProduct();
    renderSaleCart();
    updateSaleSummary();
  }

  async function backupObject() {
    return {
      application: 'ElectroStock',
      version: 1,
      exportedAt: new Date().toISOString(),
      shopName: storage.get('electrostock_shop_name', 'ElectroStock'),
      customCategories: getCustomCategories(),
      products: await readAll(PRODUCT_STORE),
      movements: await readAll(MOVEMENT_STORE)
    };
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    try {
      document.body.append(link);
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  async function exportBackup() {
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const fileName = `electrostock-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`;
    let pickerHandle = null;
    if (!isMobile && typeof window.showSaveFilePicker === 'function') {
      try {
        pickerHandle = await window.showSaveFilePicker({
          suggestedName: fileName,
          types: [{ description: 'Sauvegarde ElectroStock', accept: { 'application/json': ['.json'] } }]
        });
      } catch (error) {
        if (error.name === 'AbortError') return;
        console.warn('Sélecteur de fichier non disponible, téléchargement classique utilisé.', error);
      }
    }
    const backup = await backupObject();
    const jsonString = JSON.stringify(backup, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });

    if (isMobile) {
      const file = new File([jsonString], fileName, { type: 'application/json' });
      let canShareFile = false;
      if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
        try {
          canShareFile = navigator.canShare({ files: [file] });
        } catch (error) {
          console.warn('Partage de fichier indisponible, téléchargement classique utilisé.', error);
        }
      }
      if (canShareFile) {
        try {
          await navigator.share({ files: [file], title: 'Sauvegarde ElectroStock' });
        } catch (error) {
          if (error.name === 'AbortError') return;
          console.warn('Partage de fichier impossible, téléchargement classique utilisé.', error);
          triggerDownload(blob, fileName);
        }
      } else triggerDownload(blob, fileName);
    } else if (pickerHandle) {
      try {
        const writable = await pickerHandle.createWritable();
        await writable.write(blob);
        await writable.close();
      } catch (error) {
        if (error.name === 'AbortError') return;
        console.warn('Enregistrement natif impossible, téléchargement classique utilisé.', error);
        triggerDownload(blob, fileName);
      }
    } else {
      triggerDownload(blob, fileName);
    }
    storage.set('electrostock_last_backup', String(Date.now()));
    storage.set('electrostock_backup_dismissed', 'false');
    updateBackupReminder();
    showToast('Sauvegarde exportée avec succès.');
  }

  function isValidProduct(product) {
    return product && typeof product.name === 'string' && product.name.trim() &&
      Number.isSafeInteger(Number(product.quantity)) && Number(product.quantity) >= 0 &&
      Number.isFinite(Number(product.purchasePrice || 0)) && Number(product.purchasePrice || 0) >= 0 &&
      (!product.category || (typeof product.category === 'string' && product.category.trim().length <= 40)) &&
      (!product.photo || (typeof product.photo === 'string' && product.photo.startsWith('data:image/jpeg;base64,')));
  }

  function normalizeImportedProduct(product) {
    return {
      id: typeof product.id === 'string' || typeof product.id === 'number' ? product.id : makeId(),
      name: product.name.trim(),
      model: typeof product.model === 'string' ? product.model : '',
      category: productCategory(product),
      location: typeof product.location === 'string' ? product.location : '',
      quantity: Number(product.quantity),
      purchasePrice: Number(product.purchasePrice) || 0,
      photo: product.photo || null,
      createdAt: Number(product.createdAt) || Date.now(),
      updatedAt: Number(product.updatedAt) || Date.now()
    };
  }

  function normalizeImportedMovement(movement) {
    if (!movement || !['in', 'out'].includes(movement.type) || !Number.isSafeInteger(Number(movement.quantity)) || Number(movement.quantity) < 1) return null;
    const hasPreviousPrice = Object.prototype.hasOwnProperty.call(movement, 'previousPurchasePrice');
    const previousPurchasePrice = movement.previousPurchasePrice === null ? null : Number(movement.previousPurchasePrice);
    if (hasPreviousPrice && previousPurchasePrice !== null
      && (!Number.isSafeInteger(previousPurchasePrice) || previousPurchasePrice < 0)) return null;
    const hasPurchaseUnitCost = Object.prototype.hasOwnProperty.call(movement, 'purchaseUnitCost');
    const purchaseUnitCost = movement.purchaseUnitCost === null ? null : Number(movement.purchaseUnitCost);
    if (hasPurchaseUnitCost && purchaseUnitCost !== null
      && (!Number.isSafeInteger(purchaseUnitCost) || purchaseUnitCost < 0)) return null;
    if (Object.prototype.hasOwnProperty.call(movement, 'customerName')
      && (typeof movement.customerName !== 'string' || movement.customerName.length > 60)) return null;
    if (Object.prototype.hasOwnProperty.call(movement, 'saleId')
      && (typeof movement.saleId !== 'string' || !movement.saleId.trim() || movement.saleId.length > 100)) return null;
    return {
      ...(Number.isSafeInteger(Number(movement.id)) ? { id: Number(movement.id) } : {}),
      productId: movement.productId,
      productName: typeof movement.productName === 'string' ? movement.productName : 'Article',
      type: movement.type,
      quantity: Number(movement.quantity),
      unitPrice: movement.unitPrice !== null && Number.isFinite(Number(movement.unitPrice)) ? Number(movement.unitPrice) : null,
      total: movement.total !== null && Number.isFinite(Number(movement.total)) ? Number(movement.total) : null,
      ...(hasPurchaseUnitCost ? { purchaseUnitCost } : {}),
      ...(typeof movement.customerName === 'string' && movement.customerName.trim()
        ? { customerName: movement.customerName.trim() }
        : {}),
      ...(typeof movement.saleId === 'string' ? { saleId: movement.saleId } : {}),
      ...(hasPreviousPrice ? { previousPurchasePrice } : {}),
      date: Number(movement.date) || Date.now()
    };
  }

  function makeId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return `item-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async function readBackupFile(file) {
    if (typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('Impossible de lire le fichier de sauvegarde.'));
      reader.onabort = () => reject(new Error('La lecture du fichier de sauvegarde a été interrompue.'));
      reader.readAsText(file);
    });
  }

  async function importBackup(file) {
    let parsed;
    try {
      parsed = JSON.parse(await readBackupFile(file));
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('Le fichier de sauvegarde n’est pas un JSON valide.');
      throw error;
    }
    if (!parsed || parsed.application !== 'ElectroStock' || !Array.isArray(parsed.products) || !Array.isArray(parsed.movements)) {
      throw new Error('Ce fichier n’est pas une sauvegarde ElectroStock valide.');
    }
    if (!parsed.products.every(isValidProduct)) throw new Error('La sauvegarde contient un article invalide ou une photo non prise en charge.');
    const nextProducts = parsed.products.map(normalizeImportedProduct);
    const productIds = new Set(nextProducts.map(product => String(product.id)));
    if (productIds.size !== nextProducts.length) throw new Error('La sauvegarde contient des identifiants d’articles en double.');
    const nextMovements = parsed.movements.map(normalizeImportedMovement);
    if (nextMovements.some(movement => !movement)) throw new Error('La sauvegarde contient un mouvement invalide.');
    const movementIds = nextMovements.filter(movement => movement.id !== undefined).map(movement => movement.id);
    if (new Set(movementIds).size !== movementIds.length) throw new Error('La sauvegarde contient des identifiants de mouvements en double.');
    if (!window.confirm(`Remplacer l’inventaire actuel (${products.length} article(s)) par ${nextProducts.length} article(s) de cette sauvegarde ?`)) return;
    const importedCategories = [
      ...(Array.isArray(parsed.customCategories) ? parsed.customCategories : []),
      ...nextProducts.map(product => product.category)
    ];
    saveCustomCategories(importedCategories);
    const transaction = db.transaction([PRODUCT_STORE, MOVEMENT_STORE], 'readwrite');
    const productStore = transaction.objectStore(PRODUCT_STORE);
    const movementStore = transaction.objectStore(MOVEMENT_STORE);
    productStore.clear();
    movementStore.clear();
    nextProducts.forEach(product => productStore.put(product));
    nextMovements.forEach(movement => movementStore.put(movement));
    await transactionDone(transaction);
    if (typeof parsed.shopName === 'string' && parsed.shopName.trim()) {
      storage.set('electrostock_shop_name', parsed.shopName.trim().slice(0, 60));
      $('#header-shop-name').textContent = parsed.shopName.trim().slice(0, 60);
    }
    await loadData();
    showToast('Sauvegarde restaurée avec succès.');
  }

  function openEditDialog(product) {
    currentEditId = product.id;
    editPhotoData = product.photo || null;
    $('#edit-name').value = product.name;
    $('#edit-category').value = productCategory(product);
    $('#edit-location').value = product.location || '';
    $('#edit-cost').value = product.purchasePrice > 0 ? String(product.purchasePrice) : '';
    $('#edit-photo').value = '';
    showMessage('#edit-message', '');
    updatePhotoPreview(editPhotoData, '#edit-photo-preview', '#edit-photo-placeholder', '#remove-edit-photo');
    $('#edit-dialog').showModal();
  }

  async function deleteProduct(id) {
    const product = products.find(item => String(item.id) === String(id));
    if (!product || !window.confirm(`Supprimer « ${product.name} » de l’inventaire ? Les mouvements déjà enregistrés seront conservés.`)) return;
    const transaction = db.transaction(PRODUCT_STORE, 'readwrite');
    transaction.objectStore(PRODUCT_STORE).delete(product.id);
    await transactionDone(transaction);
    await loadData();
    showToast('Article supprimé.');
  }

  async function initializeApplication() {
    $('#device-code').textContent = getDeviceCode();
    $('#today-label').textContent = formatDate(Date.now(), false);
    pricesHidden = storage.get('electrostock_prices_hidden') === 'true';
    updateCounterModeButton();
    const appConfigReady = navigator.storage && navigator.storage.persist
      ? navigator.storage.persist().catch(error => console.warn('Le stockage persistant n’a pas pu être demandé.', error))
      : Promise.resolve(false);
    await appConfigReady;
    db = await openDatabase();
    const activated = storage.get('electrostock_activated') === 'true';
    const savedLicense = storage.get('electrostock_license');
    const username = storage.get('electrostock_username');
    let licenseValid = false;
    let licenseVerificationError = null;
    if (activated && savedLicense) {
      try {
        licenseValid = await verifyLicense(savedLicense, getDeviceCode());
      } catch (error) {
        licenseVerificationError = error;
        console.error('La licence enregistrée n’a pas pu être vérifiée.', error);
      }
    }
    if (!licenseValid) {
      showScreen('activation-screen');
      if (activated && !savedLicense) {
        showMessage('#activation-message', 'Cette installation utilise une ancienne clé. Saisissez une nouvelle clé signée pour continuer ; vos données restent conservées.');
      } else if (licenseVerificationError) {
        showMessage('#activation-message', licenseVerificationError.message || 'La vérification de la licence a échoué.');
      } else if (activated) {
        showMessage('#activation-message', 'La licence enregistrée est invalide ou liée à un autre appareil. Saisissez une clé signée valide.');
      }
      return;
    }
    if (!username) {
      showScreen('setup-screen');
      return;
    }
    $('#login-shop-name').textContent = `Connectez-vous pour accéder à ${storage.get('electrostock_shop_name', 'votre boutique')}.`;
    showScreen('login-screen');
  }

  $('#activation-form').addEventListener('submit', async event => {
    event.preventDefault();
    const submitButton = $('#activation-form button[type="submit"]');
    submitButton.disabled = true;
    try {
      const valid = await verifyLicense($('#license-key').value, getDeviceCode());
      if (!valid) {
        showMessage('#activation-message', 'Clé invalide ou liée à un autre appareil. Vérifiez la clé envoyée par votre vendeur.');
        return;
      }
      storage.set('electrostock_license', $('#license-key').value.replace(/\s+/g, ''));
      storage.set('electrostock_activated', 'true');
      showMessage('#activation-message', '');
      const username = storage.get('electrostock_username');
      if (username) {
        $('#login-shop-name').textContent = `Connectez-vous pour accéder à ${storage.get('electrostock_shop_name', 'votre boutique')}.`;
        showScreen('login-screen');
      } else {
        showScreen('setup-screen');
      }
    } catch (error) {
      console.error('La vérification de la licence a échoué.', error);
      showMessage('#activation-message', error.message || 'Impossible de vérifier cette licence hors ligne.');
    } finally {
      submitButton.disabled = false;
    }
  });

  $('#copy-device-code').addEventListener('click', async () => {
    const code = getDeviceCode();
    try {
      await navigator.clipboard.writeText(code);
      showToast('Code appareil copié.');
    } catch (error) {
      const helper = document.createElement('textarea');
      helper.value = code;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.append(helper);
      helper.select();
      const copied = document.execCommand('copy');
      helper.remove();
      if (copied) showToast('Code appareil copié.');
      else showToast(`Votre code appareil : ${code}`);
    }
  });

  function handleSellerTrigger() {
    const now = Date.now();
    sellerClicks = sellerClicks.filter(time => now - time < 3500);
    sellerClicks.push(now);
    if (sellerClicks.length >= 7) {
      sellerClicks = [];
      $('#seller-master').value = '';
      $('#seller-device').value = '';
      $('#seller-private-key').value = '';
      $('#seller-key-area').classList.add('hidden');
      $('#generated-license').value = '';
      $('#seller-message').textContent = '';
      $('#seller-dialog').showModal();
    }
  }

  $('#activation-logo').addEventListener('click', handleSellerTrigger);
  $('#activation-title').addEventListener('click', handleSellerTrigger);

  $('#seller-unlock').addEventListener('click', () => {
    if ($('#seller-master').value === '1975') {
      $('#seller-key-area').classList.remove('hidden');
      $('#seller-message').textContent = '';
      $('#seller-device').focus();
    } else showMessage('#seller-message', 'Code maître incorrect.');
  });

  $('#seller-form').addEventListener('submit', event => event.preventDefault());

  async function updateGeneratedLicense() {
    const request = ++sellerSigningRequest;
    const deviceCode = $('#seller-device').value.trim().toUpperCase();
    if (!/^ELEC-\d{4}$/.test(deviceCode)) {
      $('#generated-license').value = '';
      return;
    }
    if (!sellerPrivateKey) {
      $('#generated-license').value = '';
      return;
    }

    try {
      const signature = await crypto.subtle.sign(
        { name: 'RSASSA-PKCS1-v1_5' },
        sellerPrivateKey,
        new TextEncoder().encode(licenseMessage(deviceCode))
      );
      const license = `ES1-${bytesToBase64Url(new Uint8Array(signature))}`;
      const matchesThisApp = await verifyLicense(license, deviceCode);
      if (request !== sellerSigningRequest) return;
      if (!matchesThisApp) {
        $('#generated-license').value = '';
        showMessage('#seller-message', 'Ce fichier privé ne correspond pas à la clé publique de cette application.');
        return;
      }
      $('#generated-license').value = license;
      showMessage('#seller-message', '');
    } catch (error) {
      if (request !== sellerSigningRequest) return;
      console.error('La licence hors ligne n’a pas pu être signée.', error);
      $('#generated-license').value = '';
      showMessage('#seller-message', 'Impossible de signer la licence avec ce fichier privé.');
    }
  }

  $('#seller-device').addEventListener('input', () => {
    updateGeneratedLicense().catch(error => {
      console.error('La mise à jour de la clé vendeur a échoué.', error);
      showMessage('#seller-message', 'La génération de la licence a échoué.');
    });
  });

  $('#seller-private-key').addEventListener('change', async event => {
    const input = event.currentTarget;
    const request = ++sellerKeyLoadRequest;
    const file = input.files && input.files[0];
    sellerPrivateKey = null;
    sellerSigningRequest += 1;
    $('#generated-license').value = '';
    if (!file) return;
    try {
      const jwk = JSON.parse(await readBackupFile(file));
      if (!jwk || jwk.kty !== 'RSA' || jwk.alg !== 'RS256' || typeof jwk.d !== 'string') {
        throw new Error('Le fichier sélectionné n’est pas une clé privée RSA ElectroStock.');
      }
      const importedKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['sign']
      );
      if (request !== sellerKeyLoadRequest || !$('#seller-dialog').open) return;
      sellerPrivateKey = importedKey;
      showMessage('#seller-message', 'Clé vendeur chargée temporairement dans cette page.', true);
      await updateGeneratedLicense();
    } catch (error) {
      if (request !== sellerKeyLoadRequest) return;
      sellerPrivateKey = null;
      console.error('Le fichier de clé privée n’a pas pu être chargé.', error);
      showMessage('#seller-message', error.message || 'Fichier de clé privée invalide.');
    } finally {
      input.value = '';
    }
  });

  $('#copy-generated-key').addEventListener('click', async () => {
    const value = $('#generated-license').value;
    if (!/^ES1-[A-Za-z0-9_-]+$/.test(value)) return;
    try {
      await navigator.clipboard.writeText(value);
      showMessage('#seller-message', 'Clé copiée.', true);
    } catch (error) {
      showMessage('#seller-message', `Clé à transmettre : ${value}`, true);
    }
  });

  $$('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
  $('#seller-dialog').addEventListener('close', () => {
    sellerPrivateKey = null;
    sellerKeyLoadRequest += 1;
    sellerSigningRequest += 1;
    $('#seller-private-key').value = '';
    $('#seller-device').value = '';
    $('#generated-license').value = '';
  });
  $$('[data-add-category]').forEach(button => button.addEventListener('click', () => {
    const select = button.closest('.category-select-row').querySelector('select');
    openCategoryDialog(select.id);
  }));
  $('#category-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('#category-name').value.trim();
    if (!name) return showMessage('#category-message', 'Saisissez un nom de catégorie.');
    if (name.length > 40) return showMessage('#category-message', 'La catégorie ne peut pas dépasser 40 caractères.');
    const duplicate = [...PRODUCT_CATEGORIES, ...getCustomCategories()]
      .some(category => category.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr'));
    if (duplicate) return showMessage('#category-message', 'Cette catégorie existe déjà.');
    const customCategories = getCustomCategories();
    if (customCategories.length >= 100) return showMessage('#category-message', 'La limite de 100 catégories personnalisées est atteinte.');
    try {
      saveCustomCategories([...customCategories, name]);
      refreshCategoryOptions(categoryTargetSelectId, name);
      $('#category-dialog').close();
      showToast(`Catégorie « ${name} » créée.`);
    } catch (error) {
      showMessage('#category-message', error.message || 'Impossible d’enregistrer cette catégorie.');
    }
  });

  $('#setup-form').addEventListener('submit', async event => {
    event.preventDefault();
    const username = $('#setup-username').value.trim();
    const password = $('#setup-password').value;
    const confirmation = $('#setup-confirm').value;
    if (!username) return showMessage('#setup-message', 'Saisissez un identifiant.');
    if (password.length < 4) return showMessage('#setup-message', 'Le mot de passe doit contenir au moins 4 caractères.');
    if (password !== confirmation) return showMessage('#setup-message', 'Les mots de passe ne correspondent pas.');
    try {
      const recoveryCode = `SEC-${Math.floor(Math.random() * 9000) + 1000}`;
      const passwordHash = await sha256(password);
      const recoveryHash = await sha256(recoveryCode.toUpperCase());
      storage.set('electrostock_shop_name', $('#shop-name').value.trim() || 'ElectroStock');
      storage.set('electrostock_username', username);
      storage.set('electrostock_password_hash', passwordHash);
      storage.set('electrostock_recovery_hash', recoveryHash);
      $('#new-recovery-code').textContent = recoveryCode;
      $('#login-username').value = username;
      $('#setup-password').value = '';
      $('#setup-confirm').value = '';
      showScreen('recovery-code-screen');
    } catch (error) {
      showMessage('#setup-message', error.message || 'Impossible de créer le compte.');
    }
  });

  $('#copy-recovery-code').addEventListener('click', async () => {
    const code = $('#new-recovery-code').textContent;
    try {
      await navigator.clipboard.writeText(code);
      showToast('Code de secours copié.');
    } catch (error) {
      const helper = document.createElement('textarea');
      helper.value = code;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.append(helper);
      helper.select();
      const copied = document.execCommand('copy');
      helper.remove();
      showToast(copied ? 'Code de secours copié.' : 'Copie indisponible : notez le code affiché.');
    }
  });

  $('#acknowledge-recovery').addEventListener('click', () => {
    $('#header-shop-name').textContent = storage.get('electrostock_shop_name', 'ElectroStock');
    $('#login-shop-name').textContent = `Connectez-vous pour accéder à ${storage.get('electrostock_shop_name', 'votre boutique')}.`;
    showScreen('main-screen');
    loadData().catch(error => showToast(error.message || 'Erreur de chargement.'));
    switchTab('stock');
  });

  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const username = $('#login-username').value.trim();
    const password = $('#login-password').value;
    try {
      const [savedUsername, savedHash, enteredHash] = [
        storage.get('electrostock_username'),
        storage.get('electrostock_password_hash'),
        await sha256(password)
      ];
      if (username.toLocaleLowerCase('fr') !== savedUsername.toLocaleLowerCase('fr') || enteredHash !== savedHash) {
        showMessage('#login-message', 'Identifiant ou mot de passe incorrect.');
        return;
      }
      $('#login-password').value = '';
      $('#header-shop-name').textContent = storage.get('electrostock_shop_name', 'ElectroStock');
      showMessage('#login-message', '');
      showScreen('main-screen');
      await loadData();
      switchTab('stock');
    } catch (error) {
      showMessage('#login-message', error.message || 'La connexion a échoué.');
    }
  });

  $('#forgot-password').addEventListener('click', () => {
    showMessage('#recovery-message', '');
    $('#recovery-code').value = '';
    $('#recovery-password').value = '';
    $('#recovery-confirm').value = '';
    showScreen('recovery-screen');
  });
  $('#back-to-login').addEventListener('click', () => showScreen('login-screen'));

  $('#recovery-form').addEventListener('submit', async event => {
    event.preventDefault();
    const code = $('#recovery-code').value.toUpperCase().replace(/\s+/g, '');
    const password = $('#recovery-password').value;
    if (password.length < 4) return showMessage('#recovery-message', 'Le mot de passe doit contenir au moins 4 caractères.');
    if (password !== $('#recovery-confirm').value) return showMessage('#recovery-message', 'Les mots de passe ne correspondent pas.');
    try {
      if (await sha256(code) !== storage.get('electrostock_recovery_hash')) {
        showMessage('#recovery-message', 'Code de secours incorrect.');
        return;
      }
      const passwordHash = await sha256(password);
      storage.set('electrostock_password_hash', passwordHash);
      $('#login-username').value = storage.get('electrostock_username');
      $('#login-password').value = '';
      showMessage('#login-message', 'Mot de passe réinitialisé avec succès. Connectez-vous avec votre nouveau mot de passe.', true);
      showScreen('login-screen');
      $('#recovery-password').value = '';
      $('#recovery-confirm').value = '';
      $('#recovery-code').value = '';
    } catch (error) {
      showMessage('#recovery-message', error.message || 'La réinitialisation a échoué.');
    }
  });

  $$('.password-toggle').forEach(button => button.addEventListener('click', () => {
    const input = $(`#${button.dataset.togglePassword}`);
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    button.textContent = visible ? 'Masquer' : 'Afficher';
    button.setAttribute('aria-label', visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
  }));

  $('#lock-button').addEventListener('click', lockApp);
  $('#counter-mode-toggle').addEventListener('click', () => {
    try {
      setPricesHidden(!pricesHidden);
    } catch (error) {
      showToast(error.message || 'Impossible de modifier le mode Comptoir.');
    }
  });
  $$('.nav-item').forEach(button => button.addEventListener('click', () => switchTab(button.dataset.tab)));
  $$('[data-go-tab]').forEach(button => button.addEventListener('click', () => switchTab(button.dataset.goTab)));
  $('#stock-search').addEventListener('input', renderProducts);
  $('#low-stock-toggle').addEventListener('click', () => {
    lowStockOnly = !lowStockOnly;
    renderProducts();
  });
  $('#movement-list').addEventListener('click', event => {
    const button = event.target.closest('[data-receipt-id]');
    if (button) {
      const movement = movements.find(item => String(item.id) === button.dataset.receiptId);
      if (movement) openWhatsAppReceipt(movement);
      return;
    }
    const cancelButton = event.target.closest('[data-cancel-movement]');
    if (!cancelButton) return;
    cancelButton.disabled = true;
    cancelMovement(cancelButton.dataset.cancelMovement)
      .then(cancelled => {
        if (cancelled) showToast('Mouvement annulé et stock mis à jour.');
      })
      .catch(error => showToast(error.message || 'Impossible d’annuler ce mouvement.'))
      .finally(() => {
        if (cancelButton.isConnected) cancelButton.disabled = false;
      });
  });
  $('#sale-cart-list').addEventListener('click', event => {
    const button = event.target.closest('[data-remove-cart-index]');
    if (!button) return;
    saleCart.splice(Number(button.dataset.removeCartIndex), 1);
    renderSaleCart();
  });
  $('#clear-sale-cart').addEventListener('click', () => {
    saleCart = [];
    renderSaleCart();
    showMessage('#movement-message', '');
  });
  $('#complete-sale').addEventListener('click', () => {
    completeSale().catch(error => showMessage('#movement-message', error.message || 'Impossible de valider cette vente.'));
  });
  $('#product-list').addEventListener('click', async event => {
    const button = event.target.closest('[data-action]');
    const card = event.target.closest('[data-product-id]');
    if (!button || !card) return;
    const product = products.find(item => String(item.id) === card.dataset.productId);
    if (!product) return;
    try {
      if (button.dataset.action === 'edit') openEditDialog(product);
      else if (button.dataset.action === 'delete') await deleteProduct(product.id);
      else if (button.dataset.action === 'movement') {
        $('#movement-product').value = String(product.id);
        setMovementType('in');
        switchTab('movement');
      }
    } catch (error) {
      showToast(error.message || 'Une erreur est survenue.');
    }
  });

  $('#new-photo').addEventListener('change', async event => {
    newPhotoData = await handlePhotoInput(event.currentTarget, data => updatePhotoPreview(data, '#new-photo-preview', '#new-photo-placeholder', '#remove-new-photo'));
  });
  $('#remove-new-photo').addEventListener('click', () => {
    newPhotoData = null;
    $('#new-photo').value = '';
    updatePhotoPreview(null, '#new-photo-preview', '#new-photo-placeholder', '#remove-new-photo');
  });
  $('#product-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const name = $('#product-name').value.trim();
      const quantity = readInteger($('#product-quantity'), 'Le stock initial', true);
      const costValue = $('#product-cost').value.trim();
      const purchasePrice = costValue === '' ? 0 : readInteger($('#product-cost'), 'Le prix d’achat', true);
      if (!name) throw new Error('Le nom de l’article est obligatoire.');
      const product = {
        id: makeId(),
        name,
        model: '',
        category: productCategory({ category: $('#product-category').value }),
        location: $('#product-location').value.trim(),
        quantity,
        purchasePrice,
        photo: newPhotoData,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      await saveProduct(product);
      if (quantity > 0) {
        const transaction = db.transaction(MOVEMENT_STORE, 'readwrite');
        transaction.objectStore(MOVEMENT_STORE).add({
          productId: product.id, productName: product.name, type: 'in', quantity,
          unitPrice: purchasePrice || null, total: purchasePrice > 0 ? purchasePrice * quantity : null,
          ...(purchasePrice > 0 ? { previousPurchasePrice: null } : {}),
          date: Date.now()
        });
        await transactionDone(transaction);
        await loadData();
      }
      form.reset();
      newPhotoData = null;
      updatePhotoPreview(null, '#new-photo-preview', '#new-photo-placeholder', '#remove-new-photo');
      showMessage('#product-message', '');
      showToast('Article ajouté à votre inventaire.');
      switchTab('stock');
    } catch (error) {
      showMessage('#product-message', error.message || 'Impossible d’enregistrer cet article.');
    }
  });

  $('#edit-photo').addEventListener('change', async event => {
    editPhotoData = await handlePhotoInput(event.currentTarget, data => updatePhotoPreview(data, '#edit-photo-preview', '#edit-photo-placeholder', '#remove-edit-photo'));
  });
  $('#remove-edit-photo').addEventListener('click', () => {
    editPhotoData = null;
    $('#edit-photo').value = '';
    updatePhotoPreview(null, '#edit-photo-preview', '#edit-photo-placeholder', '#remove-edit-photo');
  });
  $('#edit-form').addEventListener('submit', async event => {
    event.preventDefault();
    const product = products.find(item => String(item.id) === String(currentEditId));
    if (!product) return showMessage('#edit-message', 'Cet article n’existe plus.');
    try {
      const costValue = $('#edit-cost').value.trim();
      product.name = $('#edit-name').value.trim();
      if (!product.name) throw new Error('Le nom de l’article est obligatoire.');
      product.category = productCategory({ category: $('#edit-category').value });
      product.location = $('#edit-location').value.trim();
      product.purchasePrice = costValue === '' ? 0 : readInteger($('#edit-cost'), 'Le prix d’achat', true);
      product.photo = editPhotoData;
      product.updatedAt = Date.now();
      await saveProduct(product);
      $('#edit-dialog').close();
      showToast('Article mis à jour.');
    } catch (error) {
      showMessage('#edit-message', error.message || 'Impossible de modifier cet article.');
    }
  });

  $('#movement-product-search').addEventListener('input', () => renderMovementProductSelect());
  $('#movement-product').addEventListener('change', renderSelectedProduct);
  $('#type-in').addEventListener('click', () => setMovementType('in'));
  $('#type-out').addEventListener('click', () => setMovementType('out'));
  $$('[data-add-quantity]').forEach(button => button.addEventListener('click', () => {
    const input = $('#movement-quantity');
    input.value = String((Number(input.value) || 0) + Number(button.dataset.addQuantity));
    updateSaleSummary();
  }));
  $('#movement-quantity').addEventListener('input', updateSaleSummary);
  $('#sale-price').addEventListener('input', updateSaleSummary);
  $('#movement-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const product = products.find(item => String(item.id) === $('#movement-product').value);
      if (!product) throw new Error('Sélectionnez un article.');
      const quantity = readInteger($('#movement-quantity'), 'La quantité');
      let purchasePrice = null;
      if (movementType === 'out') {
        addCurrentSaleToCart();
        return;
      } else {
        const priceValue = $('#arrival-price').value.trim();
        if (priceValue !== '') purchasePrice = readInteger($('#arrival-price'), 'Le prix d’achat', true);
      }
      const savedMovement = await addMovement(product, movementType, quantity, salePrice, purchasePrice);
      await loadData();
      $('#movement-quantity').value = '';
      if (movementType === 'out') $('#sale-price').value = '';
      showMessage('#movement-message', '');
      if (movementType === 'out') showToast('Vente enregistrée.', () => openWhatsAppReceipt(savedMovement));
      else showToast('Arrivage enregistré.');
    } catch (error) {
      showMessage('#movement-message', error.message || 'Impossible d’enregistrer le mouvement.');
    }
  });

  $('#export-button').addEventListener('click', () => exportBackup().catch(error => showToast(error.message || 'La sauvegarde a échoué.')));
  $('#reminder-export').addEventListener('click', () => exportBackup().catch(error => showToast(error.message || 'La sauvegarde a échoué.')));
  $('#dismiss-reminder').addEventListener('click', () => {
    storage.set('electrostock_backup_dismissed', 'true');
    updateBackupReminder();
  });
  $('#import-button').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', async event => {
    const input = event.currentTarget;
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      await importBackup(file);
    } catch (error) {
      showToast(error.message || 'Impossible de restaurer cette sauvegarde.');
    } finally {
      input.value = '';
    }
  });

  ['pointerdown', 'keydown', 'touchstart'].forEach(eventName => document.addEventListener(eventName, escapeIfActive, { passive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('#main-screen').classList.contains('hidden')) {
      const remaining = INACTIVITY_LIMIT - (Date.now() - lastActivityAt);
      if (remaining <= 0) lockApp();
      else {
        clearTimeout(lockTimer);
        lockTimer = setTimeout(lockApp, remaining);
      }
    }
  });
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !$('#main-screen').classList.contains('hidden')) {
      event.preventDefault();
      switchTab('stock');
      $('#stock-search').focus();
    }
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(error => {
      console.error('Le service worker n’a pas pu être enregistré.', error);
      showToast('Le mode hors ligne n’a pas pu être initialisé.');
    }));
  }

  initializeApplication().catch(error => {
    console.error('Échec de démarrage d’ElectroStock.', error);
    document.body.innerHTML = `<main class="startup-error"><h1>ElectroStock n’a pas pu démarrer</h1><p>${escapeHTML(error.message || 'Une erreur inattendue est survenue.')}</p><button type="button" onclick="location.reload()">Réessayer</button></main>`;
  });
})();