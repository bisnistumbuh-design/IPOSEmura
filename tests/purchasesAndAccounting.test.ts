import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildApPaymentJournalLines,
  buildDepositTopupJournalLines,
  buildExpenseOrCapitalJournalLines,
  buildInternalTransferJournalLines,
  buildPosSaleJournalLines,
  buildPurchaseJournalLines,
  calculatePurchaseSummary,
  computeWarrantyUntil,
  formatProductLifecycleBadge,
  getExpiryStatus,
  resolveProductLifecycleType,
} from '../src/utils/purchaseAndAccounting';

test('Lifecycle produk: Perdana & Voucher Data -> EXPIRY, Aksesoris -> WARRANTY, Saldo Digital -> NONE', () => {
  assert.equal(resolveProductLifecycleType('PRD', 'Perdana Internet', 'FISIK'), 'EXPIRY');
  assert.equal(resolveProductLifecycleType('VCR', 'Voucher Data', 'FISIK'), 'EXPIRY');
  assert.equal(resolveProductLifecycleType('AKS', 'Aksesoris HP', 'FISIK'), 'WARRANTY');
  assert.equal(resolveProductLifecycleType('SLD', 'Saldo Digital', 'SALDO_DIGITAL'), 'NONE');
  assert.equal(resolveProductLifecycleType('KUST', 'Kartu Perdana 5G', 'FISIK'), 'EXPIRY');
  assert.equal(resolveProductLifecycleType('KUST', 'Voucher Kuota', 'FISIK'), 'EXPIRY');
  assert.equal(resolveProductLifecycleType('KUST', 'Aksesoris Charger', 'FISIK'), 'WARRANTY');
});

test('Garansi Aksesoris: hitung tanggal berakhir akurat termasuk ujung bulan & tahun kabisat', () => {
  assert.equal(computeWarrantyUntil('2026-12-04', 12), '2027-12-04');
  assert.equal(computeWarrantyUntil('2026-01-31', 1), '2026-02-28');
  assert.equal(computeWarrantyUntil('2024-01-31', 1), '2024-02-29');
  assert.equal(computeWarrantyUntil('2026-12-04', 0), '');
  assert.equal(computeWarrantyUntil('invalid', 6), '');
});

test('Masa Aktif Perdana & Voucher: mendeteksi KEDALUWARSA, SEGERA_KEDALUWARSA (<=30 hr), AKTIF, dan TANPA_TANGGAL', () => {
  assert.equal(getExpiryStatus(undefined, '2026-12-04').status, 'TANPA_TANGGAL');
  const expired = getExpiryStatus('2026-12-01', '2026-12-04');
  assert.equal(expired.status, 'KEDALUWARSA');
  assert.equal(expired.daysRemaining, -3);

  const soon = getExpiryStatus('2026-12-20', '2026-12-04');
  assert.equal(soon.status, 'SEGERA_KEDALUWARSA');
  assert.equal(soon.daysRemaining, 16);

  const active = getExpiryStatus('2027-06-30', '2026-12-04');
  assert.equal(active.status, 'AKTIF');
  assert.ok((active.daysRemaining ?? 0) > 30);

  assert.equal(
    formatProductLifecycleBadge({
      categoryCode: 'PRD',
      categoryName: 'Perdana',
      productType: 'FISIK',
      expiryDate: '2027-06-30',
      warrantyMonths: 0,
    }),
    'Masa Aktif: 2027-06-30'
  );
  assert.equal(
    formatProductLifecycleBadge({
      categoryCode: 'AKS',
      categoryName: 'Aksesoris',
      productType: 'FISIK',
      warrantyMonths: 6,
    }),
    'Garansi: 6 bulan'
  );
});

test('Kalkulasi ringkasan faktur pembelian barang', () => {
  const summary = calculatePurchaseSummary(
    [
      { qty: 10, unitCost: 26_000 },
      { qty: 5, unitCost: 15_000 },
    ],
    5_000
  );
  assert.equal(summary.totalQty, 15);
  assert.equal(summary.subtotal, 335_000);
  assert.equal(summary.otherCost, 5_000);
  assert.equal(summary.grandTotal, 340_000);
});

test('Pembukuan GL Double-Entry: seluruh modul menghasilkan jurnal seimbang (Debit === Kredit)', () => {
  const bca = { code: 'BANK-BCA', name: 'BCA Bisnis', type: 'BANK' as const };
  const kasTunai = { code: 'KAS-TUNAI', name: 'Kas Laci Tunai', type: 'TUNAI' as const };

  // 1. Pembelian Kredit + Ongkir
  const poCredit = buildPurchaseJournalLines({
    idPrefix: 'po1',
    subtotal: 335_000,
    otherCost: 5_000,
    grandTotal: 340_000,
    supplierName: 'PT Graha Distribusi',
    paymentMethod: 'KREDIT',
  });
  assert.equal(poCredit.isBalanced, true);
  assert.equal(poCredit.totalDebit, 340_000);
  assert.equal(poCredit.totalCredit, 340_000);
  assert.ok(poCredit.lines.some((l) => l.accountCode === '2101' && l.credit === 340_000));

  // 2. Pembelian Tunai via Rekening KAS
  const poCash = buildPurchaseJournalLines({
    idPrefix: 'po2',
    subtotal: 200_000,
    otherCost: 0,
    grandTotal: 200_000,
    supplierName: 'PT Graha Distribusi',
    paymentMethod: 'TUNAI_KAS',
    cashAccount: bca,
  });
  assert.equal(poCash.isBalanced, true);
  assert.equal(poCash.totalDebit, 200_000);
  assert.ok(poCash.lines.some((l) => l.accountCode === '1102' && l.credit === 200_000));

  // 3. Pelunasan Utang Supplier (AP)
  const apPay = buildApPaymentJournalLines({
    idPrefix: 'ap1',
    amount: 340_000,
    supplierName: 'PT Graha Distribusi',
    cashAccount: bca,
  });
  assert.equal(apPay.isBalanced, true);
  assert.equal(apPay.totalDebit, 340_000);
  assert.equal(apPay.lines[0].accountCode, '2101');
  assert.equal(apPay.lines[1].accountCode, '1102');

  // 4. Penjualan POS Split Payment + Piutang + HPP Fisik & Digital
  const posGl = buildPosSaleJournalLines({
    idPrefix: 'pos1',
    cashAllocated: 50_000,
    qrisAllocated: 30_000,
    transferAllocated: 20_000,
    receivableAmount: 10_000,
    transferAccount: bca,
    grandTotal: 110_000,
    physicalCogs: 60_000,
    digitalCogs: 25_000,
  });
  assert.equal(posGl.isBalanced, true);
  assert.equal(posGl.totalDebit, 195_000);
  assert.equal(posGl.totalCredit, 195_000);

  // 5. Top Up Saldo Deposit + Biaya Admin Bank
  const topupGl = buildDepositTopupJournalLines({
    idPrefix: 'dep1',
    depositLabel: 'Telkomsel DigiPOS',
    nominal: 500_000,
    adminFee: 2_500,
    cashAccount: bca,
  });
  assert.equal(topupGl.isBalanced, true);
  assert.equal(topupGl.totalDebit, 502_500);
  assert.equal(topupGl.totalCredit, 502_500);

  // 6. Mutasi Internal Antar Rekening KAS
  const trfGl = buildInternalTransferJournalLines({
    idPrefix: 'trf1',
    amount: 500_000,
    fromCashAccount: kasTunai,
    toCashAccount: bca,
  });
  assert.equal(trfGl.isBalanced, true);
  assert.equal(trfGl.totalDebit, 500_000);

  // 7. Biaya Operasional, Prive, dan Modal Pemilik
  for (const entryType of ['OPERASIONAL', 'ADMIN_BANK', 'PRIVE', 'MODAL'] as const) {
    const expGl = buildExpenseOrCapitalJournalLines({
      idPrefix: `exp-${entryType}`,
      entryType,
      description: `Transaksi ${entryType}`,
      amount: 100_000,
      cashAccount: kasTunai,
    });
    assert.equal(expGl.isBalanced, true);
    assert.equal(expGl.totalDebit, 100_000);
    assert.equal(expGl.totalCredit, 100_000);
  }
});
