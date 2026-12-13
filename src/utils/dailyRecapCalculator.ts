import type {
  CashAccount,
  DailyCashExpenseRecord,
  DailyCashierRecapRecord,
  DailyDepositCheckRecord,
  DailyRecapDepositLine,
  DailyRecapExpenseLine,
  DailyRecapPhysicalKindLine,
  DailyShiftCode,
  DailyStockCheckRecord,
  DepositAccount,
  DepositTopupRecord,
  DepositTransferRecord,
  EmuraRole,
  ExpenseRecord,
  OperationalCheckStatus,
  ProductItem,
  PurchaseRecord,
  RecapVarianceStatus,
  RewardRedemptionRecord,
  SaleLineItemRecord,
  SalesTransactionRecord,
  StockAdjustmentRecord,
  StockTransferRecord,
} from '../types/emura';
import { getJakartaDateParts, paginateList, roundCurrency } from './posCalculator';
import {
  isProcessedStockAdjustment,
  isProcessedStockTransfer,
  resolveDepositBalanceName,
  resolveProductStocks,
} from './purchaseAndAccounting';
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

export type OperationalActivityFilter = 'ALL' | 'TERJUAL' | 'TIDAK_TERJUAL';

export interface DailyDepositMovementAgg {
  depositAccountId: string;
  inOnDate: number;
  inAfterDate: number;
  soldOnDateAll: number;
  soldAfterDateAll: number;
  adjOnDate: number;
  adjAfterDate: number;
}

export interface DailyPhysicalMovementAgg {
  productId: string;
  purchasedTokoOnDate: number;
  purchasedTokoAfterDate: number;
  purchasedGudangOnDate: number;
  soldOnDateAll: number;
  soldAfterDateAll: number;
  transferTokoOnDate: number;
  transferTokoAfterDate: number;
  opnameTokoOnDate: number;
  opnameTokoAfterDate: number;
  rewardOnDate: number;
  rewardAfterDate: number;
}

export interface DailyOperationalServerMovements {
  recapDate: string;
  depositAccounts: DailyDepositMovementAgg[];
  physicalProducts: DailyPhysicalMovementAgg[];
}

export interface DepositBalanceAuditDelta {
  depositAccountId: string;
  entryDate: string;
  delta: number;
}

export interface DailyDigitalDepositRow {
  depositAccountId: string;
  code: string;
  provider: string;
  accountName: string;
  rawAccountName?: string;
  isActive: boolean;
  openingBalance: number;
  inAmount: number;
  soldAmount: number;
  salesRevenue: number;
  estimatedMargin: number;
  adjustmentAmount: number;
  adjustmentNote?: string;
  closingBalance: number;
  actualBalance: number | null;
  varianceAmount: number | null;
  status: OperationalCheckStatus;
  transactionCount: number;
  checkedByName?: string;
  updatedAt?: string;
}

export interface DailyDigitalDepositReportResult {
  allRows: DailyDigitalDepositRow[];
  filteredRows: DailyDigitalDepositRow[];
  pagedRows: DailyDigitalDepositRow[];
  page: number;
  totalPages: number;
  totalItems: number;
  totals: {
    totalOpening: number;
    totalIn: number;
    totalSold: number;
    totalAdjustment: number;
    totalClosing: number;
    totalActual: number;
    checkedCount: number;
    uncheckedCount: number;
    shortageCount: number;
    surplusCount: number;
    matchedCount: number;
  };
}

export interface DailyPhysicalStockRow {
  productId: string;
  sku: string;
  barcode: string;
  itemName: string;
  categoryName: string;
  unitName: string;
  isActive: boolean;
  openingQty: number;
  purchasedQty: number;
  gudangPurchasedQty: number;
  soldQty: number;
  adjustmentQty: number;
  adjustmentNote?: string;
  closingQty: number;
  actualQty: number | null;
  varianceQty: number | null;
  status: OperationalCheckStatus;
  transactionCount: number;
  checkedByName?: string;
  updatedAt?: string;
}

export interface DailyPhysicalUnitSummary {
  unitName: string;
  itemCount: number;
  totalOpening: number;
  totalPurchased: number;
  totalSold: number;
  totalAdjustment: number;
  totalClosing: number;
}

export interface DailyPhysicalStockReportResult {
  allRows: DailyPhysicalStockRow[];
  filteredRows: DailyPhysicalStockRow[];
  pagedRows: DailyPhysicalStockRow[];
  page: number;
  totalPages: number;
  totalItems: number;
  unitSummaries: DailyPhysicalUnitSummary[];
  counts: {
    totalSkus: number;
    soldSkus: number;
    unsoldSkus: number;
    checkedCount: number;
    uncheckedCount: number;
    shortageCount: number;
    surplusCount: number;
    matchedCount: number;
  };
}

export interface DailyOperationalExpenseItem {
  id: string;
  source: 'DAILY_CASH' | 'AKUNTANSI';
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierId: string;
  cashierName: string;
  description: string;
  amount: number;
  paymentMethod: 'TUNAI' | 'NON_TUNAI';
  linkedExpenseId?: string | null;
  canCancel: boolean;
  createdByName: string;
  createdAt: string;
}

export interface DailyOperationalExpensesResult {
  activeRows: DailyOperationalExpenseItem[];
  cancelledRows: DailyCashExpenseRecord[];
  totalCashExpenses: number;
  totalNonCashExpenses: number;
}

export type DrawerVarianceStatus = 'BELUM_DIPERIKSA' | 'SESUAI' | 'LEBIH' | 'KURANG';

export interface DailyDrawerReconciliationResult {
  openingDrawerCash: number;
  cashSalesTotal: number;
  qrisSalesTotal: number;
  transferSalesTotal: number;
  receivableSalesTotal: number;
  cashExpensesTotal: number;
  otherCashMutation: number;
  expectedDrawerCash: number;
  actualDrawerCash: number | null;
  drawerVariance: number | null;
  status: DrawerVarianceStatus;
  legacyStatus: RecapVarianceStatus;
  legacyVarianceAmount: number;
}

export function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000) / 1000;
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

export function resolveJakartaTimeMinutes(rawIso: string): number {
  const parsed = new Date(rawIso);
  if (Number.isNaN(parsed.getTime())) return 9 * 60;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(parsed);
  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '09';
  const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const hourNum = Number(hourStr);
  const minuteNum = Number(minuteStr);
  const safeHour = Number.isFinite(hourNum) ? hourNum % 24 : 9;
  const safeMinute = Number.isFinite(minuteNum) ? minuteNum : 0;
  return safeHour * 60 + safeMinute;
}

export function resolveJakartaHour(rawIso: string): number {
  return Math.floor(resolveJakartaTimeMinutes(rawIso) / 60);
}

export function normalizeShiftCode(raw?: string | null): DailyShiftCode {
  const upper = String(raw ?? 'ALL').trim().toUpperCase();
  if (upper === 'SHIFT_1' || upper === 'PAGI') return 'SHIFT_1';
  if (upper === 'SHIFT_2' || upper === 'SIANG' || upper === 'MALAM') return 'SHIFT_2';
  return 'ALL';
}

export function resolveSaleShiftCode(
  tx: Pick<SalesTransactionRecord, 'createdAt'>
): Exclude<DailyShiftCode, 'ALL'> {
  const totalMinutes = resolveJakartaTimeMinutes(tx.createdAt);
  // Shift 1: 08:00 - 16:00 WIB (<= 960 menit), Shift 2: 16:01 - 22:00 WIB (> 960 menit)
  return totalMinutes <= 16 * 60 ? 'SHIFT_1' : 'SHIFT_2';
}

export function resolveCurrentShiftCode(date: Date = new Date()): Exclude<DailyShiftCode, 'ALL'> {
  return resolveSaleShiftCode({ createdAt: date.toISOString() });
}

export function formatShiftLabel(shiftCode: DailyShiftCode | string): string {
  switch (normalizeShiftCode(shiftCode)) {
    case 'SHIFT_1':
      return 'Shift 1 (08:00 - 16:00 WIB)';
    case 'SHIFT_2':
      return 'Shift 2 (16:01 - 22:00 WIB)';
    default:
      return 'Semua Shift';
  }
}

export function matchesUnorderedQuery(haystacks: Array<string | undefined | null>, query: string): boolean {
  const clean = (query ?? '').trim().toLowerCase();
  if (!clean) return true;
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const combined = haystacks
    .map((h) => (h ?? '').toLowerCase())
    .join(' ');
  return tokens.every((tok) => combined.includes(tok));
}

export function parseOptionalNonNegativeInput(raw: string): {
  valid: boolean;
  value: number | null;
  error?: string;
} {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') {
    return { valid: true, value: null };
  }
  const normalized = trimmed.replace(/\s+/g, '');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { valid: false, value: null, error: 'Nilai harus berupa angka yang valid.' };
  }
  if (parsed < 0) {
    return { valid: false, value: null, error: 'Nilai tidak boleh bernilai negatif.' };
  }
  return { valid: true, value: parsed };
}

export function resolveSaleLineDepositCost(
  item: Pick<
    SaleLineItemRecord,
    | 'productId'
    | 'sku'
    | 'productType'
    | 'qty'
    | 'purchasePrice'
    | 'depositAccountId'
    | 'depositOpeningBalance'
    | 'depositClosingBalance'
  >,
  productById: ReadonlyMap<string, ProductItem>
): { depositAccountId: string; costAmount: number } | null {
  const prod = item.productId ? productById.get(item.productId) : undefined;
  const isDigital =
    item.productType === 'SALDO_DIGITAL' ||
    prod?.productType === 'SALDO_DIGITAL' ||
    item.sku === 'DEP-DIRECT';
  if (!isDigital) return null;

  const depositAccountId = item.depositAccountId ?? prod?.depositAccountId ?? '__UNASSIGNED__';
  const qty = Math.max(0, Number(item.qty || 0));
  const modalByPrice = roundCurrency(Math.max(0, Number(item.purchasePrice || 0)) * qty);
  const modalByOpenClose =
    item.depositOpeningBalance !== undefined &&
    item.depositClosingBalance !== undefined &&
    Number(item.depositOpeningBalance) > Number(item.depositClosingBalance)
      ? roundCurrency(Number(item.depositOpeningBalance) - Number(item.depositClosingBalance))
      : 0;
  const costAmount = roundCurrency(Math.max(modalByPrice, modalByOpenClose));
  return { depositAccountId, costAmount };
}

function matchesSaleFilters(
  tx: SalesTransactionRecord,
  targetDate: string,
  cashierId?: string,
  shiftCode: DailyShiftCode = 'ALL'
): boolean {
  if (tx.paymentStatus === 'VOID') return false;
  if (resolveSaleTransactionYmd(tx) !== targetDate) return false;
  if (cashierId && cashierId !== 'ALL' && tx.cashierId !== cashierId) return false;
  const normalizedShift = normalizeShiftCode(shiftCode);
  if (normalizedShift !== 'ALL' && resolveSaleShiftCode(tx) !== normalizedShift) return false;
  return true;
}

/**
 * BAGIAN 1: Laporan Penjualan Saldo Digital
 * - Sumber utama: SELURUH akun saldo digital dari Master Data (bukan hanya dari tabel transaksi)
 * - Wajib menampilkan akun tanpa penjualan, saldo awal nol, saldo akhir nol, atau hanya top up
 * - Saldo Terjual adalah saldo modal yang terpakai (bukan harga jual pelanggan)
 * - Saldo Akhir Sistem = Saldo Awal + Saldo Masuk - Saldo Terjual ± Penyesuaian Saldo
 */
export function buildDailyDigitalDepositReportRows(params: {
  recapDate: string;
  cashierId?: string;
  shiftCode?: DailyShiftCode;
  depositAccounts: DepositAccount[];
  products: ProductItem[];
  salesTransactions: SalesTransactionRecord[];
  depositTopups: DepositTopupRecord[];
  depositTransfers?: DepositTransferRecord[];
  depositBalanceAdjustments?: DepositBalanceAuditDelta[];
  depositChecks?: DailyDepositCheckRecord[];
  serverMovements?: DailyOperationalServerMovements | null;
  searchQuery?: string;
  activityFilter?: OperationalActivityFilter;
  page?: number;
  pageSize?: number;
}): DailyDigitalDepositReportResult {
  const {
    recapDate,
    cashierId = 'ALL',
    shiftCode = 'ALL',
    depositAccounts,
    products,
    salesTransactions,
    depositTopups,
    depositTransfers = [],
    depositBalanceAdjustments = [],
    depositChecks = [],
    serverMovements = null,
    searchQuery = '',
    activityFilter = 'ALL',
    page = 1,
    pageSize = 20,
  } = params;

  const targetDate = toJakartaYmd(recapDate);
  const cashierScope = cashierId && cashierId !== 'ALL' ? cashierId : 'ALL';
  const productById = new Map<string, ProductItem>(products.map((p) => [p.id, p]));
  const serverDepMap = new Map<string, DailyDepositMovementAgg>(
    serverMovements && serverMovements.recapDate === targetDate
      ? serverMovements.depositAccounts.map((d) => [d.depositAccountId, d])
      : []
  );

  // Agregasi transaksi lokal pada & setelah targetDate
  const localTopupOn = new Map<string, number>();
  const localTopupAfter = new Map<string, number>();
  for (const tp of depositTopups) {
    const ymd = toJakartaYmd(tp.topupDate || tp.createdAt);
    const nominal = roundCurrency(Math.max(0, Number(tp.nominal || 0)));
    if (nominal <= 0) continue;
    if (ymd === targetDate) {
      localTopupOn.set(tp.depositAccountId, roundCurrency((localTopupOn.get(tp.depositAccountId) ?? 0) + nominal));
    } else if (ymd > targetDate) {
      localTopupAfter.set(tp.depositAccountId, roundCurrency((localTopupAfter.get(tp.depositAccountId) ?? 0) + nominal));
    }
  }

  const localTrfInOn = new Map<string, number>();
  const localTrfInAfter = new Map<string, number>();
  const localPosAdjOn = new Map<string, number>();
  const localPosAdjAfter = new Map<string, number>();
  const localNegAdjOn = new Map<string, number>();
  const localNegAdjAfter = new Map<string, number>();
  for (const trf of depositTransfers) {
    const ymd = toJakartaYmd(trf.transferDate || trf.createdAt);
    const amtIn = roundCurrency(Math.max(0, Number(trf.amount || 0)));
    const amtOut = roundCurrency(amtIn + Math.max(0, Number(trf.adminFee || 0)));
    if (ymd === targetDate) {
      localTrfInOn.set(trf.toDepositAccountId, roundCurrency((localTrfInOn.get(trf.toDepositAccountId) ?? 0) + amtIn));
      localNegAdjOn.set(trf.fromDepositAccountId, roundCurrency((localNegAdjOn.get(trf.fromDepositAccountId) ?? 0) - amtOut));
    } else if (ymd > targetDate) {
      localTrfInAfter.set(trf.toDepositAccountId, roundCurrency((localTrfInAfter.get(trf.toDepositAccountId) ?? 0) + amtIn));
      localNegAdjAfter.set(trf.fromDepositAccountId, roundCurrency((localNegAdjAfter.get(trf.fromDepositAccountId) ?? 0) - amtOut));
    }
  }

  for (const adj of depositBalanceAdjustments) {
    const ymd = toJakartaYmd(adj.entryDate);
    const delta = roundCurrency(Number(adj.delta || 0));
    if (Math.abs(delta) < 0.005) continue;
    if (ymd === targetDate) {
      if (delta > 0) {
        localPosAdjOn.set(adj.depositAccountId, roundCurrency((localPosAdjOn.get(adj.depositAccountId) ?? 0) + delta));
      } else {
        localNegAdjOn.set(adj.depositAccountId, roundCurrency((localNegAdjOn.get(adj.depositAccountId) ?? 0) + delta));
      }
    } else if (ymd > targetDate) {
      if (delta > 0) {
        localPosAdjAfter.set(adj.depositAccountId, roundCurrency((localPosAdjAfter.get(adj.depositAccountId) ?? 0) + delta));
      } else {
        localNegAdjAfter.set(adj.depositAccountId, roundCurrency((localNegAdjAfter.get(adj.depositAccountId) ?? 0) + delta));
      }
    }
  }

  const localSoldOnAll = new Map<string, number>();
  const localSoldAfterAll = new Map<string, number>();
  const filteredSalesAgg = new Map<
    string,
    { soldCost: number; revenue: number; txIds: Set<string>; fallbackName?: string }
  >();

  for (const tx of salesTransactions) {
    if (tx.paymentStatus === 'VOID') continue;
    const txYmd = resolveSaleTransactionYmd(tx);
    if (txYmd < targetDate) continue;

    const allItemsSum = roundCurrency(
      tx.items.reduce((sum, it) => sum + Math.max(0, Number(it.lineTotal || 0)), 0)
    );
    const txRatio =
      allItemsSum > 0 && Number(tx.grandTotal || 0) < allItemsSum
        ? Math.max(0, Number(tx.grandTotal || 0)) / allItemsSum
        : 1;

    const matchesScope = matchesSaleFilters(tx, targetDate, cashierId, shiftCode);

    for (const item of tx.items) {
      const resolved = resolveSaleLineDepositCost(item, productById);
      if (!resolved) continue;
      const { depositAccountId: depId, costAmount } = resolved;

      if (txYmd === targetDate) {
        localSoldOnAll.set(depId, roundCurrency((localSoldOnAll.get(depId) ?? 0) + costAmount));
      } else if (txYmd > targetDate) {
        localSoldAfterAll.set(depId, roundCurrency((localSoldAfterAll.get(depId) ?? 0) + costAmount));
      }

      if (matchesScope) {
        const rev = roundCurrency(Math.max(0, Number(item.lineTotal || 0)) * txRatio);
        const prev = filteredSalesAgg.get(depId) ?? {
          soldCost: 0,
          revenue: 0,
          txIds: new Set<string>(),
          fallbackName: item.depositAccountName || productById.get(item.productId ?? '')?.depositAccountName,
        };
        prev.soldCost = roundCurrency(prev.soldCost + costAmount);
        prev.revenue = roundCurrency(prev.revenue + rev);
        prev.txIds.add(tx.id);
        filteredSalesAgg.set(depId, prev);
      }
    }
  }

  const normalizedShift = normalizeShiftCode(shiftCode);
  const checkMap = new Map<string, DailyDepositCheckRecord>();
  for (const chk of depositChecks) {
    if (
      chk.recapDate === targetDate &&
      normalizeShiftCode(chk.shiftCode) === normalizedShift &&
      chk.cashierScope === cashierScope
    ) {
      checkMap.set(chk.depositAccountId, chk);
    }
  }

  const seenIds = new Set<string>();
  const accountsToRender: Array<{
    id: string;
    code: string;
    provider: string;
    accountName: string;
    rawAccountName?: string;
    currentBalance: number;
    isActive: boolean;
  }> = [];

  for (const d of depositAccounts) {
    const srv = serverDepMap.get(d.id);
    const hasActivity =
      d.isActive !== false ||
      Math.abs(Number(d.balance || 0)) > 0.009 ||
      filteredSalesAgg.has(d.id) ||
      localTopupOn.has(d.id) ||
      localTopupAfter.has(d.id) ||
      localTrfInOn.has(d.id) ||
      localPosAdjOn.has(d.id) ||
      localPosAdjAfter.has(d.id) ||
      localNegAdjOn.has(d.id) ||
      localNegAdjAfter.has(d.id) ||
      checkMap.has(d.id) ||
      (srv
        ? srv.inOnDate > 0 ||
          srv.soldOnDateAll > 0 ||
          Math.abs(srv.adjOnDate) > 0.009 ||
          srv.inAfterDate > 0 ||
          srv.soldAfterDateAll > 0
        : false);
    if (!hasActivity) continue;
    seenIds.add(d.id);
    accountsToRender.push({
      id: d.id,
      code: d.code,
      provider: d.provider,
      accountName: resolveDepositBalanceName(d),
      rawAccountName: d.accountName,
      currentBalance: roundCurrency(Number(d.balance || 0)),
      isActive: d.isActive !== false,
    });
  }

  for (const [depId, agg] of filteredSalesAgg.entries()) {
    if (seenIds.has(depId)) continue;
    seenIds.add(depId);
    accountsToRender.push({
      id: depId,
      code: 'DEP',
      provider: 'Digital',
      accountName: agg.fallbackName || 'Saldo Digital Lainnya',
      rawAccountName: agg.fallbackName || '',
      currentBalance: 0,
      isActive: true,
    });
  }

  const allRows: DailyDigitalDepositRow[] = accountsToRender
    .map((acc) => {
      const srv = serverDepMap.get(acc.id);
      const inOnDate = srv
        ? roundCurrency(srv.inOnDate)
        : roundCurrency(
            (localTopupOn.get(acc.id) ?? 0) +
              (localTrfInOn.get(acc.id) ?? 0) +
              (localPosAdjOn.get(acc.id) ?? 0)
          );
      const inAfterDate = srv
        ? roundCurrency(srv.inAfterDate)
        : roundCurrency(
            (localTopupAfter.get(acc.id) ?? 0) +
              (localTrfInAfter.get(acc.id) ?? 0) +
              (localPosAdjAfter.get(acc.id) ?? 0)
          );
      const soldOnAll = srv
        ? roundCurrency(srv.soldOnDateAll)
        : roundCurrency(localSoldOnAll.get(acc.id) ?? 0);
      const soldAfterAll = srv
        ? roundCurrency(srv.soldAfterDateAll)
        : roundCurrency(localSoldAfterAll.get(acc.id) ?? 0);
      const adjOnDay = srv
        ? roundCurrency(srv.adjOnDate)
        : roundCurrency(localNegAdjOn.get(acc.id) ?? 0);
      const adjAfterDay = srv
        ? roundCurrency(srv.adjAfterDate)
        : roundCurrency(localNegAdjAfter.get(acc.id) ?? 0);

      const afterNetDelta = roundCurrency(inAfterDate - soldAfterAll + adjAfterDay);
      const closingBalance = roundCurrency(acc.currentBalance - afterNetDelta);

      const agg = filteredSalesAgg.get(acc.id);
      const isFullScope = cashierScope === 'ALL' && shiftCode === 'ALL';
      const soldAmount =
        isFullScope && srv
          ? roundCurrency(Math.max(agg?.soldCost ?? 0, soldOnAll))
          : roundCurrency(agg?.soldCost ?? 0);

      // Pastikan seluruh penambahan saldo positif masuk ke Saldo Masuk, dan transfer keluar / koreksi kurang / shift lain
      // disesuaikan ke Saldo Awal sehingga Saldo Akhir selalu = Saldo Awal + Saldo Masuk - Saldo Terjual
      const inAmount = roundCurrency(inOnDate + Math.max(0, adjOnDay));
      const openingBalance = roundCurrency(closingBalance - inAmount + soldAmount);
      const adjustmentAmount = 0;
      const adjustmentNote: string | undefined = undefined;

      const saved = checkMap.get(acc.id);
      const actualBalance =
        saved && saved.actualBalance !== null && saved.actualBalance !== undefined
          ? roundCurrency(Number(saved.actualBalance))
          : null;

      let varianceAmount: number | null = null;
      let status: OperationalCheckStatus = 'BELUM_DIPERIKSA';
      if (actualBalance !== null) {
        const diff = roundCurrency(actualBalance - closingBalance);
        if (Math.abs(diff) < 0.01) {
          varianceAmount = 0;
          status = 'SESUAI';
        } else if (diff > 0) {
          varianceAmount = diff;
          status = 'KELEBIHAN';
        } else {
          varianceAmount = diff;
          status = 'KEKURANGAN';
        }
      }

      const salesRevenue = roundCurrency(agg?.revenue ?? 0);
      const estimatedMargin = roundCurrency(Math.max(0, salesRevenue - soldAmount));

      return {
        depositAccountId: acc.id,
        code: acc.code,
        provider: acc.provider,
        accountName: acc.accountName,
        rawAccountName: acc.rawAccountName,
        isActive: acc.isActive,
        openingBalance,
        inAmount,
        soldAmount,
        salesRevenue,
        estimatedMargin,
        adjustmentAmount,
        adjustmentNote,
        closingBalance,
        actualBalance,
        varianceAmount,
        status,
        transactionCount: agg?.txIds.size ?? 0,
        checkedByName: saved?.checkedByName,
        updatedAt: saved?.updatedAt,
      };
    })
    .sort((a, b) => a.accountName.localeCompare(b.accountName));

  const filteredRows = allRows.filter((row) => {
    if (activityFilter === 'TERJUAL' && row.soldAmount <= 0) return false;
    if (activityFilter === 'TIDAK_TERJUAL' && row.soldAmount > 0) return false;
    return matchesUnorderedQuery(
      [row.accountName, row.rawAccountName, row.code, row.provider],
      searchQuery
    );
  });

  const paginated = paginateList(filteredRows, page, pageSize);

  const totals = filteredRows.reduce(
    (acc, row) => {
      acc.totalOpening = roundCurrency(acc.totalOpening + row.openingBalance);
      acc.totalIn = roundCurrency(acc.totalIn + row.inAmount);
      acc.totalSold = roundCurrency(acc.totalSold + row.soldAmount);
      acc.totalAdjustment = roundCurrency(acc.totalAdjustment + row.adjustmentAmount);
      acc.totalClosing = roundCurrency(acc.totalClosing + row.closingBalance);
      if (row.actualBalance !== null) {
        acc.totalActual = roundCurrency(acc.totalActual + row.actualBalance);
        acc.checkedCount += 1;
      } else {
        acc.uncheckedCount += 1;
      }
      if (row.status === 'KEKURANGAN') acc.shortageCount += 1;
      else if (row.status === 'KELEBIHAN') acc.surplusCount += 1;
      else if (row.status === 'SESUAI') acc.matchedCount += 1;
      return acc;
    },
    {
      totalOpening: 0,
      totalIn: 0,
      totalSold: 0,
      totalAdjustment: 0,
      totalClosing: 0,
      totalActual: 0,
      checkedCount: 0,
      uncheckedCount: 0,
      shortageCount: 0,
      surplusCount: 0,
      matchedCount: 0,
    }
  );

  return {
    allRows,
    filteredRows,
    pagedRows: paginated.items,
    page: paginated.page,
    totalPages: paginated.totalPages,
    totalItems: paginated.totalItems,
    totals,
  };
}

/**
 * BAGIAN 2: Laporan Penjualan Barang Fisik
 * - Sumber utama: SELURUH barang bertipe FISIK dari Master Data (termasuk yang tidak terjual & stok 0)
 * - Stok Akhir Sistem = Stok Awal + Jumlah Barang Beli (TOKO) - Jumlah Barang Terjual ± Mutasi Penyesuaian
 * - Menghindari penjumlahan satuan yang berbeda pada ringkasan unit
 */
export function buildDailyPhysicalStockReportRows(params: {
  recapDate: string;
  cashierId?: string;
  shiftCode?: DailyShiftCode;
  products: ProductItem[];
  salesTransactions: SalesTransactionRecord[];
  purchases: PurchaseRecord[];
  stockTransfers: StockTransferRecord[];
  stockAdjustments?: StockAdjustmentRecord[];
  rewardRedemptions?: RewardRedemptionRecord[];
  stockChecks?: DailyStockCheckRecord[];
  serverMovements?: DailyOperationalServerMovements | null;
  searchQuery?: string;
  activityFilter?: OperationalActivityFilter;
  page?: number;
  pageSize?: number;
}): DailyPhysicalStockReportResult {
  const {
    recapDate,
    cashierId = 'ALL',
    shiftCode = 'ALL',
    products,
    salesTransactions,
    purchases,
    stockTransfers,
    stockAdjustments = [],
    rewardRedemptions = [],
    stockChecks = [],
    serverMovements = null,
    searchQuery = '',
    activityFilter = 'ALL',
    page = 1,
    pageSize = 20,
  } = params;

  const targetDate = toJakartaYmd(recapDate);
  const cashierScope = cashierId && cashierId !== 'ALL' ? cashierId : 'ALL';
  const serverProdMap = new Map<string, DailyPhysicalMovementAgg>(
    serverMovements && serverMovements.recapDate === targetDate
      ? serverMovements.physicalProducts.map((p) => [p.productId, p])
      : []
  );

  // Agregasi lokal per produk FISIK
  const purTokoOn = new Map<string, number>();
  const purTokoAfter = new Map<string, number>();
  const purGudangOn = new Map<string, number>();
  for (const pur of purchases) {
    const ymd = toJakartaYmd(pur.purchaseDate || pur.createdAt);
    const loc = pur.targetLocation ?? 'GUDANG';
    for (const item of pur.items) {
      const qty = Math.max(0, Number(item.qty || 0));
      if (qty <= 0) continue;
      if (loc === 'TOKO') {
        if (ymd === targetDate) {
          purTokoOn.set(item.productId, roundQty((purTokoOn.get(item.productId) ?? 0) + qty));
        } else if (ymd > targetDate) {
          purTokoAfter.set(item.productId, roundQty((purTokoAfter.get(item.productId) ?? 0) + qty));
        }
      } else if (ymd === targetDate) {
        purGudangOn.set(item.productId, roundQty((purGudangOn.get(item.productId) ?? 0) + qty));
      }
    }
  }

  const trfTokoOn = new Map<string, number>();
  const trfTokoAfter = new Map<string, number>();
  for (const trf of stockTransfers) {
    if (!isProcessedStockTransfer(trf)) continue;
    const ymd = toJakartaYmd(trf.transferDate || trf.createdAt);
    const sign =
      (trf.toLocation === 'TOKO' ? 1 : 0) - (trf.fromLocation === 'TOKO' ? 1 : 0);
    if (sign === 0) continue;
    for (const item of trf.items) {
      const delta = roundQty(Math.max(0, Number(item.qty || 0)) * sign);
      if (ymd === targetDate) {
        trfTokoOn.set(item.productId, roundQty((trfTokoOn.get(item.productId) ?? 0) + delta));
      } else if (ymd > targetDate) {
        trfTokoAfter.set(item.productId, roundQty((trfTokoAfter.get(item.productId) ?? 0) + delta));
      }
    }
  }

  const opnTokoOn = new Map<string, number>();
  const opnTokoAfter = new Map<string, number>();
  for (const adj of stockAdjustments) {
    if (!isProcessedStockAdjustment(adj)) continue;
    const ymd = toJakartaYmd(adj.adjustmentDate || adj.createdAt);
    for (const item of adj.items) {
      if (item.location !== 'TOKO') continue;
      if (item.actualQty === null || item.actualQty === undefined) continue;
      const diff = roundQty(Number(item.diffQty || 0));
      if (ymd === targetDate) {
        opnTokoOn.set(item.productId, roundQty((opnTokoOn.get(item.productId) ?? 0) + diff));
      } else if (ymd > targetDate) {
        opnTokoAfter.set(item.productId, roundQty((opnTokoAfter.get(item.productId) ?? 0) + diff));
      }
    }
  }

  const rwdOn = new Map<string, number>();
  const rwdAfter = new Map<string, number>();
  for (const rw of rewardRedemptions) {
    if (rw.rewardType !== 'HADIAH_BARANG' || !rw.productId) continue;
    const qty = Math.max(0, Number(rw.qty || 0));
    if (qty <= 0) continue;
    const ymd = toJakartaYmd(rw.redemptionDate || rw.createdAt);
    if (ymd === targetDate) {
      rwdOn.set(rw.productId, roundQty((rwdOn.get(rw.productId) ?? 0) + qty));
    } else if (ymd > targetDate) {
      rwdAfter.set(rw.productId, roundQty((rwdAfter.get(rw.productId) ?? 0) + qty));
    }
  }

  const soldOnAll = new Map<string, number>();
  const soldAfterAll = new Map<string, number>();
  const filteredSoldAgg = new Map<string, { qty: number; txIds: Set<string> }>();

  for (const tx of salesTransactions) {
    if (tx.paymentStatus === 'VOID') continue;
    const txYmd = resolveSaleTransactionYmd(tx);
    if (txYmd < targetDate) continue;

    const matchesScope = matchesSaleFilters(tx, targetDate, cashierId, shiftCode);

    for (const item of tx.items) {
      if (item.productType !== 'FISIK' || !item.productId) continue;
      const qty = Math.max(0, Number(item.qty || 0));
      if (qty <= 0) continue;

      if (txYmd === targetDate) {
        soldOnAll.set(item.productId, roundQty((soldOnAll.get(item.productId) ?? 0) + qty));
      } else if (txYmd > targetDate) {
        soldAfterAll.set(item.productId, roundQty((soldAfterAll.get(item.productId) ?? 0) + qty));
      }

      if (matchesScope) {
        const prev = filteredSoldAgg.get(item.productId) ?? {
          qty: 0,
          txIds: new Set<string>(),
        };
        prev.qty = roundQty(prev.qty + qty);
        prev.txIds.add(tx.id);
        filteredSoldAgg.set(item.productId, prev);
      }
    }
  }

  const normalizedShift = normalizeShiftCode(shiftCode);
  const checkMap = new Map<string, DailyStockCheckRecord>();
  for (const chk of stockChecks) {
    if (
      chk.recapDate === targetDate &&
      normalizeShiftCode(chk.shiftCode) === normalizedShift &&
      chk.cashierScope === cashierScope
    ) {
      checkMap.set(chk.productId, chk);
    }
  }

  const physicalProducts = products.filter((p) => {
    if (p.productType !== 'FISIK') return false;
    const stockToko = resolveProductStocks(p).stockToko;
    const srv = serverProdMap.get(p.id);
    if (p.isActive !== false) return true;
    return (
      stockToko > 0 ||
      filteredSoldAgg.has(p.id) ||
      purTokoOn.has(p.id) ||
      purTokoAfter.has(p.id) ||
      trfTokoOn.has(p.id) ||
      opnTokoOn.has(p.id) ||
      checkMap.has(p.id) ||
      Boolean(
        srv &&
          (srv.purchasedTokoOnDate > 0 ||
            srv.soldOnDateAll > 0 ||
            Math.abs(srv.transferTokoOnDate) > 0.001 ||
            Math.abs(srv.opnameTokoOnDate) > 0.001)
      )
    );
  });

  const isFullScope = cashierScope === 'ALL' && shiftCode === 'ALL';

  const allRows: DailyPhysicalStockRow[] = physicalProducts
    .map((prod) => {
      const currentToko = roundQty(resolveProductStocks(prod).stockToko);
      const srv = serverProdMap.get(prod.id);

      const purchasedQty = srv
        ? roundQty(srv.purchasedTokoOnDate)
        : roundQty(purTokoOn.get(prod.id) ?? 0);
      const purchasedAfter = srv
        ? roundQty(srv.purchasedTokoAfterDate)
        : roundQty(purTokoAfter.get(prod.id) ?? 0);
      const gudangPurchasedQty = srv
        ? roundQty(srv.purchasedGudangOnDate)
        : roundQty(purGudangOn.get(prod.id) ?? 0);

      const soldDayAll = srv
        ? roundQty(srv.soldOnDateAll)
        : roundQty(soldOnAll.get(prod.id) ?? 0);
      const soldAfter = srv
        ? roundQty(srv.soldAfterDateAll)
        : roundQty(soldAfterAll.get(prod.id) ?? 0);

      const transferOn = srv
        ? roundQty(srv.transferTokoOnDate)
        : roundQty(trfTokoOn.get(prod.id) ?? 0);
      const transferAfter = srv
        ? roundQty(srv.transferTokoAfterDate)
        : roundQty(trfTokoAfter.get(prod.id) ?? 0);

      const opnameOn = srv
        ? roundQty(srv.opnameTokoOnDate)
        : roundQty(opnTokoOn.get(prod.id) ?? 0);
      const opnameAfter = srv
        ? roundQty(srv.opnameTokoAfterDate)
        : roundQty(opnTokoAfter.get(prod.id) ?? 0);

      const rewardOn = srv ? roundQty(srv.rewardOnDate) : roundQty(rwdOn.get(prod.id) ?? 0);
      const rewardAfter = srv
        ? roundQty(srv.rewardAfterDate)
        : roundQty(rwdAfter.get(prod.id) ?? 0);

      const afterNetDelta = roundQty(
        purchasedAfter - soldAfter + transferAfter + opnameAfter - rewardAfter
      );
      const closingAll = roundQty(currentToko - afterNetDelta);
      const dayNetDeltaAll = roundQty(
        purchasedQty - soldDayAll + transferOn + opnameOn - rewardOn
      );
      const openingQty = roundQty(closingAll - dayNetDeltaAll);

      const agg = filteredSoldAgg.get(prod.id);
      const soldQty =
        isFullScope && srv
          ? roundQty(Math.max(agg?.qty ?? 0, soldDayAll))
          : roundQty(agg?.qty ?? 0);

      const otherScopeSoldQty = isFullScope ? 0 : roundQty(Math.max(0, soldDayAll - soldQty));
      const adjustmentQty = roundQty(transferOn + opnameOn - rewardOn - otherScopeSoldQty);
      const closingQty = roundQty(openingQty + purchasedQty - soldQty + adjustmentQty);

      const adjParts: string[] = [];
      if (Math.abs(transferOn) >= 0.001) {
        adjParts.push(`Mutasi Toko ${transferOn > 0 ? '+' : ''}${transferOn}`);
      }
      if (Math.abs(opnameOn) >= 0.001) {
        adjParts.push(`Opname ${opnameOn > 0 ? '+' : ''}${opnameOn}`);
      }
      if (rewardOn >= 0.001) {
        adjParts.push(`Hadiah Poin -${rewardOn}`);
      }
      if (otherScopeSoldQty >= 0.001) {
        adjParts.push(`Shift/Kasir lain -${otherScopeSoldQty}`);
      }
      if (gudangPurchasedQty >= 0.001) {
        adjParts.push(`Beli ke Gudang +${gudangPurchasedQty} (belum mutasi ke Toko)`);
      }

      const saved = checkMap.get(prod.id);
      const actualQty =
        saved && saved.actualQty !== null && saved.actualQty !== undefined
          ? roundQty(Number(saved.actualQty))
          : null;

      let varianceQty: number | null = null;
      let status: OperationalCheckStatus = 'BELUM_DIPERIKSA';
      if (actualQty !== null) {
        const diff = roundQty(actualQty - closingQty);
        if (Math.abs(diff) < 0.001) {
          varianceQty = 0;
          status = 'SESUAI';
        } else if (diff > 0) {
          varianceQty = diff;
          status = 'KELEBIHAN';
        } else {
          varianceQty = diff;
          status = 'KEKURANGAN';
        }
      }

      return {
        productId: prod.id,
        sku: prod.sku,
        barcode: prod.barcode ?? '',
        itemName: prod.name,
        categoryName: prod.categoryName || prod.jenisProduk || 'Umum',
        unitName: (prod.unitName || 'PCS').toUpperCase(),
        isActive: prod.isActive !== false,
        openingQty,
        purchasedQty,
        gudangPurchasedQty,
        soldQty,
        adjustmentQty,
        adjustmentNote: adjParts.length > 0 ? adjParts.join(' · ') : undefined,
        closingQty,
        actualQty,
        varianceQty,
        status,
        transactionCount: agg?.txIds.size ?? 0,
        checkedByName: saved?.checkedByName,
        updatedAt: saved?.updatedAt,
      };
    })
    .sort((a, b) => a.itemName.localeCompare(b.itemName));

  const filteredRows = allRows.filter((row) => {
    if (activityFilter === 'TERJUAL' && row.soldQty <= 0) return false;
    if (activityFilter === 'TIDAK_TERJUAL' && row.soldQty > 0) return false;
    return matchesUnorderedQuery(
      [row.itemName, row.sku, row.barcode, row.categoryName],
      searchQuery
    );
  });

  const paginated = paginateList(filteredRows, page, pageSize);

  const unitMap = new Map<string, DailyPhysicalUnitSummary>();
  let soldSkus = 0;
  let unsoldSkus = 0;
  let checkedCount = 0;
  let uncheckedCount = 0;
  let shortageCount = 0;
  let surplusCount = 0;
  let matchedCount = 0;

  for (const row of filteredRows) {
    if (row.soldQty > 0) soldSkus += 1;
    else unsoldSkus += 1;
    if (row.actualQty !== null) checkedCount += 1;
    else uncheckedCount += 1;
    if (row.status === 'KEKURANGAN') shortageCount += 1;
    else if (row.status === 'KELEBIHAN') surplusCount += 1;
    else if (row.status === 'SESUAI') matchedCount += 1;

    const cur = unitMap.get(row.unitName) ?? {
      unitName: row.unitName,
      itemCount: 0,
      totalOpening: 0,
      totalPurchased: 0,
      totalSold: 0,
      totalAdjustment: 0,
      totalClosing: 0,
    };
    cur.itemCount += 1;
    cur.totalOpening = roundQty(cur.totalOpening + row.openingQty);
    cur.totalPurchased = roundQty(cur.totalPurchased + row.purchasedQty);
    cur.totalSold = roundQty(cur.totalSold + row.soldQty);
    cur.totalAdjustment = roundQty(cur.totalAdjustment + row.adjustmentQty);
    cur.totalClosing = roundQty(cur.totalClosing + row.closingQty);
    unitMap.set(row.unitName, cur);
  }

  return {
    allRows,
    filteredRows,
    pagedRows: paginated.items,
    page: paginated.page,
    totalPages: paginated.totalPages,
    totalItems: paginated.totalItems,
    unitSummaries: Array.from(unitMap.values()).sort((a, b) =>
      a.unitName.localeCompare(b.unitName)
    ),
    counts: {
      totalSkus: filteredRows.length,
      soldSkus,
      unsoldSkus,
      checkedCount,
      uncheckedCount,
      shortageCount,
      surplusCount,
      matchedCount,
    },
  };
}

/**
 * BAGIAN 3: Biaya Pengeluaran (Single Source of Truth + Anti Double-Counting + Soft Delete)
 */
export function buildDailyOperationalExpenses(params: {
  recapDate: string;
  shiftCode?: DailyShiftCode;
  cashierId?: string;
  cashierName?: string;
  dailyCashExpenses: DailyCashExpenseRecord[];
  expenses: ExpenseRecord[];
  cashAccounts: CashAccount[];
}): DailyOperationalExpensesResult {
  const {
    recapDate,
    shiftCode = 'ALL',
    cashierId = 'ALL',
    cashierName,
    dailyCashExpenses,
    expenses,
    cashAccounts,
  } = params;

  const targetDate = toJakartaYmd(recapDate);
  const linkedExpenseIds = new Set<string>();
  for (const row of dailyCashExpenses) {
    if (row.linkedExpenseId) {
      linkedExpenseIds.add(row.linkedExpenseId);
    }
  }

  const activeRows: DailyOperationalExpenseItem[] = [];
  const cancelledRows: DailyCashExpenseRecord[] = [];

  const normalizedShift = normalizeShiftCode(shiftCode);
  for (const row of dailyCashExpenses) {
    if (toJakartaYmd(row.recapDate) !== targetDate) continue;
    if (normalizedShift !== 'ALL' && normalizeShiftCode(row.shiftCode) !== normalizedShift) continue;
    if (cashierId && cashierId !== 'ALL' && row.cashierId !== cashierId) continue;

    if (row.isDeleted) {
      cancelledRows.push(row);
    } else {
      activeRows.push({
        id: row.id,
        source: 'DAILY_CASH',
        recapDate: row.recapDate,
        shiftCode: row.shiftCode,
        cashierId: row.cashierId,
        cashierName: row.cashierName,
        description: row.description,
        amount: roundCurrency(Math.max(0, Number(row.amount || 0))),
        paymentMethod: row.paymentMethod,
        linkedExpenseId: row.linkedExpenseId,
        canCancel: true,
        createdByName: row.createdByName,
        createdAt: row.createdAt,
      });
    }
  }

  // Sertakan biaya tunai dari modul Akuntansi hanya jika belum terhubung ke daily_cash_expenses (anti double count)
  const tunaiCashIds = new Set(
    cashAccounts.filter((c) => c.type === 'TUNAI').map((c) => c.id)
  );
  for (const ex of expenses) {
    if (linkedExpenseIds.has(ex.id)) continue;
    if (toJakartaYmd(ex.entryDate) !== targetDate) continue;
    if (ex.entryType === 'MODAL') continue;
    const isTunai =
      tunaiCashIds.size > 0
        ? tunaiCashIds.has(ex.cashAccountId)
        : ex.cashAccountName.toLowerCase().includes('kas') ||
          ex.cashAccountName.toLowerCase().includes('tunai');
    if (!isTunai) continue;

    if (cashierId && cashierId !== 'ALL') {
      if (
        !cashierName ||
        ex.createdBy.trim().toLowerCase() !== cashierName.trim().toLowerCase()
      ) {
        continue;
      }
    }

    activeRows.push({
      id: ex.id,
      source: 'AKUNTANSI',
      recapDate: toJakartaYmd(ex.entryDate),
      shiftCode: 'ALL',
      cashierId: 'ALL',
      cashierName: ex.createdBy,
      description: ex.description,
      amount: roundCurrency(Math.max(0, Number(ex.amount || 0))),
      paymentMethod: 'TUNAI',
      linkedExpenseId: ex.id,
      canCancel: false,
      createdByName: ex.createdBy,
      createdAt: ex.createdAt,
    });
  }

  activeRows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  cancelledRows.sort((a, b) =>
    (b.deletedAt ?? b.createdAt).localeCompare(a.deletedAt ?? a.createdAt)
  );

  let totalCashExpenses = 0;
  let totalNonCashExpenses = 0;
  for (const r of activeRows) {
    if (r.paymentMethod === 'TUNAI') {
      totalCashExpenses = roundCurrency(totalCashExpenses + r.amount);
    } else {
      totalNonCashExpenses = roundCurrency(totalNonCashExpenses + r.amount);
    }
  }

  return {
    activeRows,
    cancelledRows,
    totalCashExpenses,
    totalNonCashExpenses,
  };
}

/**
 * BAGIAN 4: Perhitungan Jumlah Uang di Laci Kasir
 * - Hanya menghitung pembayaran tunai (cashAllocated) — mengecualikan QRIS, Transfer, & Piutang
 * - Pembayaran campuran hanya diambil porsi tunai netto (cashAllocated)
 * - Uang Aktual kosong = null ("Belum Diperiksa"), 0 diizinkan, negatif ditolak
 * - Selisih Kas = Uang Aktual - Uang Tunai Seharusnya
 */
export function buildDailyDrawerReconciliation(params: {
  recapDate: string;
  cashierId?: string;
  shiftCode?: DailyShiftCode;
  openingDrawerCash: number;
  otherCashMutation?: number;
  actualDrawerCash: number | null;
  salesTransactions: SalesTransactionRecord[];
  cashExpensesTotal: number;
}): DailyDrawerReconciliationResult {
  const {
    recapDate,
    cashierId = 'ALL',
    shiftCode = 'ALL',
    openingDrawerCash,
    otherCashMutation = 0,
    actualDrawerCash,
    salesTransactions,
    cashExpensesTotal,
  } = params;

  const targetDate = toJakartaYmd(recapDate);
  let cashSalesTotal = 0;
  let qrisSalesTotal = 0;
  let transferSalesTotal = 0;
  let receivableSalesTotal = 0;

  for (const tx of salesTransactions) {
    if (!matchesSaleFilters(tx, targetDate, cashierId, shiftCode)) continue;
    cashSalesTotal = roundCurrency(cashSalesTotal + Math.max(0, Number(tx.cashAllocated || 0)));
    qrisSalesTotal = roundCurrency(qrisSalesTotal + Math.max(0, Number(tx.qrisAllocated || 0)));
    transferSalesTotal = roundCurrency(
      transferSalesTotal + Math.max(0, Number(tx.transferAllocated || 0))
    );
    receivableSalesTotal = roundCurrency(
      receivableSalesTotal + Math.max(0, Number(tx.receivableAmount || 0))
    );
  }

  const safeOpening = roundCurrency(Math.max(0, Number(openingDrawerCash || 0)));
  const safeExpenses = roundCurrency(Math.max(0, Number(cashExpensesTotal || 0)));
  const safeMutation = roundCurrency(Number(otherCashMutation || 0));
  const expectedDrawerCash = roundCurrency(
    safeOpening + cashSalesTotal - safeExpenses + safeMutation
  );

  if (actualDrawerCash === null || actualDrawerCash === undefined) {
    return {
      openingDrawerCash: safeOpening,
      cashSalesTotal,
      qrisSalesTotal,
      transferSalesTotal,
      receivableSalesTotal,
      cashExpensesTotal: safeExpenses,
      otherCashMutation: safeMutation,
      expectedDrawerCash,
      actualDrawerCash: null,
      drawerVariance: null,
      status: 'BELUM_DIPERIKSA',
      legacyStatus: 'PAS',
      legacyVarianceAmount: 0,
    };
  }

  const safeActual = roundCurrency(Math.max(0, Number(actualDrawerCash)));
  const rawDiff = roundCurrency(safeActual - expectedDrawerCash);

  let status: DrawerVarianceStatus = 'SESUAI';
  let drawerVariance = 0;
  let legacyStatus: RecapVarianceStatus = 'PAS';
  let legacyVarianceAmount = 0;

  if (rawDiff > 0.009) {
    status = 'LEBIH';
    drawerVariance = rawDiff;
    legacyStatus = 'LEBIH';
    legacyVarianceAmount = roundCurrency(-rawDiff);
  } else if (rawDiff < -0.009) {
    status = 'KURANG';
    drawerVariance = rawDiff;
    legacyStatus = 'KURANG';
    legacyVarianceAmount = roundCurrency(Math.abs(rawDiff));
  }

  return {
    openingDrawerCash: safeOpening,
    cashSalesTotal,
    qrisSalesTotal,
    transferSalesTotal,
    receivableSalesTotal,
    cashExpensesTotal: safeExpenses,
    otherCashMutation: safeMutation,
    expectedDrawerCash,
    actualDrawerCash: safeActual,
    drawerVariance,
    status,
    legacyStatus,
    legacyVarianceAmount,
  };
}

/**
 * Fungsi legacy untuk kompatibilitas backward & Laporan Kekurangan Kasir:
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
      prev.soldQty = roundQty(prev.soldQty + qty);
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
      prev.totalQty = roundQty(prev.totalQty + Math.max(0, Number(item.qty || 0)));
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

export function filterAndSummarizeCashierRecaps(params: {
  recaps: DailyCashierRecapRecord[];
  period: CashierRecapFilterPeriod;
  dailyDate: string;
  monthlyValue: string;
  rangeStart: string;
  rangeEnd: string;
  cashierFilter?: string;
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
