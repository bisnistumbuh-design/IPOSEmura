import type {
  CashAccount,
  CustomerPaymentRecord,
  CustomerRecord,
  DepositAccount,
  DepositTopupRecord,
  ExpenseRecord,
  JournalEntryRecord,
  ProductItem,
  PurchaseRecord,
  RewardRedemptionRecord,
  SaleLineItemRecord,
  SalesSummaryRecord,
  SalesTransactionRecord,
  StockAdjustmentRecord,
  StockTransferRecord,
} from '../types/emura';
import { getJakartaDateParts, roundCurrency } from './posCalculator';
import { resolveProductStocks } from './purchaseAndAccounting';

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
    if (byId) return byId;
  }
  if (explicitName) {
    const byName = cashAccounts.find(
      (a) => a.name.trim().toLowerCase() === explicitName.trim().toLowerCase()
    );
    if (byName) return byName;
  }
  const active = cashAccounts.filter((a) => a.isActive !== false);
  const pool = active.length > 0 ? active : cashAccounts;

  if (channel === 'TUNAI') {
    return pool.find((a) => a.type === 'TUNAI');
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
        sale.cashAccountId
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
        sale.cashAccountId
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

  // 3. Reverse Stock Transfers (Gudang <-> Toko)
  for (const tr of params.stockTransfers) {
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

  // 4. Reverse Stock Adjustments (Stok Opname)
  for (const adj of params.stockAdjustments) {
    for (const item of adj.items) {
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
