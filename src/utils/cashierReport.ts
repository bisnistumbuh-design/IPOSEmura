import type {
  AppUserRecord,
  DemoUser,
  ProductType,
  SalesTransactionRecord,
} from '../types/emura';
import type { ResolvedDateRange } from './dashboardPeriod';

export type CashierItemTypeFilter = 'ALL' | ProductType;

export interface CashierOption {
  id: string;
  label: string;
  username: string;
}

export interface CashierSaleItemRow {
  rowId: string;
  saleId: string;
  invoiceNumber: string;
  createdAt: string;
  cashierId: string;
  cashierName: string;
  cashierUsername: string;
  customerName: string;
  productType: ProductType;
  jenisProduk?: string;
  sku: string;
  itemName: string;
  depositAccountName?: string;
  depositOpeningBalance?: number;
  depositClosingBalance?: number;
  purchasePrice?: number;
  profitAmount?: number;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  paymentStatus: SalesTransactionRecord['paymentStatus'];
  paymentSummary: string;
}

export interface CashierReportSummary {
  invoiceCount: number;
  totalOmzet: number;
  totalDiscount: number;
  cashTotal: number;
  qrisTotal: number;
  transferTotal: number;
  receivableTotal: number;
  physicalQty: number;
  physicalOmzet: number;
  digitalQty: number;
  digitalOmzet: number;
  totalItemRows: number;
}

export interface CashierReportResult {
  effectiveCashierId: string;
  invoices: SalesTransactionRecord[];
  itemRows: CashierSaleItemRow[];
  summary: CashierReportSummary;
}

import { getJakartaDateParts } from './posCalculator';

function resolveSaleYmd(tx: Pick<SalesTransactionRecord, 'createdAt' | 'saleDate'>): string {
  if (tx.saleDate && /^\d{4}-\d{2}-\d{2}$/.test(tx.saleDate)) {
    return tx.saleDate;
  }
  const dt = new Date(tx.createdAt);
  if (Number.isNaN(dt.getTime())) return tx.createdAt.slice(0, 10);
  return getJakartaDateParts(dt).ymd;
}

export function describePaymentSummary(tx: SalesTransactionRecord): string {
  if (tx.paymentStatus === 'BELUM_DIBAYAR') return 'Piutang (Belum Dibayar)';
  const parts: string[] = [];
  if (tx.cashAllocated > 0) {
    parts.push(tx.cashAccountName ? `Tunai (${tx.cashAccountName})` : 'Tunai');
  }
  if (tx.qrisAllocated > 0) {
    parts.push(tx.qrisAccountName ? `QRIS (${tx.qrisAccountName})` : 'QRIS');
  }
  if (tx.transferAllocated > 0) {
    parts.push(tx.transferAccountName ? `Transfer (${tx.transferAccountName})` : 'Transfer');
  }
  return parts.length > 0 ? parts.join(' + ') : 'Tunai';
}

export function buildCashierOptions(params: {
  appUsers: AppUserRecord[];
  transactions: SalesTransactionRecord[];
  currentUser: DemoUser | null;
}): CashierOption[] {
  const map = new Map<string, CashierOption>();

  for (const u of params.appUsers) {
    if (u.role === 'GUDANG') continue;
    map.set(u.id, {
      id: u.id,
      label: `${u.fullName} (${u.role})`,
      username: u.username,
    });
  }

  for (const tx of params.transactions) {
    if (!map.has(tx.cashierId)) {
      map.set(tx.cashierId, {
        id: tx.cashierId,
        label: `${tx.cashierName} (${tx.cashierRole})`,
        username: tx.cashierUsername,
      });
    }
  }

  if (params.currentUser && !map.has(params.currentUser.id)) {
    map.set(params.currentUser.id, {
      id: params.currentUser.id,
      label: `${params.currentUser.fullName} (${params.currentUser.role})`,
      username: params.currentUser.username,
    });
  }

  return Array.from(map.values());
}

export function filterCashierTransactions(params: {
  transactions: SalesTransactionRecord[];
  range: ResolvedDateRange;
  requestedCashierId: string;
  itemTypeFilter: CashierItemTypeFilter;
  currentUser: DemoUser | null;
}): CashierReportResult {
  const { transactions, range, requestedCashierId, itemTypeFilter, currentUser } = params;

  // Akun KASIR hanya boleh membaca transaksi miliknya sendiri
  const isCashierOnly = currentUser?.role === 'KASIR';
  const effectiveCashierId = isCashierOnly && currentUser ? currentUser.id : requestedCashierId;

  if (!range.isValid) {
    return {
      effectiveCashierId,
      invoices: [],
      itemRows: [],
      summary: {
        invoiceCount: 0,
        totalOmzet: 0,
        totalDiscount: 0,
        cashTotal: 0,
        qrisTotal: 0,
        transferTotal: 0,
        receivableTotal: 0,
        physicalQty: 0,
        physicalOmzet: 0,
        digitalQty: 0,
        digitalOmzet: 0,
        totalItemRows: 0,
      },
    };
  }

  const matchedInvoices = transactions
    .filter((tx) => {
      if (tx.paymentStatus === 'VOID') return false;
      const ymd = resolveSaleYmd(tx);
      if (ymd < range.startDate || ymd > range.endDate) return false;
      if (effectiveCashierId !== 'ALL' && tx.cashierId !== effectiveCashierId) return false;
      if (itemTypeFilter !== 'ALL') {
        const hasType = tx.items.some((item) => item.productType === itemTypeFilter);
        if (!hasType) return false;
      }
      return true;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const itemRows: CashierSaleItemRow[] = [];
  let physicalQty = 0;
  let physicalOmzet = 0;
  let digitalQty = 0;
  let digitalOmzet = 0;

  let cashTotal = 0;
  let qrisTotal = 0;
  let transferTotal = 0;
  let receivableTotal = 0;
  let totalOmzet = 0;
  let totalDiscount = 0;

  for (const tx of matchedInvoices) {
    totalOmzet += tx.grandTotal;
    totalDiscount += tx.discountTotal;
    cashTotal += tx.cashAllocated;
    qrisTotal += tx.qrisAllocated;
    transferTotal += tx.transferAllocated;
    receivableTotal += tx.receivableAmount;

    const paymentSummary = describePaymentSummary(tx);

    for (const item of tx.items) {
      if (item.productType === 'FISIK') {
        physicalQty += item.qty;
        physicalOmzet += item.lineTotal;
      } else {
        digitalQty += item.qty;
        digitalOmzet += item.lineTotal;
      }

      if (itemTypeFilter !== 'ALL' && item.productType !== itemTypeFilter) {
        continue;
      }

      itemRows.push({
        rowId: `${tx.id}:${item.id}`,
        saleId: tx.id,
        invoiceNumber: tx.invoiceNumber,
        createdAt: tx.createdAt,
        cashierId: tx.cashierId,
        cashierName: tx.cashierName,
        cashierUsername: tx.cashierUsername,
        customerName: tx.customerName,
        productType: item.productType,
        jenisProduk: item.jenisProduk,
        sku: item.sku,
        itemName: item.itemName,
        depositAccountName: item.depositAccountName,
        depositOpeningBalance: item.depositOpeningBalance,
        depositClosingBalance: item.depositClosingBalance,
        purchasePrice: item.purchasePrice,
        profitAmount:
          typeof item.profitAmount === 'number'
            ? item.profitAmount
            : Math.round((item.lineTotal - item.purchasePrice * item.qty) * 100) / 100,
        qty: item.qty,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        paymentStatus: tx.paymentStatus,
        paymentSummary,
      });
    }
  }

  return {
    effectiveCashierId,
    invoices: matchedInvoices,
    itemRows,
    summary: {
      invoiceCount: matchedInvoices.length,
      totalOmzet,
      totalDiscount,
      cashTotal,
      qrisTotal,
      transferTotal,
      receivableTotal,
      physicalQty,
      physicalOmzet,
      digitalQty,
      digitalOmzet,
      totalItemRows: itemRows.length,
    },
  };
}
