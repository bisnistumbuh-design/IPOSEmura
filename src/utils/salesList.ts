import type { DemoUser, ProductType, SalesTransactionRecord } from '../types/emura';
import {
  resolveDashboardDateRange,
  type DashboardDateSelection,
  type ResolvedDateRange,
} from './dashboardPeriod';
import { roundCurrency } from './posCalculator';
import { describePaymentSummary } from './cashierReport';
import { resolveSaleTransactionYmd } from './transactionReversal';

export type SalesListPeriod = 'harian' | 'bulanan' | 'rentang';

export interface SalesListFilterParams {
  transactions: SalesTransactionRecord[];
  period: SalesListPeriod;
  dailyDate: string;
  monthlyValue: string;
  rangeStart: string;
  rangeEnd: string;
  cashierId: string;
  itemTypeFilter: 'ALL' | ProductType;
  searchQuery: string;
  currentUser: DemoUser | null;
}

export interface SalesListTotals {
  invoiceCount: number;
  totalOmzet: number;
  totalDiscount: number;
  totalCogs: number;
  cashTotal: number;
  qrisTotal: number;
  transferTotal: number;
  receivableTotal: number;
  physicalOmzet: number;
  digitalOmzet: number;
}

export interface SalesListFilterResult {
  range: ResolvedDateRange;
  effectiveCashierId: string;
  invoices: SalesTransactionRecord[];
  totals: SalesListTotals;
}

export function resolveSalesListDateRange(params: {
  period: SalesListPeriod;
  dailyDate: string;
  monthlyValue: string;
  rangeStart: string;
  rangeEnd: string;
}): ResolvedDateRange {
  const selection: DashboardDateSelection = {
    period: params.period,
    dailyDate: params.dailyDate,
    weeklyDate: params.dailyDate,
    monthlyValue: params.monthlyValue,
    yearlyValue: params.dailyDate.slice(0, 4) || '2026',
    rangeStart: params.rangeStart,
    rangeEnd: params.rangeEnd,
  };
  return resolveDashboardDateRange(selection);
}

export function filterSalesList(params: SalesListFilterParams): SalesListFilterResult {
  const range = resolveSalesListDateRange({
    period: params.period,
    dailyDate: params.dailyDate,
    monthlyValue: params.monthlyValue,
    rangeStart: params.rangeStart,
    rangeEnd: params.rangeEnd,
  });

  const isCashierOnly = params.currentUser?.role === 'KASIR';
  const effectiveCashierId =
    isCashierOnly && params.currentUser ? params.currentUser.id : params.cashierId;

  if (!range.isValid) {
    return {
      range,
      effectiveCashierId,
      invoices: [],
      totals: {
        invoiceCount: 0,
        totalOmzet: 0,
        totalDiscount: 0,
        totalCogs: 0,
        cashTotal: 0,
        qrisTotal: 0,
        transferTotal: 0,
        receivableTotal: 0,
        physicalOmzet: 0,
        digitalOmzet: 0,
      },
    };
  }

  const query = params.searchQuery.trim().toLowerCase();

  const invoices = params.transactions
    .filter((tx) => {
      if (tx.paymentStatus === 'VOID') return false;
      const ymd = resolveSaleTransactionYmd(tx);
      if (ymd < range.startDate || ymd > range.endDate) return false;
      if (effectiveCashierId !== 'ALL' && tx.cashierId !== effectiveCashierId) return false;
      if (params.itemTypeFilter !== 'ALL') {
        const hasType = tx.items.some((item) => item.productType === params.itemTypeFilter);
        if (!hasType) return false;
      }
      if (query) {
        const itemText = tx.items
          .map((it) => `${it.itemName} ${it.sku} ${it.depositAccountName ?? ''}`)
          .join(' ')
          .toLowerCase();
        const paymentText = describePaymentSummary(tx).toLowerCase();
        const matches =
          tx.invoiceNumber.toLowerCase().includes(query) ||
          tx.customerName.toLowerCase().includes(query) ||
          tx.cashierName.toLowerCase().includes(query) ||
          itemText.includes(query) ||
          paymentText.includes(query);
        if (!matches) return false;
      }
      return true;
    })
    .slice()
    .sort((a, b) => {
      const ymdA = resolveSaleTransactionYmd(a);
      const ymdB = resolveSaleTransactionYmd(b);
      if (ymdB !== ymdA) return ymdB.localeCompare(ymdA);
      return b.createdAt.localeCompare(a.createdAt);
    });

  let totalOmzet = 0;
  let totalDiscount = 0;
  let totalCogs = 0;
  let cashTotal = 0;
  let qrisTotal = 0;
  let transferTotal = 0;
  let receivableTotal = 0;
  let physicalOmzet = 0;
  let digitalOmzet = 0;

  for (const tx of invoices) {
    totalOmzet = roundCurrency(totalOmzet + Number(tx.grandTotal || 0));
    totalDiscount = roundCurrency(totalDiscount + Number(tx.discountTotal || 0));
    totalCogs = roundCurrency(totalCogs + Number(tx.cogsTotal || 0));
    cashTotal = roundCurrency(cashTotal + Number(tx.cashAllocated || 0));
    qrisTotal = roundCurrency(qrisTotal + Number(tx.qrisAllocated || 0));
    transferTotal = roundCurrency(transferTotal + Number(tx.transferAllocated || 0));
    receivableTotal = roundCurrency(receivableTotal + Number(tx.receivableAmount || 0));

    let lineDig = 0;
    let linePhys = 0;
    for (const item of tx.items) {
      if (item.productType === 'SALDO_DIGITAL') lineDig += Number(item.lineTotal || 0);
      else linePhys += Number(item.lineTotal || 0);
    }
    const lineSum = lineDig + linePhys;
    if (lineSum > 0) {
      const ratio = Number(tx.grandTotal || 0) / lineSum;
      digitalOmzet = roundCurrency(digitalOmzet + lineDig * ratio);
      physicalOmzet = roundCurrency(physicalOmzet + linePhys * ratio);
    } else {
      physicalOmzet = roundCurrency(physicalOmzet + Number(tx.grandTotal || 0));
    }
  }

  return {
    range,
    effectiveCashierId,
    invoices,
    totals: {
      invoiceCount: invoices.length,
      totalOmzet,
      totalDiscount,
      totalCogs,
      cashTotal,
      qrisTotal,
      transferTotal,
      receivableTotal,
      physicalOmzet,
      digitalOmzet,
    },
  };
}
