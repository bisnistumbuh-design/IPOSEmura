import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canPerformAction,
  canViewCostAndProfit,
  canViewProfitLossReport,
  hasModuleAccess,
} from '../src/utils/rbac';
import {
  calculateCartSummary,
  calculateCashierVariance,
  calculateSplitPayment,
  normalizeImportReference,
  paginateList,
  sortTopSellingProducts,
} from '../src/utils/posCalculator';
import { DEMO_PRODUCTS } from '../src/data/demoData';

test('RBAC: KASIR diblokir dari Laba Rugi, Akuntansi/Biaya, Master, dan Pengaturan Backup', () => {
  assert.equal(hasModuleAccess('KASIR', 'pos'), true);
  assert.equal(hasModuleAccess('KASIR', 'laporan'), true);
  assert.equal(hasModuleAccess('KASIR', 'akuntansi'), false);
  assert.equal(hasModuleAccess('KASIR', 'pengaturan'), false);
  assert.equal(hasModuleAccess('KASIR', 'pembelian'), false);
  assert.equal(canViewCostAndProfit('KASIR'), false);
  assert.equal(canViewProfitLossReport('KASIR'), false);
  assert.equal(canPerformAction('KASIR', 'pos', 'VOID'), false);
});

test('RBAC: MASTER, OWNER, dan KEUANGAN memiliki akses laporan keuangan sesuai PRD', () => {
  assert.equal(hasModuleAccess('MASTER', 'pengaturan'), true);
  assert.equal(canPerformAction('MASTER', 'pengaturan', 'ADMIN'), true);
  assert.equal(canPerformAction('OWNER', 'pengaturan', 'ADMIN'), false);
  assert.equal(canViewProfitLossReport('OWNER'), true);
  assert.equal(canViewProfitLossReport('KEUANGAN'), true);
  assert.equal(canViewCostAndProfit('ADMIN'), false);
});

test('POS Pembayaran Campuran: Tagihan 100.000, Cash 80.000, QRIS 40.000 -> Cash 60.000, Kembalian 20.000', () => {
  const result = calculateSplitPayment({
    grandTotal: 100_000,
    cashTendered: 80_000,
    qrisAmount: 40_000,
    transferAmount: 0,
    isUnpaidMode: false,
  });

  assert.equal(result.qrisAllocated, 40_000);
  assert.equal(result.cashAllocated, 60_000);
  assert.equal(result.changeDue, 20_000);
  assert.equal(result.receivableAmount, 0);
  assert.equal(result.isSettled, true);
});

test('POS Mode Belum Dibayar membukukan piutang tanpa menaikkan KAS', () => {
  const result = calculateSplitPayment({
    grandTotal: 150_000,
    cashTendered: 50_000,
    qrisAmount: 25_000,
    transferAmount: 0,
    isUnpaidMode: true,
  });

  assert.equal(result.receivableAmount, 150_000);
  assert.equal(result.cashAllocated, 0);
  assert.equal(result.qrisAllocated, 0);
  assert.equal(result.changeDue, 0);
});

test('Kalkulasi Keranjang Multi-Item menghitung subtotal, diskon, dan grand total dengan tepat', () => {
  const summary = calculateCartSummary([
    { product: DEMO_PRODUCTS[0], qty: 2, discountPerUnit: 500 },
    { product: DEMO_PRODUCTS[1], qty: 3, discountPerUnit: 0 },
  ]);

  assert.equal(summary.lineCount, 2);
  assert.equal(summary.totalQty, 5);
  assert.equal(summary.subtotal, 51_500 * 2 + 15_000 * 3);
  assert.equal(summary.discountTotal, 1_000);
  assert.equal(summary.grandTotal, 147_000);
});

test('Normalisasi Referensi Impor (UAT-08): PERDANA (PRD), VOUCHER (VCR), AXIS', () => {
  assert.deepEqual(normalizeImportReference('PERDANA (PRD)'), { label: 'PERDANA', code: 'PRD' });
  assert.deepEqual(normalizeImportReference('VOUCHER (VCR)'), { label: 'VOUCHER', code: 'VCR' });
  assert.deepEqual(normalizeImportReference('AXIS'), { label: 'AXIS', code: 'AXIS' });
});

test('Laporan Kasir (UAT-11): Selisih uang fisik tidak menghitung QRIS atau piutang', () => {
  const { expectedPhysicalCash, variance } = calculateCashierVariance({
    openingDrawerCash: 500_000,
    cashSalesTotal: 2_450_000,
    cashExpenses: 150_000,
    cashTransfersOut: 800_000,
    countedPhysicalCash: 2_000_000,
  });

  assert.equal(expectedPhysicalCash, 2_000_000);
  assert.equal(variance, 0);
});

test('Barang Terlaris (UAT-09): 23 SKU terjual terbagi 10 + 10 + 3, item qty=0 dikecualikan', () => {
  const sold = sortTopSellingProducts(DEMO_PRODUCTS);
  assert.equal(sold.length, 23);

  const p1 = paginateList(sold, 1, 10);
  const p2 = paginateList(sold, 2, 10);
  const p3 = paginateList(sold, 3, 10);

  assert.equal(p1.totalPages, 3);
  assert.equal(p1.items.length, 10);
  assert.equal(p2.items.length, 10);
  assert.equal(p3.items.length, 3);
  assert.ok(sold[0].soldQty >= sold[1].soldQty);
});
