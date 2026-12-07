import test from 'node:test';
import assert from 'node:assert/strict';
import type { DemoUser, SalesTransactionRecord } from '../src/types/emura';
import { filterCashierTransactions } from '../src/utils/cashierReport';
import {
  computeDashboardKpiForRange,
  getDefaultDashboardSelection,
  resolveDashboardDateRange,
} from '../src/utils/dashboardPeriod';
import { canResetMasterData, canViewProfitLossReport } from '../src/utils/rbac';
import {
  buildCsvString,
  buildXlsxUint8Array,
  sanitizeSpreadsheetCell,
} from '../src/utils/reportExporter';

const KASIR_A: DemoUser = {
  id: 'u-kasir-a',
  email: 'kasir.a@emura.id',
  username: 'kasir_a',
  fullName: 'Siti Rahma',
  role: 'KASIR',
  storeName: 'EMURA Pusat Jakarta',
  tenantName: 'PT Emura Ritel Nusantara',
};

const MASTER_USER: DemoUser = {
  id: 'u-master',
  email: 'bisnistumbuh@gmail.com',
  username: 'master',
  fullName: 'Master Sistem',
  role: 'MASTER',
  storeName: 'EMURA Pusat Jakarta',
  tenantName: 'PT Emura Ritel Nusantara',
};

const SAMPLE_TRANSACTIONS: SalesTransactionRecord[] = [
  {
    id: 'sale-1',
    invoiceNumber: 'INV-20261204-0001',
    createdAt: '2026-12-04T10:15:00.000Z',
    cashierId: 'u-kasir-a',
    cashierName: 'Siti Rahma',
    cashierUsername: 'kasir_a',
    cashierRole: 'KASIR',
    customerId: null,
    customerCode: 'UMUM',
    customerName: 'UMUM / CASH',
    customerLevel: 'BARU',
    paymentStatus: 'LUNAS',
    subtotal: 65_000,
    discountTotal: 0,
    grandTotal: 65_000,
    cogsTotal: 54_000,
    cashAllocated: 65_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    receivableAmount: 0,
    changeDue: 0,
    transferAccountName: '',
    items: [
      {
        id: 'i-1',
        productId: 'p-1',
        sku: 'PRD-TRI-5G',
        itemName: 'Perdana Tri 5GB',
        productType: 'FISIK',
        qty: 1,
        unitPrice: 35_000,
        purchasePrice: 28_000,
        lineTotal: 35_000,
      },
      {
        id: 'i-2',
        productId: 'p-2',
        sku: 'DIG-PLN-20',
        itemName: 'Token PLN 20.000',
        productType: 'SALDO_DIGITAL',
        qty: 1,
        unitPrice: 30_000,
        purchasePrice: 26_000,
        lineTotal: 30_000,
      },
    ],
  },
  {
    id: 'sale-2',
    invoiceNumber: 'INV-20261201-0002',
    createdAt: '2026-12-01T08:00:00.000Z',
    cashierId: 'u-kasir-b',
    cashierName: 'Budi Santoso',
    cashierUsername: 'kasir_b',
    cashierRole: 'KASIR',
    customerId: null,
    customerCode: 'UMUM',
    customerName: 'UMUM / CASH',
    customerLevel: 'BARU',
    paymentStatus: 'LUNAS',
    subtotal: 100_000,
    discountTotal: 0,
    grandTotal: 100_000,
    cogsTotal: 88_000,
    cashAllocated: 0,
    qrisAllocated: 100_000,
    transferAllocated: 0,
    receivableAmount: 0,
    changeDue: 0,
    transferAccountName: '',
    items: [
      {
        id: 'i-3',
        productId: 'p-3',
        sku: 'DIG-PULSA-100',
        itemName: 'Pulsa Reguler 100K',
        productType: 'SALDO_DIGITAL',
        qty: 1,
        unitPrice: 100_000,
        purchasePrice: 88_000,
        lineTotal: 100_000,
      },
    ],
  },
  {
    id: 'sale-3',
    invoiceNumber: 'INV-20251110-0003',
    createdAt: '2025-11-10T09:30:00.000Z',
    cashierId: 'u-kasir-a',
    cashierName: 'Siti Rahma',
    cashierUsername: 'kasir_a',
    cashierRole: 'KASIR',
    customerId: null,
    customerCode: 'UMUM',
    customerName: 'UMUM / CASH',
    customerLevel: 'BARU',
    paymentStatus: 'LUNAS',
    subtotal: 25_000,
    discountTotal: 0,
    grandTotal: 25_000,
    cogsTotal: 20_000,
    cashAllocated: 25_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    receivableAmount: 0,
    changeDue: 0,
    transferAccountName: '',
    items: [
      {
        id: 'i-4',
        productId: 'p-4',
        sku: 'AKS-KABEL-C',
        itemName: 'Kabel Type-C',
        productType: 'FISIK',
        qty: 1,
        unitPrice: 25_000,
        purchasePrice: 20_000,
        lineTotal: 25_000,
      },
    ],
  },
];

test('Laporan Kasir: KASIR dikunci ke akun sendiri & menyembunyikan Laba Rugi', () => {
  assert.equal(canViewProfitLossReport('KASIR'), false);
  assert.equal(canResetMasterData('KASIR'), false);
  assert.equal(canResetMasterData('MASTER'), true);
  assert.equal(canResetMasterData('OWNER'), true);
  assert.equal(canResetMasterData('ADMIN'), false);

  const monthRange = resolveDashboardDateRange({
    ...getDefaultDashboardSelection('2026-12-04'),
    period: 'bulanan',
    monthlyValue: '2026-12',
  });

  const kasirReport = filterCashierTransactions({
    transactions: SAMPLE_TRANSACTIONS,
    range: monthRange,
    requestedCashierId: 'ALL',
    itemTypeFilter: 'ALL',
    currentUser: KASIR_A,
  });

  assert.equal(kasirReport.effectiveCashierId, KASIR_A.id);
  assert.equal(kasirReport.invoices.length, 1);
  assert.equal(kasirReport.itemRows.length, 2);
  assert.equal(kasirReport.summary.physicalOmzet, 35_000);
  assert.equal(kasirReport.summary.digitalOmzet, 30_000);
});

test('Laporan Kasir: MASTER dapat memfilter Harian/Mingguan/Bulanan/Tahunan serta Barang Fisik & Saldo Digital', () => {
  const dailyRange = resolveDashboardDateRange({
    ...getDefaultDashboardSelection('2026-12-04'),
    period: 'harian',
    dailyDate: '2026-12-04',
  });
  const dailyRes = filterCashierTransactions({
    transactions: SAMPLE_TRANSACTIONS,
    range: dailyRange,
    requestedCashierId: 'ALL',
    itemTypeFilter: 'ALL',
    currentUser: MASTER_USER,
  });
  assert.equal(dailyRes.invoices.length, 1);
  assert.equal(dailyRes.summary.totalOmzet, 65_000);

  const weekRange = resolveDashboardDateRange({
    ...getDefaultDashboardSelection('2026-12-04'),
    period: 'mingguan',
    weeklyDate: '2026-12-04',
  });
  const weekDigitalOnly = filterCashierTransactions({
    transactions: SAMPLE_TRANSACTIONS,
    range: weekRange,
    requestedCashierId: 'ALL',
    itemTypeFilter: 'SALDO_DIGITAL',
    currentUser: MASTER_USER,
  });
  assert.equal(weekDigitalOnly.invoices.length, 2);
  assert.equal(weekDigitalOnly.itemRows.length, 2);
  assert.ok(weekDigitalOnly.itemRows.every((r) => r.productType === 'SALDO_DIGITAL'));

  const year2025Range = resolveDashboardDateRange({
    ...getDefaultDashboardSelection('2025-11-10'),
    period: 'tahunan',
    yearlyValue: '2025',
  });
  const yearRes = filterCashierTransactions({
    transactions: SAMPLE_TRANSACTIONS,
    range: year2025Range,
    requestedCashierId: 'u-kasir-a',
    itemTypeFilter: 'FISIK',
    currentUser: MASTER_USER,
  });
  assert.equal(yearRes.invoices.length, 1);
  assert.equal(yearRes.itemRows[0].sku, 'AKS-KABEL-C');
});

test('Dashboard KPI: mengembalikan 0 saat Master Data kosong dan menghitung live sales', () => {
  const range = resolveDashboardDateRange(getDefaultDashboardSelection('2026-12-04'));
  const emptyKpi = computeDashboardKpiForRange({
    range,
    products: [],
    salesRows: [],
  });
  assert.equal(emptyKpi.omzet, 0);
  assert.equal(emptyKpi.jumlahNota, 0);

  const liveKpi = computeDashboardKpiForRange({
    range,
    products: [],
    salesRows: [
      {
        id: 's1',
        createdAt: '2026-12-04T10:00:00.000Z',
        grandTotal: 150_000,
        cogsTotal: 120_000,
        hasDigitalItem: true,
        digitalAmount: 50_000,
        physicalAmount: 100_000,
      },
    ],
  });
  assert.equal(liveKpi.omzet, 150_000);
  assert.equal(liveKpi.saldoDigitalOmzet, 50_000);
  assert.equal(liveKpi.barangFisikOmzet, 100_000);
});

test('Ekspor CSV & XLSX: menetralisir formula injection dan membentuk arsip ZIP XLSX valid', () => {
  assert.equal(sanitizeSpreadsheetCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetCell('+cmd|calc'), "'+cmd|calc");

  const csv = buildCsvString(
    ['SKU', 'Nama Item', 'Total'],
    [['PRD-01', '=MALICIOUS()', 25000]]
  );
  assert.ok(csv.startsWith('\uFEFFSKU,Nama Item,Total'));
  assert.ok(csv.includes("'=MALICIOUS()"));

  const xlsxBytes = buildXlsxUint8Array([
    {
      name: 'Item Terjual',
      headers: ['No. Nota', 'Item', 'Total'],
      rows: [['INV-001', 'Perdana 5GB', 35000]],
    },
  ]);
  // ZIP local file header signature: 0x50 0x4B 0x03 0x04
  assert.equal(xlsxBytes[0], 0x50);
  assert.equal(xlsxBytes[1], 0x4b);
  assert.equal(xlsxBytes[2], 0x03);
  assert.equal(xlsxBytes[3], 0x04);
  const textContent = new TextDecoder().decode(xlsxBytes);
  assert.ok(textContent.includes('xl/workbook.xml'));
  assert.ok(textContent.includes('xl/worksheets/sheet1.xml'));
  assert.ok(textContent.includes('Perdana 5GB'));
});
