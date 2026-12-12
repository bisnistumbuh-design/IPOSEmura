import type {
  CartItem,
  CustomerDiscountRule,
  CustomerRecord,
  DiscountCodeRecord,
  ProductItem,
} from '../types/emura';

export interface CustomerDiscountResult {
  ruleAppliedName: string;
  tierDiscountAmount: number;
  customDiscountAmount: number;
  totalCustomerDiscount: number;
}

export interface PromoCodeDiscountResult {
  valid: boolean;
  promo: DiscountCodeRecord | null;
  discountAmount: number;
  eligibleSubtotal: number;
  matchedProductNames: string[];
  reason: string;
}

export interface SplitPaymentInput {
  grandTotal: number;
  cashTendered: number;
  qrisAmount: number;
  transferAmount: number;
  isUnpaidMode: boolean;
}

export interface SplitPaymentResult {
  grandTotal: number;
  cashAllocated: number;
  qrisAllocated: number;
  transferAllocated: number;
  changeDue: number;
  totalAllocated: number;
  receivableAmount: number;
  shortfallAmount: number;
  isSettled: boolean;
}

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function getCartLineUnitPrice(line: CartItem): number {
  return Math.max(0, line.customSellingPrice ?? line.product.sellingPrice);
}

export function getCartLinePurchasePrice(line: CartItem): number {
  return Math.max(0, line.customPurchasePrice ?? line.product.purchasePrice);
}

export function getCartLineName(line: CartItem): string {
  return (line.customItemName ?? '').trim() || line.product.name;
}

export function calculateCartSummary(items: CartItem[]): {
  lineCount: number;
  totalQty: number;
  subtotal: number;
  discountTotal: number;
  grandTotal: number;
} {
  let totalQty = 0;
  let subtotal = 0;
  let discountTotal = 0;

  for (const line of items) {
    const safeQty = Math.max(0, line.qty);
    const unitPrice = getCartLineUnitPrice(line);
    const unitDiscount = Math.min(unitPrice, Math.max(0, line.discountPerUnit));
    totalQty += safeQty;
    subtotal += unitPrice * safeQty;
    discountTotal += unitDiscount * safeQty;
  }

  const roundedSubtotal = roundCurrency(subtotal);
  const roundedDiscount = roundCurrency(discountTotal);
  const grandTotal = roundCurrency(Math.max(0, roundedSubtotal - roundedDiscount));

  return {
    lineCount: items.length,
    totalQty: Math.round(totalQty * 1000) / 1000,
    subtotal: roundedSubtotal,
    discountTotal: roundedDiscount,
    grandTotal,
  };
}

/**
 * Mengikuti aturan PRD FR-203 & FR-204:
 * - Contoh: Tagihan 100.000; cash diberikan 80.000; QRIS 40.000
 *   -> QRIS dialokasikan 40.000, sisa tagihan 60.000 dialokasikan dari cash, kembalian 20.000.
 * - Mode BELUM DIBAYAR: seluruh tagihan masuk piutang (AR), KAS = 0.
 */
export function calculateSplitPayment(input: SplitPaymentInput): SplitPaymentResult {
  const grandTotal = roundCurrency(Math.max(0, input.grandTotal));

  if (input.isUnpaidMode) {
    return {
      grandTotal,
      cashAllocated: 0,
      qrisAllocated: 0,
      transferAllocated: 0,
      changeDue: 0,
      totalAllocated: 0,
      receivableAmount: grandTotal,
      shortfallAmount: 0,
      isSettled: grandTotal === 0,
    };
  }

  const safeQris = roundCurrency(Math.max(0, input.qrisAmount));
  const safeTransfer = roundCurrency(Math.max(0, input.transferAmount));
  const safeCashTendered = roundCurrency(Math.max(0, input.cashTendered));

  // Alokasikan non-tunai terlebih dahulu hingga maksimal grandTotal
  const qrisAllocated = roundCurrency(Math.min(grandTotal, safeQris));
  const remainingAfterQris = roundCurrency(Math.max(0, grandTotal - qrisAllocated));
  const transferAllocated = roundCurrency(Math.min(remainingAfterQris, safeTransfer));
  const remainingForCash = roundCurrency(Math.max(0, remainingAfterQris - transferAllocated));

  // Uang kembalian hanya dihitung dari bagian cash yang diserahkan
  const cashAllocated = roundCurrency(Math.min(remainingForCash, safeCashTendered));
  const changeDue = roundCurrency(Math.max(0, safeCashTendered - cashAllocated));
  const totalAllocated = roundCurrency(qrisAllocated + transferAllocated + cashAllocated);
  const shortfallAmount = roundCurrency(Math.max(0, grandTotal - totalAllocated));

  return {
    grandTotal,
    cashAllocated,
    qrisAllocated,
    transferAllocated,
    changeDue,
    totalAllocated,
    receivableAmount: 0,
    shortfallAmount,
    isSettled: shortfallAmount === 0 && grandTotal > 0,
  };
}

/**
 * Normalisasi format impor Excel/CSV seperti "PERDANA (PRD)" -> { label: "PERDANA", code: "PRD" }
 */
export function normalizeImportReference(rawValue: string): {
  label: string;
  code: string;
} {
  const cleaned = rawValue.trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    return { label: '', code: '' };
  }

  const match = cleaned.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (match) {
    return {
      label: match[1].trim().toUpperCase(),
      code: match[2].trim().toUpperCase(),
    };
  }

  const upper = cleaned.toUpperCase();
  return {
    label: upper,
    code: upper.replace(/[^A-Z0-9]/g, '').slice(0, 12),
  };
}

/**
 * Perhitungan tutup kas harian kasir (FR-405 & FR-406):
 * Tidak memasukkan QRIS, transfer, ataupun piutang sebagai uang fisik laci.
 */
export function calculateCashierVariance(params: {
  openingDrawerCash: number;
  cashSalesTotal: number;
  cashExpenses: number;
  cashTransfersOut: number;
  countedPhysicalCash: number;
}): {
  expectedPhysicalCash: number;
  variance: number;
} {
  const expectedPhysicalCash = roundCurrency(
    params.openingDrawerCash +
      params.cashSalesTotal -
      params.cashExpenses -
      params.cashTransfersOut
  );
  const variance = roundCurrency(params.countedPhysicalCash - expectedPhysicalCash);
  return { expectedPhysicalCash, variance };
}

/**
 * FR-603: Barang Terlaris hanya menampilkan produk terjual (soldQty > 0),
 * urut qty terjual desc, lalu omzet desc, lalu SKU asc.
 */
export function sortTopSellingProducts(products: ProductItem[]): ProductItem[] {
  return products
    .filter((item) => item.soldQty > 0)
    .slice()
    .sort((a, b) => {
      if (b.soldQty !== a.soldQty) return b.soldQty - a.soldQty;
      if (b.soldRevenue !== a.soldRevenue) return b.soldRevenue - a.soldRevenue;
      return a.sku.localeCompare(b.sku);
    });
}

export function paginateList<T>(
  items: T[],
  page: number,
  pageSize = 10
): {
  items: T[];
  page: number;
  totalPages: number;
  totalItems: number;
} {
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;

  return {
    items: items.slice(start, start + pageSize),
    page: safePage,
    totalPages,
    totalItems,
  };
}

/**
 * Menghitung diskon otomatis pelanggan berdasarkan 3 level (BARU, LOYAL, VIP),
 * aturan diskon yang dapat diedit/dihapus, dan diskon khusus per pelanggan.
 */
export function resolveCustomerDiscount(params: {
  customer: CustomerRecord | null | undefined;
  rules: CustomerDiscountRule[];
  subtotalAfterItemDiscount: number;
}): CustomerDiscountResult {
  const { customer, rules, subtotalAfterItemDiscount } = params;
  const baseSubtotal = roundCurrency(Math.max(0, subtotalAfterItemDiscount));

  if (!customer || customer.code === 'UMUM' || baseSubtotal <= 0) {
    return {
      ruleAppliedName: '-',
      tierDiscountAmount: 0,
      customDiscountAmount: 0,
      totalCustomerDiscount: 0,
    };
  }

  const eligibleRules = rules.filter(
    (r) => r.isActive && r.level === customer.level && baseSubtotal >= r.minSpend
  );

  let bestRuleAmount = 0;
  let bestRuleName = '-';

  for (const rule of eligibleRules) {
    let rawDiscount = 0;
    if (rule.discountType === 'PERCENT') {
      rawDiscount = roundCurrency(baseSubtotal * (Math.max(0, Math.min(100, rule.discountValue)) / 100));
      if (rule.maxDiscountAmount !== null && rule.maxDiscountAmount > 0) {
        rawDiscount = Math.min(rawDiscount, rule.maxDiscountAmount);
      }
    } else {
      rawDiscount = roundCurrency(Math.min(baseSubtotal, Math.max(0, rule.discountValue)));
    }
    if (rawDiscount > bestRuleAmount) {
      bestRuleAmount = rawDiscount;
      bestRuleName = rule.name;
    }
  }

  const customPct = Math.max(0, Math.min(100, customer.customDiscountPercent || 0));
  const customDiscountAmount = customPct > 0
    ? roundCurrency(Math.max(0, baseSubtotal - bestRuleAmount) * (customPct / 100))
    : 0;

  const totalCustomerDiscount = roundCurrency(
    Math.min(baseSubtotal, bestRuleAmount + customDiscountAmount)
  );

  return {
    ruleAppliedName: bestRuleName,
    tierDiscountAmount: bestRuleAmount,
    customDiscountAmount,
    totalCustomerDiscount,
  };
}

export const JAKARTA_WEEKDAY_LABELS: Record<number, string> = {
  0: 'Minggu',
  1: 'Senin',
  2: 'Selasa',
  3: 'Rabu',
  4: 'Kamis',
  5: 'Jumat',
  6: 'Sabtu',
};

const JAKARTA_SHORT_WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getJakartaDateParts(date: Date = new Date()): {
  ymd: string;
  dayOfWeek: number;
  dayLabel: string;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(date);

  const lookup = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const ymd = `${lookup.year ?? '2026'}-${lookup.month ?? '01'}-${lookup.day ?? '01'}`;
  const dayOfWeek = JAKARTA_SHORT_WEEKDAY_TO_INDEX[lookup.weekday ?? 'Mon'] ?? date.getUTCDay();
  return {
    ymd,
    dayOfWeek,
    dayLabel: JAKARTA_WEEKDAY_LABELS[dayOfWeek] ?? 'Senin',
  };
}

export function normalizePromoCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
}

export function formatPromoTermsSummary(promo: DiscountCodeRecord): string {
  const isGeneral =
    promo.promoMode === 'UMUM' ||
    (promo.targetScope === 'ALL_ITEMS' &&
      (!promo.customerScope || promo.customerScope === 'ALL_CUSTOMERS') &&
      promo.scheduleScope === 'ANY_DAY' &&
      (promo.minSpend ?? 0) <= 0);

  if (isGeneral) {
    return 'Berlaku Umum · Semua barang, semua pelanggan, setiap hari, tanpa min. belanja';
  }

  const parts: string[] = [];

  if (promo.targetScope === 'PHYSICAL_ONLY') {
    parts.push('Khusus Barang Fisik');
  } else if (promo.targetScope === 'SPECIFIC_PRODUCTS') {
    parts.push(`Barang Tertentu (${promo.targetProductIds.length} SKU)`);
  } else {
    parts.push('Semua Barang & Saldo');
  }

  const custScope = promo.customerScope ?? 'ALL_CUSTOMERS';
  if (custScope === 'MEMBERS_ONLY') {
    parts.push('Member Terdaftar');
  } else if (custScope === 'SPECIFIC_LEVELS') {
    const lvls = (promo.allowedCustomerLevels ?? []).join(', ') || '-';
    parts.push(`Level ${lvls}`);
  } else {
    parts.push('Semua Pelanggan');
  }

  if (promo.scheduleScope === 'SPECIFIC_DAYS') {
    const days = promo.allowedDays
      .slice()
      .sort((a, b) => a - b)
      .map((d) => JAKARTA_WEEKDAY_LABELS[d] ?? String(d))
      .join(', ');
    parts.push(`Hari ${days || '-'}`);
  } else if (promo.scheduleScope === 'DATE_RANGE') {
    parts.push(`Tgl ${promo.startDate || '-'} s.d. ${promo.endDate || '-'}`);
  } else {
    parts.push('Setiap Hari');
  }

  if ((promo.minSpend ?? 0) > 0) {
    parts.push(`Min. Rp${promo.minSpend.toLocaleString('id-ID')}`);
  }
  if (promo.maxDiscountAmount && promo.maxDiscountAmount > 0) {
    parts.push(`Maks. Potongan Rp${promo.maxDiscountAmount.toLocaleString('id-ID')}`);
  }

  return `Ketentuan Berlaku · ${parts.join(' · ')}`;
}

/**
 * Validasi & perhitungan Kode Diskon Promo (Umum atau dengan Ketentuan Berlaku: barang, pelanggan, hari/tanggal, min. belanja).
 */
export function resolvePromoCodeDiscount(params: {
  codeInput: string;
  promoCodes: DiscountCodeRecord[];
  items: CartItem[];
  customer?: CustomerRecord | null;
  referenceDate?: Date;
}): PromoCodeDiscountResult {
  const normalizedCode = normalizePromoCode(params.codeInput);
  if (!normalizedCode) {
    return {
      valid: false,
      promo: null,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: 'Masukkan kode promo terlebih dahulu.',
    };
  }

  const promo = params.promoCodes.find((p) => normalizePromoCode(p.code) === normalizedCode);
  if (!promo) {
    return {
      valid: false,
      promo: null,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: `Kode promo "${normalizedCode}" tidak ditemukan.`,
    };
  }

  if (!promo.isActive) {
    return {
      valid: false,
      promo,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: `Kode promo "${promo.code}" sedang nonaktif.`,
    };
  }

  const customerScope = promo.customerScope ?? 'ALL_CUSTOMERS';
  const customer = params.customer ?? null;
  const isRegisteredCustomer = Boolean(customer && customer.code !== 'UMUM');

  if (customerScope === 'MEMBERS_ONLY' && !isRegisteredCustomer) {
    return {
      valid: false,
      promo,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: `Kode "${promo.code}" hanya berlaku untuk pelanggan terdaftar (selain UMUM).`,
    };
  }

  if (customerScope === 'SPECIFIC_LEVELS') {
    const allowedLevels = promo.allowedCustomerLevels ?? [];
    if (!isRegisteredCustomer || !customer || !allowedLevels.includes(customer.level)) {
      return {
        valid: false,
        promo,
        discountAmount: 0,
        eligibleSubtotal: 0,
        matchedProductNames: [],
        reason: `Kode "${promo.code}" hanya berlaku untuk pelanggan level: ${
          allowedLevels.join(', ') || '-'
        }.`,
      };
    }
  }

  const { ymd, dayOfWeek, dayLabel } = getJakartaDateParts(params.referenceDate ?? new Date());

  if (promo.scheduleScope === 'SPECIFIC_DAYS') {
    if (!promo.allowedDays.includes(dayOfWeek)) {
      const allowedText = promo.allowedDays
        .slice()
        .sort((a, b) => a - b)
        .map((d) => JAKARTA_WEEKDAY_LABELS[d] ?? String(d))
        .join(', ');
      return {
        valid: false,
        promo,
        discountAmount: 0,
        eligibleSubtotal: 0,
        matchedProductNames: [],
        reason: `Kode "${promo.code}" tidak berlaku hari ${dayLabel}. Hanya berlaku hari: ${allowedText || '-'}.`,
      };
    }
  } else if (promo.scheduleScope === 'DATE_RANGE') {
    if (promo.startDate && ymd < promo.startDate) {
      return {
        valid: false,
        promo,
        discountAmount: 0,
        eligibleSubtotal: 0,
        matchedProductNames: [],
        reason: `Kode "${promo.code}" baru berlaku mulai tanggal ${promo.startDate}.`,
      };
    }
    if (promo.endDate && ymd > promo.endDate) {
      return {
        valid: false,
        promo,
        discountAmount: 0,
        eligibleSubtotal: 0,
        matchedProductNames: [],
        reason: `Masa berlaku kode "${promo.code}" sudah berakhir pada ${promo.endDate}.`,
      };
    }
  }

  if (params.items.length === 0) {
    return {
      valid: false,
      promo,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: 'Tambahkan item ke daftar nota sebelum memakai kode promo.',
    };
  }

  const targetSet = new Set(promo.targetProductIds);
  let eligibleSubtotal = 0;
  const matchedProductNames: string[] = [];

  for (const line of params.items) {
    const lineUnitPrice = getCartLineUnitPrice(line);
    const netUnit = Math.max(0, lineUnitPrice - Math.max(0, line.discountPerUnit));
    const lineNet = roundCurrency(netUnit * Math.max(0, line.qty));
    const isPhysicalLine = !line.isDirectDeposit && line.product.productType === 'FISIK';
    const eligible =
      promo.targetScope === 'ALL_ITEMS' ||
      (promo.targetScope === 'PHYSICAL_ONLY' && isPhysicalLine) ||
      (promo.targetScope === 'SPECIFIC_PRODUCTS' && !line.isDirectDeposit && targetSet.has(line.product.id));
    if (eligible && lineNet > 0) {
      eligibleSubtotal = roundCurrency(eligibleSubtotal + lineNet);
      const name = getCartLineName(line);
      if (!matchedProductNames.includes(name)) matchedProductNames.push(name);
    }
  }

  if (promo.targetScope === 'PHYSICAL_ONLY' && eligibleSubtotal <= 0) {
    return {
      valid: false,
      promo,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: `Kode "${promo.code}" hanya berlaku untuk penjualan barang fisik (belum ada barang fisik di nota).`,
    };
  }

  if (promo.targetScope === 'SPECIFIC_PRODUCTS' && eligibleSubtotal <= 0) {
    return {
      valid: false,
      promo,
      discountAmount: 0,
      eligibleSubtotal: 0,
      matchedProductNames: [],
      reason: `Kode "${promo.code}" hanya berlaku untuk barang tertentu yang belum ada di nota.`,
    };
  }

  if (eligibleSubtotal < promo.minSpend) {
    return {
      valid: false,
      promo,
      discountAmount: 0,
      eligibleSubtotal,
      matchedProductNames,
      reason: `Minimal belanja item promo Rp${promo.minSpend.toLocaleString('id-ID')} belum terpenuhi.`,
    };
  }

  let discountAmount = 0;
  if (promo.discountType === 'PERCENT') {
    const pct = Math.max(0, Math.min(100, promo.discountValue));
    discountAmount = roundCurrency(eligibleSubtotal * (pct / 100));
    if (promo.maxDiscountAmount !== null && promo.maxDiscountAmount > 0) {
      discountAmount = Math.min(discountAmount, promo.maxDiscountAmount);
    }
  } else {
    discountAmount = roundCurrency(Math.min(eligibleSubtotal, Math.max(0, promo.discountValue)));
  }

  discountAmount = roundCurrency(Math.min(eligibleSubtotal, Math.max(0, discountAmount)));

  return {
    valid: discountAmount > 0,
    promo,
    discountAmount,
    eligibleSubtotal,
    matchedProductNames,
    reason:
      discountAmount > 0
        ? `Kode ${promo.code} diterapkan (${promo.name}).`
        : 'Nominal potongan kode promo 0.',
  };
}

export interface PosProductSearchPage {
  items: ProductItem[];
  totalMatched: number;
  hasMore: boolean;
}

interface PosProductMatchScore {
  tier: number;
  wordStarts: number;
  firstPos: number;
  outOfStock: number;
}

function collapseSeparatorSpaces(text: string): string {
  return text.toLowerCase().replace(/\s*([/-])\s*/g, '$1');
}

export function normalizePosSearchTokens(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Memilih 1 token paling selektif sebagai jangkar filter query database bertahap,
 * memprioritaskan token yang mengandung angka/simbol (mis. "7gb", "7gb/7hr", "sku-01")
 * atau token terpanjang agar jumlah kandidat dari server tetap kecil.
 */
export function pickAnchorSearchToken(query: string): string {
  const tokens = normalizePosSearchTokens(query);
  if (tokens.length === 0) return '';
  const scored = tokens.map((tok) => {
    const hasDigitOrSep = /[\d/-]/.test(tok);
    return {
      tok,
      priority: (hasDigitOrSep ? 100 : 0) + tok.length,
    };
  });
  scored.sort((a, b) => b.priority - a.priority);
  return scored[0].tok;
}

function doesTextContainToken(
  haystackLower: string,
  haystackCompactSep: string,
  token: string
): boolean {
  if (haystackLower.includes(token) || haystackCompactSep.includes(token)) {
    return true;
  }
  if (token.includes('/') || token.includes('-')) {
    const subTokens = token.split(/[/-]+/).filter(Boolean);
    if (subTokens.length > 1 && subTokens.every((sub) => haystackLower.includes(sub))) {
      return true;
    }
  }
  return false;
}

function scorePosProductMatch(product: ProductItem, query: string): PosProductMatchScore | null {
  if (!product.isActive || product.productType !== 'FISIK') return null;

  const q = query.trim().toLowerCase();
  if (!q) return null;

  const tokens = normalizePosSearchTokens(q);
  if (tokens.length === 0) return null;

  const name = (product.name ?? '').toLowerCase();
  const sku = (product.sku ?? '').toLowerCase();
  const barcode = (product.barcode ?? '').toLowerCase();
  const brand = (product.brandName ?? '').toLowerCase();
  const categoryName = (product.categoryName ?? '').toLowerCase();
  const categoryCode = (product.categoryCode ?? '').toLowerCase();
  const jenis = (product.jenisProduk ?? '').toLowerCase();

  const nameCompact = collapseSeparatorSpaces(name);
  const coreHaystack = `${name} ${sku} ${barcode} ${brand}`;
  const coreCompact = collapseSeparatorSpaces(coreHaystack);
  const fullHaystack = `${coreHaystack} ${categoryName} ${categoryCode} ${jenis}`;
  const fullCompact = collapseSeparatorSpaces(fullHaystack);

  if (!tokens.every((tok) => doesTextContainToken(fullHaystack, fullCompact, tok))) {
    return null;
  }

  const trimmedSku = sku.trim();
  const trimmedBarcode = barcode.trim();
  const trimmedName = name.trim();
  const compactQ = collapseSeparatorSpaces(q);

  const nameWords = name.split(/[\s/\-_(),.]+/).filter(Boolean);
  const allTokensInName = tokens.every((tok) => doesTextContainToken(name, nameCompact, tok));
  const wordStarts = tokens.reduce(
    (count, tok) => count + (nameWords.some((word) => word.startsWith(tok)) ? 1 : 0),
    0
  );

  let tier = 7;
  if ((trimmedBarcode !== '' && trimmedBarcode === q) || (trimmedSku !== '' && trimmedSku === q)) {
    tier = 0;
  } else if (
    (trimmedSku !== '' && trimmedSku.startsWith(q)) ||
    (trimmedBarcode !== '' && trimmedBarcode.startsWith(q))
  ) {
    tier = 1;
  } else if (trimmedName === q || trimmedName.startsWith(q)) {
    tier = 2;
  } else if (name.includes(q) || nameCompact.includes(compactQ)) {
    tier = 3;
  } else if (allTokensInName && wordStarts === tokens.length) {
    tier = 4;
  } else if (allTokensInName) {
    tier = 5;
  } else if (tokens.every((tok) => doesTextContainToken(coreHaystack, coreCompact, tok))) {
    tier = 6;
  }

  let firstPos = name.indexOf(q);
  if (firstPos < 0) {
    const positions = tokens
      .map((tok) => name.indexOf(tok))
      .filter((pos) => pos >= 0);
    firstPos = positions.length > 0 ? Math.min(...positions) : 9999;
  }

  const stockToko = Math.max(0, Number(product.stockToko ?? product.stockQty ?? 0));
  const outOfStock = stockToko > 0 ? 0 : 1;

  return {
    tier,
    wordStarts,
    firstPos,
    outOfStock,
  };
}

/**
 * Pencarian barang fisik POS terpaginasi dengan dukungan multi-kata tidak berurutan,
 * huruf besar/kecil bebas, serta urutan prioritas kecocokan terbaik di teratas.
 */
export function searchPosProductsPaged(
  products: ProductItem[],
  query: string,
  options?: { offset?: number; limit?: number }
): PosProductSearchPage {
  const q = query.trim();
  if (!q) {
    return { items: [], totalMatched: 0, hasMore: false };
  }

  const scored: Array<{ product: ProductItem; score: PosProductMatchScore }> = [];
  for (const product of products) {
    const score = scorePosProductMatch(product, q);
    if (score) {
      scored.push({ product, score });
    }
  }

  scored.sort((a, b) => {
    if (a.score.tier !== b.score.tier) return a.score.tier - b.score.tier;
    if (a.score.wordStarts !== b.score.wordStarts) return b.score.wordStarts - a.score.wordStarts;
    if (a.score.firstPos !== b.score.firstPos) return a.score.firstPos - b.score.firstPos;
    if (a.score.outOfStock !== b.score.outOfStock) return a.score.outOfStock - b.score.outOfStock;
    return a.product.name.localeCompare(b.product.name, 'id', { sensitivity: 'base' });
  });

  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const limit = Math.max(1, Math.floor(options?.limit ?? 15));
  const items = scored.slice(offset, offset + limit).map((entry) => entry.product);

  return {
    items,
    totalMatched: scored.length,
    hasMore: offset + items.length < scored.length,
  };
}

/**
 * Pencarian produk on-demand untuk baris Fisik di tabel POS.
 * Mengembalikan [] jika query kosong agar daftar nama produk tidak tampil otomatis.
 * Mencocokkan SKU, Barcode, Nama Barang, Jenis Produk, Brand, maupun Kategori (multi-kata).
 */
export function findPosProductsByQuery(
  products: ProductItem[],
  query: string,
  limit = 20
): ProductItem[] {
  return searchPosProductsPaged(products, query, { offset: 0, limit }).items;
}

/**
 * Pencocokan persis Barcode atau SKU untuk scan otomatis pada baris Kasir POS.
 */
export function findExactBarcodeOrSkuMatch(
  products: ProductItem[],
  query: string
): ProductItem | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const byBarcode = products.find(
    (p) => p.isActive && p.productType === 'FISIK' && p.barcode.trim().toLowerCase() === q
  );
  if (byBarcode) return byBarcode;

  const bySku = products.find(
    (p) => p.isActive && p.productType === 'FISIK' && p.sku.trim().toLowerCase() === q
  );
  return bySku ?? null;
}

