import type {
  BalanceSheetReport,
  CashAccount,
  CashLedgerEntry,
  CustomerPaymentRecord,
  CustomerRecord,
  DepositAccount,
  DepositTopupRecord,
  DepositTransferRecord,
  ExpenseCategoryType,
  ExpenseRecord,
  ExpiryWarningStatus,
  JournalEntryRecord,
  JournalLineRecord,
  ProductCategoryRecord,
  ProductItem,
  ProductLifecycleType,
  ProductType,
  PurchasePaymentMethod,
  PurchaseRecord,
  RewardRedemptionRecord,
  SalesTransactionRecord,
  StockAdjustmentRecord,
  StockLocation,
  StockTransferRecord,
} from '../types/emura';
import { roundCurrency } from './posCalculator';

export function normalizeCategoryCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
}

export function normalizeCategoryNameKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

const CATEGORY_SYNONYM_CODE: Record<string, string> = {
  perdana: 'PRD',
  'kartu perdana': 'PRD',
  prd: 'PRD',
  'voucher data': 'VCR',
  'voucher fisik': 'VCR',
  voucher: 'VCR',
  vcr: 'VCR',
  aksesoris: 'AKS',
  accessories: 'AKS',
  aks: 'AKS',
  'saldo digital': 'SLD',
  digital: 'SLD',
  pulsa: 'SLD',
  sld: 'SLD',
};

export function findCanonicalCategory(
  categories: ProductCategoryRecord[],
  rawCode?: string,
  rawName?: string,
  expectedType?: ProductType
): ProductCategoryRecord | undefined {
  const normCode = normalizeCategoryCode(rawCode ?? '');
  const normName = normalizeCategoryNameKey(rawName ?? '');

  if (normCode) {
    const byCode = categories.find(
      (c) =>
        normalizeCategoryCode(c.code) === normCode &&
        (!expectedType || c.productType === expectedType)
    );
    if (byCode) return byCode;
  }

  if (normName) {
    const byName = categories.find(
      (c) =>
        normalizeCategoryNameKey(c.name) === normName &&
        (!expectedType || c.productType === expectedType)
    );
    if (byName) return byName;

    const aliasCode = CATEGORY_SYNONYM_CODE[normName];
    if (aliasCode) {
      const byAlias = categories.find(
        (c) =>
          normalizeCategoryCode(c.code) === aliasCode &&
          (!expectedType || c.productType === expectedType)
      );
      if (byAlias) return byAlias;
    }
  }

  if (normCode) {
    const codeAlias = CATEGORY_SYNONYM_CODE[normCode.toLowerCase()];
    if (codeAlias) {
      const byCodeAlias = categories.find(
        (c) =>
          normalizeCategoryCode(c.code) === codeAlias &&
          (!expectedType || c.productType === expectedType)
      );
      if (byCodeAlias) return byCodeAlias;
    }
  }

  return undefined;
}

export function resolveProductStocks(
  product: Pick<ProductItem, 'productType' | 'stockQty' | 'stockGudang' | 'stockToko'>
): { stockGudang: number; stockToko: number; stockTotal: number } {
  if (product.productType === 'SALDO_DIGITAL') {
    const qty = Math.max(0, Number(product.stockQty) || 0);
    return { stockGudang: 0, stockToko: qty, stockTotal: qty };
  }
  const hasExplicit =
    typeof product.stockGudang === 'number' || typeof product.stockToko === 'number';
  if (hasExplicit) {
    const g = Math.max(0, Number(product.stockGudang ?? 0) || 0);
    const t = Math.max(0, Number(product.stockToko ?? 0) || 0);
    return { stockGudang: g, stockToko: t, stockTotal: Math.round((g + t) * 1000) / 1000 };
  }
  const qty = Math.max(0, Number(product.stockQty) || 0);
  return { stockGudang: 0, stockToko: qty, stockTotal: qty };
}

export function resolveProductLifecycleType(
  categoryCode: string,
  categoryName?: string,
  productType?: ProductType,
  categories?: ProductCategoryRecord[]
): ProductLifecycleType {
  if (productType === 'SALDO_DIGITAL') return 'NONE';

  if (categories && categories.length > 0) {
    const matched = findCanonicalCategory(categories, categoryCode, categoryName, productType);
    if (matched) {
      return matched.productType === 'SALDO_DIGITAL' ? 'NONE' : matched.lifecycleType;
    }
  }

  const code = categoryCode.trim().toUpperCase();
  const name = (categoryName ?? '').trim().toUpperCase();

  if (code === 'SLD' || name.includes('SALDO DIGITAL')) return 'NONE';
  if (
    code === 'PRD' ||
    code === 'VCR' ||
    name.includes('PERDANA') ||
    name.includes('VOUCHER')
  ) {
    return 'EXPIRY';
  }
  if (code === 'AKS' || name.includes('AKSESORIS')) {
    return 'WARRANTY';
  }
  return 'NONE';
}

export function computeWarrantyUntil(purchaseDateYmd: string, warrantyMonths: number): string {
  const safeMonths = Math.floor(Number(warrantyMonths) || 0);
  if (safeMonths <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(purchaseDateYmd)) {
    return '';
  }

  const [yStr, mStr, dStr] = purchaseDateYmd.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const day = Number(dStr);
  if (!Number.isFinite(year) || !Number.isFinite(monthIdx) || !Number.isFinite(day)) {
    return '';
  }

  const targetMonthTotal = year * 12 + monthIdx + safeMonths;
  const targetYear = Math.floor(targetMonthTotal / 12);
  const targetMonthIdx = targetMonthTotal % 12;
  const maxDayInMonth = new Date(Date.UTC(targetYear, targetMonthIdx + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInMonth);

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonthIdx + 1).padStart(
    2,
    '0'
  )}-${String(clampedDay).padStart(2, '0')}`;
}

export function getExpiryStatus(
  expiryDate?: string,
  referenceYmd?: string
): {
  status: ExpiryWarningStatus;
  daysRemaining: number | null;
  label: string;
} {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
    return {
      status: 'TANPA_TANGGAL',
      daysRemaining: null,
      label: 'Belum diatur',
    };
  }

  const refYmd =
    referenceYmd && /^\d{4}-\d{2}-\d{2}$/.test(referenceYmd)
      ? referenceYmd
      : new Date().toISOString().slice(0, 10);

  const expUtc = Date.parse(`${expiryDate}T00:00:00Z`);
  const refUtc = Date.parse(`${refYmd}T00:00:00Z`);
  const daysRemaining = Math.round((expUtc - refUtc) / 86_400_000);

  if (daysRemaining < 0) {
    return {
      status: 'KEDALUWARSA',
      daysRemaining,
      label: `Kedaluwarsa (${expiryDate})`,
    };
  }
  if (daysRemaining <= 30) {
    return {
      status: 'SEGERA_KEDALUWARSA',
      daysRemaining,
      label: `Sisa ${daysRemaining} hr (${expiryDate})`,
    };
  }
  return {
    status: 'AKTIF',
    daysRemaining,
    label: `Aktif s.d. ${expiryDate}`,
  };
}

export function formatProductLifecycleBadge(
  product: Pick<ProductItem, 'categoryCode' | 'categoryName' | 'productType' | 'expiryDate' | 'warrantyMonths'>,
  categories?: ProductCategoryRecord[]
): string {
  const kind = resolveProductLifecycleType(
    product.categoryCode,
    product.categoryName,
    product.productType,
    categories
  );
  if (kind === 'EXPIRY') {
    return product.expiryDate ? `Masa Aktif: ${product.expiryDate}` : 'Masa Aktif: Belum diatur';
  }
  if (kind === 'WARRANTY') {
    return product.warrantyMonths && product.warrantyMonths > 0
      ? `Garansi: ${product.warrantyMonths} bulan`
      : 'Tanpa Garansi';
  }
  if (product.productType === 'SALDO_DIGITAL') {
    return 'Produk Digital';
  }
  return 'Barang Fisik';
}

export function calculatePurchaseSummary(
  lines: Array<{ qty: number; unitCost: number }>,
  otherCost = 0
): {
  totalQty: number;
  subtotal: number;
  otherCost: number;
  grandTotal: number;
} {
  let totalQty = 0;
  let subtotal = 0;

  for (const line of lines) {
    const qty = Math.max(0, Number(line.qty) || 0);
    const unitCost = Math.max(0, Number(line.unitCost) || 0);
    totalQty += qty;
    subtotal += unitCost * qty;
  }

  const roundedSubtotal = roundCurrency(subtotal);
  const roundedOther = roundCurrency(Math.max(0, Number(otherCost) || 0));
  const grandTotal = roundCurrency(roundedSubtotal + roundedOther);

  return {
    totalQty: Math.round(totalQty * 1000) / 1000,
    subtotal: roundedSubtotal,
    otherCost: roundedOther,
    grandTotal,
  };
}

export function resolveCashGlAccount(
  cashAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null
): { accountCode: string; accountName: string } {
  if (!cashAccount) {
    return { accountCode: '1101', accountName: 'Kas Operasional' };
  }
  if (cashAccount.type === 'TUNAI') {
    return { accountCode: '1101', accountName: cashAccount.name };
  }
  if (cashAccount.type === 'QRIS') {
    return { accountCode: '1104', accountName: cashAccount.name };
  }
  if (cashAccount.type === 'EWALLET') {
    return { accountCode: '1105', accountName: cashAccount.name };
  }
  return { accountCode: '1102', accountName: cashAccount.name };
}

function finalizeJournalLines(
  prefix: string,
  rawLines: Array<Omit<JournalLineRecord, 'id'>>
): {
  lines: JournalLineRecord[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
} {
  const lines: JournalLineRecord[] = rawLines
    .filter((l) => l.debit > 0 || l.credit > 0)
    .map((l, idx) => ({
      id: `${prefix}-gl-${idx + 1}`,
      accountCode: l.accountCode,
      accountName: l.accountName,
      debit: roundCurrency(l.debit),
      credit: roundCurrency(l.credit),
    }));

  const totalDebit = roundCurrency(lines.reduce((s, l) => s + l.debit, 0));
  const totalCredit = roundCurrency(lines.reduce((s, l) => s + l.credit, 0));

  return {
    lines,
    totalDebit,
    totalCredit,
    isBalanced: Math.abs(totalDebit - totalCredit) < 0.01,
  };
}

export function buildPurchaseJournalLines(params: {
  idPrefix: string;
  subtotal: number;
  otherCost: number;
  grandTotal: number;
  supplierName: string;
  paymentMethod: PurchasePaymentMethod;
  cashAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
}) {
  const raw: Array<Omit<JournalLineRecord, 'id'>> = [];
  const sub = roundCurrency(Math.max(0, params.subtotal));
  const other = roundCurrency(Math.max(0, params.otherCost));
  const total = roundCurrency(sub + other);

  if (sub > 0) {
    raw.push({
      accountCode: '1301',
      accountName: 'Persediaan Barang Dagang',
      debit: sub,
      credit: 0,
    });
  }
  if (other > 0) {
    raw.push({
      accountCode: '5102',
      accountName: 'Biaya Angkut & Lain Pembelian',
      debit: other,
      credit: 0,
    });
  }

  if (total > 0) {
    if (params.paymentMethod === 'KREDIT') {
      raw.push({
        accountCode: '2101',
        accountName: `Utang Supplier (${params.supplierName})`,
        debit: 0,
        credit: total,
      });
    } else {
      const cashGl = resolveCashGlAccount(params.cashAccount);
      raw.push({
        accountCode: cashGl.accountCode,
        accountName: cashGl.accountName,
        debit: 0,
        credit: total,
      });
    }
  }

  return finalizeJournalLines(params.idPrefix, raw);
}

export function isDefaultKasTunaiAccount(
  acc: Pick<CashAccount, 'code' | 'name' | 'type'>
): boolean {
  if (acc.type !== 'TUNAI') return false;
  const codeNorm = (acc.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const nameNorm = (acc.name || '').trim().toUpperCase().replace(/\s+/g, ' ');
  return (
    codeNorm === 'KASTUNAI' ||
    nameNorm === 'KAS TUNAI' ||
    nameNorm.includes('KAS TUNAI') ||
    nameNorm.includes('KAS-TUNAI')
  );
}

export function sortTunaiCashAccounts(cashAccounts: CashAccount[]): CashAccount[] {
  const active = cashAccounts.filter((a) => a.type === 'TUNAI' && a.isActive !== false);
  const pool = active.length > 0 ? active : cashAccounts.filter((a) => a.type === 'TUNAI');
  return [...pool].sort((a, b) => {
    const aActive = a.isActive !== false ? 0 : 1;
    const bActive = b.isActive !== false ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    const aDefault = isDefaultKasTunaiAccount(a) ? 0 : 1;
    const bDefault = isDefaultKasTunaiAccount(b) ? 0 : 1;
    if (aDefault !== bDefault) return aDefault - bDefault;
    return a.name.localeCompare(b.name);
  });
}

export function buildApPaymentJournalLines(params: {
  idPrefix: string;
  amount: number;
  supplierName: string;
  cashAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
}) {
  const amt = roundCurrency(Math.max(0, params.amount));
  const cashGl = resolveCashGlAccount(params.cashAccount);
  return finalizeJournalLines(params.idPrefix, [
    {
      accountCode: '2101',
      accountName: `Utang Supplier (${params.supplierName})`,
      debit: amt,
      credit: 0,
    },
    {
      accountCode: cashGl.accountCode,
      accountName: cashGl.accountName,
      debit: 0,
      credit: amt,
    },
  ]);
}

export function buildCustomerPaymentJournalLines(params: {
  idPrefix: string;
  amount: number;
  customerName: string;
  cashAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
}) {
  const amt = roundCurrency(Math.max(0, params.amount));
  const cashGl = resolveCashGlAccount(params.cashAccount);
  return finalizeJournalLines(params.idPrefix, [
    {
      accountCode: cashGl.accountCode,
      accountName: cashGl.accountName,
      debit: amt,
      credit: 0,
    },
    {
      accountCode: '1201',
      accountName: `Piutang Pelanggan (${params.customerName})`,
      debit: 0,
      credit: amt,
    },
  ]);
}

export function buildRewardRedemptionJournalLines(params: {
  idPrefix: string;
  rewardType: 'DISKON_TAGIHAN' | 'HADIAH_BARANG';
  customerName: string;
  amount: number;
  itemName?: string;
}) {
  const amt = roundCurrency(Math.max(0, params.amount));
  if (amt <= 0) {
    return finalizeJournalLines(params.idPrefix, []);
  }
  if (params.rewardType === 'HADIAH_BARANG') {
    return finalizeJournalLines(params.idPrefix, [
      {
        accountCode: '6108',
        accountName: `Beban Promosi & Hadiah (${params.itemName || params.customerName})`,
        debit: amt,
        credit: 0,
      },
      {
        accountCode: '1301',
        accountName: 'Persediaan Barang Dagang',
        debit: 0,
        credit: amt,
      },
    ]);
  }
  return finalizeJournalLines(params.idPrefix, [
    {
      accountCode: '6108',
      accountName: `Beban Promosi & Voucher (${params.customerName})`,
      debit: amt,
      credit: 0,
    },
    {
      accountCode: '1201',
      accountName: `Piutang Pelanggan (${params.customerName})`,
      debit: 0,
      credit: amt,
    },
  ]);
}

export function buildPosSaleJournalLines(params: {
  idPrefix: string;
  cashAllocated: number;
  qrisAllocated: number;
  transferAllocated: number;
  receivableAmount: number;
  cashAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
  qrisAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
  transferAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
  grandTotal: number;
  physicalCogs: number;
  digitalCogs: number;
  digitalDepositLabel?: string;
}) {
  const raw: Array<Omit<JournalLineRecord, 'id'>> = [];

  if (params.cashAllocated > 0) {
    raw.push({
      accountCode: '1101',
      accountName: params.cashAccount?.name || 'Kas Laci Tunai Toko',
      debit: params.cashAllocated,
      credit: 0,
    });
  }
  if (params.qrisAllocated > 0) {
    raw.push({
      accountCode: '1104',
      accountName: params.qrisAccount?.name || 'QRIS Settlement Emura',
      debit: params.qrisAllocated,
      credit: 0,
    });
  }
  if (params.transferAllocated > 0) {
    const bankGl = resolveCashGlAccount(params.transferAccount);
    raw.push({
      accountCode: bankGl.accountCode,
      accountName: bankGl.accountName,
      debit: params.transferAllocated,
      credit: 0,
    });
  }
  if (params.receivableAmount > 0) {
    raw.push({
      accountCode: '1201',
      accountName: 'Piutang Pelanggan (Belum Dibayar)',
      debit: params.receivableAmount,
      credit: 0,
    });
  }

  const revenueCredit = roundCurrency(
    params.cashAllocated +
      params.qrisAllocated +
      params.transferAllocated +
      params.receivableAmount
  );
  if (revenueCredit > 0) {
    raw.push({
      accountCode: '4101',
      accountName: 'Pendapatan Penjualan Ritel',
      debit: 0,
      credit: revenueCredit,
    });
  }

  const physCogs = roundCurrency(Math.max(0, params.physicalCogs));
  const digCogs = roundCurrency(Math.max(0, params.digitalCogs));
  const totalCogs = roundCurrency(physCogs + digCogs);

  if (totalCogs > 0) {
    raw.push({
      accountCode: '5101',
      accountName: 'Harga Pokok Penjualan (HPP)',
      debit: totalCogs,
      credit: 0,
    });
    if (physCogs > 0) {
      raw.push({
        accountCode: '1301',
        accountName: 'Persediaan Barang Dagang',
        debit: 0,
        credit: physCogs,
      });
    }
    if (digCogs > 0) {
      raw.push({
        accountCode: '1302',
        accountName: params.digitalDepositLabel
          ? `Saldo Deposit (${params.digitalDepositLabel})`
          : 'Saldo Deposit Digital',
        debit: 0,
        credit: digCogs,
      });
    }
  }

  return finalizeJournalLines(params.idPrefix, raw);
}

export function buildDepositTopupJournalLines(params: {
  idPrefix: string;
  depositLabel: string;
  nominal: number;
  adminFee: number;
  cashAccount?: Pick<CashAccount, 'code' | 'name' | 'type'> | null;
}) {
  const nominal = roundCurrency(Math.max(0, params.nominal));
  const adminFee = roundCurrency(Math.max(0, params.adminFee));
  const totalCash = roundCurrency(nominal + adminFee);
  const cashGl = resolveCashGlAccount(params.cashAccount);

  const raw: Array<Omit<JournalLineRecord, 'id'>> = [
    {
      accountCode: '1302',
      accountName: `Saldo Deposit (${params.depositLabel})`,
      debit: nominal,
      credit: 0,
    },
  ];
  if (adminFee > 0) {
    raw.push({
      accountCode: '6105',
      accountName: 'Beban Admin Bank Top Up Deposit',
      debit: adminFee,
      credit: 0,
    });
  }
  raw.push({
    accountCode: cashGl.accountCode,
    accountName: cashGl.accountName,
    debit: 0,
    credit: totalCash,
  });

  return finalizeJournalLines(params.idPrefix, raw);
}

export function buildDepositTransferJournalLines(params: {
  idPrefix: string;
  fromDepositLabel: string;
  toDepositLabel: string;
  amount: number;
  adminFee: number;
}) {
  const amount = roundCurrency(Math.max(0, params.amount));
  const adminFee = roundCurrency(Math.max(0, params.adminFee));
  const totalFromOut = roundCurrency(amount + adminFee);

  const raw: Array<Omit<JournalLineRecord, 'id'>> = [
    {
      accountCode: '1302',
      accountName: `Saldo Deposit (${params.toDepositLabel})`,
      debit: amount,
      credit: 0,
    },
  ];
  if (adminFee > 0) {
    raw.push({
      accountCode: '6105',
      accountName: 'Beban Admin Transfer Saldo Digital',
      debit: adminFee,
      credit: 0,
    });
  }
  raw.push({
    accountCode: '1302',
    accountName: `Saldo Deposit (${params.fromDepositLabel})`,
    debit: 0,
    credit: totalFromOut,
  });

  return finalizeJournalLines(params.idPrefix, raw);
}

export function buildInternalTransferJournalLines(params: {
  idPrefix: string;
  amount: number;
  fromCashAccount: Pick<CashAccount, 'code' | 'name' | 'type'>;
  toCashAccount: Pick<CashAccount, 'code' | 'name' | 'type'>;
}) {
  const amt = roundCurrency(Math.max(0, params.amount));
  const fromGl = resolveCashGlAccount(params.fromCashAccount);
  const toGl = resolveCashGlAccount(params.toCashAccount);

  return finalizeJournalLines(params.idPrefix, [
    {
      accountCode: toGl.accountCode,
      accountName: toGl.accountName,
      debit: amt,
      credit: 0,
    },
    {
      accountCode: fromGl.accountCode,
      accountName: fromGl.accountName,
      debit: 0,
      credit: amt,
    },
  ]);
}

export function buildExpenseOrCapitalJournalLines(params: {
  idPrefix: string;
  entryType: ExpenseCategoryType;
  description: string;
  amount: number;
  cashAccount: Pick<CashAccount, 'code' | 'name' | 'type'>;
  customAccountCode?: string;
  customCategoryName?: string;
}) {
  const amt = roundCurrency(Math.max(0, params.amount));
  const cashGl = resolveCashGlAccount(params.cashAccount);

  if (params.entryType === 'MODAL') {
    return finalizeJournalLines(params.idPrefix, [
      {
        accountCode: cashGl.accountCode,
        accountName: cashGl.accountName,
        debit: amt,
        credit: 0,
      },
      {
        accountCode: '3101',
        accountName: `Modal Pemilik (${params.description})`,
        debit: 0,
        credit: amt,
      },
    ]);
  }

  const debitAccount =
    params.entryType === 'PRIVE'
      ? { accountCode: '3201', accountName: `Prive Pemilik (${params.description})` }
      : params.entryType === 'ADMIN_BANK'
      ? { accountCode: '6105', accountName: `Beban Admin Bank (${params.description})` }
      : params.entryType === 'CUSTOM'
      ? {
          accountCode: params.customAccountCode || '6109',
          accountName: `${params.customCategoryName || 'Biaya Custom'} (${params.description})`,
        }
      : { accountCode: '6101', accountName: `Beban Operasional (${params.description})` };

  return finalizeJournalLines(params.idPrefix, [
    {
      ...debitAccount,
      debit: amt,
      credit: 0,
    },
    {
      accountCode: cashGl.accountCode,
      accountName: cashGl.accountName,
      debit: 0,
      credit: amt,
    },
  ]);
}

export interface ProfitLossReportSummary {
  revenuePhysical: number;
  revenueDigital: number;
  totalRevenue: number;
  discountTotal: number;
  cogsTotal: number;
  grossProfit: number;
  stockOpnameGain: number;
  stockOpnameLoss: number;
  operatingExpenses: number;
  customExpenses: number;
  adminBankExpenses: number;
  rewardPromoExpenses: number;
  purchaseOtherCosts: number;
  totalExpenses: number;
  netProfit: number;
}

export function isProcessedStockTransfer(
  tr: Pick<StockTransferRecord, 'status'>
): boolean {
  return (tr.status ?? 'DIPROSES') === 'DIPROSES';
}

export function isProcessedStockAdjustment(
  adj: Pick<StockAdjustmentRecord, 'status'>
): boolean {
  return (adj.status ?? 'DIPROSES') === 'DIPROSES';
}

export function buildProfitLossReport(params: {
  sales: SalesTransactionRecord[];
  expenses: ExpenseRecord[];
  depositTopups: DepositTopupRecord[];
  depositTransfers?: DepositTransferRecord[];
  purchases: PurchaseRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  stockAdjustments?: StockAdjustmentRecord[];
}): ProfitLossReportSummary {
  let revenuePhysical = 0;
  let revenueDigital = 0;
  let discountTotal = 0;
  let cogsTotal = 0;

  for (const sale of params.sales) {
    if (sale.paymentStatus === 'VOID') continue;
    discountTotal += Number(sale.discountTotal) || 0;
    cogsTotal += Number(sale.cogsTotal) || 0;
    let digSum = 0;
    let physSum = 0;
    for (const line of sale.items) {
      if (line.productType === 'SALDO_DIGITAL') {
        digSum += line.lineTotal;
      } else {
        physSum += line.lineTotal;
      }
    }
    const lineGross = digSum + physSum;
    if (lineGross > 0) {
      const ratio = sale.grandTotal / lineGross;
      revenueDigital += digSum * ratio;
      revenuePhysical += physSum * ratio;
    } else {
      revenuePhysical += sale.grandTotal;
    }
  }

  let operatingExpenses = 0;
  let customExpenses = 0;
  let adminBankExpenses = 0;
  for (const exp of params.expenses) {
    if (exp.entryType === 'OPERASIONAL') operatingExpenses += exp.amount;
    else if (exp.entryType === 'CUSTOM') customExpenses += exp.amount;
    else if (exp.entryType === 'ADMIN_BANK') adminBankExpenses += exp.amount;
  }

  for (const topup of params.depositTopups) {
    adminBankExpenses += topup.adminFee || 0;
  }

  for (const transfer of params.depositTransfers ?? []) {
    adminBankExpenses += transfer.adminFee || 0;
  }

  const purchaseOtherCosts = params.purchases.reduce(
    (sum, p) => sum + (Number(p.otherCost) || 0),
    0
  );

  const rewardPromoExpenses = params.rewardRedemptions.reduce((sum, r) => {
    return sum + (Number(r.discountAmount) || 0);
  }, 0);

  let stockOpnameGain = 0;
  let stockOpnameLoss = 0;
  for (const adj of params.stockAdjustments ?? []) {
    if (!isProcessedStockAdjustment(adj)) continue;
    for (const item of adj.items) {
      if (item.actualQty === null || item.actualQty === undefined) continue;
      const delta = Number(item.valueDelta) || 0;
      if (delta > 0) stockOpnameGain += delta;
      else if (delta < 0) stockOpnameLoss += Math.abs(delta);
    }
  }
  stockOpnameGain = roundCurrency(stockOpnameGain);
  stockOpnameLoss = roundCurrency(stockOpnameLoss);

  const totalRevenue = roundCurrency(revenuePhysical + revenueDigital);
  const grossProfit = roundCurrency(totalRevenue - cogsTotal);
  const totalExpenses = roundCurrency(
    operatingExpenses + customExpenses + adminBankExpenses + purchaseOtherCosts + rewardPromoExpenses
  );
  const netProfit = roundCurrency(grossProfit + stockOpnameGain - totalExpenses - stockOpnameLoss);

  return {
    revenuePhysical: roundCurrency(revenuePhysical),
    revenueDigital: roundCurrency(revenueDigital),
    totalRevenue,
    discountTotal: roundCurrency(discountTotal),
    cogsTotal: roundCurrency(cogsTotal),
    grossProfit,
    stockOpnameGain,
    stockOpnameLoss,
    operatingExpenses: roundCurrency(operatingExpenses),
    customExpenses: roundCurrency(customExpenses),
    adminBankExpenses: roundCurrency(adminBankExpenses),
    rewardPromoExpenses: roundCurrency(rewardPromoExpenses),
    purchaseOtherCosts: roundCurrency(purchaseOtherCosts),
    totalExpenses,
    netProfit,
  };
}

export function buildBalanceSheetReport(params: {
  asOfDate: string;
  cashAccounts: CashAccount[];
  depositAccounts: DepositAccount[];
  customers: CustomerRecord[];
  products: ProductItem[];
  purchases: PurchaseRecord[];
  expenses: ExpenseRecord[];
  profitLoss: ProfitLossReportSummary;
}): BalanceSheetReport {
  const cashTotal = roundCurrency(
    params.cashAccounts.reduce((sum, acc) => sum + (Number(acc.balance) || 0), 0)
  );
  const depositTotal = roundCurrency(
    params.depositAccounts.reduce((sum, acc) => sum + (Number(acc.balance) || 0), 0)
  );
  const receivableTotal = roundCurrency(
    params.customers.reduce((sum, c) => sum + Math.max(0, Number(c.receivableBalance) || 0), 0)
  );

  let inventoryGudangValue = 0;
  let inventoryTokoValue = 0;
  for (const prod of params.products) {
    if (prod.productType === 'SALDO_DIGITAL') continue;
    const { stockGudang, stockToko } = resolveProductStocks(prod);
    const cost = Math.max(0, Number(prod.purchasePrice) || 0);
    inventoryGudangValue += stockGudang * cost;
    inventoryTokoValue += stockToko * cost;
  }

  inventoryGudangValue = roundCurrency(inventoryGudangValue);
  inventoryTokoValue = roundCurrency(inventoryTokoValue);
  const inventoryTotalValue = roundCurrency(inventoryGudangValue + inventoryTokoValue);
  const totalAssets = roundCurrency(cashTotal + depositTotal + receivableTotal + inventoryTotalValue);

  const payableTotal = roundCurrency(
    params.purchases.reduce((sum, p) => sum + Math.max(0, Number(p.remainingDebt) || 0), 0)
  );
  const totalLiabilities = payableTotal;

  const priveDrawings = roundCurrency(
    params.expenses
      .filter((e) => e.entryType === 'PRIVE')
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
  );
  const recordedCapitalAdditions = roundCurrency(
    params.expenses
      .filter((e) => e.entryType === 'MODAL')
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
  );
  const retainedNetProfit = roundCurrency(params.profitLoss.netProfit);
  const totalEquity = roundCurrency(totalAssets - totalLiabilities);
  const capitalPaidIn = roundCurrency(totalEquity + priveDrawings - retainedNetProfit);
  const openingCapital = roundCurrency(capitalPaidIn - recordedCapitalAdditions);
  const totalLiabilitiesAndEquity = roundCurrency(totalLiabilities + totalEquity);

  return {
    asOfDate: params.asOfDate,
    cashTotal,
    depositTotal,
    receivableTotal,
    inventoryGudangValue,
    inventoryTokoValue,
    inventoryTotalValue,
    totalAssets,
    payableTotal,
    totalLiabilities,
    capitalPaidIn,
    openingCapital,
    recordedCapitalAdditions,
    priveDrawings,
    retainedNetProfit,
    totalEquity,
    totalLiabilitiesAndEquity,
    isBalanced: Math.abs(totalAssets - totalLiabilitiesAndEquity) < 0.01,
  };
}

export function buildCashLedgerReport(params: {
  cashAccounts: CashAccount[];
  sales: SalesTransactionRecord[];
  purchases: PurchaseRecord[];
  expenses: ExpenseRecord[];
  depositTopups: DepositTopupRecord[];
  customerPayments: CustomerPaymentRecord[];
  journals: JournalEntryRecord[];
  cashAccountFilterId?: string;
  startDate?: string;
  endDate?: string;
}): CashLedgerEntry[] {
  const entries: CashLedgerEntry[] = [];
  const cashById = new Map(params.cashAccounts.map((a) => [a.id, a]));
  const tunaiAcc =
    sortTunaiCashAccounts(params.cashAccounts)[0] ?? params.cashAccounts[0] ?? null;
  const fallbackQrisAcc =
    params.cashAccounts.find((a) => a.type === 'QRIS') ??
    params.cashAccounts.find((a) => a.type === 'EWALLET') ??
    tunaiAcc;

  for (const sale of params.sales) {
    if (sale.paymentStatus === 'VOID') continue;
    const ymd =
      sale.saleDate && /^\d{4}-\d{2}-\d{2}$/.test(sale.saleDate)
        ? sale.saleDate
        : sale.createdAt.slice(0, 10);
    if (sale.cashAllocated > 0) {
      const cashAcc =
        (sale.cashAccountId ? cashById.get(sale.cashAccountId) : undefined) ??
        (sale.cashAccountName
          ? params.cashAccounts.find((a) => a.name === sale.cashAccountName)
          : undefined) ??
        tunaiAcc;
      if (cashAcc) {
        entries.push({
          id: `cl-sale-cash-${sale.id}`,
          entryDate: ymd,
          referenceNumber: sale.invoiceNumber,
          sourceType: 'POS_TUNAI',
          cashAccountId: cashAcc.id,
          cashAccountName: cashAcc.name,
          description: `Penjualan POS (${sale.customerName}) - Tunai`,
          inflow: sale.cashAllocated,
          outflow: 0,
          createdBy: sale.cashierName,
        });
      }
    }
    if (sale.qrisAllocated > 0) {
      const qrisAcc =
        (sale.qrisAccountId ? cashById.get(sale.qrisAccountId) : undefined) ??
        (sale.qrisAccountName
          ? params.cashAccounts.find((a) => a.name === sale.qrisAccountName)
          : undefined) ??
        fallbackQrisAcc;
      if (qrisAcc) {
        entries.push({
          id: `cl-sale-qris-${sale.id}`,
          entryDate: ymd,
          referenceNumber: sale.invoiceNumber,
          sourceType: 'POS_QRIS',
          cashAccountId: qrisAcc.id,
          cashAccountName: qrisAcc.name,
          description: `Penjualan POS (${sale.customerName}) - QRIS`,
          inflow: sale.qrisAllocated,
          outflow: 0,
          createdBy: sale.cashierName,
        });
      }
    }
    if (sale.transferAllocated > 0) {
      const trfAcc =
        (sale.transferAccountId ? cashById.get(sale.transferAccountId) : undefined) ??
        (sale.transferAccountName
          ? params.cashAccounts.find((a) => a.name === sale.transferAccountName)
          : undefined) ??
        params.cashAccounts.find((a) => a.type === 'BANK') ??
        params.cashAccounts.find((a) => a.type === 'EWALLET') ??
        tunaiAcc;
      if (trfAcc) {
        entries.push({
          id: `cl-sale-trf-${sale.id}`,
          entryDate: ymd,
          referenceNumber: sale.invoiceNumber,
          sourceType: 'POS_TRANSFER',
          cashAccountId: trfAcc.id,
          cashAccountName: trfAcc.name,
          description: `Penjualan POS (${sale.customerName}) - Transfer`,
          inflow: sale.transferAllocated,
          outflow: 0,
          createdBy: sale.cashierName,
        });
      }
    }
  }

  for (const pay of params.customerPayments) {
    const acc = cashById.get(pay.cashAccountId);
    entries.push({
      id: `cl-arpay-${pay.id}`,
      entryDate: pay.paymentDate,
      referenceNumber: pay.paymentNumber,
      sourceType: 'BAYAR_PIUTANG',
      cashAccountId: pay.cashAccountId,
      cashAccountName: acc?.name ?? pay.cashAccountName,
      description: `Terima Piutang dari ${pay.customerName}`,
      inflow: pay.amount,
      outflow: 0,
      createdBy: pay.createdBy,
    });
  }

  for (const po of params.purchases) {
    if (po.paymentMethod === 'TUNAI_KAS' && po.cashAccountId && po.paidAmount > 0) {
      entries.push({
        id: `cl-po-${po.id}`,
        entryDate: po.purchaseDate,
        referenceNumber: po.invoiceNumber,
        sourceType: 'PEMBELIAN',
        cashAccountId: po.cashAccountId,
        cashAccountName: po.cashAccountName,
        description: `Pembelian Tunai dari ${po.supplierName}`,
        inflow: 0,
        outflow: po.paidAmount,
        createdBy: po.createdBy,
      });
    }
  }

  for (const exp of params.expenses) {
    const isModal = exp.entryType === 'MODAL';
    entries.push({
      id: `cl-exp-${exp.id}`,
      entryDate: exp.entryDate,
      referenceNumber: exp.expenseCode,
      sourceType: isModal ? 'SETOR_MODAL' : exp.entryType === 'PRIVE' ? 'PRIVE' : 'BIAYA',
      cashAccountId: exp.cashAccountId,
      cashAccountName: exp.cashAccountName,
      description: `${exp.customCategoryName ? `${exp.customCategoryName}: ` : ''}${exp.description}`,
      inflow: isModal ? exp.amount : 0,
      outflow: isModal ? 0 : exp.amount,
      createdBy: exp.createdBy,
    });
  }

  for (const topup of params.depositTopups) {
    entries.push({
      id: `cl-topup-${topup.id}`,
      entryDate: topup.topupDate || topup.createdAt.slice(0, 10),
      referenceNumber: topup.topupNumber,
      sourceType: 'TOPUP_DEPOSIT',
      cashAccountId: topup.cashAccountId,
      cashAccountName: topup.cashAccountName,
      description: `Top Up ${topup.depositAccountName} (incl. admin)`,
      inflow: 0,
      outflow: topup.totalKasOut,
      createdBy: topup.createdBy,
    });
  }

  for (const j of params.journals) {
    if (j.referenceType === 'AP_PAYMENT') {
      const cashLine = j.lines.find((l) => l.credit > 0);
      const matchedAcc =
        params.cashAccounts.find((a) => a.name === cashLine?.accountName) ?? tunaiAcc;
      if (cashLine && matchedAcc) {
        entries.push({
          id: `cl-ap-${j.id}`,
          entryDate: j.entryDate,
          referenceNumber: j.referenceNumber,
          sourceType: 'BAYAR_UTANG',
          cashAccountId: matchedAcc.id,
          cashAccountName: matchedAcc.name,
          description: j.description,
          inflow: 0,
          outflow: cashLine.credit,
          createdBy: j.createdBy,
        });
      }
    } else if (j.referenceType === 'INTERNAL_TRANSFER') {
      const debitLine = j.lines.find((l) => l.debit > 0);
      const creditLine = j.lines.find((l) => l.credit > 0);
      const toAcc = params.cashAccounts.find((a) => a.name === debitLine?.accountName);
      const fromAcc = params.cashAccounts.find((a) => a.name === creditLine?.accountName);
      if (fromAcc && creditLine) {
        entries.push({
          id: `cl-trf-out-${j.id}`,
          entryDate: j.entryDate,
          referenceNumber: j.referenceNumber,
          sourceType: 'MUTASI_KAS',
          cashAccountId: fromAcc.id,
          cashAccountName: fromAcc.name,
          description: j.description,
          inflow: 0,
          outflow: creditLine.credit,
          createdBy: j.createdBy,
        });
      }
      if (toAcc && debitLine) {
        entries.push({
          id: `cl-trf-in-${j.id}`,
          entryDate: j.entryDate,
          referenceNumber: j.referenceNumber,
          sourceType: 'MUTASI_KAS',
          cashAccountId: toAcc.id,
          cashAccountName: toAcc.name,
          description: j.description,
          inflow: debitLine.debit,
          outflow: 0,
          createdBy: j.createdBy,
        });
      }
    }
  }

  return entries
    .filter((entry) => {
      if (
        params.cashAccountFilterId &&
        params.cashAccountFilterId !== 'ALL' &&
        entry.cashAccountId !== params.cashAccountFilterId
      ) {
        return false;
      }
      if (params.startDate && entry.entryDate < params.startDate) return false;
      if (params.endDate && entry.entryDate > params.endDate) return false;
      return true;
    })
    .sort((a, b) => (b.entryDate === a.entryDate ? b.id.localeCompare(a.id) : b.entryDate.localeCompare(a.entryDate)));
}

export interface ResolvedStockTransferLine {
  product: ProductItem;
  qty: number;
  beforeGudang: number;
  afterGudang: number;
  beforeToko: number;
  afterToko: number;
}

export type StockTransferValidationResult =
  | { ok: true; items: ResolvedStockTransferLine[]; totalQty: number }
  | { ok: false; message: string };

export function aggregateStockTransferItems(
  rawItems: Array<{ productId: string; qty: number }>,
  products: ProductItem[]
): StockTransferValidationResult {
  if (!rawItems || rawItems.length === 0) {
    return { ok: false, message: 'Pilih minimal 1 barang fisik untuk mutasi Gudang ke Toko.' };
  }

  const productById = new Map(products.map((p) => [p.id, p]));
  const aggregatedQty = new Map<string, number>();
  const order: string[] = [];

  for (const row of rawItems) {
    const productId = (row.productId ?? '').trim();
    const qty = Math.round((Number(row.qty) || 0) * 1000) / 1000;
    if (!productId) {
      return { ok: false, message: 'Setiap baris mutasi wajib memilih barang dari Gudang.' };
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      const p = productById.get(productId);
      return {
        ok: false,
        message: `Qty mutasi untuk ${p?.name ?? 'barang dipilih'} harus lebih dari 0.`,
      };
    }
    if (!aggregatedQty.has(productId)) {
      order.push(productId);
      aggregatedQty.set(productId, qty);
    } else {
      aggregatedQty.set(
        productId,
        Math.round(((aggregatedQty.get(productId) ?? 0) + qty) * 1000) / 1000
      );
    }
  }

  const resolved: ResolvedStockTransferLine[] = [];
  let totalQty = 0;

  for (const productId of order) {
    const product = productById.get(productId);
    if (!product || product.productType === 'SALDO_DIGITAL') {
      return {
        ok: false,
        message: 'Hanya barang fisik aktif yang dapat dimutasikan dari Gudang ke Toko.',
      };
    }
    const qty = aggregatedQty.get(productId) ?? 0;
    const { stockGudang, stockToko } = resolveProductStocks(product);
    if (stockGudang <= 0) {
      return {
        ok: false,
        message: `Stok Gudang ${product.name} (${product.sku}) kosong (0 ${product.unitName}).`,
      };
    }
    if (stockGudang < qty) {
      return {
        ok: false,
        message: `Stok Gudang ${product.name} tidak mencukupi (tersedia ${stockGudang} ${product.unitName}, diminta ${qty} ${product.unitName}).`,
      };
    }
    const afterGudang = Math.max(0, Math.round((stockGudang - qty) * 1000) / 1000);
    const afterToko = Math.round((stockToko + qty) * 1000) / 1000;
    resolved.push({
      product,
      qty,
      beforeGudang: stockGudang,
      afterGudang,
      beforeToko: stockToko,
      afterToko,
    });
    totalQty = Math.round((totalQty + qty) * 1000) / 1000;
  }

  return { ok: true, items: resolved, totalQty };
}

export interface ProductTransferSummary {
  totalMutatedQty: number;
  transferCount: number;
  lastTransferAt: string;
  lastTransferDate: string;
  lastTransferBy: string;
  lastTransferNumber: string;
}

export function summarizeStockTransfersByProduct(
  transfers: StockTransferRecord[]
): Map<string, ProductTransferSummary> {
  const map = new Map<string, ProductTransferSummary>();
  const sorted = [...transfers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  for (const tr of sorted) {
    if (!isProcessedStockTransfer(tr)) continue;
    for (const item of tr.items) {
      const qty = Math.max(0, Number(item.qty) || 0);
      if (qty <= 0) continue;
      const existing = map.get(item.productId);
      if (!existing) {
        map.set(item.productId, {
          totalMutatedQty: Math.round(qty * 1000) / 1000,
          transferCount: 1,
          lastTransferAt: tr.createdAt,
          lastTransferDate: tr.transferDate,
          lastTransferBy: tr.createdBy,
          lastTransferNumber: tr.transferNumber,
        });
      } else {
        existing.totalMutatedQty = Math.round((existing.totalMutatedQty + qty) * 1000) / 1000;
        existing.transferCount += 1;
      }
    }
  }
  return map;
}

export type PhysicalStoreStockValidationResult =
  | { ok: true }
  | {
      ok: false;
      product: ProductItem;
      requestedQty: number;
      stockToko: number;
      stockGudang: number;
      message: string;
    };

export function validatePhysicalStoreStockAvailability(
  lines: Array<{ product: ProductItem; qty: number; isDirectDeposit?: boolean }>,
  products: ProductItem[]
): PhysicalStoreStockValidationResult {
  const productById = new Map(products.map((p) => [p.id, p]));
  const neededById = new Map<string, number>();

  for (const line of lines) {
    if (line.isDirectDeposit || line.product.productType === 'SALDO_DIGITAL') continue;
    const qty = Math.round((Number(line.qty) || 0) * 1000) / 1000;
    neededById.set(
      line.product.id,
      Math.round(((neededById.get(line.product.id) ?? 0) + qty) * 1000) / 1000
    );
  }

  for (const [productId, requestedQty] of neededById.entries()) {
    const product = productById.get(productId);
    if (!product) {
      return {
        ok: false,
        product: lines.find((l) => l.product.id === productId)!.product,
        requestedQty,
        stockToko: 0,
        stockGudang: 0,
        message: 'Barang fisik tidak ditemukan di master produk.',
      };
    }
    const { stockGudang, stockToko } = resolveProductStocks(product);
    if (stockToko <= 0 || stockToko < requestedQty) {
      const gudangHint =
        stockGudang > 0
          ? ` Stok tersedia di Gudang: ${stockGudang} ${product.unitName} — lakukan Mutasi Gudang -> Toko terlebih dahulu.`
          : ' Stok di Gudang juga kosong (0).';
      return {
        ok: false,
        product,
        requestedQty,
        stockToko,
        stockGudang,
        message: `Penjualan hanya boleh dari Stok Toko. Stok Toko ${product.name} tersisa ${stockToko} ${product.unitName} (diminta ${requestedQty} ${product.unitName}).${gudangHint}`,
      };
    }
  }

  return { ok: true };
}

export function isPlaceholderOrChipValue(value: string | undefined | null): boolean {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (lower === '0' || lower === '-' || lower === 'none' || lower === 'null' || lower === 'n/a') {
    return true;
  }
  // Angka murni (misal nomor chip 0812xxxx atau 000) dianggap nomor chip, bukan nama saldo
  if (/^\d+$/.test(trimmed)) return true;
  return false;
}

export function resolveDepositBalanceName(dep: {
  provider?: string;
  accountName?: string;
  code?: string;
}): string {
  const provider = (dep.provider ?? '').trim();
  const accountName = (dep.accountName ?? '').trim();
  const code = (dep.code ?? '').trim();

  if (provider && !isPlaceholderOrChipValue(provider)) {
    return provider;
  }
  if (accountName && !isPlaceholderOrChipValue(accountName)) {
    return accountName;
  }
  if (provider && provider !== '0' && provider !== '-') {
    return provider;
  }
  if (code) return code;
  return 'Akun Deposit';
}

export function formatDepositDropdownLabel(
  dep: { id?: string; provider?: string; accountName?: string; code?: string },
  allDeposits: Array<{ id?: string; provider?: string; accountName?: string; code?: string }>
): string {
  const baseName = resolveDepositBalanceName(dep);
  const baseNorm = baseName.toLowerCase();
  const duplicateCount = allDeposits.filter(
    (other) => resolveDepositBalanceName(other).toLowerCase() === baseNorm
  ).length;

  if (duplicateCount <= 1) {
    return baseName;
  }

  const acc = (dep.accountName ?? '').trim();
  if (acc && !isPlaceholderOrChipValue(acc) && acc.toLowerCase() !== baseNorm) {
    return `${baseName} · ${acc}`;
  }
  const code = (dep.code ?? '').trim();
  if (code) {
    return `${baseName} · ${code}`;
  }
  return baseName;
}

export interface ResolvedStockAdjustmentLine {
  product: ProductItem;
  location: StockLocation;
  systemQty: number;
  actualQty: number;
  diffQty: number;
  unitCost: number;
  valueDelta: number;
  reason: string;
  afterGudang: number;
  afterToko: number;
}

export type StockAdjustmentValidationResult =
  | {
      ok: true;
      items: ResolvedStockAdjustmentLine[];
      totalPlusQty: number;
      totalMinusQty: number;
      totalGainValue: number;
      totalLossValue: number;
      netValueDelta: number;
    }
  | { ok: false; message: string };

export function aggregateAndValidateStockAdjustments(
  location: StockLocation,
  rawItems: Array<{ productId: string; actualQty: number; reason?: string }>,
  products: ProductItem[]
): StockAdjustmentValidationResult {
  if (!rawItems || rawItems.length === 0) {
    return {
      ok: false,
      message: 'Pilih minimal 1 barang fisik untuk dilakukan Stok Opname / Penyesuaian Stok.',
    };
  }

  const productById = new Map(products.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const resolved: ResolvedStockAdjustmentLine[] = [];

  let totalPlusQty = 0;
  let totalMinusQty = 0;
  let totalGainValue = 0;
  let totalLossValue = 0;

  for (const row of rawItems) {
    const productId = (row.productId ?? '').trim();
    if (!productId) {
      return { ok: false, message: 'Setiap baris stok opname wajib memilih barang.' };
    }
    const product = productById.get(productId);
    if (!product || product.productType === 'SALDO_DIGITAL') {
      return {
        ok: false,
        message: 'Hanya barang fisik aktif yang dapat disesuaikan melalui Stok Opname.',
      };
    }
    if (seen.has(productId)) {
      return {
        ok: false,
        message: `Barang ${product.name} (${product.sku}) terduplikasi pada daftar stok opname.`,
      };
    }
    seen.add(productId);

    const actualQty = Math.round((Number(row.actualQty) || 0) * 1000) / 1000;
    if (!Number.isFinite(actualQty) || actualQty < 0) {
      return {
        ok: false,
        message: `Stok fisik opname untuk ${product.name} tidak boleh bernilai negatif.`,
      };
    }

    const { stockGudang, stockToko } = resolveProductStocks(product);
    const systemQty = location === 'GUDANG' ? stockGudang : stockToko;
    const diffQty = Math.round((actualQty - systemQty) * 1000) / 1000;

    // Abaikan baris yang tidak memiliki selisih (stok sesuai sistem)
    if (Math.abs(diffQty) < 0.0001) {
      continue;
    }

    const unitCost = roundCurrency(Math.max(0, Number(product.purchasePrice) || 0));
    const valueDelta = roundCurrency(diffQty * unitCost);
    const afterGudang = location === 'GUDANG' ? actualQty : stockGudang;
    const afterToko = location === 'TOKO' ? actualQty : stockToko;
    const reason = (row.reason ?? '').trim() || (diffQty < 0 ? 'Stok Minus Opname' : 'Stok Lebih Opname');

    if (diffQty > 0) {
      totalPlusQty = Math.round((totalPlusQty + diffQty) * 1000) / 1000;
      totalGainValue = roundCurrency(totalGainValue + valueDelta);
    } else {
      totalMinusQty = Math.round((totalMinusQty + Math.abs(diffQty)) * 1000) / 1000;
      totalLossValue = roundCurrency(totalLossValue + Math.abs(valueDelta));
    }

    resolved.push({
      product,
      location,
      systemQty,
      actualQty,
      diffQty,
      unitCost,
      valueDelta,
      reason,
      afterGudang,
      afterToko,
    });
  }

  if (resolved.length === 0) {
    return {
      ok: false,
      message:
        'Tidak ada selisih stok (Stok Fisik Opname sama dengan Stok Sistem). Ubah jumlah fisik minimal 1 barang untuk memposting penyesuaian.',
    };
  }

  return {
    ok: true,
    items: resolved,
    totalPlusQty,
    totalMinusQty,
    totalGainValue,
    totalLossValue,
    netValueDelta: roundCurrency(totalGainValue - totalLossValue),
  };
}

export function buildStockAdjustmentJournalLines(params: {
  idPrefix: string;
  location: StockLocation;
  totalGainValue: number;
  totalLossValue: number;
}) {
  const lines: Array<{
    accountCode: string;
    accountName: string;
    debit: number;
    credit: number;
  }> = [];

  const loss = roundCurrency(Math.max(0, params.totalLossValue));
  const gain = roundCurrency(Math.max(0, params.totalGainValue));

  if (loss > 0) {
    lines.push(
      {
        accountCode: '5102',
        accountName: `Beban Selisih / Penyusutan Stok Opname (${params.location})`,
        debit: loss,
        credit: 0,
      },
      {
        accountCode: '1301',
        accountName: `Persediaan Barang Dagang (${params.location})`,
        debit: 0,
        credit: loss,
      }
    );
  }

  if (gain > 0) {
    lines.push(
      {
        accountCode: '1301',
        accountName: `Persediaan Barang Dagang (${params.location})`,
        debit: gain,
        credit: 0,
      },
      {
        accountCode: '4109',
        accountName: `Pendapatan Penyesuaian Stok Opname (${params.location})`,
        debit: 0,
        credit: gain,
      }
    );
  }

  return finalizeJournalLines(params.idPrefix, lines);
}

