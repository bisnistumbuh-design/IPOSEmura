import type {
  AppUserRecord,
  CartItem,
  CashAccount,
  CustomExpenseCategory,
  CustomerDiscountRule,
  CustomerPaymentRecord,
  CustomerRecord,
  DepositAccount,
  DepositTopupRecord,
  DepositTransferRecord,
  DiscountCodeRecord,
  EmuraRole,
  ExpenseCategoryType,
  ExpenseRecord,
  JournalEntryRecord,
  ProductCategoryRecord,
  ProductItem,
  PurchaseLineRecord,
  PurchasePaymentMethod,
  PurchaseRecord,
  RewardRedemptionRecord,
  SaleLineItemRecord,
  SalesSummaryRecord,
  SalesTransactionRecord,
  StockAdjustmentRecord,
  StockLocation,
  StockTransferRecord,
  SupplierRecord,
} from '../types/emura';
import {
  calculateCartSummary,
  calculateSplitPayment,
  getJakartaDateParts,
  resolveCustomerDiscount,
  resolvePromoCodeDiscount,
  roundCurrency,
  type SplitPaymentResult,
} from './posCalculator';
import {
  buildApPaymentJournalLines,
  buildDepositTopupJournalLines,
  buildDepositTransferJournalLines,
  buildExpenseOrCapitalJournalLines,
  buildInternalTransferJournalLines,
  buildPosSaleJournalLines,
  buildPurchaseJournalLines,
  calculatePurchaseSummary,
  computeWarrantyUntil,
  isProcessedStockAdjustment,
  isProcessedStockTransfer,
  resolveDepositBalanceName,
  resolveProductLifecycleType,
  resolveProductStocks,
  sortTunaiCashAccounts,
  validatePhysicalStoreStockAvailability,
} from './purchaseAndAccounting';
import { canEditSalesFromList } from './rbac';

export function resolveSaleTransactionYmd(
  sale: Pick<SalesTransactionRecord, 'createdAt' | 'saleDate'>
): string {
  if (sale.saleDate && /^\d{4}-\d{2}-\d{2}$/.test(sale.saleDate)) {
    return sale.saleDate;
  }
  const dt = new Date(sale.createdAt);
  if (Number.isNaN(dt.getTime())) {
    return sale.createdAt.slice(0, 10);
  }
  return getJakartaDateParts(dt).ymd;
}

export function resolvePosTargetCashAccount(
  cashAccounts: CashAccount[],
  channel: 'TUNAI' | 'QRIS' | 'TRANSFER',
  explicitId?: string | null,
  explicitName?: string
): CashAccount | undefined {
  if (explicitId) {
    const byId = cashAccounts.find((a) => a.id === explicitId);
    if (byId && (channel !== 'TUNAI' || byId.type === 'TUNAI')) return byId;
  }
  if (explicitName) {
    const byName = cashAccounts.find(
      (a) =>
        a.name.trim().toLowerCase() === explicitName.trim().toLowerCase() &&
        (channel !== 'TUNAI' || a.type === 'TUNAI')
    );
    if (byName) return byName;
  }
  const active = cashAccounts.filter((a) => a.isActive !== false);
  const pool = active.length > 0 ? active : cashAccounts;

  if (channel === 'TUNAI') {
    return sortTunaiCashAccounts(pool)[0] ?? sortTunaiCashAccounts(cashAccounts)[0];
  }
  if (channel === 'QRIS') {
    return (
      pool.find((a) => a.type === 'QRIS') ??
      pool.find((a) => a.type === 'EWALLET') ??
      pool.find((a) => a.type === 'BANK')
    );
  }
  return (
    pool.find((a) => a.type === 'BANK') ??
    pool.find((a) => a.type === 'EWALLET') ??
    pool.find((a) => a.type === 'QRIS')
  );
}

export interface PosSaleRollbackResult {
  deletedIds: string[];
  deletedCount: number;
  deletedOmzet: number;
  totalCashReversed: number;
  totalDepositRestored: number;
  totalStockTokoRestored: number;
  salesTransactions: SalesTransactionRecord[];
  salesRows: SalesSummaryRecord[];
  products: ProductItem[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  customers: CustomerRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  journalEntries: JournalEntryRecord[];
}

export function resolveSaleItemDepositRestoration(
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
  productMap: ReadonlyMap<string, ProductItem>
): { depositAccountId: string; restoreAmount: number } | null {
  const product = item.productId ? productMap.get(item.productId) : undefined;
  const isDigital =
    item.productType === 'SALDO_DIGITAL' ||
    product?.productType === 'SALDO_DIGITAL' ||
    item.sku === 'DEP-DIRECT';
  if (!isDigital) return null;

  const depositAccountId = item.depositAccountId ?? product?.depositAccountId;
  if (!depositAccountId) return null;

  const qty = Math.max(0, Number(item.qty) || 0);
  const lineModal = roundCurrency(Math.max(0, Number(item.purchasePrice) || 0) * qty);
  const openClosingDelta =
    item.depositOpeningBalance !== undefined &&
    item.depositClosingBalance !== undefined &&
    Number(item.depositOpeningBalance) > Number(item.depositClosingBalance)
      ? roundCurrency(Number(item.depositOpeningBalance) - Number(item.depositClosingBalance))
      : 0;
  const restoreAmount = roundCurrency(Math.max(lineModal, openClosingDelta));
  if (restoreAmount <= 0) return null;

  return { depositAccountId, restoreAmount };
}

/**
 * Menghapus 1 atau lebih transaksi POS beserta seluruh integrasinya secara bersih:
 * - Mengembalikan Stok Toko & statistik terjual produk
 * - Mengembalikan Saldo Akun Deposit Digital sebesar modal yang terpakai
 * - Mengurangi Saldo Rekening KAS (Tunai, QRIS, Transfer Bank/E-Wallet) sesuai akun tujuan
 * - Mengembalikan status piutang, total dibayar, jumlah nota, & poin pelanggan
 * - Mengaktifkan kembali voucher poin reward jika terpakai
 * - Menghapus Jurnal GL POS_SALE terkait
 */
export function rollbackPosSalesBatch(params: {
  saleIdsToDelete: string[];
  salesTransactions: SalesTransactionRecord[];
  salesRows: SalesSummaryRecord[];
  products: ProductItem[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  customers: CustomerRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  journalEntries: JournalEntryRecord[];
}): PosSaleRollbackResult {
  const targetSet = new Set(params.saleIdsToDelete);
  const targetSales = params.salesTransactions.filter(
    (s) => targetSet.has(s.id) && s.paymentStatus !== 'VOID'
  );
  const deletedIdSet = new Set(targetSales.map((s) => s.id));
  const productMap = new Map<string, ProductItem>(params.products.map((p) => [p.id, p]));

  const tokoRestoreByProduct = new Map<string, number>();
  const soldQtyRevertByProduct = new Map<string, number>();
  const soldRevRevertByProduct = new Map<string, number>();
  const depositRestoreById = new Map<string, number>();
  const cashRevertById = new Map<string, number>();
  const customerRevert = new Map<
    string,
    { invoiceCount: number; billed: number; paid: number; receivable: number; points: number }
  >();
  const voucherIdsToRestore = new Set<string>();

  let deletedOmzet = 0;
  let totalCashReversed = 0;
  let totalDepositRestored = 0;
  let totalStockTokoRestored = 0;

  for (const sale of targetSales) {
    deletedOmzet = roundCurrency(deletedOmzet + (Number(sale.grandTotal) || 0));

    for (const item of sale.items) {
      const qty = Math.max(0, Number(item.qty) || 0);
      const lineTotal = Math.max(0, Number(item.lineTotal) || 0);

      if (item.productId) {
        soldQtyRevertByProduct.set(
          item.productId,
          (soldQtyRevertByProduct.get(item.productId) ?? 0) + qty
        );
        soldRevRevertByProduct.set(
          item.productId,
          roundCurrency((soldRevRevertByProduct.get(item.productId) ?? 0) + lineTotal)
        );
        if (item.productType === 'FISIK' && qty > 0) {
          tokoRestoreByProduct.set(
            item.productId,
            Math.round(((tokoRestoreByProduct.get(item.productId) ?? 0) + qty) * 1000) / 1000
          );
          totalStockTokoRestored =
            Math.round((totalStockTokoRestored + qty) * 1000) / 1000;
        }
      }

      const depRestore = resolveSaleItemDepositRestoration(item, productMap);
      if (depRestore) {
        depositRestoreById.set(
          depRestore.depositAccountId,
          roundCurrency(
            (depositRestoreById.get(depRestore.depositAccountId) ?? 0) + depRestore.restoreAmount
          )
        );
        totalDepositRestored = roundCurrency(totalDepositRestored + depRestore.restoreAmount);
      }
    }

    const cashAmt = roundCurrency(Math.max(0, Number(sale.cashAllocated) || 0));
    const qrisAmt = roundCurrency(Math.max(0, Number(sale.qrisAllocated) || 0));
    const trfAmt = roundCurrency(Math.max(0, Number(sale.transferAllocated) || 0));

    if (cashAmt > 0) {
      const cashAcc = resolvePosTargetCashAccount(
        params.cashAccounts,
        'TUNAI',
        sale.cashAccountId,
        sale.cashAccountName
      );
      if (cashAcc) {
        cashRevertById.set(
          cashAcc.id,
          roundCurrency((cashRevertById.get(cashAcc.id) ?? 0) + cashAmt)
        );
        totalCashReversed = roundCurrency(totalCashReversed + cashAmt);
      }
    }

    if (qrisAmt > 0) {
      const qrisAcc = resolvePosTargetCashAccount(
        params.cashAccounts,
        'QRIS',
        sale.qrisAccountId,
        sale.qrisAccountName
      );
      if (qrisAcc) {
        cashRevertById.set(
          qrisAcc.id,
          roundCurrency((cashRevertById.get(qrisAcc.id) ?? 0) + qrisAmt)
        );
        totalCashReversed = roundCurrency(totalCashReversed + qrisAmt);
      }
    }

    if (trfAmt > 0) {
      const trfAcc = resolvePosTargetCashAccount(
        params.cashAccounts,
        'TRANSFER',
        sale.transferAccountId,
        sale.transferAccountName
      );
      if (trfAcc) {
        cashRevertById.set(
          trfAcc.id,
          roundCurrency((cashRevertById.get(trfAcc.id) ?? 0) + trfAmt)
        );
        totalCashReversed = roundCurrency(totalCashReversed + trfAmt);
      }
    }

    if (sale.customerId) {
      const paidNow = roundCurrency(cashAmt + qrisAmt + trfAmt);
      const earnedPts = Math.floor(paidNow / 10_000);
      const prev = customerRevert.get(sale.customerId) ?? {
        invoiceCount: 0,
        billed: 0,
        paid: 0,
        receivable: 0,
        points: 0,
      };
      customerRevert.set(sale.customerId, {
        invoiceCount: prev.invoiceCount + 1,
        billed: roundCurrency(prev.billed + (Number(sale.grandTotal) || 0)),
        paid: roundCurrency(prev.paid + paidNow),
        receivable: roundCurrency(
          prev.receivable + Math.max(0, Number(sale.receivableAmount) || 0)
        ),
        points: prev.points + earnedPts,
      });
    }

    if (sale.rewardRedemptionId) {
      voucherIdsToRestore.add(sale.rewardRedemptionId);
    }
  }

  const nextProducts = params.products.map((p) => {
    const qtyRevert = soldQtyRevertByProduct.get(p.id) ?? 0;
    const revRevert = soldRevRevertByProduct.get(p.id) ?? 0;
    const tokoRestore = tokoRestoreByProduct.get(p.id) ?? 0;
    if (qtyRevert <= 0 && revRevert <= 0 && tokoRestore <= 0) return p;

    if (p.productType !== 'FISIK') {
      return {
        ...p,
        soldQty: Math.max(0, p.soldQty - qtyRevert),
        soldRevenue: roundCurrency(Math.max(0, p.soldRevenue - revRevert)),
      };
    }

    const stocks = resolveProductStocks(p);
    const nextToko = Math.round((stocks.stockToko + tokoRestore) * 1000) / 1000;
    const nextTotal = Math.round((stocks.stockGudang + nextToko) * 1000) / 1000;
    return {
      ...p,
      stockGudang: stocks.stockGudang,
      stockToko: nextToko,
      stockQty: nextTotal,
      soldQty: Math.max(0, p.soldQty - qtyRevert),
      soldRevenue: roundCurrency(Math.max(0, p.soldRevenue - revRevert)),
    };
  });

  const nextDepositAccounts = params.depositAccounts.map((dep) => {
    const restore = depositRestoreById.get(dep.id) ?? 0;
    return restore > 0 ? { ...dep, balance: roundCurrency(dep.balance + restore) } : dep;
  });

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    const revert = cashRevertById.get(acc.id) ?? 0;
    return revert > 0
      ? { ...acc, balance: roundCurrency(Math.max(0, acc.balance - revert)) }
      : acc;
  });

  const nextCustomers = params.customers.map((c) => {
    const rev = customerRevert.get(c.id);
    if (!rev) return c;
    return {
      ...c,
      invoiceCount: Math.max(0, c.invoiceCount - rev.invoiceCount),
      totalBilled: roundCurrency(Math.max(0, c.totalBilled - rev.billed)),
      totalPaid: roundCurrency(Math.max(0, c.totalPaid - rev.paid)),
      receivableBalance: roundCurrency(Math.max(0, c.receivableBalance - rev.receivable)),
      pointsBalance: Math.max(0, c.pointsBalance - rev.points),
    };
  });

  const nextRewardRedemptions = params.rewardRedemptions.map((r) =>
    voucherIdsToRestore.has(r.id) ? { ...r, isUsed: false } : r
  );

  const nextJournalEntries = params.journalEntries.filter(
    (j) => !(j.referenceType === 'POS_SALE' && deletedIdSet.has(j.referenceId))
  );

  return {
    deletedIds: Array.from(deletedIdSet),
    deletedCount: targetSales.length,
    deletedOmzet,
    totalCashReversed,
    totalDepositRestored,
    totalStockTokoRestored,
    salesTransactions: params.salesTransactions.filter((s) => !deletedIdSet.has(s.id)),
    salesRows: params.salesRows.filter((r) => !deletedIdSet.has(r.id)),
    products: nextProducts,
    depositAccounts: nextDepositAccounts,
    cashAccounts: nextCashAccounts,
    customers: nextCustomers,
    rewardRedemptions: nextRewardRedemptions,
    journalEntries: nextJournalEntries,
  };
}

/**
 * Mengembalikan seluruh saldo KAS Konsolidasi, Akun Deposit Digital, Stok Barang Fisik,
 * serta saldo piutang/poin pelanggan ke kondisi awal sebelum seluruh transaksi dijalankan
 * ketika Mode 1 (HAPUS TRANSAKSI) dieksekusi.
 */
export function rollbackAllTransactionsForReset(params: {
  cashAccounts: CashAccount[];
  depositAccounts: DepositAccount[];
  products: ProductItem[];
  customers: CustomerRecord[];
  salesTransactions: SalesTransactionRecord[];
  purchases: PurchaseRecord[];
  stockTransfers: StockTransferRecord[];
  stockAdjustments: StockAdjustmentRecord[];
  expenses: ExpenseRecord[];
  depositTopups: DepositTopupRecord[];
  depositTransfers?: DepositTransferRecord[];
  customerPayments: CustomerPaymentRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  journalEntries: JournalEntryRecord[];
}): {
  cashAccounts: CashAccount[];
  depositAccounts: DepositAccount[];
  products: ProductItem[];
  customers: CustomerRecord[];
} {
  const cashDelta = new Map<string, number>();
  const depositDelta = new Map<string, number>();
  const gudangDelta = new Map<string, number>();
  const tokoDelta = new Map<string, number>();
  const customerPointsDelta = new Map<string, number>();
  const productMap = new Map<string, ProductItem>(params.products.map((p) => [p.id, p]));

  const addCashDelta = (accId: string | undefined | null, delta: number) => {
    if (!accId || Math.abs(delta) < 0.001) return;
    cashDelta.set(accId, roundCurrency((cashDelta.get(accId) ?? 0) + delta));
  };

  const addDepositDelta = (depId: string | undefined | null, delta: number) => {
    if (!depId || Math.abs(delta) < 0.001) return;
    depositDelta.set(depId, roundCurrency((depositDelta.get(depId) ?? 0) + delta));
  };

  // 1. Reverse POS sales (cash/qris/transfer out, deposit modal back in, toko stock back in, earned points out)
  for (const sale of params.salesTransactions) {
    if (sale.paymentStatus === 'VOID') continue;

    const cashAmt = roundCurrency(Math.max(0, Number(sale.cashAllocated) || 0));
    const qrisAmt = roundCurrency(Math.max(0, Number(sale.qrisAllocated) || 0));
    const trfAmt = roundCurrency(Math.max(0, Number(sale.transferAllocated) || 0));

    if (cashAmt > 0) {
      const cashAcc = resolvePosTargetCashAccount(
        params.cashAccounts,
        'TUNAI',
        sale.cashAccountId,
        sale.cashAccountName
      );
      addCashDelta(cashAcc?.id, -cashAmt);
    }
    if (qrisAmt > 0) {
      const qrisAcc = resolvePosTargetCashAccount(
        params.cashAccounts,
        'QRIS',
        sale.qrisAccountId,
        sale.qrisAccountName
      );
      addCashDelta(qrisAcc?.id, -qrisAmt);
    }
    if (trfAmt > 0) {
      const trfAcc = resolvePosTargetCashAccount(
        params.cashAccounts,
        'TRANSFER',
        sale.transferAccountId,
        sale.transferAccountName
      );
      addCashDelta(trfAcc?.id, -trfAmt);
    }

    for (const item of sale.items) {
      const qty = Math.max(0, Number(item.qty) || 0);
      if (item.productType === 'FISIK' && item.productId && qty > 0) {
        tokoDelta.set(item.productId, (tokoDelta.get(item.productId) ?? 0) + qty);
      }
      const depRestore = resolveSaleItemDepositRestoration(item, productMap);
      if (depRestore) {
        addDepositDelta(depRestore.depositAccountId, depRestore.restoreAmount);
      }
    }

    if (sale.customerId) {
      const paidNow = roundCurrency(cashAmt + qrisAmt + trfAmt);
      const earnedPts = Math.floor(paidNow / 10_000);
      if (earnedPts > 0) {
        customerPointsDelta.set(
          sale.customerId,
          (customerPointsDelta.get(sale.customerId) ?? 0) - earnedPts
        );
      }
    }
  }

  // 2. Reverse Purchases (paidAmount cash back in, purchased qty removed from targetLocation)
  for (const po of params.purchases) {
    if (po.cashAccountId && Number(po.paidAmount) > 0) {
      addCashDelta(po.cashAccountId, Number(po.paidAmount));
    }
    const targetLoc = po.targetLocation ?? 'GUDANG';
    for (const item of po.items) {
      const qty = Math.max(0, Number(item.qty) || 0);
      if (!item.productId || qty <= 0) continue;
      if (targetLoc === 'TOKO') {
        tokoDelta.set(item.productId, (tokoDelta.get(item.productId) ?? 0) - qty);
      } else {
        gudangDelta.set(item.productId, (gudangDelta.get(item.productId) ?? 0) - qty);
      }
    }
  }

  // 3. Reverse Stock Transfers (Gudang <-> Toko) — hanya dokumen berstatus DIPROSES
  for (const tr of params.stockTransfers) {
    if (!isProcessedStockTransfer(tr)) continue;
    for (const item of tr.items) {
      const qty = Math.max(0, Number(item.qty) || 0);
      if (!item.productId || qty <= 0) continue;
      if (tr.fromLocation === 'GUDANG') {
        gudangDelta.set(item.productId, (gudangDelta.get(item.productId) ?? 0) + qty);
      } else {
        tokoDelta.set(item.productId, (tokoDelta.get(item.productId) ?? 0) + qty);
      }
      if (tr.toLocation === 'TOKO') {
        tokoDelta.set(item.productId, (tokoDelta.get(item.productId) ?? 0) - qty);
      } else {
        gudangDelta.set(item.productId, (gudangDelta.get(item.productId) ?? 0) - qty);
      }
    }
  }

  // 4. Reverse Stock Adjustments (Stok Opname) — hanya dokumen berstatus DIPROSES
  for (const adj of params.stockAdjustments) {
    if (!isProcessedStockAdjustment(adj)) continue;
    for (const item of adj.items) {
      if (item.actualQty === null || item.actualQty === undefined) continue;
      const diff = Number(item.diffQty) || 0;
      if (!item.productId || Math.abs(diff) < 0.0001) continue;
      if (item.location === 'GUDANG') {
        gudangDelta.set(item.productId, (gudangDelta.get(item.productId) ?? 0) - diff);
      } else {
        tokoDelta.set(item.productId, (tokoDelta.get(item.productId) ?? 0) - diff);
      }
    }
  }

  // 5. Reverse Deposit Topups (deposit nominal out, totalKasOut back in)
  const topupAdminExpenseCodes = new Set(
    params.depositTopups.map((tp) => `ADM-${tp.topupNumber}`)
  );
  for (const tp of params.depositTopups) {
    const nominal = roundCurrency(Math.max(0, Number(tp.nominal) || 0));
    const totalOut = roundCurrency(
      Math.max(0, Number(tp.totalKasOut) || nominal + Math.max(0, Number(tp.adminFee) || 0))
    );
    addDepositDelta(tp.depositAccountId, -nominal);
    addCashDelta(tp.cashAccountId, totalOut);
  }

  // 5b. Reverse Deposit Transfers (fromDeposit balance back in including adminFee, toDeposit nominal out)
  for (const trf of params.depositTransfers ?? []) {
    const amt = roundCurrency(Math.max(0, Number(trf.amount) || 0));
    const adminFee = roundCurrency(Math.max(0, Number(trf.adminFee) || 0));
    const totalFromOut = roundCurrency(Math.max(0, Number(trf.totalFromOut) || amt + adminFee));
    addDepositDelta(trf.fromDepositAccountId, totalFromOut);
    addDepositDelta(trf.toDepositAccountId, -amt);
  }

  // 6. Reverse Expenses & Capital (skip synthetic ADM-DEP admin fees already counted in depositTopups)
  for (const exp of params.expenses) {
    if (topupAdminExpenseCodes.has(exp.expenseCode) || exp.expenseCode.startsWith('ADM-DEP-')) {
      continue;
    }
    const amt = roundCurrency(Math.max(0, Number(exp.amount) || 0));
    if (exp.entryType === 'MODAL') {
      addCashDelta(exp.cashAccountId, -amt);
    } else {
      addCashDelta(exp.cashAccountId, amt);
    }
  }

  // 7. Reverse Customer AR Payments & Reward Redemptions
  for (const pay of params.customerPayments) {
    const amt = roundCurrency(Math.max(0, Number(pay.amount) || 0));
    addCashDelta(pay.cashAccountId, -amt);
    if (pay.customerId && pay.pointsEarned > 0) {
      customerPointsDelta.set(
        pay.customerId,
        (customerPointsDelta.get(pay.customerId) ?? 0) - pay.pointsEarned
      );
    }
  }

  for (const rw of params.rewardRedemptions) {
    if (rw.customerId && rw.pointsUsed > 0) {
      customerPointsDelta.set(
        rw.customerId,
        (customerPointsDelta.get(rw.customerId) ?? 0) + rw.pointsUsed
      );
    }
    if (rw.rewardType === 'HADIAH_BARANG' && rw.productId && rw.qty > 0) {
      tokoDelta.set(rw.productId, (tokoDelta.get(rw.productId) ?? 0) + rw.qty);
    }
  }

  // 8. Reverse Internal Cash Transfers (from Journal)
  for (const j of params.journalEntries) {
    if (j.referenceType !== 'INTERNAL_TRANSFER') continue;
    const toLine = j.lines.find((l) => l.debit > 0);
    const fromLine = j.lines.find((l) => l.credit > 0);
    if (toLine) {
      const toAcc = params.cashAccounts.find((a) => a.name === toLine.accountName);
      addCashDelta(toAcc?.id, -roundCurrency(toLine.debit));
    }
    if (fromLine) {
      const fromAcc = params.cashAccounts.find((a) => a.name === fromLine.accountName);
      addCashDelta(fromAcc?.id, roundCurrency(fromLine.credit));
    }
  }

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    const delta = cashDelta.get(acc.id) ?? 0;
    return Math.abs(delta) >= 0.01
      ? { ...acc, balance: roundCurrency(Math.max(0, acc.balance + delta)) }
      : acc;
  });

  const nextDepositAccounts = params.depositAccounts.map((dep) => {
    const delta = depositDelta.get(dep.id) ?? 0;
    return Math.abs(delta) >= 0.01
      ? { ...dep, balance: roundCurrency(Math.max(0, dep.balance + delta)) }
      : dep;
  });

  const nextProducts = params.products.map((p) => {
    if (p.productType !== 'FISIK') {
      return { ...p, soldQty: 0, soldRevenue: 0 };
    }
    const stocks = resolveProductStocks(p);
    const gDelta = gudangDelta.get(p.id) ?? 0;
    const tDelta = tokoDelta.get(p.id) ?? 0;
    const nextGudang = Math.max(0, Math.round((stocks.stockGudang + gDelta) * 1000) / 1000);
    const nextToko = Math.max(0, Math.round((stocks.stockToko + tDelta) * 1000) / 1000);
    return {
      ...p,
      stockGudang: nextGudang,
      stockToko: nextToko,
      stockQty: Math.round((nextGudang + nextToko) * 1000) / 1000,
      soldQty: 0,
      soldRevenue: 0,
    };
  });

  const nextCustomers = params.customers.map((c) => {
    const ptsDelta = customerPointsDelta.get(c.id) ?? 0;
    return {
      ...c,
      invoiceCount: 0,
      totalBilled: 0,
      totalPaid: 0,
      receivableBalance: 0,
      pointsBalance: Math.max(0, Math.round((c.pointsBalance + ptsDelta) * 100) / 100),
    };
  });

  return {
    cashAccounts: nextCashAccounts,
    depositAccounts: nextDepositAccounts,
    products: nextProducts,
    customers: nextCustomers,
  };
}

export interface ReversalOutcome<T> {
  ok: boolean;
  message: string;
  data?: T;
}

function findCashAccountByJournalName(
  cashAccounts: CashAccount[],
  accountName?: string
): CashAccount | undefined {
  if (!accountName) return undefined;
  const exact = cashAccounts.find((a) => a.name === accountName);
  if (exact) return exact;
  const norm = accountName.trim().toLowerCase();
  return cashAccounts.find((a) => a.name.trim().toLowerCase() === norm);
}

// --- 1. EDIT & HAPUS MUTASI INTERNAL ANTAR REKENING KAS ---

export function deleteInternalCashTransfer(params: {
  journalId: string;
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  deletedJournal: JournalEntryRecord;
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.journalEntries.find(
    (j) => j.id === params.journalId && j.referenceType === 'INTERNAL_TRANSFER'
  );
  if (!target) {
    return { ok: false, message: 'Catatan mutasi internal KAS tidak ditemukan.' };
  }

  const toLine = target.lines.find((l) => l.debit > 0);
  const fromLine = target.lines.find((l) => l.credit > 0);
  const amount = roundCurrency(Math.max(0, Number(toLine?.debit ?? fromLine?.credit ?? 0)));
  const fromAcc = findCashAccountByJournalName(params.cashAccounts, fromLine?.accountName);
  const toAcc = findCashAccountByJournalName(params.cashAccounts, toLine?.accountName);

  if (toAcc && amount > 0 && roundCurrency(toAcc.balance) < amount) {
    return {
      ok: false,
      message: `Saldo ${toAcc.name} (Rp${toAcc.balance.toLocaleString(
        'id-ID'
      )}) tidak mencukupi untuk membatalkan mutasi masuk Rp${amount.toLocaleString('id-ID')}.`,
    };
  }

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    if (fromAcc && acc.id === fromAcc.id) {
      return { ...acc, balance: roundCurrency(acc.balance + amount) };
    }
    if (toAcc && acc.id === toAcc.id) {
      return { ...acc, balance: roundCurrency(Math.max(0, acc.balance - amount)) };
    }
    return acc;
  });

  return {
    ok: true,
    message: `Mutasi internal ${target.referenceNumber} dihapus & saldo KAS dipulihkan.`,
    data: {
      deletedJournal: target,
      cashAccounts: nextCashAccounts,
      journalEntries: params.journalEntries.filter((j) => j.id !== target.id),
    },
  };
}

export function updateInternalCashTransfer(params: {
  journalId: string;
  fromCashAccountId: string;
  toCashAccountId: string;
  amount: number;
  entryDate?: string;
  notes?: string;
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  updatedJournal: JournalEntryRecord;
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.journalEntries.find(
    (j) => j.id === params.journalId && j.referenceType === 'INTERNAL_TRANSFER'
  );
  if (!target) {
    return { ok: false, message: 'Catatan mutasi internal KAS tidak ditemukan.' };
  }
  if (params.fromCashAccountId === params.toCashAccountId) {
    return { ok: false, message: 'Rekening sumber dan rekening tujuan tidak boleh sama.' };
  }
  const newFrom = params.cashAccounts.find((c) => c.id === params.fromCashAccountId);
  const newTo = params.cashAccounts.find((c) => c.id === params.toCashAccountId);
  const newAmount = roundCurrency(Math.max(0, Number(params.amount) || 0));
  if (!newFrom || !newTo) {
    return { ok: false, message: 'Pilih rekening sumber dan rekening tujuan yang valid.' };
  }
  if (newAmount <= 0) {
    return { ok: false, message: 'Nominal mutasi harus lebih dari Rp0.' };
  }

  const oldToLine = target.lines.find((l) => l.debit > 0);
  const oldFromLine = target.lines.find((l) => l.credit > 0);
  const oldAmount = roundCurrency(Math.max(0, Number(oldToLine?.debit ?? oldFromLine?.credit ?? 0)));
  const oldFrom = findCashAccountByJournalName(params.cashAccounts, oldFromLine?.accountName);
  const oldTo = findCashAccountByJournalName(params.cashAccounts, oldToLine?.accountName);

  const deltaByCashId = new Map<string, number>();
  const addDelta = (id: string | undefined, delta: number) => {
    if (!id || Math.abs(delta) < 0.005) return;
    deltaByCashId.set(id, roundCurrency((deltaByCashId.get(id) ?? 0) + delta));
  };
  addDelta(oldFrom?.id, oldAmount);
  addDelta(oldTo?.id, -oldAmount);
  addDelta(newFrom.id, -newAmount);
  addDelta(newTo.id, newAmount);

  for (const acc of params.cashAccounts) {
    const delta = deltaByCashId.get(acc.id) ?? 0;
    if (roundCurrency(acc.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${acc.name} (Rp${acc.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi setelah penyesuaian mutasi.`,
      };
    }
  }

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    const delta = deltaByCashId.get(acc.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...acc, balance: roundCurrency(acc.balance + delta) }
      : acc;
  });

  const cleanNotes = params.notes?.trim() ?? '';
  const entryDate =
    params.entryDate && /^\d{4}-\d{2}-\d{2}$/.test(params.entryDate)
      ? params.entryDate
      : target.entryDate;
  const gl = buildInternalTransferJournalLines({
    idPrefix: target.referenceId || target.id,
    amount: newAmount,
    fromCashAccount: newFrom,
    toCashAccount: newTo,
  });

  const updatedJournal: JournalEntryRecord = {
    ...target,
    entryDate,
    description: `Mutasi Internal: ${newFrom.name} → ${newTo.name}${
      cleanNotes ? ` (${cleanNotes})` : ''
    }`,
    totalDebit: gl.totalDebit,
    totalCredit: gl.totalCredit,
    lines: gl.lines,
  };

  return {
    ok: true,
    message: `Mutasi internal ${target.referenceNumber} berhasil diperbarui.`,
    data: {
      updatedJournal,
      cashAccounts: nextCashAccounts,
      journalEntries: params.journalEntries.map((j) =>
        j.id === target.id ? updatedJournal : j
      ),
    },
  };
}

// --- 2. EDIT & HAPUS TRANSFER ANTAR SALDO DIGITAL ---

export function deleteDepositTransferRecord(params: {
  transferId: string;
  depositAccounts: DepositAccount[];
  depositTransfers: DepositTransferRecord[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  deletedTransfer: DepositTransferRecord;
  depositAccounts: DepositAccount[];
  depositTransfers: DepositTransferRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.depositTransfers.find((t) => t.id === params.transferId);
  if (!target) {
    return { ok: false, message: 'Data transfer antar saldo digital tidak ditemukan.' };
  }

  const amt = roundCurrency(Math.max(0, Number(target.amount) || 0));
  const totalOut = roundCurrency(
    Math.max(0, Number(target.totalFromOut) || amt + (Number(target.adminFee) || 0))
  );
  const toDep = params.depositAccounts.find((d) => d.id === target.toDepositAccountId);
  if (toDep && roundCurrency(toDep.balance) < amt) {
    return {
      ok: false,
      message: `Saldo ${resolveDepositBalanceName(toDep)} (Rp${toDep.balance.toLocaleString(
        'id-ID'
      )}) tidak mencukupi untuk membatalkan transfer masuk Rp${amt.toLocaleString('id-ID')}.`,
    };
  }

  const nextDepositAccounts = params.depositAccounts.map((dep) => {
    if (dep.id === target.fromDepositAccountId) {
      return { ...dep, balance: roundCurrency(dep.balance + totalOut) };
    }
    if (dep.id === target.toDepositAccountId) {
      return { ...dep, balance: roundCurrency(Math.max(0, dep.balance - amt)) };
    }
    return dep;
  });

  return {
    ok: true,
    message: `Transfer saldo digital ${target.transferNumber} dihapus & saldo dipulihkan.`,
    data: {
      deletedTransfer: target,
      depositAccounts: nextDepositAccounts,
      depositTransfers: params.depositTransfers.filter((t) => t.id !== target.id),
      journalEntries: params.journalEntries.filter(
        (j) => !(j.referenceType === 'DEPOSIT_TRANSFER' && j.referenceId === target.id)
      ),
    },
  };
}

export function updateDepositTransferRecord(params: {
  transferId: string;
  fromDepositAccountId: string;
  toDepositAccountId: string;
  amount: number;
  adminFee: number;
  transferDate?: string;
  notes?: string;
  depositAccounts: DepositAccount[];
  depositTransfers: DepositTransferRecord[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  updatedTransfer: DepositTransferRecord;
  depositAccounts: DepositAccount[];
  depositTransfers: DepositTransferRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.depositTransfers.find((t) => t.id === params.transferId);
  if (!target) {
    return { ok: false, message: 'Data transfer antar saldo digital tidak ditemukan.' };
  }
  if (params.fromDepositAccountId === params.toDepositAccountId) {
    return { ok: false, message: 'Akun saldo digital sumber dan tujuan tidak boleh sama.' };
  }
  const newFrom = params.depositAccounts.find((d) => d.id === params.fromDepositAccountId);
  const newTo = params.depositAccounts.find((d) => d.id === params.toDepositAccountId);
  const newAmount = roundCurrency(Math.max(0, Number(params.amount) || 0));
  const newAdminFee = roundCurrency(Math.max(0, Number(params.adminFee) || 0));
  const newTotalOut = roundCurrency(newAmount + newAdminFee);

  if (!newFrom || !newTo) {
    return { ok: false, message: 'Pilih akun saldo digital sumber dan tujuan yang valid.' };
  }
  if (newAmount <= 0) {
    return { ok: false, message: 'Nominal transfer saldo digital harus lebih dari Rp0.' };
  }

  const oldAmt = roundCurrency(Math.max(0, Number(target.amount) || 0));
  const oldTotalOut = roundCurrency(
    Math.max(0, Number(target.totalFromOut) || oldAmt + (Number(target.adminFee) || 0))
  );

  const deltaByDepId = new Map<string, number>();
  const addDelta = (id: string, delta: number) => {
    if (Math.abs(delta) < 0.005) return;
    deltaByDepId.set(id, roundCurrency((deltaByDepId.get(id) ?? 0) + delta));
  };
  addDelta(target.fromDepositAccountId, oldTotalOut);
  addDelta(target.toDepositAccountId, -oldAmt);
  addDelta(newFrom.id, -newTotalOut);
  addDelta(newTo.id, newAmount);

  for (const dep of params.depositAccounts) {
    const delta = deltaByDepId.get(dep.id) ?? 0;
    if (roundCurrency(dep.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${resolveDepositBalanceName(dep)} (Rp${dep.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi untuk pembaruan transfer.`,
      };
    }
  }

  const nextDepositAccounts = params.depositAccounts.map((dep) => {
    const delta = deltaByDepId.get(dep.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...dep, balance: roundCurrency(dep.balance + delta) }
      : dep;
  });

  const fromLabel = resolveDepositBalanceName(newFrom);
  const toLabel = resolveDepositBalanceName(newTo);
  const transferDate =
    params.transferDate && /^\d{4}-\d{2}-\d{2}$/.test(params.transferDate)
      ? params.transferDate
      : target.transferDate;
  const cleanNotes = params.notes?.trim() ?? '';

  const updatedTransfer: DepositTransferRecord = {
    ...target,
    transferDate,
    fromDepositAccountId: newFrom.id,
    fromDepositAccountName: fromLabel,
    toDepositAccountId: newTo.id,
    toDepositAccountName: toLabel,
    amount: newAmount,
    adminFee: newAdminFee,
    totalFromOut: newTotalOut,
    notes: cleanNotes,
  };

  const gl = buildDepositTransferJournalLines({
    idPrefix: target.id,
    fromDepositLabel: fromLabel,
    toDepositLabel: toLabel,
    amount: newAmount,
    adminFee: newAdminFee,
  });

  const nextDescription = `Transfer Saldo Digital ${fromLabel} → ${toLabel} Rp${newAmount.toLocaleString(
    'id-ID'
  )}${newAdminFee > 0 ? ` + Admin Rp${newAdminFee.toLocaleString('id-ID')}` : ''}${
    cleanNotes ? ` (${cleanNotes})` : ''
  }`;

  const hasLinkedJournal = params.journalEntries.some(
    (j) => j.referenceType === 'DEPOSIT_TRANSFER' && j.referenceId === target.id
  );
  const nextJournals = hasLinkedJournal
    ? params.journalEntries.map((j) =>
        j.referenceType === 'DEPOSIT_TRANSFER' && j.referenceId === target.id
          ? {
              ...j,
              entryDate: transferDate,
              description: nextDescription,
              totalDebit: gl.totalDebit,
              totalCredit: gl.totalCredit,
              lines: gl.lines,
            }
          : j
      )
    : params.journalEntries;

  return {
    ok: true,
    message: `Transfer saldo digital ${target.transferNumber} berhasil diperbarui.`,
    data: {
      updatedTransfer,
      depositAccounts: nextDepositAccounts,
      depositTransfers: params.depositTransfers.map((t) =>
        t.id === target.id ? updatedTransfer : t
      ),
      journalEntries: nextJournals,
    },
  };
}

// --- 3. EDIT & HAPUS BIAYA & MODAL ---

export function isSyntheticTopupExpense(
  expense: Pick<ExpenseRecord, 'expenseCode'>,
  depositTopups: Pick<DepositTopupRecord, 'topupNumber'>[] = []
): boolean {
  if (expense.expenseCode.startsWith('ADM-DEP-')) return true;
  return depositTopups.some((tp) => `ADM-${tp.topupNumber}` === expense.expenseCode);
}

export function deleteExpenseRecord(params: {
  expenseId: string;
  expenses: ExpenseRecord[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
  depositTopups?: DepositTopupRecord[];
}): ReversalOutcome<{
  deletedExpense: ExpenseRecord;
  cashAccounts: CashAccount[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.expenses.find((e) => e.id === params.expenseId);
  if (!target) {
    return { ok: false, message: 'Catatan biaya / modal tidak ditemukan.' };
  }
  if (isSyntheticTopupExpense(target, params.depositTopups)) {
    return {
      ok: false,
      message: `Biaya admin top up deposit (${target.expenseCode}) terhubung otomatis ke transaksi Top Up Deposit dan tidak dapat dihapus terpisah.`,
    };
  }

  const amt = roundCurrency(Math.max(0, Number(target.amount) || 0));
  const cashAcc = params.cashAccounts.find((c) => c.id === target.cashAccountId);
  if (target.entryType === 'MODAL' && cashAcc && roundCurrency(cashAcc.balance) < amt) {
    return {
      ok: false,
      message: `Saldo ${cashAcc.name} (Rp${cashAcc.balance.toLocaleString(
        'id-ID'
      )}) lebih kecil dari setoran modal Rp${amt.toLocaleString('id-ID')} yang akan dihapus.`,
    };
  }

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    if (acc.id !== target.cashAccountId) return acc;
    const delta = target.entryType === 'MODAL' ? -amt : amt;
    return { ...acc, balance: roundCurrency(Math.max(0, acc.balance + delta)) };
  });

  return {
    ok: true,
    message: `Catatan ${target.expenseCode} dihapus & seluruh integrasi KAS/GL/Neraca diperbarui.`,
    data: {
      deletedExpense: target,
      cashAccounts: nextCashAccounts,
      expenses: params.expenses.filter((e) => e.id !== target.id),
      journalEntries: params.journalEntries.filter(
        (j) =>
          !(
            j.referenceId === target.id &&
            (j.referenceType === 'EXPENSE' || j.referenceType === 'CAPITAL')
          )
      ),
    },
  };
}

export function updateExpenseRecord(params: {
  expenseId: string;
  entryType: ExpenseCategoryType;
  customCategoryId?: string | null;
  description: string;
  cashAccountId: string;
  amount: number;
  entryDate: string;
  expenses: ExpenseRecord[];
  cashAccounts: CashAccount[];
  customExpenseCategories: CustomExpenseCategory[];
  journalEntries: JournalEntryRecord[];
  depositTopups?: DepositTopupRecord[];
}): ReversalOutcome<{
  updatedExpense: ExpenseRecord;
  cashAccounts: CashAccount[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.expenses.find((e) => e.id === params.expenseId);
  if (!target) {
    return { ok: false, message: 'Catatan biaya / modal tidak ditemukan.' };
  }
  if (isSyntheticTopupExpense(target, params.depositTopups)) {
    return {
      ok: false,
      message: `Biaya admin top up deposit (${target.expenseCode}) terhubung otomatis ke transaksi Top Up Deposit.`,
    };
  }

  const newCash = params.cashAccounts.find((c) => c.id === params.cashAccountId);
  const newAmount = roundCurrency(Math.max(0, Number(params.amount) || 0));
  const cleanDesc = params.description.trim();
  const customCat =
    params.entryType === 'CUSTOM' && params.customCategoryId
      ? params.customExpenseCategories.find((c) => c.id === params.customCategoryId)
      : undefined;

  if (!newCash) return { ok: false, message: 'Pilih rekening KAS terkait.' };
  if (!cleanDesc) return { ok: false, message: 'Keterangan transaksi wajib diisi.' };
  if (params.entryType === 'CUSTOM' && !customCat) {
    return { ok: false, message: 'Pilih kategori biaya custom terlebih dahulu.' };
  }
  if (newAmount <= 0) return { ok: false, message: 'Nominal transaksi harus lebih dari Rp0.' };
  if (!params.entryDate || !/^\d{4}-\d{2}-\d{2}$/.test(params.entryDate)) {
    return { ok: false, message: 'Tanggal transaksi wajib diisi (YYYY-MM-DD).' };
  }

  const oldAmt = roundCurrency(Math.max(0, Number(target.amount) || 0));
  const deltaByCashId = new Map<string, number>();
  const addDelta = (id: string | undefined, delta: number) => {
    if (!id || Math.abs(delta) < 0.005) return;
    deltaByCashId.set(id, roundCurrency((deltaByCashId.get(id) ?? 0) + delta));
  };
  addDelta(target.cashAccountId, target.entryType === 'MODAL' ? -oldAmt : oldAmt);
  addDelta(newCash.id, params.entryType === 'MODAL' ? newAmount : -newAmount);

  for (const acc of params.cashAccounts) {
    const delta = deltaByCashId.get(acc.id) ?? 0;
    if (roundCurrency(acc.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${acc.name} (Rp${acc.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi untuk pembaruan transaksi ini.`,
      };
    }
  }

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    const delta = deltaByCashId.get(acc.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...acc, balance: roundCurrency(acc.balance + delta) }
      : acc;
  });

  const updatedExpense: ExpenseRecord = {
    ...target,
    entryType: params.entryType,
    customCategoryId: customCat?.id ?? null,
    customCategoryName: customCat?.name,
    accountCode: customCat?.accountCode,
    description: cleanDesc,
    cashAccountId: newCash.id,
    cashAccountName: newCash.name,
    amount: newAmount,
    entryDate: params.entryDate,
  };

  const gl = buildExpenseOrCapitalJournalLines({
    idPrefix: target.id,
    entryType: params.entryType,
    description: cleanDesc,
    amount: newAmount,
    cashAccount: newCash,
    customAccountCode: customCat?.accountCode,
    customCategoryName: customCat?.name,
  });

  const nextRefType: 'CAPITAL' | 'EXPENSE' =
    params.entryType === 'MODAL' || params.entryType === 'PRIVE' ? 'CAPITAL' : 'EXPENSE';
  const nextDesc = `${customCat ? customCat.name : params.entryType}: ${cleanDesc} (${
    newCash.name
  })`;
  const hasLinkedJournal = params.journalEntries.some(
    (j) =>
      j.referenceId === target.id &&
      (j.referenceType === 'EXPENSE' || j.referenceType === 'CAPITAL')
  );

  const nextJournals = hasLinkedJournal
    ? params.journalEntries.map((j) =>
        j.referenceId === target.id &&
        (j.referenceType === 'EXPENSE' || j.referenceType === 'CAPITAL')
          ? {
              ...j,
              entryDate: params.entryDate,
              referenceType: nextRefType,
              description: nextDesc,
              totalDebit: gl.totalDebit,
              totalCredit: gl.totalCredit,
              lines: gl.lines,
            }
          : j
      )
    : params.journalEntries;

  return {
    ok: true,
    message: `Catatan ${target.expenseCode} berhasil diperbarui.`,
    data: {
      updatedExpense,
      cashAccounts: nextCashAccounts,
      expenses: params.expenses.map((e) => (e.id === target.id ? updatedExpense : e)),
      journalEntries: nextJournals,
    },
  };
}

// --- 4. EDIT & BATAL PELUNASAN UTANG SUPPLIER (AP_PAYMENT) ---

export function cancelPurchaseApPaymentRecord(params: {
  purchaseId: string;
  purchases: PurchaseRecord[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  updatedPurchase: PurchaseRecord;
  cashAccounts: CashAccount[];
  purchases: PurchaseRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.purchases.find((p) => p.id === params.purchaseId);
  if (!target) {
    return { ok: false, message: 'Faktur pembelian supplier tidak ditemukan.' };
  }
  if (target.paymentMethod !== 'KREDIT' || target.paymentStatus !== 'LUNAS') {
    return {
      ok: false,
      message: 'Hanya pelunasan faktur Kredit yang berstatus LUNAS yang dapat dibatalkan.',
    };
  }

  const paidBack = roundCurrency(Math.max(0, Number(target.paidAmount) || Number(target.grandTotal) || 0));
  const nextCashAccounts =
    target.cashAccountId && paidBack > 0
      ? params.cashAccounts.map((c) =>
          c.id === target.cashAccountId
            ? { ...c, balance: roundCurrency(c.balance + paidBack) }
            : c
        )
      : params.cashAccounts;

  const updatedPurchase: PurchaseRecord = {
    ...target,
    paymentStatus: 'BELUM_LUNAS',
    cashAccountId: null,
    cashAccountName: 'Kredit (Utang Supplier / AP)',
    paidAmount: 0,
    remainingDebt: roundCurrency(target.grandTotal),
  };

  return {
    ok: true,
    message: `Pelunasan ${target.invoiceNumber} dibatalkan; sisa utang Rp${target.grandTotal.toLocaleString(
      'id-ID'
    )} kembali aktif & saldo KAS dikembalikan.`,
    data: {
      updatedPurchase,
      cashAccounts: nextCashAccounts,
      purchases: params.purchases.map((p) => (p.id === target.id ? updatedPurchase : p)),
      journalEntries: params.journalEntries.filter(
        (j) => !(j.referenceType === 'AP_PAYMENT' && j.referenceId === target.id)
      ),
    },
  };
}

export function updatePurchaseApPaymentRecord(params: {
  purchaseId: string;
  cashAccountId: string;
  paymentDate?: string;
  purchases: PurchaseRecord[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  updatedPurchase: PurchaseRecord;
  cashAccounts: CashAccount[];
  purchases: PurchaseRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.purchases.find((p) => p.id === params.purchaseId);
  if (!target) {
    return { ok: false, message: 'Faktur pembelian supplier tidak ditemukan.' };
  }
  if (target.paymentMethod !== 'KREDIT' || target.paymentStatus !== 'LUNAS') {
    return {
      ok: false,
      message: 'Edit pelunasan hanya berlaku untuk faktur Kredit yang sudah dilunasi.',
    };
  }
  const newCash = params.cashAccounts.find((c) => c.id === params.cashAccountId);
  if (!newCash) {
    return { ok: false, message: 'Pilih rekening KAS pembayaran yang valid.' };
  }

  const paidAmt = roundCurrency(Math.max(0, Number(target.paidAmount) || Number(target.grandTotal) || 0));
  const deltaByCashId = new Map<string, number>();
  const addDelta = (id: string | null | undefined, delta: number) => {
    if (!id || Math.abs(delta) < 0.005) return;
    deltaByCashId.set(id, roundCurrency((deltaByCashId.get(id) ?? 0) + delta));
  };
  addDelta(target.cashAccountId, paidAmt);
  addDelta(newCash.id, -paidAmt);

  for (const acc of params.cashAccounts) {
    const delta = deltaByCashId.get(acc.id) ?? 0;
    if (roundCurrency(acc.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${acc.name} (Rp${acc.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi untuk memindahkan pelunasan Rp${paidAmt.toLocaleString('id-ID')}.`,
      };
    }
  }

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    const delta = deltaByCashId.get(acc.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...acc, balance: roundCurrency(acc.balance + delta) }
      : acc;
  });

  const updatedPurchase: PurchaseRecord = {
    ...target,
    cashAccountId: newCash.id,
    cashAccountName: newCash.name,
  };

  const gl = buildApPaymentJournalLines({
    idPrefix: `ap-${target.id}`,
    amount: paidAmt,
    supplierName: target.supplierName,
    cashAccount: newCash,
  });

  const existingApJournal = params.journalEntries.find(
    (j) => j.referenceType === 'AP_PAYMENT' && j.referenceId === target.id
  );
  const nextPayDate =
    params.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(params.paymentDate)
      ? params.paymentDate
      : existingApJournal?.entryDate ?? new Date().toISOString().slice(0, 10);

  const nextJournals = existingApJournal
    ? params.journalEntries.map((j) =>
        j.referenceType === 'AP_PAYMENT' && j.referenceId === target.id
          ? {
              ...j,
              entryDate: nextPayDate,
              description: `Pelunasan Utang ${target.invoiceNumber} (${target.supplierName}) via ${newCash.name}`,
              totalDebit: gl.totalDebit,
              totalCredit: gl.totalCredit,
              lines: gl.lines,
            }
          : j
      )
    : params.journalEntries;

  return {
    ok: true,
    message: `Pelunasan utang ${target.invoiceNumber} diperbarui ke ${newCash.name}.`,
    data: {
      updatedPurchase,
      cashAccounts: nextCashAccounts,
      purchases: params.purchases.map((p) => (p.id === target.id ? updatedPurchase : p)),
      journalEntries: nextJournals,
    },
  };
}

// --- 5. EDIT & HAPUS FAKTUR PEMBELIAN / UTANG SUPPLIER ---

export function deletePurchaseRecord(params: {
  purchaseId: string;
  purchases: PurchaseRecord[];
  products: ProductItem[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  deletedPurchase: PurchaseRecord;
  purchases: PurchaseRecord[];
  products: ProductItem[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.purchases.find((p) => p.id === params.purchaseId);
  if (!target) {
    return { ok: false, message: 'Faktur pembelian supplier tidak ditemukan.' };
  }

  const targetLoc: StockLocation = target.targetLocation === 'TOKO' ? 'TOKO' : 'GUDANG';
  const qtyByProduct = new Map<string, number>();
  for (const item of target.items) {
    qtyByProduct.set(
      item.productId,
      Math.round(((qtyByProduct.get(item.productId) ?? 0) + (Number(item.qty) || 0)) * 1000) / 1000
    );
  }

  for (const [productId, revertQty] of qtyByProduct.entries()) {
    const prod = params.products.find((p) => p.id === productId);
    if (!prod || prod.productType !== 'FISIK') continue;
    const stocks = resolveProductStocks(prod);
    const available = targetLoc === 'GUDANG' ? stocks.stockGudang : stocks.stockToko;
    if (available + 0.0005 < revertQty) {
      return {
        ok: false,
        message: `Stok ${prod.name} di ${targetLoc} hanya tersisa ${available}, tidak mencukupi untuk membatalkan pembelian ${revertQty} unit (sebagian stok sudah dimutasi/terjual).`,
      };
    }
  }

  const nextProducts = params.products.map((prod) => {
    const revertQty = qtyByProduct.get(prod.id) ?? 0;
    if (revertQty <= 0 || prod.productType !== 'FISIK') return prod;
    const stocks = resolveProductStocks(prod);
    const nextGudang =
      targetLoc === 'GUDANG'
        ? Math.max(0, Math.round((stocks.stockGudang - revertQty) * 1000) / 1000)
        : stocks.stockGudang;
    const nextToko =
      targetLoc === 'TOKO'
        ? Math.max(0, Math.round((stocks.stockToko - revertQty) * 1000) / 1000)
        : stocks.stockToko;
    return {
      ...prod,
      stockGudang: nextGudang,
      stockToko: nextToko,
      stockQty: Math.round((nextGudang + nextToko) * 1000) / 1000,
    };
  });

  const paidBack = roundCurrency(Math.max(0, Number(target.paidAmount) || 0));
  const nextCashAccounts =
    target.cashAccountId && paidBack > 0
      ? params.cashAccounts.map((acc) =>
          acc.id === target.cashAccountId
            ? { ...acc, balance: roundCurrency(acc.balance + paidBack) }
            : acc
        )
      : params.cashAccounts;

  return {
    ok: true,
    message: `Faktur ${target.invoiceNumber} dihapus; stok ${targetLoc}, utang/KAS, dan jurnal GL disesuaikan.`,
    data: {
      deletedPurchase: target,
      purchases: params.purchases.filter((p) => p.id !== target.id),
      products: nextProducts,
      cashAccounts: nextCashAccounts,
      journalEntries: params.journalEntries.filter(
        (j) =>
          !(
            j.referenceId === target.id &&
            (j.referenceType === 'PURCHASE' || j.referenceType === 'AP_PAYMENT')
          )
      ),
    },
  };
}

export function updatePurchaseRecord(params: {
  purchaseId: string;
  supplierId: string;
  supplierInvoiceNo?: string;
  purchaseDate: string;
  targetLocation?: StockLocation;
  paymentMethod: PurchasePaymentMethod;
  cashAccountId: string | null;
  otherCost?: number;
  notes?: string;
  items: Array<{
    productId: string;
    qty: number;
    unitCost: number;
    expiryDate?: string;
    warrantyMonths?: number;
    warrantyUntil?: string;
  }>;
  purchases: PurchaseRecord[];
  suppliers: SupplierRecord[];
  products: ProductItem[];
  productCategories?: ProductCategoryRecord[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  updatedPurchase: PurchaseRecord;
  purchases: PurchaseRecord[];
  products: ProductItem[];
  cashAccounts: CashAccount[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.purchases.find((p) => p.id === params.purchaseId);
  if (!target) {
    return { ok: false, message: 'Faktur pembelian supplier tidak ditemukan.' };
  }

  const supplier = params.suppliers.find((s) => s.id === params.supplierId);
  if (!supplier) {
    return { ok: false, message: 'Supplier yang dipilih tidak ditemukan.' };
  }
  if (!params.purchaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(params.purchaseDate)) {
    return { ok: false, message: 'Tanggal faktur pembelian wajib diisi.' };
  }
  if (!params.items || params.items.length === 0) {
    return { ok: false, message: 'Tambahkan minimal 1 item barang pada faktur pembelian.' };
  }

  const oldLocation: StockLocation = target.targetLocation === 'TOKO' ? 'TOKO' : 'GUDANG';
  const newLocation: StockLocation = params.targetLocation === 'TOKO' ? 'TOKO' : 'GUDANG';

  const resolvedLines: Array<{
    product: ProductItem;
    qty: number;
    unitCost: number;
    expiryDate?: string;
    warrantyMonths?: number;
    warrantyUntil?: string;
  }> = [];

  for (const raw of params.items) {
    const prod = params.products.find((p) => p.id === raw.productId);
    if (!prod || prod.productType !== 'FISIK') {
      return { ok: false, message: 'Semua item faktur pembelian harus berupa produk fisik yang valid.' };
    }
    const qty = Number(raw.qty) || 0;
    const unitCost = Number(raw.unitCost);
    if (qty <= 0 || !Number.isFinite(qty)) {
      return { ok: false, message: `Qty pembelian ${prod.name} harus lebih dari 0.` };
    }
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      return { ok: false, message: `Harga beli ${prod.name} tidak valid.` };
    }

    const lifecycleKind = resolveProductLifecycleType(
      prod.categoryCode,
      prod.categoryName,
      prod.productType,
      params.productCategories
    );
    let expiryDate: string | undefined;
    let warrantyMonths: number | undefined;
    let warrantyUntil: string | undefined;

    const rawWarrantyUntil = (raw.warrantyUntil ?? '').trim();
    if (rawWarrantyUntil && !/^\d{4}-\d{2}-\d{2}$/.test(rawWarrantyUntil)) {
      return { ok: false, message: `Format tanggal masa garansi untuk ${prod.name} tidak valid.` };
    }

    if (lifecycleKind === 'EXPIRY') {
      expiryDate = (raw.expiryDate ?? prod.expiryDate ?? '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
        return {
          ok: false,
          message: `Masa aktif (tanggal kedaluwarsa) wajib diisi untuk ${prod.name}.`,
        };
      }
      warrantyUntil = rawWarrantyUntil || undefined;
    } else if (lifecycleKind === 'WARRANTY') {
      const months = Math.floor(Number(raw.warrantyMonths ?? prod.warrantyMonths ?? 0));
      if (months < 0 || !Number.isFinite(months)) {
        return { ok: false, message: `Masa garansi untuk ${prod.name} tidak valid.` };
      }
      warrantyMonths = months;
      warrantyUntil =
        rawWarrantyUntil || (months > 0 ? computeWarrantyUntil(params.purchaseDate, months) : undefined);
    } else {
      const rawExp = (raw.expiryDate ?? '').trim();
      expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : undefined;
      warrantyUntil = rawWarrantyUntil || undefined;
    }

    resolvedLines.push({
      product: prod,
      qty,
      unitCost: roundCurrency(unitCost),
      expiryDate,
      warrantyMonths,
      warrantyUntil,
    });
  }

  const summary = calculatePurchaseSummary(resolvedLines, params.otherCost ?? 0);
  if (summary.grandTotal <= 0) {
    return { ok: false, message: 'Grand total faktur pembelian harus lebih dari Rp0.' };
  }

  const newCash =
    params.paymentMethod === 'TUNAI_KAS' && params.cashAccountId
      ? params.cashAccounts.find((c) => c.id === params.cashAccountId)
      : undefined;
  if (params.paymentMethod === 'TUNAI_KAS' && !newCash) {
    return { ok: false, message: 'Pilih rekening KAS sumber pembayaran pembelian.' };
  }

  // Hitung delta neto stok Gudang & Toko
  const gudangDelta = new Map<string, number>();
  const tokoDelta = new Map<string, number>();
  const addStockDelta = (map: Map<string, number>, productId: string, delta: number) => {
    map.set(productId, Math.round(((map.get(productId) ?? 0) + delta) * 1000) / 1000);
  };

  for (const oldItem of target.items) {
    addStockDelta(
      oldLocation === 'GUDANG' ? gudangDelta : tokoDelta,
      oldItem.productId,
      -(Number(oldItem.qty) || 0)
    );
  }
  for (const newItem of resolvedLines) {
    addStockDelta(
      newLocation === 'GUDANG' ? gudangDelta : tokoDelta,
      newItem.product.id,
      newItem.qty
    );
  }

  for (const prod of params.products) {
    if (prod.productType !== 'FISIK') continue;
    const gDelta = gudangDelta.get(prod.id) ?? 0;
    const tDelta = tokoDelta.get(prod.id) ?? 0;
    if (Math.abs(gDelta) < 0.0005 && Math.abs(tDelta) < 0.0005) continue;
    const stocks = resolveProductStocks(prod);
    if (stocks.stockGudang + gDelta < -0.0005) {
      return {
        ok: false,
        message: `Stok Gudang ${prod.name} tidak mencukupi untuk penyesuaian faktur ini (tersisa ${stocks.stockGudang}).`,
      };
    }
    if (stocks.stockToko + tDelta < -0.0005) {
      return {
        ok: false,
        message: `Stok Toko ${prod.name} tidak mencukupi untuk penyesuaian faktur ini (tersisa ${stocks.stockToko}).`,
      };
    }
  }

  // Hitung delta neto Rekening KAS (kembalikan paidAmount lama + potong baru jika TUNAI_KAS)
  const cashDelta = new Map<string, number>();
  const addCashDelta = (id: string | null | undefined, delta: number) => {
    if (!id || Math.abs(delta) < 0.005) return;
    cashDelta.set(id, roundCurrency((cashDelta.get(id) ?? 0) + delta));
  };
  const oldPaid = roundCurrency(Math.max(0, Number(target.paidAmount) || 0));
  if (oldPaid > 0 && target.cashAccountId) {
    addCashDelta(target.cashAccountId, oldPaid);
  }
  if (params.paymentMethod === 'TUNAI_KAS' && newCash) {
    addCashDelta(newCash.id, -summary.grandTotal);
  }

  for (const acc of params.cashAccounts) {
    const delta = cashDelta.get(acc.id) ?? 0;
    if (roundCurrency(acc.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${acc.name} (Rp${acc.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi untuk pembayaran Rp${summary.grandTotal.toLocaleString('id-ID')}.`,
      };
    }
  }

  const newItems: PurchaseLineRecord[] = resolvedLines.map((l, idx) => ({
    id: `${target.id}-item-edit-${idx + 1}`,
    productId: l.product.id,
    sku: l.product.sku,
    itemName: l.product.name,
    categoryCode: l.product.categoryCode,
    qty: l.qty,
    unitCost: l.unitCost,
    lineTotal: roundCurrency(l.qty * l.unitCost),
    expiryDate: l.expiryDate,
    warrantyMonths: l.warrantyMonths,
    warrantyUntil: l.warrantyUntil,
  }));

  const nextProducts = params.products.map((prod) => {
    const gDelta = gudangDelta.get(prod.id) ?? 0;
    const tDelta = tokoDelta.get(prod.id) ?? 0;
    const matched = newItems.filter((ni) => ni.productId === prod.id);
    if (Math.abs(gDelta) < 0.0005 && Math.abs(tDelta) < 0.0005 && matched.length === 0) {
      return prod;
    }
    const stocks = resolveProductStocks(prod);
    const nextGudang = Math.max(0, Math.round((stocks.stockGudang + gDelta) * 1000) / 1000);
    const nextToko = Math.max(0, Math.round((stocks.stockToko + tDelta) * 1000) / 1000);
    const latest = matched[matched.length - 1];
    return {
      ...prod,
      stockGudang: nextGudang,
      stockToko: nextToko,
      stockQty: Math.round((nextGudang + nextToko) * 1000) / 1000,
      purchasePrice: latest ? latest.unitCost : prod.purchasePrice,
      expiryDate: latest?.expiryDate ?? prod.expiryDate,
      warrantyMonths:
        latest?.warrantyMonths !== undefined ? latest.warrantyMonths : prod.warrantyMonths,
    };
  });

  const nextCashAccounts = params.cashAccounts.map((acc) => {
    const delta = cashDelta.get(acc.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...acc, balance: roundCurrency(acc.balance + delta) }
      : acc;
  });

  const isPaidNow = params.paymentMethod === 'TUNAI_KAS';
  const updatedPurchase: PurchaseRecord = {
    ...target,
    supplierInvoiceNo: params.supplierInvoiceNo?.trim() || '-',
    purchaseDate: params.purchaseDate,
    supplierId: supplier.id,
    supplierName: supplier.name,
    targetLocation: newLocation,
    paymentMethod: params.paymentMethod,
    cashAccountId: isPaidNow && newCash ? newCash.id : null,
    cashAccountName: isPaidNow && newCash ? newCash.name : 'Kredit (Utang Supplier / AP)',
    paymentStatus: isPaidNow ? 'LUNAS' : 'BELUM_LUNAS',
    subtotal: summary.subtotal,
    otherCost: summary.otherCost,
    grandTotal: summary.grandTotal,
    paidAmount: isPaidNow ? summary.grandTotal : 0,
    remainingDebt: isPaidNow ? 0 : summary.grandTotal,
    notes: params.notes?.trim() || '',
    items: newItems,
  };

  const gl = buildPurchaseJournalLines({
    idPrefix: target.id,
    subtotal: summary.subtotal,
    otherCost: summary.otherCost,
    grandTotal: summary.grandTotal,
    supplierName: supplier.name,
    paymentMethod: params.paymentMethod,
    cashAccount: newCash ?? null,
  });

  const nextJournals = params.journalEntries
    .filter((j) => !(j.referenceType === 'AP_PAYMENT' && j.referenceId === target.id))
    .map((j) =>
      j.referenceType === 'PURCHASE' && j.referenceId === target.id
        ? {
            ...j,
            entryDate: params.purchaseDate,
            description: `Pembelian [${newLocation}] ${target.invoiceNumber} dari ${supplier.name} (${updatedPurchase.paymentStatus})`,
            totalDebit: gl.totalDebit,
            totalCredit: gl.totalCredit,
            lines: gl.lines,
          }
        : j
    );

  return {
    ok: true,
    message: `Faktur ${target.invoiceNumber} berhasil diperbarui & stok/utang/GL disinkronkan.`,
    data: {
      updatedPurchase,
      purchases: params.purchases.map((p) => (p.id === target.id ? updatedPurchase : p)),
      products: nextProducts,
      cashAccounts: nextCashAccounts,
      journalEntries: nextJournals,
    },
  };
}

// --- 6. EDIT & HAPUS TOP UP SALDO DEPOSIT (TERMASUK ADMIN BANK & GL) ---

export function deleteDepositTopupRecord(params: {
  topupId: string;
  depositTopups: DepositTopupRecord[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  deletedTopup: DepositTopupRecord;
  depositTopups: DepositTopupRecord[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.depositTopups.find((tp) => tp.id === params.topupId);
  if (!target) {
    return { ok: false, message: 'Data top up saldo deposit tidak ditemukan.' };
  }

  const nominal = roundCurrency(Math.max(0, Number(target.nominal) || 0));
  const adminFee = roundCurrency(Math.max(0, Number(target.adminFee) || 0));
  const totalKasOut = roundCurrency(
    Math.max(0, Number(target.totalKasOut) || nominal + adminFee)
  );

  const depAcc = params.depositAccounts.find((d) => d.id === target.depositAccountId);
  if (depAcc && roundCurrency(depAcc.balance) < nominal) {
    return {
      ok: false,
      message: `Saldo ${resolveDepositBalanceName(depAcc)} (Rp${depAcc.balance.toLocaleString(
        'id-ID'
      )}) lebih kecil dari nominal top up Rp${nominal.toLocaleString(
        'id-ID'
      )} yang akan dibatalkan.`,
    };
  }

  const nextDepositAccounts = params.depositAccounts.map((dep) =>
    dep.id === target.depositAccountId
      ? { ...dep, balance: roundCurrency(Math.max(0, dep.balance - nominal)) }
      : dep
  );

  const nextCashAccounts = params.cashAccounts.map((kas) =>
    kas.id === target.cashAccountId
      ? { ...kas, balance: roundCurrency(kas.balance + totalKasOut) }
      : kas
  );

  const syntheticAdminCode = `ADM-${target.topupNumber}`;
  const nextExpenses = params.expenses.filter((ex) => ex.expenseCode !== syntheticAdminCode);

  const nextJournals = params.journalEntries.filter(
    (j) => !(j.referenceType === 'DEPOSIT_TOPUP' && j.referenceId === target.id)
  );

  return {
    ok: true,
    message: `Top up ${target.topupNumber} dihapus & seluruh saldo deposit, rekening KAS, biaya admin bank, serta GL dipulihkan.`,
    data: {
      deletedTopup: target,
      depositTopups: params.depositTopups.filter((tp) => tp.id !== target.id),
      depositAccounts: nextDepositAccounts,
      cashAccounts: nextCashAccounts,
      expenses: nextExpenses,
      journalEntries: nextJournals,
    },
  };
}

export function updateDepositTopupRecord(params: {
  topupId: string;
  depositAccountId: string;
  cashAccountId: string;
  nominal: number;
  adminFee: number;
  topupDate?: string;
  notes?: string;
  depositTopups: DepositTopupRecord[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntryRecord[];
}): ReversalOutcome<{
  updatedTopup: DepositTopupRecord;
  depositTopups: DepositTopupRecord[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntryRecord[];
}> {
  const target = params.depositTopups.find((tp) => tp.id === params.topupId);
  if (!target) {
    return { ok: false, message: 'Data top up saldo deposit tidak ditemukan.' };
  }

  const newDep = params.depositAccounts.find((d) => d.id === params.depositAccountId);
  const newCash = params.cashAccounts.find((c) => c.id === params.cashAccountId);
  if (!newDep || !newCash) {
    return {
      ok: false,
      message: 'Pilih akun deposit tujuan dan rekening KAS sumber yang valid.',
    };
  }

  const newNominal = roundCurrency(Math.max(0, Number(params.nominal) || 0));
  const newAdmin = roundCurrency(Math.max(0, Number(params.adminFee) || 0));
  const newTotalKasOut = roundCurrency(newNominal + newAdmin);
  if (newNominal <= 0) {
    return { ok: false, message: 'Nominal pokok saldo deposit harus lebih dari Rp0.' };
  }

  const oldNominal = roundCurrency(Math.max(0, Number(target.nominal) || 0));
  const oldAdmin = roundCurrency(Math.max(0, Number(target.adminFee) || 0));
  const oldTotalKasOut = roundCurrency(
    Math.max(0, Number(target.totalKasOut) || oldNominal + oldAdmin)
  );

  const depDeltas = new Map<string, number>();
  const addDepDelta = (id: string, delta: number) => {
    if (Math.abs(delta) < 0.005) return;
    depDeltas.set(id, roundCurrency((depDeltas.get(id) ?? 0) + delta));
  };
  addDepDelta(target.depositAccountId, -oldNominal);
  addDepDelta(newDep.id, newNominal);

  for (const dep of params.depositAccounts) {
    const delta = depDeltas.get(dep.id) ?? 0;
    if (roundCurrency(dep.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${resolveDepositBalanceName(dep)} (Rp${dep.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi untuk pembaruan top up ini.`,
      };
    }
  }

  const cashDeltas = new Map<string, number>();
  const addCashDelta = (id: string, delta: number) => {
    if (Math.abs(delta) < 0.005) return;
    cashDeltas.set(id, roundCurrency((cashDeltas.get(id) ?? 0) + delta));
  };
  addCashDelta(target.cashAccountId, oldTotalKasOut);
  addCashDelta(newCash.id, -newTotalKasOut);

  for (const kas of params.cashAccounts) {
    const delta = cashDeltas.get(kas.id) ?? 0;
    if (roundCurrency(kas.balance + delta) < 0) {
      return {
        ok: false,
        message: `Saldo ${kas.name} (Rp${kas.balance.toLocaleString(
          'id-ID'
        )}) tidak mencukupi untuk pembayaran top up + admin Rp${newTotalKasOut.toLocaleString(
          'id-ID'
        )}.`,
      };
    }
  }

  const nextDepositAccounts = params.depositAccounts.map((dep) => {
    const delta = depDeltas.get(dep.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...dep, balance: roundCurrency(dep.balance + delta) }
      : dep;
  });

  const nextCashAccounts = params.cashAccounts.map((kas) => {
    const delta = cashDeltas.get(kas.id) ?? 0;
    return Math.abs(delta) >= 0.005
      ? { ...kas, balance: roundCurrency(kas.balance + delta) }
      : kas;
  });

  const resolvedDepName = resolveDepositBalanceName(newDep);
  const fallbackYmd =
    target.topupDate && /^\d{4}-\d{2}-\d{2}$/.test(target.topupDate)
      ? target.topupDate
      : getJakartaDateParts(new Date(target.createdAt)).ymd;
  const nextTopupDate =
    params.topupDate && /^\d{4}-\d{2}-\d{2}$/.test(params.topupDate)
      ? params.topupDate
      : fallbackYmd;
  const cleanNotes = params.notes?.trim() ?? '';

  const updatedTopup: DepositTopupRecord = {
    ...target,
    topupDate: nextTopupDate,
    depositAccountId: newDep.id,
    depositAccountName: resolvedDepName,
    cashAccountId: newCash.id,
    cashAccountName: newCash.name,
    nominal: newNominal,
    adminFee: newAdmin,
    totalKasOut: newTotalKasOut,
    notes: cleanNotes,
  };

  const syntheticAdminCode = `ADM-${target.topupNumber}`;
  const adminDescription = `Biaya Admin Top Up ${resolvedDepName} (${target.topupNumber})`;
  const hasExistingAdminExpense = params.expenses.some(
    (ex) => ex.expenseCode === syntheticAdminCode
  );
  let nextExpenses: ExpenseRecord[];
  if (newAdmin > 0) {
    if (hasExistingAdminExpense) {
      nextExpenses = params.expenses.map((ex) =>
        ex.expenseCode === syntheticAdminCode
          ? {
              ...ex,
              description: adminDescription,
              cashAccountId: newCash.id,
              cashAccountName: newCash.name,
              amount: newAdmin,
              entryDate: nextTopupDate,
            }
          : ex
      );
    } else {
      nextExpenses = [
        {
          id: `exp-adm-${target.id}`,
          expenseCode: syntheticAdminCode,
          entryType: 'ADMIN_BANK',
          description: adminDescription,
          cashAccountId: newCash.id,
          cashAccountName: newCash.name,
          amount: newAdmin,
          entryDate: nextTopupDate,
          createdBy: target.createdBy,
          createdAt: target.createdAt,
        },
        ...params.expenses,
      ];
    }
  } else {
    nextExpenses = params.expenses.filter((ex) => ex.expenseCode !== syntheticAdminCode);
  }

  const gl = buildDepositTopupJournalLines({
    idPrefix: target.id,
    depositLabel: resolvedDepName,
    nominal: newNominal,
    adminFee: newAdmin,
    cashAccount: newCash,
  });
  const journalDescription = `Top Up Deposit ${resolvedDepName} Rp${newNominal.toLocaleString(
    'id-ID'
  )} + Admin Rp${newAdmin.toLocaleString('id-ID')}${cleanNotes ? ` (${cleanNotes})` : ''}`;

  const hasLinkedJournal = params.journalEntries.some(
    (j) => j.referenceType === 'DEPOSIT_TOPUP' && j.referenceId === target.id
  );
  const nextJournals = hasLinkedJournal
    ? params.journalEntries.map((j) =>
        j.referenceType === 'DEPOSIT_TOPUP' && j.referenceId === target.id
          ? {
              ...j,
              entryDate: nextTopupDate,
              description: journalDescription,
              totalDebit: gl.totalDebit,
              totalCredit: gl.totalCredit,
              lines: gl.lines,
            }
          : j
      )
    : [
        {
          id: `je-topup-${target.id}`,
          entryDate: nextTopupDate,
          referenceType: 'DEPOSIT_TOPUP' as const,
          referenceId: target.id,
          referenceNumber: target.topupNumber,
          description: journalDescription,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: target.createdBy,
          createdAt: target.createdAt,
        },
        ...params.journalEntries,
      ];

  return {
    ok: true,
    message: `Top up ${target.topupNumber} berhasil diperbarui & seluruh saldo, biaya admin, serta GL disinkronkan.`,
    data: {
      updatedTopup,
      depositTopups: params.depositTopups.map((tp) =>
        tp.id === target.id ? updatedTopup : tp
      ),
      depositAccounts: nextDepositAccounts,
      cashAccounts: nextCashAccounts,
      expenses: nextExpenses,
      journalEntries: nextJournals,
    },
  };
}

// --- 7. EDIT LENGKAP TRANSAKSI PENJUALAN POS (ITEM, DISKON, KASIR, PELANGGAN, PEMBAYARAN & GL) ---

export interface UpdatePosSaleLineInput {
  productId?: string | null;
  qty: number;
  discountPerUnit?: number;
  depositAccountId?: string | null;
  isDirectDeposit?: boolean;
  customItemName?: string;
  customPurchasePrice?: number;
  customSellingPrice?: number;
}

export interface UpdatePosSaleInput {
  cashierId?: string;
  saleDate?: string;
  customerId?: string | null;
  items?: UpdatePosSaleLineInput[];
  isUnpaidMode?: boolean;
  cashTendered?: number;
  qrisAmount?: number;
  transferAmount?: number;
  cashAccountId?: string | null;
  qrisAccountId?: string | null;
  transferAccountId?: string | null;
  promoCode?: string | null;
  rewardRedemptionId?: string | null;
}

export interface UpdatePosSaleResolvedLine {
  product: ProductItem;
  qty: number;
  discountPerUnit: number;
  depositAccountId: string | null;
  depositAccountName?: string;
  isDirectDeposit: boolean;
  customItemName?: string;
  customPurchasePrice?: number;
  customSellingPrice?: number;
}

export interface UpdatePosSaleResultData {
  updatedSale: SalesTransactionRecord;
  salesTransactions: SalesTransactionRecord[];
  salesRows: SalesSummaryRecord[];
  products: ProductItem[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  customers: CustomerRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  journalEntries: JournalEntryRecord[];
  resolvedLines: UpdatePosSaleResolvedLine[];
  paymentBreakdown: SplitPaymentResult;
  baseDiscount: number;
  promoDiscount: number;
  voucherDiscount: number;
  appliedPromoCode: string | null;
  resolvedCashAccountId: string | null;
  resolvedQrisAccountId: string | null;
  resolvedTransferAccountId: string | null;
  resolvedCashierId: string;
  resolvedCustomerId: string | null;
  resolvedSaleDate: string;
}

export function updatePosSaleRecord(params: {
  saleId: string;
  actorRole: EmuraRole;
  actorName?: string;
  input: UpdatePosSaleInput;
  appUsers: AppUserRecord[];
  salesTransactions: SalesTransactionRecord[];
  salesRows: SalesSummaryRecord[];
  products: ProductItem[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  customers: CustomerRecord[];
  discountRules: CustomerDiscountRule[];
  discountCodes: DiscountCodeRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  journalEntries: JournalEntryRecord[];
  todayYmd?: string;
}): ReversalOutcome<UpdatePosSaleResultData> {
  if (!canEditSalesFromList(params.actorRole)) {
    return {
      ok: false,
      message:
        'Akses ditolak: edit transaksi penjualan POS hanya diperbolehkan untuk level MASTER dan OWNER.',
    };
  }

  const targetSale = params.salesTransactions.find(
    (s) => s.id === params.saleId && s.paymentStatus !== 'VOID'
  );
  if (!targetSale) {
    return {
      ok: false,
      message: 'Transaksi penjualan POS tidak ditemukan atau sudah dihapus.',
    };
  }

  const todayYmd = params.todayYmd ?? getJakartaDateParts(new Date()).ymd;
  const newSaleDate = (
    params.input.saleDate ??
    targetSale.saleDate ??
    resolveSaleTransactionYmd(targetSale)
  ).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newSaleDate)) {
    return { ok: false, message: 'Format tanggal penjualan tidak valid (YYYY-MM-DD).' };
  }
  if (newSaleDate > todayYmd) {
    return {
      ok: false,
      message: `Tanggal penjualan tidak boleh melebihi hari ini (${todayYmd}).`,
    };
  }

  const requestedCashierId = (params.input.cashierId ?? targetSale.cashierId).trim();
  const matchedCashier = params.appUsers.find((u) => u.id === requestedCashierId);
  if (params.input.cashierId && !matchedCashier && requestedCashierId !== targetSale.cashierId) {
    return { ok: false, message: 'Data kasir penjualan yang dipilih tidak ditemukan.' };
  }
  if (matchedCashier && matchedCashier.role === 'GUDANG') {
    return {
      ok: false,
      message: 'Akun dengan peran GUDANG tidak dapat ditugaskan sebagai kasir penjualan POS.',
    };
  }
  const resolvedCashierId = matchedCashier?.id ?? targetSale.cashierId;
  const resolvedCashierName = matchedCashier?.fullName ?? targetSale.cashierName;
  const resolvedCashierUsername = matchedCashier?.username ?? targetSale.cashierUsername;
  const resolvedCashierRole = matchedCashier?.role ?? targetSale.cashierRole;

  // 1. Rollback atomik nota lama untuk mendapatkan posisi stok, deposit, kas, piutang, poin, & voucher sebelum nota ini
  const postRollback = rollbackPosSalesBatch({
    saleIdsToDelete: [targetSale.id],
    salesTransactions: params.salesTransactions,
    salesRows: params.salesRows,
    products: params.products,
    depositAccounts: params.depositAccounts,
    cashAccounts: params.cashAccounts,
    customers: params.customers,
    rewardRedemptions: params.rewardRedemptions,
    journalEntries: params.journalEntries,
  });

  // 2. Bangun daftar item baru (dari input.items atau fallback ke item eksisting)
  const rawItems: UpdatePosSaleLineInput[] =
    params.input.items !== undefined
      ? params.input.items
      : targetSale.items.map((it) => {
          const isDirect = it.sku === 'DEP-DIRECT' || !it.productId || it.productId === '__DIRECT_DEPOSIT__';
          return isDirect
            ? {
                productId: null,
                isDirectDeposit: true,
                depositAccountId: it.depositAccountId ?? null,
                customItemName: it.itemName,
                customPurchasePrice: it.purchasePrice,
                customSellingPrice: it.unitPrice,
                qty: it.qty,
                discountPerUnit: 0,
              }
            : {
                productId: it.productId,
                qty: it.qty,
                discountPerUnit: 0,
                depositAccountId: it.depositAccountId ?? null,
                isDirectDeposit: false,
                customSellingPrice: it.unitPrice,
                customPurchasePrice: it.purchasePrice,
              };
        });

  if (!rawItems || rawItems.length === 0) {
    return {
      ok: false,
      message: 'Nota penjualan wajib memiliki minimal 1 item barang fisik atau saldo digital.',
    };
  }

  const oldProductIdSet = new Set(
    targetSale.items.map((it) => it.productId).filter((id): id is string => Boolean(id))
  );
  const oldDepositIdSet = new Set(
    targetSale.items.map((it) => it.depositAccountId).filter((id): id is string => Boolean(id))
  );
  const activeDepositAccounts = postRollback.depositAccounts.filter(
    (d) => d.isActive !== false || oldDepositIdSet.has(d.id)
  );

  const resolvedLines: UpdatePosSaleResolvedLine[] = [];
  const depositModalNeededById = new Map<string, number>();

  for (const line of rawItems) {
    const qty = Math.round((Number(line.qty) || 0) * 1000) / 1000;
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, message: 'Qty setiap item harus lebih dari 0.' };
    }
    const discountPerUnit = roundCurrency(Math.max(0, Number(line.discountPerUnit) || 0));

    const isDirect =
      Boolean(line.isDirectDeposit) ||
      !line.productId ||
      line.productId === '__DIRECT_DEPOSIT__';

    if (isDirect) {
      const depAcc = line.depositAccountId
        ? activeDepositAccounts.find((d) => d.id === line.depositAccountId)
        : undefined;
      if (!depAcc) {
        return {
          ok: false,
          message: 'Pilih Akun Deposit aktif untuk item penjualan saldo deposit langsung.',
        };
      }
      const modal = roundCurrency(Math.max(0, Number(line.customPurchasePrice ?? 0)));
      const jual = roundCurrency(Math.max(0, Number(line.customSellingPrice ?? 0)));
      if (modal <= 0 && jual <= 0) {
        return {
          ok: false,
          message: 'Harga Modal dan Harga Jual penjualan saldo deposit tidak boleh keduanya Rp0.',
        };
      }
      const depDisplayName = resolveDepositBalanceName(depAcc);
      const itemLabel = line.customItemName?.trim() || `Penjualan Saldo ${depDisplayName}`;
      const syntheticProduct: ProductItem = {
        id: '__DIRECT_DEPOSIT__',
        sku: 'DEP-DIRECT',
        barcode: '',
        name: itemLabel,
        jenisProduk: 'Penjualan Deposit',
        productType: 'SALDO_DIGITAL',
        categoryCode: 'SLD',
        categoryName: 'Saldo Digital',
        depositAccountId: depAcc.id,
        depositAccountName: depDisplayName,
        brandName: depAcc.provider,
        unitName: 'TRX',
        supplierName: depAcc.provider,
        purchasePrice: modal,
        sellingPrice: jual,
        stockQty: 0,
        stockGudang: 0,
        stockToko: 0,
        minimumStock: 0,
        rackLocation: 'DEPOSIT',
        soldQty: 0,
        soldRevenue: 0,
        isActive: true,
      };
      const lineModal = roundCurrency(modal * qty);
      depositModalNeededById.set(
        depAcc.id,
        roundCurrency((depositModalNeededById.get(depAcc.id) ?? 0) + lineModal)
      );
      resolvedLines.push({
        product: syntheticProduct,
        qty,
        discountPerUnit,
        depositAccountId: depAcc.id,
        depositAccountName: depDisplayName,
        isDirectDeposit: true,
        customItemName: itemLabel,
        customPurchasePrice: modal,
        customSellingPrice: jual,
      });
      continue;
    }

    const baseProduct = postRollback.products.find(
      (p) => p.id === line.productId && (p.isActive || oldProductIdSet.has(p.id))
    );
    if (!baseProduct) {
      return {
        ok: false,
        message: 'Salah satu produk yang dipilih tidak ditemukan atau nonaktif di Master Data.',
      };
    }

    const effectiveSellingPrice =
      line.customSellingPrice !== undefined && Number.isFinite(Number(line.customSellingPrice))
        ? roundCurrency(Math.max(0, Number(line.customSellingPrice)))
        : baseProduct.sellingPrice;
    const effectivePurchasePrice =
      line.customPurchasePrice !== undefined && Number.isFinite(Number(line.customPurchasePrice))
        ? roundCurrency(Math.max(0, Number(line.customPurchasePrice)))
        : baseProduct.purchasePrice;

    const product: ProductItem =
      effectiveSellingPrice !== baseProduct.sellingPrice ||
      effectivePurchasePrice !== baseProduct.purchasePrice
        ? {
            ...baseProduct,
            sellingPrice: effectiveSellingPrice,
            purchasePrice: effectivePurchasePrice,
          }
        : baseProduct;

    if (product.productType === 'FISIK') {
      resolvedLines.push({
        product,
        qty,
        discountPerUnit,
        depositAccountId: null,
        isDirectDeposit: false,
        customSellingPrice: effectiveSellingPrice,
        customPurchasePrice: effectivePurchasePrice,
      });
    } else {
      const preferredDepId =
        line.depositAccountId ?? product.depositAccountId ?? activeDepositAccounts[0]?.id ?? null;
      const depAcc = preferredDepId
        ? activeDepositAccounts.find((d) => d.id === preferredDepId)
        : undefined;
      if (!depAcc) {
        return {
          ok: false,
          message: `Produk Saldo Digital "${product.name}" membutuhkan Akun Deposit aktif.`,
        };
      }
      const lineModal = roundCurrency(product.purchasePrice * qty);
      depositModalNeededById.set(
        depAcc.id,
        roundCurrency((depositModalNeededById.get(depAcc.id) ?? 0) + lineModal)
      );
      resolvedLines.push({
        product,
        qty,
        discountPerUnit,
        depositAccountId: depAcc.id,
        depositAccountName: resolveDepositBalanceName(depAcc),
        isDirectDeposit: false,
        customSellingPrice: effectiveSellingPrice,
        customPurchasePrice: effectivePurchasePrice,
      });
    }
  }

  // 3. Validasi stok toko agregat terhadap posisi post-rollback (sudah termasuk stok nota lama)
  const physicalValidation = validatePhysicalStoreStockAvailability(
    resolvedLines.map((l) => ({
      product: l.product,
      qty: l.qty,
      isDirectDeposit: l.isDirectDeposit,
    })),
    postRollback.products
  );
  if (!physicalValidation.ok) {
    return { ok: false, message: physicalValidation.message };
  }

  // 4. Validasi kecukupan saldo deposit digital terhadap posisi post-rollback
  for (const [depId, neededModal] of depositModalNeededById.entries()) {
    const depAcc = activeDepositAccounts.find((d) => d.id === depId);
    if (!depAcc) {
      return { ok: false, message: 'Akun Deposit sumber tidak ditemukan atau nonaktif.' };
    }
    if (depAcc.balance + 0.01 < neededModal) {
      return {
        ok: false,
        message: `Saldo Deposit "${resolveDepositBalanceName(
          depAcc
        )}" tidak mencukupi (tersedia Rp${depAcc.balance.toLocaleString(
          'id-ID'
        )}, dibutuhkan Harga Modal Rp${neededModal.toLocaleString('id-ID')}).`,
      };
    }
  }

  // 5. Validasi Pelanggan, Mode Piutang, Voucher Reward & Kode Promo
  const resolvedCustomerId =
    params.input.customerId !== undefined ? params.input.customerId : targetSale.customerId;
  const customer = resolvedCustomerId
    ? postRollback.customers.find((c) => c.id === resolvedCustomerId)
    : undefined;
  if (resolvedCustomerId && !customer) {
    return { ok: false, message: 'Data pelanggan yang dipilih tidak ditemukan.' };
  }

  const isUnpaidMode =
    params.input.isUnpaidMode !== undefined
      ? Boolean(params.input.isUnpaidMode)
      : targetSale.paymentStatus === 'BELUM_DIBAYAR';

  if (isUnpaidMode && (!customer || customer.code === 'UMUM')) {
    return {
      ok: false,
      message:
        'Transaksi Belum Dibayar (Piutang) wajib memilih pelanggan terdaftar selain UMUM.',
    };
  }

  const resolvedRewardId =
    params.input.rewardRedemptionId !== undefined
      ? params.input.rewardRedemptionId
      : targetSale.rewardRedemptionId ?? null;
  const rewardVoucher = resolvedRewardId
    ? postRollback.rewardRedemptions.find(
        (r) =>
          r.id === resolvedRewardId &&
          !r.isUsed &&
          r.rewardType === 'DISKON_TAGIHAN' &&
          (!customer || r.customerId === customer.id)
      )
    : undefined;
  if (resolvedRewardId && !rewardVoucher) {
    return {
      ok: false,
      message:
        'Voucher poin reward tidak valid, sudah digunakan, atau bukan milik pelanggan dipilih.',
    };
  }

  const rawPromoInput =
    params.input.promoCode !== undefined
      ? (params.input.promoCode ?? '').trim()
      : (targetSale.promoCode ?? '').trim();
  const promoReferenceDate = new Date(`${newSaleDate}T12:00:00+07:00`);
  const promoEval = resolvePromoCodeDiscount({
    codeInput: rawPromoInput,
    promoCodes: params.discountCodes,
    items: resolvedLines as CartItem[],
    customer,
    referenceDate: promoReferenceDate,
  });
  if (rawPromoInput && !promoEval.valid) {
    return {
      ok: false,
      message: promoEval.reason || `Kode diskon "${rawPromoInput}" tidak dapat digunakan.`,
    };
  }

  const cartSummary = calculateCartSummary(resolvedLines as CartItem[]);
  const customerDisc = resolveCustomerDiscount({
    customer,
    rules: params.discountRules,
    subtotalAfterItemDiscount: cartSummary.grandTotal,
  });
  const subtotalAfterLevel = Math.max(0, cartSummary.grandTotal - customerDisc.totalCustomerDiscount);
  const promoDiscount = promoEval.valid
    ? roundCurrency(Math.min(promoEval.discountAmount, subtotalAfterLevel))
    : 0;
  const subtotalAfterPromo = Math.max(0, subtotalAfterLevel - promoDiscount);
  const voucherDiscount = rewardVoucher
    ? roundCurrency(Math.min(rewardVoucher.discountAmount, subtotalAfterPromo))
    : 0;
  const netGrandTotal = roundCurrency(Math.max(0, subtotalAfterPromo - voucherDiscount));
  const baseDiscount = roundCurrency(cartSummary.discountTotal + customerDisc.totalCustomerDiscount);
  const totalDiscount = roundCurrency(baseDiscount + promoDiscount + voucherDiscount);
  const cogsTotal = roundCurrency(
    resolvedLines.reduce((sum, l) => sum + l.product.purchasePrice * l.qty, 0)
  );

  // 6. Validasi Pembayaran & Rekening Tujuan KAS
  const fallbackCashTendered =
    targetSale.cashAllocated > 0
      ? roundCurrency(targetSale.cashAllocated + (Number(targetSale.changeDue) || 0))
      : 0;
  const cashTendered = Math.max(
    0,
    params.input.cashTendered !== undefined ? params.input.cashTendered : fallbackCashTendered
  );
  const qrisAmount = Math.max(
    0,
    params.input.qrisAmount !== undefined ? params.input.qrisAmount : targetSale.qrisAllocated
  );
  const transferAmount = Math.max(
    0,
    params.input.transferAmount !== undefined
      ? params.input.transferAmount
      : targetSale.transferAllocated
  );

  const paymentBreakdown = calculateSplitPayment({
    grandTotal: netGrandTotal,
    cashTendered,
    qrisAmount,
    transferAmount,
    isUnpaidMode,
  });

  if (!isUnpaidMode && paymentBreakdown.shortfallAmount > 0) {
    return {
      ok: false,
      message: `Nominal pembayaran masih kurang sebesar Rp${paymentBreakdown.shortfallAmount.toLocaleString(
        'id-ID'
      )}.`,
    };
  }

  const requestedCashAccountId =
    params.input.cashAccountId !== undefined ? params.input.cashAccountId : targetSale.cashAccountId;
  if (params.input.cashAccountId && paymentBreakdown.cashAllocated > 0) {
    const explicitCash = postRollback.cashAccounts.find(
      (a) => a.id === params.input.cashAccountId
    );
    if (!explicitCash || explicitCash.type !== 'TUNAI') {
      return {
        ok: false,
        message: 'Rekening pembayaran Tunai hanya diperbolehkan menggunakan akun tipe TUNAI (KAS TUNAI).',
      };
    }
  }
  const tunaiAccount =
    paymentBreakdown.cashAllocated > 0 || requestedCashAccountId
      ? resolvePosTargetCashAccount(
          postRollback.cashAccounts,
          'TUNAI',
          requestedCashAccountId,
          targetSale.cashAccountName
        )
      : undefined;
  if (paymentBreakdown.cashAllocated > 0 && !tunaiAccount) {
    return {
      ok: false,
      message: 'Rekening KAS Tunai belum tersedia di Master KAS.',
    };
  }

  const requestedQrisAccountId =
    params.input.qrisAccountId !== undefined ? params.input.qrisAccountId : targetSale.qrisAccountId;
  const qrisAccount =
    paymentBreakdown.qrisAllocated > 0 || requestedQrisAccountId
      ? resolvePosTargetCashAccount(
          postRollback.cashAccounts,
          'QRIS',
          requestedQrisAccountId,
          targetSale.qrisAccountName
        )
      : undefined;
  if (paymentBreakdown.qrisAllocated > 0 && !qrisAccount) {
    return {
      ok: false,
      message: 'Tujuan rekening QRIS belum tersedia di Master KAS.',
    };
  }

  const requestedTransferAccountId =
    params.input.transferAccountId !== undefined
      ? params.input.transferAccountId
      : targetSale.transferAccountId;
  const transferAccount =
    paymentBreakdown.transferAllocated > 0 || requestedTransferAccountId
      ? resolvePosTargetCashAccount(
          postRollback.cashAccounts,
          'TRANSFER',
          requestedTransferAccountId,
          targetSale.transferAccountName
        )
      : undefined;
  if (paymentBreakdown.transferAllocated > 0 && !transferAccount) {
    return {
      ok: false,
      message: 'Rekening tujuan Transfer Bank / E-Wallet belum tersedia di Master KAS.',
    };
  }

  // 7. Re-apply: snapshot item + deposit opening/closing, produk, deposit, kas, pelanggan, voucher, & GL
  const runningDepBalance = new Map<string, number>(
    postRollback.depositAccounts.map((d) => [d.id, d.balance])
  );
  const saleItems: SaleLineItemRecord[] = resolvedLines.map((l, idx) => {
    const netUnit = Math.max(0, l.product.sellingPrice - l.discountPerUnit);
    const lineTotal = roundCurrency(netUnit * l.qty);
    const lineModal = roundCurrency(l.product.purchasePrice * l.qty);
    let depositOpeningBalance: number | undefined;
    let depositClosingBalance: number | undefined;

    if (l.product.productType === 'SALDO_DIGITAL' && l.depositAccountId) {
      depositOpeningBalance = runningDepBalance.get(l.depositAccountId) ?? 0;
      depositClosingBalance = roundCurrency(depositOpeningBalance - lineModal);
      runningDepBalance.set(l.depositAccountId, depositClosingBalance);
    }

    return {
      id: `${targetSale.id}-item-ed-${idx + 1}`,
      productId: l.isDirectDeposit ? null : l.product.id,
      sku: l.product.sku,
      itemName: l.product.name,
      jenisProduk: l.product.jenisProduk?.trim() || l.product.categoryName,
      productType: l.product.productType,
      depositAccountId: l.depositAccountId,
      depositAccountName: l.depositAccountName,
      depositOpeningBalance,
      depositClosingBalance,
      qty: l.qty,
      unitPrice: netUnit,
      purchasePrice: l.product.purchasePrice,
      lineTotal,
      profitAmount: roundCurrency(lineTotal - lineModal),
    };
  });

  const resolvedCashAccountId =
    paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.id ?? null : null;
  const resolvedQrisAccountId =
    paymentBreakdown.qrisAllocated > 0 ? qrisAccount?.id ?? null : null;
  const resolvedTransferAccountId =
    paymentBreakdown.transferAllocated > 0 ? transferAccount?.id ?? null : null;

  const updatedSale: SalesTransactionRecord = {
    ...targetSale,
    saleDate: newSaleDate,
    cashierId: resolvedCashierId,
    cashierName: resolvedCashierName,
    cashierUsername: resolvedCashierUsername,
    cashierRole: resolvedCashierRole,
    customerId: customer?.id ?? null,
    customerCode: customer?.code ?? 'UMUM',
    customerName: customer?.name ?? 'UMUM / CASH',
    customerLevel: customer?.level ?? 'BARU',
    paymentStatus: isUnpaidMode ? 'BELUM_DIBAYAR' : 'LUNAS',
    subtotal: cartSummary.subtotal,
    discountTotal: totalDiscount,
    promoCode: promoEval.promo?.code ?? null,
    promoDiscountAmount: promoDiscount > 0 ? promoDiscount : undefined,
    grandTotal: netGrandTotal,
    cogsTotal,
    cashAllocated: paymentBreakdown.cashAllocated,
    qrisAllocated: paymentBreakdown.qrisAllocated,
    transferAllocated: paymentBreakdown.transferAllocated,
    receivableAmount: paymentBreakdown.receivableAmount,
    changeDue: paymentBreakdown.changeDue,
    cashAccountId: resolvedCashAccountId,
    cashAccountName: paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.name ?? '' : '',
    qrisAccountId: resolvedQrisAccountId,
    qrisAccountName: paymentBreakdown.qrisAllocated > 0 ? qrisAccount?.name ?? '' : '',
    transferAccountId: resolvedTransferAccountId,
    transferAccountName: paymentBreakdown.transferAllocated > 0 ? transferAccount?.name ?? '' : '',
    rewardRedemptionId: rewardVoucher?.id ?? null,
    rewardDiscountAmount: voucherDiscount,
    items: saleItems,
  };

  const nextSalesTransactions = params.salesTransactions.map((s) =>
    s.id === targetSale.id ? updatedSale : s
  );

  const digitalAmount = roundCurrency(
    saleItems
      .filter((i) => i.productType === 'SALDO_DIGITAL')
      .reduce((s, i) => s + i.lineTotal, 0)
  );
  const physicalAmount = roundCurrency(
    saleItems
      .filter((i) => i.productType === 'FISIK')
      .reduce((s, i) => s + i.lineTotal, 0)
  );

  const updatedSalesRow: SalesSummaryRecord = {
    id: targetSale.id,
    createdAt: targetSale.createdAt,
    saleDate: updatedSale.saleDate,
    grandTotal: netGrandTotal,
    cogsTotal,
    hasDigitalItem: saleItems.some((i) => i.productType === 'SALDO_DIGITAL'),
    digitalAmount,
    physicalAmount,
    cashierId: resolvedCashierId,
    cashierName: resolvedCashierName,
  };

  const hasSalesRow = params.salesRows.some((r) => r.id === targetSale.id);
  const nextSalesRows = hasSalesRow
    ? params.salesRows.map((r) => (r.id === targetSale.id ? updatedSalesRow : r))
    : [updatedSalesRow, ...postRollback.salesRows];

  const nextProducts = postRollback.products.map((p) => {
    const matchedSoldLines = saleItems.filter((i) => i.productId === p.id);
    if (matchedSoldLines.length === 0) return p;
    const totalSoldQty = Math.round(
      matchedSoldLines.reduce((s, i) => s + i.qty, 0) * 1000
    ) / 1000;
    const totalSoldRev = roundCurrency(
      matchedSoldLines.reduce((s, i) => s + i.lineTotal, 0)
    );
    if (p.productType !== 'FISIK') {
      return {
        ...p,
        soldQty: Math.round((p.soldQty + totalSoldQty) * 1000) / 1000,
        soldRevenue: roundCurrency(p.soldRevenue + totalSoldRev),
      };
    }
    const stocks = resolveProductStocks(p);
    const nextToko = Math.max(0, Math.round((stocks.stockToko - totalSoldQty) * 1000) / 1000);
    const nextTotal = Math.round((stocks.stockGudang + nextToko) * 1000) / 1000;
    return {
      ...p,
      stockGudang: stocks.stockGudang,
      stockToko: nextToko,
      stockQty: nextTotal,
      soldQty: Math.round((p.soldQty + totalSoldQty) * 1000) / 1000,
      soldRevenue: roundCurrency(p.soldRevenue + totalSoldRev),
    };
  });

  const nextDepositAccounts =
    depositModalNeededById.size > 0
      ? postRollback.depositAccounts.map((d) => {
          const modalUsed = depositModalNeededById.get(d.id) ?? 0;
          return modalUsed > 0
            ? { ...d, balance: roundCurrency(Math.max(0, d.balance - modalUsed)) }
            : d;
        })
      : postRollback.depositAccounts;

  const nextRewardRedemptions = rewardVoucher
    ? postRollback.rewardRedemptions.map((r) =>
        r.id === rewardVoucher.id ? { ...r, isUsed: true } : r
      )
    : postRollback.rewardRedemptions;

  const nextCashAccounts = postRollback.cashAccounts.map((acc) => {
    let delta = 0;
    if (tunaiAccount && acc.id === tunaiAccount.id) {
      delta += paymentBreakdown.cashAllocated;
    }
    if (qrisAccount && acc.id === qrisAccount.id) {
      delta += paymentBreakdown.qrisAllocated;
    }
    if (transferAccount && acc.id === transferAccount.id) {
      delta += paymentBreakdown.transferAllocated;
    }
    return delta > 0 ? { ...acc, balance: roundCurrency(acc.balance + delta) } : acc;
  });

  const paidNow = roundCurrency(
    paymentBreakdown.cashAllocated +
      paymentBreakdown.qrisAllocated +
      paymentBreakdown.transferAllocated
  );
  const nextCustomers = customer
    ? postRollback.customers.map((c) =>
        c.id === customer.id
          ? {
              ...c,
              invoiceCount: c.invoiceCount + 1,
              totalBilled: roundCurrency(c.totalBilled + netGrandTotal),
              totalPaid: roundCurrency(c.totalPaid + paidNow),
              receivableBalance: roundCurrency(
                c.receivableBalance + paymentBreakdown.receivableAmount
              ),
              pointsBalance: c.pointsBalance + Math.floor(paidNow / 10_000),
            }
          : c
      )
    : postRollback.customers;

  const physicalCogs = roundCurrency(
    saleItems
      .filter((i) => i.productType === 'FISIK')
      .reduce((s, i) => s + i.purchasePrice * i.qty, 0)
  );
  const digitalCogs = roundCurrency(
    saleItems
      .filter((i) => i.productType === 'SALDO_DIGITAL')
      .reduce((s, i) => s + i.purchasePrice * i.qty, 0)
  );
  const usedDepositNames = Array.from(
    new Set(
      saleItems
        .filter((i) => i.productType === 'SALDO_DIGITAL' && i.depositAccountName)
        .map((i) => i.depositAccountName!)
    )
  ).join(', ');
  const journalBuilt = buildPosSaleJournalLines({
    idPrefix: `${targetSale.id}-ed`,
    cashAllocated: paymentBreakdown.cashAllocated,
    qrisAllocated: paymentBreakdown.qrisAllocated,
    transferAllocated: paymentBreakdown.transferAllocated,
    receivableAmount: paymentBreakdown.receivableAmount,
    cashAccount: tunaiAccount ?? null,
    qrisAccount: qrisAccount ?? null,
    transferAccount: transferAccount ?? null,
    grandTotal: netGrandTotal,
    physicalCogs,
    digitalCogs,
    digitalDepositLabel: usedDepositNames || undefined,
  });

  const existingJournal = params.journalEntries.find(
    (j) => j.referenceType === 'POS_SALE' && j.referenceId === targetSale.id
  );
  const newJournalEntry: JournalEntryRecord = {
    id: existingJournal?.id ?? `je-sale-${targetSale.id}`,
    entryDate: newSaleDate,
    referenceType: 'POS_SALE',
    referenceId: targetSale.id,
    referenceNumber: targetSale.invoiceNumber,
    description: `Penjualan POS ${targetSale.invoiceNumber} (${updatedSale.paymentStatus})${
      promoEval.promo ? ` [Promo ${promoEval.promo.code}]` : ''
    }`,
    totalDebit: journalBuilt.totalDebit,
    totalCredit: journalBuilt.totalCredit,
    lines: journalBuilt.lines,
    createdBy: params.actorName || existingJournal?.createdBy || resolvedCashierName,
    createdAt: existingJournal?.createdAt ?? targetSale.createdAt,
  };

  const nextJournalEntries = existingJournal
    ? params.journalEntries.map((j) =>
        j.referenceType === 'POS_SALE' && j.referenceId === targetSale.id ? newJournalEntry : j
      )
    : [newJournalEntry, ...postRollback.journalEntries];

  return {
    ok: true,
    message: `Nota ${targetSale.invoiceNumber} berhasil diperbarui & seluruh stok, saldo deposit, rekening KAS, piutang, poin, serta GL disinkronkan.`,
    data: {
      updatedSale,
      salesTransactions: nextSalesTransactions,
      salesRows: nextSalesRows,
      products: nextProducts,
      depositAccounts: nextDepositAccounts,
      cashAccounts: nextCashAccounts,
      customers: nextCustomers,
      rewardRedemptions: nextRewardRedemptions,
      journalEntries: nextJournalEntries,
      resolvedLines,
      paymentBreakdown,
      baseDiscount,
      promoDiscount,
      voucherDiscount,
      appliedPromoCode: promoEval.promo?.code ?? null,
      resolvedCashAccountId,
      resolvedQrisAccountId,
      resolvedTransferAccountId,
      resolvedCashierId,
      resolvedCustomerId: customer?.id ?? null,
      resolvedSaleDate: newSaleDate,
    },
  };
}


