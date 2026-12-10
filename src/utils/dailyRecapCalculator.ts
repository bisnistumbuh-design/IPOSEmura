import type {
  CashAccount,
  DailyCashierRecapRecord,
  DailyRecapDepositLine,
  DailyRecapExpenseLine,
  DailyRecapPhysicalKindLine,
  DepositAccount,
  DepositTopupRecord,
  EmuraRole,
  ExpenseRecord,
  ProductItem,
  RecapVarianceStatus,
  SalesTransactionRecord,
} from '../types/emura';
import { getJakartaDateParts, roundCurrency } from './posCalculator';
import { resolveDepositBalanceName } from './purchaseAndAccounting';
import { resolveSaleTransactionYmd } from './transactionReversal';

export interface DailyCashierRecapComputation {
  recapDate: string;
  point1Details: DailyRecapDepositLine[];
  point1Total: number;
  point2Details: DailyRecapPhysicalKindLine[];
  point2Total: number;
  point3Details: DailyRecapExpenseLine[];
  point3Total: number;
  systemTargetTotal: number;
}

export interface DailyVarianceEvaluation {
  systemTargetTotal: number;
  drawerCashAmount: number;
  varianceAmount: number;
  status: RecapVarianceStatus;
  isShortage: boolean;
}

export type CashierRecapFilterPeriod = 'harian' | 'bulanan' | 'rentang';

export interface CashierShortageSummaryRow {
  cashierId: string;
  cashierName: string;
  cashierRole?: EmuraRole;
  recapCount: number;
  shortageCount: number;
  surplusCount: number;
  balancedCount: number;
  totalShortageAmount: number;
  totalSurplusAmount: number;
  netVarianceAmount: number;
  lastRecapDate: string;
}

export interface CashierShortageReportResult {
  records: DailyCashierRecapRecord[];
  byCashier: CashierShortageSummaryRow[];
  totals: {
    recapCount: number;
    shortageCount: number;
    surplusCount: number;
    balancedCount: number;
    totalShortageAmount: number;
    totalSurplusAmount: number;
    netVarianceAmount: number;
  };
}

export function toJakartaYmd(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return trimmed.slice(0, 10);
  }
  return getJakartaDateParts(parsed).ymd;
}

/**
 * Menghitung komposisi Rekap Pendapatan Harian:
 * 1. Jumlah total Penjualan Saldo terjual berdasarkan Per Saldo (per Akun Deposit) pada tanggal terpilih.
 * 2. Penjualan Jumlah Uang Fisik (Tunai) berdasarkan Jenis Produk Fisik pada tanggal terpilih.
 * 3. Pengeluaran dari pendapatan langsung penjualan KAS (rekening TUNAI) pada tanggal yang sama.
 */
export function buildDailyCashierRecapComputation(params: {
  recapDate: string;
  cashierId?: string;
  depositAccounts: DepositAccount[];
  salesTransactions: SalesTransactionRecord[];
  depositTopups: DepositTopupRecord[];
  expenses: ExpenseRecord[];
  cashAccounts: CashAccount[];
  products: ProductItem[];
}): DailyCashierRecapComputation {
  const {
    recapDate,
    cashierId,
    depositAccounts,
    salesTransactions,
    expenses,
    cashAccounts,
    products,
  } = params;

  const targetDate = toJakartaYmd(recapDate);
  const productById = new Map<string, ProductItem>(products.map((p) => [p.id, p]));
  const depositById = new Map<string, DepositAccount>(depositAccounts.map((d) => [d.id, d]));

  // --- Poin 1: Jumlah Total Penjualan Saldo Terjual berdasarkan Per Saldo (Akun Deposit) ---
  const soldByDeposit = new Map<
    string,
    { soldAmount: number; soldQty: number; transactionIds: Set<string>; fallbackName?: string }
  >();

  for (const tx of salesTransactions) {
    if (tx.paymentStatus === 'VOID') continue;
    if (resolveSaleTransactionYmd(tx) !== targetDate) continue;
    if (cashierId && cashierId !== 'ALL' && tx.cashierId !== cashierId) continue;

    const allItemsSum = roundCurrency(
      tx.items.reduce((sum, it) => sum + Math.max(0, Number(it.lineTotal || 0)), 0)
    );
    const txRatio =
      allItemsSum > 0 && Number(tx.grandTotal || 0) < allItemsSum
        ? Math.max(0, Number(tx.grandTotal || 0)) / allItemsSum
        : 1;

    for (const item of tx.items) {
      const prod = item.productId ? productById.get(item.productId) : undefined;
      const isDigital =
        item.productType === 'SALDO_DIGITAL' ||
        prod?.productType === 'SALDO_DIGITAL' ||
        item.sku === 'DEP-DIRECT';
      if (!isDigital) continue;

      const resolvedDepositId = item.depositAccountId ?? prod?.depositAccountId ?? '__UNASSIGNED__';
      const itemSalesAmount = roundCurrency(Math.max(0, Number(item.lineTotal || 0)) * txRatio);
      const qty = Math.max(0, Number(item.qty || 0));

      const prev = soldByDeposit.get(resolvedDepositId) ?? {
        soldAmount: 0,
        soldQty: 0,
        transactionIds: new Set<string>(),
        fallbackName: item.depositAccountName || prod?.depositAccountName,
      };
      prev.soldAmount = roundCurrency(prev.soldAmount + itemSalesAmount);
      prev.soldQty = Math.round((prev.soldQty + qty) * 1000) / 1000;
      prev.transactionIds.add(tx.id);
      soldByDeposit.set(resolvedDepositId, prev);
    }
  }

  const seenDepositIds = new Set<string>();
  const point1Raw: DailyRecapDepositLine[] = [];

  for (const d of depositAccounts) {
    if (d.isActive === false && !soldByDeposit.has(d.id)) continue;
    seenDepositIds.add(d.id);
    const agg = soldByDeposit.get(d.id);
    const soldAmount = roundCurrency(agg?.soldAmount ?? 0);
    point1Raw.push({
      depositAccountId: d.id,
      code: d.code,
      accountName: resolveDepositBalanceName(d),
      provider: d.provider,
      closingBalance: soldAmount,
      soldAmount,
      soldQty: agg?.soldQty ?? 0,
      transactionCount: agg?.transactionIds.size ?? 0,
    });
  }

  for (const [depId, agg] of soldByDeposit.entries()) {
    if (seenDepositIds.has(depId) || agg.soldAmount <= 0) continue;
    const dep = depositById.get(depId);
    point1Raw.push({
      depositAccountId: depId,
      code: dep?.code ?? 'DEP',
      accountName: dep
        ? resolveDepositBalanceName(dep)
        : agg.fallbackName || 'Saldo Digital Lainnya',
      provider: dep?.provider ?? 'Digital',
      closingBalance: agg.soldAmount,
      soldAmount: agg.soldAmount,
      soldQty: agg.soldQty,
      transactionCount: agg.transactionIds.size,
    });
  }

  const point1Details: DailyRecapDepositLine[] = point1Raw.sort((a, b) => {
    const amtDiff = (b.soldAmount ?? b.closingBalance) - (a.soldAmount ?? a.closingBalance);
    if (Math.abs(amtDiff) >= 0.01) return amtDiff;
    return a.accountName.localeCompare(b.accountName);
  });

  const point1Total = roundCurrency(
    point1Details.reduce((sum, item) => sum + (item.soldAmount ?? item.closingBalance), 0)
  );

  // --- Poin 2: Penjualan Uang Fisik (Tunai) Berdasarkan Jenis Produk Fisik ---
  const productKindById = new Map<string, string>();
  const productKindBySku = new Map<string, string>();
  for (const p of products) {
    const label = (p.jenisProduk ?? '').trim() || p.categoryName.trim() || 'Barang Fisik';
    productKindById.set(p.id, label);
    productKindBySku.set(p.sku.toUpperCase(), label);
  }

  const kindMap = new Map<
    string,
    { transactionIds: Set<string>; totalQty: number; cashAmount: number }
  >();

  for (const tx of salesTransactions) {
    if (tx.paymentStatus === 'VOID') continue;
    if (resolveSaleTransactionYmd(tx) !== targetDate) continue;
    if (cashierId && cashierId !== 'ALL' && tx.cashierId !== cashierId) continue;

    const cashAllocated = roundCurrency(Math.max(0, Number(tx.cashAllocated || 0)));
    if (cashAllocated <= 0) continue;

    const physicalItems = tx.items.filter(
      (it) => it.productType === 'FISIK' && Number(it.lineTotal) > 0
    );
    if (physicalItems.length === 0) continue;

    const physicalSum = roundCurrency(
      physicalItems.reduce((s, it) => s + Math.max(0, Number(it.lineTotal)), 0)
    );
    if (physicalSum <= 0) continue;

    const allItemsSum = roundCurrency(
      tx.items.reduce((s, it) => s + Math.max(0, Number(it.lineTotal || 0)), 0)
    );
    const hasOnlyPhysical = physicalItems.length === tx.items.length;
    const physicalCashPool =
      hasOnlyPhysical || allItemsSum <= 0
        ? cashAllocated
        : roundCurrency(cashAllocated * (physicalSum / allItemsSum));

    if (physicalCashPool <= 0) continue;

    // Distribusikan uang tunai ke tiap item fisik agar total jenis sama persis dengan physicalCashPool
    let remainingPool = physicalCashPool;
    for (let idx = 0; idx < physicalItems.length; idx += 1) {
      const item = physicalItems[idx];
      const isLast = idx === physicalItems.length - 1;
      const itemCash = isLast
        ? roundCurrency(Math.max(0, remainingPool))
        : roundCurrency(physicalCashPool * (Math.max(0, Number(item.lineTotal)) / physicalSum));
      if (!isLast) {
        remainingPool = roundCurrency(remainingPool - itemCash);
      }

      const jenisLabel =
        (item.jenisProduk ?? '').trim() ||
        (item.productId ? productKindById.get(item.productId) : undefined) ||
        productKindBySku.get(item.sku.toUpperCase()) ||
        'Barang Fisik';

      const prev = kindMap.get(jenisLabel) ?? {
        transactionIds: new Set<string>(),
        totalQty: 0,
        cashAmount: 0,
      };
      prev.transactionIds.add(tx.id);
      prev.totalQty = Math.round((prev.totalQty + Math.max(0, Number(item.qty || 0))) * 1000) / 1000;
      prev.cashAmount = roundCurrency(prev.cashAmount + itemCash);
      kindMap.set(jenisLabel, prev);
    }
  }

  const point2Details: DailyRecapPhysicalKindLine[] = Array.from(kindMap.entries())
    .map(([jenisProduk, val]) => ({
      jenisProduk,
      transactionCount: val.transactionIds.size,
      totalQty: val.totalQty,
      cashAmount: val.cashAmount,
    }))
    .sort((a, b) => b.cashAmount - a.cashAmount || a.jenisProduk.localeCompare(b.jenisProduk));

  const point2Total = roundCurrency(
    point2Details.reduce((sum, item) => sum + item.cashAmount, 0)
  );

  // --- Poin 3: Pengeluaran yang diambil dari pendapatan langsung penjualan KAS pada hari yang sama ---
  const tunaiCashIds = new Set(
    cashAccounts.filter((c) => c.type === 'TUNAI').map((c) => c.id)
  );

  const point3Details: DailyRecapExpenseLine[] = expenses
    .filter((ex) => {
      if (toJakartaYmd(ex.entryDate) !== targetDate) return false;
      if (ex.entryType === 'MODAL') return false;
      if (tunaiCashIds.size > 0) {
        return tunaiCashIds.has(ex.cashAccountId);
      }
      const lowerName = ex.cashAccountName.toLowerCase();
      return lowerName.includes('kas') || lowerName.includes('tunai');
    })
    .map((ex) => ({
      expenseId: ex.id,
      expenseCode: ex.expenseCode,
      entryDate: ex.entryDate,
      entryType: ex.entryType,
      cashAccountId: ex.cashAccountId,
      cashAccountName: ex.cashAccountName,
      description: ex.description,
      amount: roundCurrency(Math.max(0, Number(ex.amount || 0))),
    }));

  const point3Total = roundCurrency(
    point3Details.reduce((sum, item) => sum + item.amount, 0)
  );

  const systemTargetTotal = roundCurrency(point1Total + point2Total - point3Total);

  return {
    recapDate: targetDate,
    point1Details,
    point1Total,
    point2Details,
    point2Total,
    point3Details,
    point3Total,
    systemTargetTotal,
  };
}

/**
 * Menghitung Kelebihan / Kekurangan sesuai rumus yang dikonfirmasi pengguna:
 * Selisih = ((Jumlah Seluruh Poin 1 + Jumlah Seluruh Poin 2) - Poin 3) - Uang di Laci
 * - Jika Selisih > 0 => KURANG (shading merah + font putih)
 * - Jika Selisih < 0 => LEBIH
 * - Jika Selisih === 0 => PAS (Balance)
 */
export function evaluateDailyCashierVariance(params: {
  point1Total: number;
  point2Total: number;
  point3Total: number;
  drawerCashAmount: number;
}): DailyVarianceEvaluation {
  const systemTargetTotal = roundCurrency(
    Number(params.point1Total || 0) +
      Number(params.point2Total || 0) -
      Number(params.point3Total || 0)
  );
  const safeDrawer = roundCurrency(Math.max(0, Number(params.drawerCashAmount || 0)));
  const rawVariance = roundCurrency(systemTargetTotal - safeDrawer);

  if (rawVariance > 0.009) {
    return {
      systemTargetTotal,
      drawerCashAmount: safeDrawer,
      varianceAmount: rawVariance,
      status: 'KURANG',
      isShortage: true,
    };
  }
  if (rawVariance < -0.009) {
    return {
      systemTargetTotal,
      drawerCashAmount: safeDrawer,
      varianceAmount: rawVariance,
      status: 'LEBIH',
      isShortage: false,
    };
  }
  return {
    systemTargetTotal,
    drawerCashAmount: safeDrawer,
    varianceAmount: 0,
    status: 'PAS',
    isShortage: false,
  };
}

/**
 * Menyaring dan merangkum Laporan Kekurangan Kasir berdasarkan Nama Kasir,
 * periode Harian, Bulanan, dan Range Tanggal.
 */
export function filterAndSummarizeCashierRecaps(params: {
  recaps: DailyCashierRecapRecord[];
  period: CashierRecapFilterPeriod;
  dailyDate: string;
  monthlyValue: string; // YYYY-MM
  rangeStart: string;
  rangeEnd: string;
  cashierFilter?: string; // 'ALL' atau cashierId / nama
}): CashierShortageReportResult {
  const { recaps, period, dailyDate, monthlyValue, rangeStart, rangeEnd, cashierFilter } = params;

  const filtered = recaps
    .filter((rec) => {
      if (period === 'harian') {
        if (dailyDate && rec.recapDate !== dailyDate) return false;
      } else if (period === 'bulanan') {
        if (monthlyValue && rec.recapDate.slice(0, 7) !== monthlyValue) return false;
      } else if (period === 'rentang') {
        if (rangeStart && rec.recapDate < rangeStart) return false;
        if (rangeEnd && rec.recapDate > rangeEnd) return false;
      }

      if (cashierFilter && cashierFilter !== 'ALL') {
        const matchId = rec.cashierId === cashierFilter;
        const matchName =
          rec.cashierName.trim().toLowerCase() === cashierFilter.trim().toLowerCase();
        if (!matchId && !matchName) return false;
      }
      return true;
    })
    .slice()
    .sort((a, b) => {
      if (b.recapDate !== a.recapDate) return b.recapDate.localeCompare(a.recapDate);
      return b.createdAt.localeCompare(a.createdAt);
    });

  const cashierGroups = new Map<string, CashierShortageSummaryRow>();
  let totalShortageCount = 0;
  let totalSurplusCount = 0;
  let totalBalancedCount = 0;
  let totalShortageAmount = 0;
  let totalSurplusAmount = 0;
  let netVarianceAmount = 0;

  for (const rec of filtered) {
    const key = rec.cashierName.trim().toLowerCase() || rec.cashierId;
    const row = cashierGroups.get(key) ?? {
      cashierId: rec.cashierId,
      cashierName: rec.cashierName,
      cashierRole: rec.cashierRole,
      recapCount: 0,
      shortageCount: 0,
      surplusCount: 0,
      balancedCount: 0,
      totalShortageAmount: 0,
      totalSurplusAmount: 0,
      netVarianceAmount: 0,
      lastRecapDate: rec.recapDate,
    };

    row.recapCount += 1;
    if (rec.recapDate > row.lastRecapDate) {
      row.lastRecapDate = rec.recapDate;
    }

    if (rec.status === 'KURANG') {
      const shortageVal = roundCurrency(Math.max(0, rec.varianceAmount));
      row.shortageCount += 1;
      row.totalShortageAmount = roundCurrency(row.totalShortageAmount + shortageVal);
      totalShortageCount += 1;
      totalShortageAmount = roundCurrency(totalShortageAmount + shortageVal);
    } else if (rec.status === 'LEBIH') {
      const surplusVal = roundCurrency(Math.abs(rec.varianceAmount));
      row.surplusCount += 1;
      row.totalSurplusAmount = roundCurrency(row.totalSurplusAmount + surplusVal);
      totalSurplusCount += 1;
      totalSurplusAmount = roundCurrency(totalSurplusAmount + surplusVal);
    } else {
      row.balancedCount += 1;
      totalBalancedCount += 1;
    }

    row.netVarianceAmount = roundCurrency(row.netVarianceAmount + rec.varianceAmount);
    netVarianceAmount = roundCurrency(netVarianceAmount + rec.varianceAmount);
    cashierGroups.set(key, row);
  }

  const byCashier = Array.from(cashierGroups.values()).sort(
    (a, b) =>
      b.totalShortageAmount - a.totalShortageAmount ||
      b.shortageCount - a.shortageCount ||
      a.cashierName.localeCompare(b.cashierName)
  );

  return {
    records: filtered,
    byCashier,
    totals: {
      recapCount: filtered.length,
      shortageCount: totalShortageCount,
      surplusCount: totalSurplusCount,
      balancedCount: totalBalancedCount,
      totalShortageAmount,
      totalSurplusAmount,
      netVarianceAmount,
    },
  };
}
