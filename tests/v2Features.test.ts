import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  aggregateAndValidateStockAdjustments,
  aggregateStockTransferItems,
  buildBalanceSheetReport,
  buildCashLedgerReport,
  buildCustomerPaymentJournalLines,
  buildDepositTopupJournalLines,
  buildDepositTransferJournalLines,
  buildExpenseOrCapitalJournalLines,
  buildInternalTransferJournalLines,
  buildPosSaleJournalLines,
  buildProfitLossReport,
  buildRewardRedemptionJournalLines,
  buildStockAdjustmentJournalLines,
  findCanonicalCategory,
  formatDepositDropdownLabel,
  resolveDepositBalanceName,
  resolveProductLifecycleType,
  resolveProductStocks,
  sortTunaiCashAccounts,
  summarizeStockTransfersByProduct,
  validatePhysicalStoreStockAvailability,
} from '../src/utils/purchaseAndAccounting';
import {
  IMPORT_ENTITY_CONFIG,
  mapMatrixToImportRecords,
  parseCsvMatrix,
  parseSpreadsheetFile,
  parseXlsxMatrix,
  type ImportEntityType,
} from '../src/utils/spreadsheetImporter';
import { buildXlsxUint8Array } from '../src/utils/reportExporter';
import {
  buildBackupPayload,
  parseAndValidateBackupJson,
} from '../src/utils/backupSerializer';
import {
  canApproveStockOpname,
  canAssignCashierInPos,
  canBackdatePosSale,
  canCancelProcessedStockOpname,
  canDeletePosTransactions,
  canDeleteSalesFromList,
  canEditSalesFromList,
  canManageStockTransfer,
  canProcessStockOpname,
  canSelectManualPurchaseDate,
  canViewCashierShortageReport,
  resolveEffectiveModuleAccess,
  resolveEffectiveSensitiveFinance,
} from '../src/utils/rbac';
import {
  cancelStockAdjustmentLocal,
  cancelStockTransferLocal,
  computeMutasiKpiSummary,
  detectOpnameStaleStockConflicts,
  filterAndSortPhysicalProductsForMutasi,
  getNextStockAdjustmentNumber,
  getNextStockTransferNumber,
  processStockAdjustmentLocal,
  processStockTransferLocal,
  resolveOpnameItemStatusCheck,
  saveOrUpdateMutasiDraftLocal,
  saveOrUpdateOpnameDraftLocal,
  updateStockTransferLocal,
} from '../src/utils/stockWorkflow';
import {
  cancelPurchaseApPaymentRecord,
  deleteDepositTopupRecord,
  deleteDepositTransferRecord,
  deleteExpenseRecord,
  deleteInternalCashTransfer,
  deletePurchaseRecord,
  isSyntheticTopupExpense,
  resolvePosTargetCashAccount,
  rollbackAllTransactionsForReset,
  rollbackPosSalesBatch,
  updateDepositTopupRecord,
  updateDepositTransferRecord,
  updateExpenseRecord,
  updateInternalCashTransfer,
  updatePosSaleRecord,
  updatePurchaseApPaymentRecord,
  updatePurchaseRecord,
} from '../src/utils/transactionReversal';
import {
  describePaymentSummary,
  filterCashierTransactions,
} from '../src/utils/cashierReport';
import {
  buildDailyCashierRecapComputation,
  buildDailyDigitalDepositReportRows,
  buildDailyDrawerReconciliation,
  buildDailyOperationalExpenses,
  buildDailyPhysicalStockReportRows,
  evaluateDailyCashierVariance,
  filterAndSummarizeCashierRecaps,
  formatShiftLabel,
  normalizeShiftCode,
  parseOptionalNonNegativeInput,
  resolveSaleShiftCode,
} from '../src/utils/dailyRecapCalculator';
import { filterSalesList } from '../src/utils/salesList';
import {
  calculateCartSummary,
  findExactBarcodeOrSkuMatch,
  findPosProductsByQuery,
  formatPromoTermsSummary,
  getCartLineName,
  getCartLinePurchasePrice,
  getCartLineUnitPrice,
  getJakartaDateParts,
  pickAnchorSearchToken,
  resolvePromoCodeDiscount,
  searchPosProductsPaged,
} from '../src/utils/posCalculator';
import type {
  AppUserRecord,
  CartItem,
  CashAccount,
  CustomerRecord,
  DailyCashExpenseRecord,
  DailyCashierRecapRecord,
  DailyDepositCheckRecord,
  DailyStockCheckRecord,
  DiscountCodeRecord,
  JournalEntryRecord,
  ProductItem,
  SalesSummaryRecord,
  SalesTransactionRecord,
} from '../src/types/emura';
import {
  DEMO_CASH_ACCOUNTS,
  DEMO_CUSTOMERS,
  DEMO_CUSTOM_EXPENSE_CATEGORIES,
  DEMO_DEPOSIT_ACCOUNTS,
  DEMO_DISCOUNT_RULES,
  DEMO_PRODUCT_CATEGORIES,
  DEMO_PRODUCTS,
  DEMO_SUPPLIERS,
} from '../src/data/demoData';

test('Stok Gudang & Toko: resolusi stok fisik terpisah vs produk digital & fallback legacy', () => {
  const split = resolveProductStocks({
    productType: 'FISIK',
    stockQty: 50,
    stockGudang: 32,
    stockToko: 18,
  });
  assert.equal(split.stockGudang, 32);
  assert.equal(split.stockToko, 18);
  assert.equal(split.stockTotal, 50);

  const legacy = resolveProductStocks({
    productType: 'FISIK',
    stockQty: 14,
  });
  assert.equal(legacy.stockGudang, 0);
  assert.equal(legacy.stockToko, 14);
  assert.equal(legacy.stockTotal, 14);

  const digital = resolveProductStocks({
    productType: 'SALDO_DIGITAL',
    stockQty: 999,
    stockGudang: 20,
    stockToko: 5,
  });
  assert.equal(digital.stockGudang, 0);
  assert.equal(digital.stockToko, 999);
  assert.equal(digital.stockTotal, 999);
});

test('Impor CSV & XLSX: parsing dan pemetaan 5 entitas master berjalan valid', async () => {
  // 1. Barang via XLSX roundtrip
  const barangHeaders = [
    'SKU',
    'Barcode',
    'Nama Barang',
    'Tipe Produk (FISIK/SALDO_DIGITAL)',
    'Kategori',
    'Merek',
    'Satuan',
    'Supplier',
    'Harga Beli',
    'Harga Jual',
    'Stok Gudang',
    'Stok Toko',
    'Stok Minimum',
    'Lokasi Rak',
    'Masa Aktif (YYYY-MM-DD)',
    'Garansi (Bulan)',
  ];
  const barangRows = [
    [
      'PRD-XL-10',
      '899100200',
      'Perdana XL 10GB',
      'FISIK',
      'PERDANA (PRD)',
      'XL',
      'PCS',
      'PT Graha Distribusi',
      28000,
      35000,
      40,
      10,
      5,
      'RAK-B2',
      '2027-08-15',
      0,
    ],
  ];
  const xlsxBytes = buildXlsxUint8Array([
    { name: 'Data Barang', headers: barangHeaders, rows: barangRows },
  ]);
  const xlsxMatrix = await parseXlsxMatrix(xlsxBytes);
  const barangRes = mapMatrixToImportRecords('barang', xlsxMatrix);
  assert.equal(barangRes.entity, 'barang');
  assert.equal(barangRes.errors.length, 0);
  assert.equal(barangRes.records.length, 1);
  assert.equal(barangRes.records[0].sku, 'PRD-XL-10');
  assert.equal(barangRes.records[0].stockGudang, 40);
  assert.equal(barangRes.records[0].stockToko, 10);
  assert.equal(barangRes.records[0].stockQty, 50);
  assert.equal(barangRes.records[0].expiryDate, '2027-08-15');

  // 2. Deposit via CSV semicolon
  const depCsv = '\uFEFFKode;Provider;Nama Akun;Saldo Awal\nDEP-01;Telkomsel;DigiPOS Cabang;4500000';
  const depRes = mapMatrixToImportRecords('deposit', parseCsvMatrix(depCsv));
  assert.equal(depRes.entity, 'deposit');
  assert.equal(depRes.records[0].code, 'DEP-01');
  assert.equal(depRes.records[0].balance, 4500000);

  // 3. Rekening KAS via CSV
  const kasCsv = 'Kode,Nama Rekening,Jenis (TUNAI/BANK/EWALLET/QRIS),Saldo Awal\nKAS-09,Bank BRI Bisnis,BANK,9250000';
  const kasRes = mapMatrixToImportRecords('kas', parseCsvMatrix(kasCsv));
  assert.equal(kasRes.entity, 'kas');
  assert.equal(kasRes.records[0].type, 'BANK');
  assert.equal(kasRes.records[0].balance, 9250000);

  // 4. Supplier via CSV
  const supCsv = 'Kode,Nama Supplier,Telepon,Alamat,Termin (Hari)\nSUP-77,CV Sinar Seluler,081111222333,Bandung,21';
  const supRes = mapMatrixToImportRecords('supplier', parseCsvMatrix(supCsv));
  assert.equal(supRes.entity, 'supplier');
  assert.equal(supRes.records[0].paymentTermDays, 21);

  // 5. Pelanggan via CSV
  const plgCsv = 'Kode,Nama Pelanggan,Telepon,Level,Diskon Khusus (%),Piutang Awal,Poin Awal\nPLG-88,Konter Berkah,081299988877,VIP,3,150000,45';
  const plgRes = mapMatrixToImportRecords('pelanggan', parseCsvMatrix(plgCsv));
  assert.equal(plgRes.entity, 'pelanggan');
  assert.equal(plgRes.records[0].level, 'VIP');
  assert.equal(plgRes.records[0].receivableBalance, 150000);
  assert.equal(plgRes.records[0].pointsBalance, 45);
});

test('Biaya Custom, Pembayaran Piutang & Penukaran Poin: jurnal GL double-entry seimbang', () => {
  const kasTunai = { code: 'KAS-TUNAI', name: 'Kas Laci Tunai', type: 'TUNAI' as const };
  const bca = { code: 'BANK-BCA', name: 'Bank BCA Operasional', type: 'BANK' as const };

  // Biaya Custom
  const customExpGl = buildExpenseOrCapitalJournalLines({
    idPrefix: 'cexp',
    entryType: 'CUSTOM',
    description: 'Token Listrik & WiFi Konter',
    amount: 325_000,
    cashAccount: kasTunai,
    customAccountCode: '6112',
    customCategoryName: 'Listrik & Internet',
  });
  assert.equal(customExpGl.isBalanced, true);
  assert.equal(customExpGl.totalDebit, 325_000);
  assert.equal(customExpGl.lines[0].accountCode, '6112');
  assert.equal(customExpGl.lines[1].accountCode, '1101');

  // Terima Pembayaran Piutang
  const arGl = buildCustomerPaymentJournalLines({
    idPrefix: 'arp',
    amount: 250_000,
    customerName: 'Budi Santoso',
    cashAccount: bca,
  });
  assert.equal(arGl.isBalanced, true);
  assert.equal(arGl.totalDebit, 250_000);
  assert.equal(arGl.lines[0].accountCode, '1102');
  assert.equal(arGl.lines[1].accountCode, '1201');

  // Penukaran Poin: Potongan Tagihan & Hadiah Barang
  const voucherGl = buildRewardRedemptionJournalLines({
    idPrefix: 'rw1',
    rewardType: 'DISKON_TAGIHAN',
    customerName: 'Budi Santoso',
    amount: 50_000,
  });
  assert.equal(voucherGl.isBalanced, true);
  assert.equal(voucherGl.lines[0].accountCode, '6108');
  assert.equal(voucherGl.lines[1].accountCode, '1201');

  const giftGl = buildRewardRedemptionJournalLines({
    idPrefix: 'rw2',
    rewardType: 'HADIAH_BARANG',
    customerName: 'Budi Santoso',
    amount: 35_000,
    itemName: 'Kabel Data Fast Charging',
  });
  assert.equal(giftGl.isBalanced, true);
  assert.equal(giftGl.lines[0].accountCode, '6108');
  assert.equal(giftGl.lines[1].accountCode, '1301');
});

test('Backup & Restore JSON Lokal: validasi checksum FNV-1a, penolakan tamper, dan sanitasi __proto__', () => {
  const payload = buildBackupPayload({
    exportedBy: 'Master Test',
    tenantName: 'EMURA Store',
    data: {
      products: DEMO_PRODUCTS,
      cashAccounts: DEMO_CASH_ACCOUNTS,
      depositAccounts: DEMO_DEPOSIT_ACCOUNTS,
      suppliers: DEMO_SUPPLIERS,
      customers: DEMO_CUSTOMERS,
      discountRules: DEMO_DISCOUNT_RULES,
      customExpenseCategories: DEMO_CUSTOM_EXPENSE_CATEGORIES,
      salesTransactions: [],
      purchases: [],
      stockTransfers: [],
      expenses: [],
      depositTopups: [],
      customerPayments: [],
      rewardRedemptions: [],
      journalEntries: [],
      permissionOverrides: [],
    },
  });

  const valid = parseAndValidateBackupJson(JSON.stringify(payload));
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.payload.counts.products, DEMO_PRODUCTS.length);
  }

  // Simulasi tamper pada jumlah saldo kas tanpa mengubah checksum
  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.data.cashAccounts[0].balance = 999_999_999;
  const tamperedRes = parseAndValidateBackupJson(JSON.stringify(tampered));
  assert.equal(tamperedRes.ok, false);

  // Sanitasi prototype pollution key
  const pollutedJson = JSON.stringify(payload).replace(
    '"format":"emura-backup-v2"',
    '"__proto__":{"polluted":true},"format":"emura-backup-v2"'
  );
  const pollutedRes = parseAndValidateBackupJson(pollutedJson);
  assert.equal(pollutedRes.ok, true);
  if (pollutedRes.ok) {
    assert.equal(Object.prototype.hasOwnProperty.call(pollutedRes.payload, '__proto__'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  }
});

test('Laporan Laba/Rugi, Neraca & Buku Kas: perhitungan seimbang dan konsisten', () => {
  const pl = buildProfitLossReport({
    sales: [
      {
        id: 's1',
        invoiceNumber: 'INV-001',
        createdAt: '2026-12-05T10:00:00Z',
        cashierId: 'u-kasir',
        cashierName: 'Kasir 1',
        cashierUsername: 'kasir1',
        cashierRole: 'KASIR',
        customerId: null,
        customerCode: 'UMUM',
        customerName: 'Umum',
        customerLevel: 'BARU',
        paymentStatus: 'LUNAS',
        subtotal: 120_000,
        discountTotal: 0,
        grandTotal: 120_000,
        cogsTotal: 90_000,
        cashAllocated: 120_000,
        qrisAllocated: 0,
        transferAllocated: 0,
        receivableAmount: 0,
        changeDue: 0,
        transferAccountName: '-',
        items: [
          {
            id: 'i1',
            productId: 'p1',
            sku: 'SKU1',
            itemName: 'Perdana 10GB',
            productType: 'FISIK',
            qty: 2,
            unitPrice: 60_000,
            purchasePrice: 45_000,
            lineTotal: 120_000,
          },
        ],
      },
    ],
    expenses: [
      {
        id: 'e1',
        expenseCode: 'BYY-01',
        entryType: 'CUSTOM',
        customCategoryId: 'ce-1',
        customCategoryName: 'Listrik',
        accountCode: '6110',
        description: 'Token PLN',
        cashAccountId: DEMO_CASH_ACCOUNTS[0].id,
        cashAccountName: DEMO_CASH_ACCOUNTS[0].name,
        amount: 20_000,
        entryDate: '2026-12-05',
        createdBy: 'Master',
        createdAt: '2026-12-05T11:00:00Z',
      },
    ],
    depositTopups: [],
    purchases: [],
    rewardRedemptions: [],
  });

  assert.equal(pl.totalRevenue, 120_000);
  assert.equal(pl.cogsTotal, 90_000);
  assert.equal(pl.grossProfit, 30_000);
  assert.equal(pl.customExpenses, 20_000);
  assert.equal(pl.netProfit, 10_000);

  const neraca = buildBalanceSheetReport({
    asOfDate: '2026-12-05',
    cashAccounts: DEMO_CASH_ACCOUNTS,
    depositAccounts: DEMO_DEPOSIT_ACCOUNTS,
    customers: DEMO_CUSTOMERS,
    products: DEMO_PRODUCTS,
    purchases: [],
    expenses: [],
    profitLoss: pl,
  });
  assert.equal(neraca.isBalanced, true);
  assert.equal(neraca.totalAssets, neraca.totalLiabilitiesAndEquity);

  const cashLedger = buildCashLedgerReport({
    cashAccounts: DEMO_CASH_ACCOUNTS,
    sales: [],
    purchases: [],
    expenses: [
      {
        id: 'e1',
        expenseCode: 'BYY-01',
        entryType: 'CUSTOM',
        customCategoryId: 'ce-1',
        customCategoryName: 'Listrik',
        accountCode: '6110',
        description: 'Token PLN',
        cashAccountId: DEMO_CASH_ACCOUNTS[0].id,
        cashAccountName: DEMO_CASH_ACCOUNTS[0].name,
        amount: 20_000,
        entryDate: '2026-12-05',
        createdBy: 'Master',
        createdAt: '2026-12-05T11:00:00Z',
      },
    ],
    depositTopups: [],
    customerPayments: [],
    journals: [],
  });
  assert.equal(cashLedger.length, 1);
  assert.equal(cashLedger[0].outflow, 20_000);
});

test('Ceklist Hak Akses per Akun: override modul & sensitif berlaku sambil menjaga akses Pengaturan MASTER', () => {
  const kasirOverride = {
    userId: 'u-kasir',
    moduleAccess: {
      pembelian: true,
      pos: false,
    },
    sensitiveFinanceAllowed: true,
    updatedAt: '2026-12-05T00:00:00Z',
    updatedBy: 'Master',
  };

  assert.equal(resolveEffectiveModuleAccess('KASIR', 'pembelian', kasirOverride), true);
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'pos', kasirOverride), false);
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'master', kasirOverride), false);
  assert.equal(resolveEffectiveSensitiveFinance('KASIR', kasirOverride), true);
  assert.equal(resolveEffectiveSensitiveFinance('KASIR', null), false);

  const masterLockedAttempt = {
    userId: 'u-master',
    moduleAccess: {
      pengaturan: false,
    },
    sensitiveFinanceAllowed: false,
    updatedAt: '2026-12-05T00:00:00Z',
    updatedBy: 'Master',
  };
  assert.equal(resolveEffectiveModuleAccess('MASTER', 'pengaturan', masterLockedAttempt), true);
});

test('Kategori Produk Custom & Anti-Duplikasi: sinonim Voucher Fisik/Data terpetakan kanonik dan pelacakan siklus custom', () => {
  const customCats = [
    ...DEMO_PRODUCT_CATEGORIES,
    {
      id: 'cat-kbl',
      code: 'KBL',
      name: 'Kabel & Charger',
      productType: 'FISIK' as const,
      lifecycleType: 'WARRANTY' as const,
      isActive: true,
    },
    {
      id: 'cat-ewl',
      code: 'EWL',
      name: 'Top Up e-Wallet',
      productType: 'SALDO_DIGITAL' as const,
      lifecycleType: 'NONE' as const,
      isActive: true,
    },
  ];

  // Sinonim legacy 'Voucher Fisik' selalu kembali ke VCR ('Voucher Data'), tanpa duplikat baru
  const resolvedVoucher = findCanonicalCategory(customCats, '', 'Voucher Fisik', 'FISIK');
  assert.equal(resolvedVoucher?.code, 'VCR');
  assert.equal(resolvedVoucher?.name, 'Voucher Data');
  assert.equal(resolvedVoucher?.lifecycleType, 'EXPIRY');

  // Kategori custom fisika menghormati lifecycle custom ('WARRANTY') meski namanya tidak mengandung 'Aksesoris'
  assert.equal(
    resolveProductLifecycleType('KBL', 'Kabel & Charger', 'FISIK', customCats),
    'WARRANTY'
  );
  // Kategori custom SALDO_DIGITAL selalu mengembalikan NONE (tidak punya stok/expiry/warranty)
  assert.equal(
    resolveProductLifecycleType('EWL', 'Top Up e-Wallet', 'SALDO_DIGITAL', customCats),
    'NONE'
  );

  // Import CSV dengan kategori sinonim + kolom opsional Akun Deposit
  const barangCsv = [
    'SKU,Barcode,Nama Barang,Tipe Produk,Kategori,Merek,Satuan,Supplier,Harga Beli,Harga Jual,Stok Gudang,Stok Toko,Stok Minimum,Lokasi Rak,Masa Aktif,Garansi,Akun Deposit',
    'VCR-TSEL-5,8991,Voucher Telkomsel 5GB,FISIK,Voucher Fisik,TSEL,PCS,Supplier A,18000,22000,10,5,2,RAK-V1,2027-06-30,0,',
    'SLD-DANA-50,8992,Top Up DANA 50K,SALDO_DIGITAL,Saldo Digital,DANA,TRX,Server PPOB,50200,52000,0,0,0,,0,0,Server Multi Pulsa',
  ].join('\n');
  const imp = mapMatrixToImportRecords('barang', parseCsvMatrix(barangCsv));
  assert.equal(imp.entity, 'barang');
  assert.equal(imp.records.length, 2);
  assert.equal(imp.records[0].categoryCode, 'VCR');
  assert.equal(imp.records[0].categoryName, 'Voucher Data');
  assert.equal(imp.records[1].productType, 'SALDO_DIGITAL');
  assert.equal(imp.records[1].depositAccountName, 'Server Multi Pulsa');
});

test('Pembelian Saldo Digital (Admin Bank) & Penjualan POS Gabungan Fisik + Saldo Digital: jurnal seimbang', () => {
  const bca = { code: 'BANK-BCA', name: 'Bank BCA', type: 'BANK' as const };
  // 1. Pembelian Saldo Digital hanya top up deposit + biaya admin bank terpisah
  const topupGl = buildDepositTopupJournalLines({
    idPrefix: 'tp-1',
    depositLabel: 'Chip DigiPOS Utama',
    cashAccount: bca,
    nominal: 1_000_000,
    adminFee: 3_500,
  });
  assert.equal(topupGl.isBalanced, true);
  assert.equal(topupGl.totalDebit, 1_003_500);
  assert.equal(topupGl.lines.some((l) => l.accountCode === '1302' && l.debit === 1_000_000), true);
  assert.equal(topupGl.lines.some((l) => l.accountCode === '6105' && l.debit === 3_500), true);

  // 2. Penjualan POS gabungan Barang Fisik (HPP 42.000) + Saldo Digital (Modal 50.200) dalam 1 nota
  const mixedPosGl = buildPosSaleJournalLines({
    idPrefix: 'pos-mix',
    cashAllocated: 101_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    receivableAmount: 0,
    grandTotal: 101_000,
    physicalCogs: 42_000,
    digitalCogs: 50_200,
    digitalDepositLabel: 'Chip DigiPOS Utama',
  });
  assert.equal(mixedPosGl.isBalanced, true);
  assert.equal(mixedPosGl.totalDebit, 101_000 + 92_200);
  assert.equal(mixedPosGl.lines.some((l) => l.accountCode === '1301' && l.credit === 42_000), true);
  const depLine = mixedPosGl.lines.find((l) => l.accountCode === '1302');
  assert.ok(depLine);
  assert.equal(depLine.credit, 50_200);
  assert.equal(depLine.accountName.includes('Chip DigiPOS Utama'), true);
});

test('Jenis Produk Custom & Impor: kolom Jenis Produk custom terpisah dari Mekanisme Stok tanpa kunci preset', () => {
  const customCsv = [
    'SKU,Barcode,Nama Barang,Jenis Produk,Mekanisme Stok (FISIK/SALDO_DIGITAL),Kategori,Merek,Satuan,Supplier,Harga Beli,Harga Jual,Stok Gudang,Stok Toko,Stok Minimum,Lokasi Rak,Masa Aktif,Garansi,Akun Deposit',
    'KBL-TC-1,899555,Kabel Type-C Braided,Aksesoris Premium Custom,FISIK,Aksesoris (AKS),BASEUS,PCS,PT Sinar,18000,35000,10,5,2,RAK-K1,,12,',
    'GM-FF-140,899556,Diamond Game 140,Voucher Game Online,SALDO_DIGITAL,Saldo Digital (SLD),FREEFIRE,TRX,Server PPOB,19500,23000,0,0,0,,0,0,Chip Multi',
  ].join('\n');

  const res = mapMatrixToImportRecords('barang', parseCsvMatrix(customCsv));
  assert.equal(res.entity, 'barang');
  assert.equal(res.errors.length, 0);
  assert.equal(res.records.length, 2);
  assert.equal(res.records[0].jenisProduk, 'Aksesoris Premium Custom');
  assert.equal(res.records[0].productType, 'FISIK');
  assert.equal(res.records[1].jenisProduk, 'Voucher Game Online');
  assert.equal(res.records[1].productType, 'SALDO_DIGITAL');
});

test('Penjualan Deposit Langsung & Nota Gabungan Kasir POS: kalkulasi Saldo Awal - Modal = Saldo Akhir & Laba/Rugi', () => {
  const physicalItem = DEMO_PRODUCTS[0];
  const directDepositLine: CartItem = {
    lineId: 'dep-custom-1',
    isDirectDeposit: true,
    customItemName: 'Top Up E-Wallet 100K',
    customPurchasePrice: 100_500,
    customSellingPrice: 103_000,
    depositAccountId: DEMO_DEPOSIT_ACCOUNTS[0].id,
    qty: 1,
    discountPerUnit: 0,
    product: {
      ...physicalItem,
      id: '__DIRECT_DEPOSIT__',
      sku: 'DEP-DIRECT',
      name: 'Top Up E-Wallet 100K',
      productType: 'SALDO_DIGITAL',
      purchasePrice: 100_500,
      sellingPrice: 103_000,
    },
  };
  const physicalLine: CartItem = {
    lineId: `sku-${physicalItem.id}`,
    product: physicalItem,
    qty: 1,
    discountPerUnit: 0,
  };

  assert.equal(getCartLineName(directDepositLine), 'Top Up E-Wallet 100K');
  assert.equal(getCartLinePurchasePrice(directDepositLine), 100_500);
  assert.equal(getCartLineUnitPrice(directDepositLine), 103_000);

  const summary = calculateCartSummary([physicalLine, directDepositLine]);
  assert.equal(summary.lineCount, 2);
  assert.equal(summary.subtotal, physicalItem.sellingPrice + 103_000);

  const opening = 500_000;
  const closing = opening - getCartLinePurchasePrice(directDepositLine);
  const profit = getCartLineUnitPrice(directDepositLine) - getCartLinePurchasePrice(directDepositLine);
  assert.equal(closing, 399_500);
  assert.equal(profit, 2_500);
});

test('Kode Diskon Promo: validasi Barang Tertentu, Hari Tertentu (Asia/Jakarta), Rentang Tanggal & Batas Maksimal', () => {
  const prodA = DEMO_PRODUCTS[0];
  const prodB = DEMO_PRODUCTS[1];
  const cart: CartItem[] = [
    { product: prodA, qty: 2, discountPerUnit: 0 }, // 2 * sellingPrice
    { product: prodB, qty: 1, discountPerUnit: 0 },
  ];

  // Referensi waktu Jakarta: 2026-12-06 (Minggu / dayOfWeek = 0)
  const sundayRef = new Date('2026-12-06T05:00:00Z'); // 12:00 WIB Minggu
  const jkt = getJakartaDateParts(sundayRef);
  assert.equal(jkt.ymd, '2026-12-06');
  assert.equal(jkt.dayOfWeek, 0);

  const promos: DiscountCodeRecord[] = [
    {
      id: 'dc-1',
      code: 'MINGGUPRODA',
      name: 'Diskon Minggu Produk A',
      discountType: 'PERCENT',
      discountValue: 10,
      minSpend: 10_000,
      maxDiscountAmount: 15_000,
      targetScope: 'SPECIFIC_PRODUCTS',
      targetProductIds: [prodA.id],
      scheduleScope: 'SPECIFIC_DAYS',
      allowedDays: [0],
      isActive: true,
    },
    {
      id: 'dc-2',
      code: 'SENINSAJA',
      name: 'Khusus Senin',
      discountType: 'NOMINAL',
      discountValue: 20_000,
      minSpend: 0,
      maxDiscountAmount: null,
      targetScope: 'ALL_ITEMS',
      targetProductIds: [],
      scheduleScope: 'SPECIFIC_DAYS',
      allowedDays: [1],
      isActive: true,
    },
    {
      id: 'dc-3',
      code: 'RENTANGOK',
      name: 'Promo Desember',
      discountType: 'NOMINAL',
      discountValue: 5_000,
      minSpend: 0,
      maxDiscountAmount: null,
      targetScope: 'ALL_ITEMS',
      targetProductIds: [],
      scheduleScope: 'DATE_RANGE',
      allowedDays: [],
      startDate: '2026-12-01',
      endDate: '2026-12-10',
      isActive: true,
    },
  ];

  const validSpecific = resolvePromoCodeDiscount({
    codeInput: 'mingguproda',
    promoCodes: promos,
    items: cart,
    referenceDate: sundayRef,
  });
  assert.equal(validSpecific.valid, true);
  assert.equal(validSpecific.eligibleSubtotal, prodA.sellingPrice * 2);
  assert.equal(
    validSpecific.discountAmount,
    Math.min(15_000, Math.round(prodA.sellingPrice * 2 * 0.1 * 100) / 100)
  );

  // Ditolak karena di keranjang hanya ada prodB (bukan prodA target)
  const wrongProduct = resolvePromoCodeDiscount({
    codeInput: 'MINGGUPRODA',
    promoCodes: promos,
    items: [{ product: prodB, qty: 1, discountPerUnit: 0 }],
    referenceDate: sundayRef,
  });
  assert.equal(wrongProduct.valid, false);

  // Ditolak karena SENINSAJA tidak berlaku di hari Minggu Jakarta
  const wrongDay = resolvePromoCodeDiscount({
    codeInput: 'SENINSAJA',
    promoCodes: promos,
    items: cart,
    referenceDate: sundayRef,
  });
  assert.equal(wrongDay.valid, false);
  assert.equal(wrongDay.reason.includes('Minggu'), true);

  // Berlaku pada rentang tanggal 2026-12-01..2026-12-10
  const dateRangeOk = resolvePromoCodeDiscount({
    codeInput: 'RENTANGOK',
    promoCodes: promos,
    items: cart,
    referenceDate: sundayRef,
  });
  assert.equal(dateRangeOk.valid, true);
  assert.equal(dateRangeOk.discountAmount, 5_000);
});

test('Backup Serializer: mendukung productKinds & discountCodes serta kompatibel backward payload lama', () => {
  const payload = buildBackupPayload({
    exportedBy: 'Master',
    tenantName: 'EMURA',
    data: {
      productKinds: [{ id: 'pk-1', name: 'Aksesoris HP', stockMode: 'FISIK', isActive: true }],
      discountCodes: [
        {
          id: 'dc-9',
          code: 'TEST9',
          name: 'Promo 9',
          discountType: 'NOMINAL',
          discountValue: 5000,
          minSpend: 10000,
          maxDiscountAmount: null,
          targetScope: 'ALL_ITEMS',
          targetProductIds: [],
          scheduleScope: 'ANY_DAY',
          allowedDays: [],
          isActive: true,
        },
      ],
      products: DEMO_PRODUCTS,
      cashAccounts: DEMO_CASH_ACCOUNTS,
      depositAccounts: DEMO_DEPOSIT_ACCOUNTS,
      suppliers: DEMO_SUPPLIERS,
      customers: DEMO_CUSTOMERS,
      discountRules: DEMO_DISCOUNT_RULES,
      customExpenseCategories: DEMO_CUSTOM_EXPENSE_CATEGORIES,
      salesTransactions: [],
      purchases: [],
      stockTransfers: [],
      expenses: [],
      depositTopups: [],
      customerPayments: [],
      rewardRedemptions: [],
      journalEntries: [],
      permissionOverrides: [],
    },
  });

  const parsed = parseAndValidateBackupJson(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.payload.data.productKinds?.length, 1);
    assert.equal(parsed.payload.data.discountCodes?.length, 1);
  }
});

test('Kasir POS Pencarian On-Demand & Scan Barcode/SKU: tidak menampilkan daftar sebelum dicari dan scan persis terisi otomatis', () => {
  const baseProd = DEMO_PRODUCTS[0];
  const sampleProducts = [
    {
      ...baseProd,
      id: 'p-fisik-1',
      sku: 'SKU-TSEL-10',
      barcode: '899000111222',
      name: 'Perdana Telkomsel 10GB',
      categoryCode: 'PRD',
      categoryName: 'Kartu Perdana',
      jenisProduk: 'Kartu Perdana',
      brandName: 'Telkomsel',
      productType: 'FISIK' as const,
      isActive: true,
    },
    {
      ...baseProd,
      id: 'p-fisik-2',
      sku: 'SKU-CASE-IP',
      barcode: '899000333444',
      name: 'Softcase Silicone Clear',
      categoryCode: 'AKS',
      categoryName: 'Aksesoris HP',
      jenisProduk: 'Casing',
      brandName: 'Baseus',
      productType: 'FISIK' as const,
      isActive: true,
    },
    {
      ...baseProd,
      id: 'p-digital-1',
      sku: 'SKU-DIGI-50',
      barcode: '899000555666',
      name: 'Pulsa 50K Digital',
      categoryCode: 'SLD',
      categoryName: 'Saldo Digital',
      productType: 'SALDO_DIGITAL' as const,
      isActive: true,
    },
    {
      ...baseProd,
      id: 'p-nonaktif-1',
      sku: 'SKU-OFF-99',
      barcode: '899000999000',
      name: 'Barang Nonaktif',
      categoryCode: 'PRD',
      categoryName: 'Kartu Perdana',
      productType: 'FISIK' as const,
      isActive: false,
    },
  ];

  // Query kosong atau spasi harus [] (tidak memunculkan daftar nama produk)
  assert.deepEqual(findPosProductsByQuery(sampleProducts, ''), []);
  assert.deepEqual(findPosProductsByQuery(sampleProducts, '   '), []);

  // Pencocokan berdasarkan SKU, Barcode, Nama Barang, atau Kategori (case-insensitive)
  assert.equal(findPosProductsByQuery(sampleProducts, 'sku-tsel-10')[0]?.id, 'p-fisik-1');
  assert.equal(findPosProductsByQuery(sampleProducts, '899000333444')[0]?.id, 'p-fisik-2');
  assert.equal(findPosProductsByQuery(sampleProducts, 'softcase')[0]?.id, 'p-fisik-2');
  const byCategory = findPosProductsByQuery(sampleProducts, 'aksesoris');
  assert.equal(byCategory.length, 1);
  assert.equal(byCategory[0].id, 'p-fisik-2');

  // Produk SALDO_DIGITAL dan nonaktif tidak ikut muncul di pencarian baris Fisik
  assert.equal(findPosProductsByQuery(sampleProducts, 'Pulsa 50K').length, 0);
  assert.equal(findPosProductsByQuery(sampleProducts, 'Nonaktif').length, 0);

  // Scan barcode / SKU persis mengembalikan produk cocok; parsial mengembalikan null
  assert.equal(findExactBarcodeOrSkuMatch(sampleProducts, '899000111222')?.id, 'p-fisik-1');
  assert.equal(findExactBarcodeOrSkuMatch(sampleProducts, '  sku-case-ip ')?.id, 'p-fisik-2');
  assert.equal(findExactBarcodeOrSkuMatch(sampleProducts, '899000111'), null);
  assert.equal(findExactBarcodeOrSkuMatch(sampleProducts, '899000555666'), null);
  assert.equal(findExactBarcodeOrSkuMatch(sampleProducts, '899000999000'), null);
});

test('SQL Migrasi 0010, 0011 & 0012: RPC emura_post_pos_sale aman dari error unassigned RECORD saat UMUM / tanpa promo / tanpa voucher', () => {
  for (const filename of [
    '0010_custom_jenis_deposit_pos_and_promo_codes.sql',
    '0011_fix_pos_unassigned_record_rpc.sql',
    '0012_stock_transfer_audit_and_toko_enforcement.sql',
  ]) {
    const sqlPath = path.resolve(process.cwd(), 'supabase', 'migrations', filename);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.equal(sql.includes('v_has_customer BOOLEAN := FALSE;'), true, filename);
    assert.equal(sql.includes('v_has_reward BOOLEAN := FALSE;'), true, filename);
    assert.equal(sql.includes('v_has_promo BOOLEAN := FALSE;'), true, filename);
    assert.equal(sql.includes('v_applied_promo_code VARCHAR(32) := NULL;'), true, filename);
    assert.equal(sql.includes('v_customer.id IS NULL'), false, `${filename} tidak boleh mengakses v_customer.id saat mungkin unassigned`);
    assert.equal(sql.includes('v_customer.id IS NOT NULL'), false, `${filename} harus pakai IF v_has_customer`);
    assert.equal(sql.includes('v_reward.id IS NOT NULL'), false, `${filename} harus pakai IF v_has_reward`);
    assert.equal(sql.includes('v_promo.id IS NOT NULL'), false, `${filename} harus pakai IF v_has_promo`);
  }
});

test('Mutasi Gudang -> Toko: agregasi qty duplikat, snapshot sebelum/sesudah, dan blokir overdraft Gudang', () => {
  const physA = {
    ...DEMO_PRODUCTS[0],
    id: 'prod-gudang-1',
    sku: 'SKU-GDG-1',
    name: 'Kartu Perdana M3 10GB',
    productType: 'FISIK' as const,
    stockGudang: 20,
    stockToko: 2,
    stockQty: 22,
  };
  const digital = {
    ...DEMO_PRODUCTS[0],
    id: 'prod-dig-1',
    sku: 'SKU-DIG-1',
    name: 'Pulsa 25K',
    productType: 'SALDO_DIGITAL' as const,
    stockGudang: 0,
    stockToko: 0,
    stockQty: 0,
  };

  // Dua baris untuk SKU sama dijumlahkan dan menghasilkan 1 entri teragregasi + snapshot tepat
  const okRes = aggregateStockTransferItems(
    [
      { productId: 'prod-gudang-1', qty: 6 },
      { productId: 'prod-gudang-1', qty: 4 },
    ],
    [physA, digital]
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.totalQty, 10);
    assert.equal(okRes.items.length, 1);
    assert.equal(okRes.items[0].beforeGudang, 20);
    assert.equal(okRes.items[0].afterGudang, 10);
    assert.equal(okRes.items[0].beforeToko, 2);
    assert.equal(okRes.items[0].afterToko, 12);
  }

  // Overdraft gabungan antar baris harus ditolak
  const overRes = aggregateStockTransferItems(
    [
      { productId: 'prod-gudang-1', qty: 12 },
      { productId: 'prod-gudang-1', qty: 10 },
    ],
    [physA, digital]
  );
  assert.equal(overRes.ok, false);
  if (!overRes.ok) {
    assert.match(overRes.message, /tidak mencukupi/i);
  }

  // Produk Saldo Digital tidak boleh dimutasi
  const digRes = aggregateStockTransferItems([{ productId: 'prod-dig-1', qty: 1 }], [physA, digital]);
  assert.equal(digRes.ok, false);
});

test('Ringkasan Mutasi & Penegakan Penjualan Wajib dari Stok Toko Saja (tidak boleh Stok Gudang)', () => {
  const onlyGudang = {
    ...DEMO_PRODUCTS[0],
    id: 'p-only-gdg',
    sku: 'SKU-ONLY-GDG',
    name: 'Voucher Axis 5GB',
    productType: 'FISIK' as const,
    stockGudang: 25,
    stockToko: 0,
    stockQty: 25,
  };
  const lowToko = {
    ...DEMO_PRODUCTS[0],
    id: 'p-low-toko',
    sku: 'SKU-LOW-TOKO',
    name: 'Kabel Type-C',
    productType: 'FISIK' as const,
    stockGudang: 15,
    stockToko: 3,
    stockQty: 18,
  };

  // Jual barang yang hanya punya Stok Gudang (Stok Toko = 0) wajib ditolak
  const blockedZeroToko = validatePhysicalStoreStockAvailability(
    [{ product: onlyGudang, qty: 1 }],
    [onlyGudang, lowToko]
  );
  assert.equal(blockedZeroToko.ok, false);
  if (!blockedZeroToko.ok) {
    assert.match(blockedZeroToko.message, /Stok Toko/i);
    assert.match(blockedZeroToko.message, /Mutasi Gudang -> Toko/i);
  }

  // Dua baris POS untuk SKU sama dengan total 4 > Stok Toko 3 wajib ditolak meski Gudang punya 15
  const blockedSplitRows = validatePhysicalStoreStockAvailability(
    [
      { product: lowToko, qty: 2 },
      { product: lowToko, qty: 2 },
    ],
    [onlyGudang, lowToko]
  );
  assert.equal(blockedSplitRows.ok, false);

  // Jual dalam batas Stok Toko harus lolos
  const allowed = validatePhysicalStoreStockAvailability(
    [{ product: lowToko, qty: 3 }],
    [onlyGudang, lowToko]
  );
  assert.equal(allowed.ok, true);

  // Ringkasan riwayat mutasi per SKU
  const summaryMap = summarizeStockTransfersByProduct([
    {
      id: 'tr-1',
      transferNumber: 'MTG-20261206-001',
      transferDate: '2026-12-06',
      fromLocation: 'GUDANG',
      toLocation: 'TOKO',
      notes: 'Pagi',
      createdBy: 'Budi Gudang',
      createdByUsername: 'gudang',
      createdByRole: 'GUDANG',
      totalQty: 5,
      createdAt: '2026-12-06T02:00:00.000Z',
      items: [{ id: 'i1', productId: 'p-low-toko', sku: 'SKU-LOW-TOKO', itemName: 'Kabel Type-C', qty: 5 }],
    },
    {
      id: 'tr-2',
      transferNumber: 'MTG-20261206-002',
      transferDate: '2026-12-06',
      fromLocation: 'GUDANG',
      toLocation: 'TOKO',
      notes: 'Siang',
      createdBy: 'Siti Admin',
      createdByUsername: 'admin',
      createdByRole: 'ADMIN',
      totalQty: 4,
      createdAt: '2026-12-06T05:00:00.000Z',
      items: [{ id: 'i2', productId: 'p-low-toko', sku: 'SKU-LOW-TOKO', itemName: 'Kabel Type-C', qty: 4 }],
    },
  ]);

  const prodSum = summaryMap.get('p-low-toko');
  assert.equal(prodSum?.totalMutatedQty, 9);
  assert.equal(prodSum?.transferCount, 2);
  assert.equal(prodSum?.lastTransferBy, 'Siti Admin');
  assert.equal(prodSum?.lastTransferNumber, 'MTG-20261206-002');
});

test('SQL Migrasi 0012: audit columns, snapshot stok, dan penegakan Stok Toko saja', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase',
    'migrations',
    '0012_stock_transfer_audit_and_toko_enforcement.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.equal(sql.includes('created_by_name VARCHAR(150)'), true);
  assert.equal(sql.includes('created_by_username VARCHAR(80)'), true);
  assert.equal(sql.includes('created_by_role VARCHAR(24)'), true);
  assert.equal(sql.includes('before_gudang NUMERIC(18,3)'), true);
  assert.equal(sql.includes('after_toko NUMERIC(18,3)'), true);
  assert.equal(sql.includes('v_phys_usage JSONB'), true);
  assert.equal(sql.includes('Penjualan hanya boleh dari Stok Toko'), true);
  assert.equal(sql.includes('emura_redeem_customer_reward'), true);
});

test('Nama Saldo Deposit di POS: tampilkan nama saldo dan abaikan nomor chip / nilai 0', () => {
  const deposits = [
    { id: 'd1', code: 'DEP-01', provider: 'Dompet Pulsa Utama', accountName: '0' },
    { id: 'd2', code: 'DEP-02', provider: 'Digipos Telkomsel', accountName: '08123456789' },
    { id: 'd3', code: 'DEP-03', provider: '0', accountName: 'Saldo Mitra Bukalapak' },
    { id: 'd4', code: 'DEP-04', provider: 'Dompet Pulsa Utama', accountName: 'Chip Cabang B' },
  ];

  assert.equal(resolveDepositBalanceName(deposits[0]), 'Dompet Pulsa Utama');
  assert.equal(resolveDepositBalanceName(deposits[1]), 'Digipos Telkomsel');
  assert.equal(resolveDepositBalanceName(deposits[2]), 'Saldo Mitra Bukalapak');

  assert.equal(formatDepositDropdownLabel(deposits[1], deposits), 'Digipos Telkomsel');
  assert.equal(formatDepositDropdownLabel(deposits[0], deposits), 'Dompet Pulsa Utama · DEP-01');
  assert.equal(
    formatDepositDropdownLabel(deposits[3], deposits),
    'Dompet Pulsa Utama · Chip Cabang B'
  );
});

test('RBAC Mutasi Barang Gudang -> Toko: semua level akun kecuali KASIR & KEUANGAN', () => {
  assert.equal(canManageStockTransfer('MASTER'), true);
  assert.equal(canManageStockTransfer('OWNER'), true);
  assert.equal(canManageStockTransfer('ADMIN'), true);
  assert.equal(canManageStockTransfer('GUDANG'), true);
  assert.equal(canManageStockTransfer('KASIR'), false);
  assert.equal(canManageStockTransfer('KEUANGAN'), false);
});

test('Kode Promo Penjualan Barang: Berlaku Umum vs Ketentuan Berlaku (Barang Fisik & Level Pelanggan)', () => {
  const physicalProduct = DEMO_PRODUCTS.find((p) => p.productType === 'FISIK') ?? DEMO_PRODUCTS[0];
  const digitalDummy = DEMO_PRODUCTS.find((p) => p.productType === 'SALDO_DIGITAL') ?? {
    ...physicalProduct,
    id: 'dep-dummy',
    productType: 'SALDO_DIGITAL' as const,
  };
  const physicalCart: CartItem[] = [
    {
      lineId: 'l-phys',
      product: physicalProduct,
      qty: 2,
      discountPerUnit: 0,
    },
  ];
  const depositCart: CartItem[] = [
    {
      lineId: 'l-dep',
      isDirectDeposit: true,
      product: digitalDummy,
      depositAccountId: DEMO_DEPOSIT_ACCOUNTS[0].id,
      customItemName: 'Pulsa 50k',
      customPurchasePrice: 49000,
      customSellingPrice: 51000,
      qty: 1,
      discountPerUnit: 0,
    },
  ];

  const generalPromo: DiscountCodeRecord = {
    id: 'pr-umum',
    code: 'UMUM5K',
    name: 'Promo Berlaku Umum',
    promoMode: 'UMUM',
    discountType: 'NOMINAL',
    discountValue: 5000,
    maxDiscountAmount: null,
    targetScope: 'ALL_ITEMS',
    targetProductIds: [],
    customerScope: 'ALL_CUSTOMERS',
    allowedCustomerLevels: [],
    scheduleScope: 'ANY_DAY',
    allowedDays: [],
    minSpend: 0,
    isActive: true,
  };
  assert.match(formatPromoTermsSummary(generalPromo), /^Berlaku Umum/);
  const okGeneral = resolvePromoCodeDiscount({
    codeInput: 'umum5k',
    promoCodes: [generalPromo],
    items: depositCart,
    customer: DEMO_CUSTOMERS.find((c) => c.code === 'UMUM') ?? null,
  });
  assert.equal(okGeneral.valid, true);
  assert.equal(okGeneral.discountAmount, 5000);

  const conditionalPromo: DiscountCodeRecord = {
    id: 'pr-vip-phys',
    code: 'FISIKVIP10',
    name: 'Diskon Barang Fisik VIP',
    promoMode: 'BERSYARAT',
    discountType: 'PERCENT',
    discountValue: 10,
    maxDiscountAmount: 20000,
    targetScope: 'PHYSICAL_ONLY',
    targetProductIds: [],
    customerScope: 'SPECIFIC_LEVELS',
    allowedCustomerLevels: ['VIP'],
    scheduleScope: 'ANY_DAY',
    allowedDays: [],
    minSpend: 0,
    isActive: true,
  };
  assert.match(formatPromoTermsSummary(conditionalPromo), /Ketentuan Berlaku/);
  assert.match(formatPromoTermsSummary(conditionalPromo), /Khusus Barang Fisik/);
  assert.match(formatPromoTermsSummary(conditionalPromo), /Level VIP/);

  const vipCustomer = DEMO_CUSTOMERS.find((c) => c.level === 'VIP') ?? {
    ...DEMO_CUSTOMERS[0],
    code: 'CUST-VIP',
    level: 'VIP' as const,
  };
  const baruCustomer = DEMO_CUSTOMERS.find((c) => c.code === 'UMUM') ?? DEMO_CUSTOMERS[0];

  const rejectBaru = resolvePromoCodeDiscount({
    codeInput: 'FISIKVIP10',
    promoCodes: [conditionalPromo],
    items: physicalCart,
    customer: baruCustomer,
  });
  assert.equal(rejectBaru.valid, false);
  assert.match(rejectBaru.reason ?? '', /level/i);

  const rejectDepositOnly = resolvePromoCodeDiscount({
    codeInput: 'FISIKVIP10',
    promoCodes: [conditionalPromo],
    items: depositCart,
    customer: vipCustomer,
  });
  assert.equal(rejectDepositOnly.valid, false);
  assert.match(rejectDepositOnly.reason ?? '', /barang fisik/i);

  const acceptMixed = resolvePromoCodeDiscount({
    codeInput: 'FISIKVIP10',
    promoCodes: [conditionalPromo],
    items: [...physicalCart, ...depositCart],
    customer: vipCustomer,
  });
  assert.equal(acceptMixed.valid, true);
  assert.equal(acceptMixed.eligibleSubtotal, physicalProduct.sellingPrice * 2);
});

test('SQL Migrasi 0013: nama saldo deposit, RBAC mutasi, dan ketentuan promo', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase',
    'migrations',
    '0013_deposit_name_transfer_rbac_promo_terms.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.equal(sql.includes('emura_resolve_deposit_label'), true);
  assert.equal(sql.includes("NOT IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG')"), true);
  assert.equal(sql.includes('promo_mode'), true);
  assert.equal(sql.includes('customer_scope'), true);
  assert.equal(sql.includes('allowed_customer_levels'), true);
  assert.equal(sql.includes('PHYSICAL_ONLY'), true);
});

test('Import Excel/CSV: delimiter titik koma, banner judul, serial tanggal Excel, & cell kosong XLSX', async () => {
  const csvWithBanner = [
    'LAPORAN MASTER BARANG EMURA APP;;',
    'SKU;Nama Barang;Kategori;Harga Beli;Harga Jual;Stok Gudang;Stok Toko;Masa Aktif (YYYY-MM-DD)',
    'IMP-SEM-01;Perdana XL Xtra Combo;PERDANA (PRD);Rp 42.500;Rp 49.000;12;8;46660',
    'IMP-SEM-02;Kabel Data Type-C;;15000;25000;5;10;',
  ].join('\n');

  const matrix = parseCsvMatrix(csvWithBanner);
  const parsed = mapMatrixToImportRecords('barang', matrix);

  assert.equal(parsed.entity, 'barang');
  if (parsed.entity !== 'barang') return;
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.records[0].sku, 'IMP-SEM-01');
  assert.equal(parsed.records[0].purchasePrice, 42500);
  assert.equal(parsed.records[0].sellingPrice, 49000);
  assert.equal(parsed.records[0].stockGudang, 12);
  assert.equal(parsed.records[0].stockToko, 8);
  assert.equal(parsed.records[0].expiryDate, '2027-09-30');
  assert.equal(parsed.records[1].stockToko, 10);

  // Deposit import fallback ke Provider saat Nama Akun kosong
  const depositMatrix = parseCsvMatrix(
    'Kode,Provider,Saldo Awal\nDEP-CSV-1,Dompet Pulsa Cepat,2500000'
  );
  const parsedDep = mapMatrixToImportRecords('deposit', depositMatrix);
  assert.equal(parsedDep.entity, 'deposit');
  if (parsedDep.entity !== 'deposit') return;
  assert.equal(parsedDep.errors.length, 0);
  assert.equal(parsedDep.records.length, 1);
  assert.equal(parsedDep.records[0].accountName, 'Dompet Pulsa Cepat');
  assert.equal(parsedDep.records[0].balance, 2500000);

  // XLSX round-trip termasuk sel kosong di tengah kolom
  const xlsxBytes = buildXlsxUint8Array([
    {
      name: 'Data Barang',
      headers: ['SKU', 'Barcode', 'Nama Barang', 'Harga Beli', 'Harga Jual', 'Stok Gudang', 'Stok Toko'],
      rows: [
        ['XLSX-EMPTY-01', '', 'Voucher Tri 3GB', 18000, 22000, 15, 5],
      ],
    },
  ]);
  const xlsxMatrix = await parseXlsxMatrix(xlsxBytes);
  const xlsxParsed = mapMatrixToImportRecords('barang', xlsxMatrix);
  assert.equal(xlsxParsed.entity, 'barang');
  if (xlsxParsed.entity !== 'barang') return;
  assert.equal(xlsxParsed.errors.length, 0);
  assert.equal(xlsxParsed.records.length, 1);
  assert.equal(xlsxParsed.records[0].sku, 'XLSX-EMPTY-01');
  assert.equal(xlsxParsed.records[0].name, 'Voucher Tri 3GB');
  assert.equal(xlsxParsed.records[0].sellingPrice, 22000);
  assert.equal(xlsxParsed.records[0].stockToko, 5);
});

test('Stok Opname: validasi selisih Minus/Lebih, duplikat, jurnal GL seimbang & Neraca tetap balance', () => {
  const physProducts = DEMO_PRODUCTS.filter((p) => p.productType === 'FISIK');
  assert.ok(physProducts.length >= 2);
  const prodA = physProducts[0];
  const prodB = physProducts[1];
  const stocksA = resolveProductStocks(prodA);
  const stocksB = resolveProductStocks(prodB);

  // Tolak jika tidak ada selisih (actual == sistem)
  const noDiff = aggregateAndValidateStockAdjustments(
    'TOKO',
    [{ productId: prodA.id, actualQty: stocksA.stockToko }],
    DEMO_PRODUCTS
  );
  assert.equal(noDiff.ok, false);

  // Tolak duplikat SKU
  const dupReject = aggregateAndValidateStockAdjustments(
    'TOKO',
    [
      { productId: prodA.id, actualQty: Math.max(0, stocksA.stockToko - 1) },
      { productId: prodA.id, actualQty: stocksA.stockToko + 1 },
    ],
    DEMO_PRODUCTS
  );
  assert.equal(dupReject.ok, false);

  // Tolak qty negatif
  const negReject = aggregateAndValidateStockAdjustments(
    'GUDANG',
    [{ productId: prodA.id, actualQty: -2 }],
    DEMO_PRODUCTS
  );
  assert.equal(negReject.ok, false);

  // Campuran Stok Minus (-2) & Stok Lebih (+3) di TOKO
  const actualA = Math.max(0, stocksA.stockToko - 2);
  const minusQty = stocksA.stockToko - actualA;
  const actualB = stocksB.stockToko + 3;
  const mixed = aggregateAndValidateStockAdjustments(
    'TOKO',
    [
      { productId: prodA.id, actualQty: actualA, reason: 'Kartu rusak' },
      { productId: prodB.id, actualQty: actualB, reason: 'Bonus fisik ditemukan' },
    ],
    DEMO_PRODUCTS
  );
  assert.equal(mixed.ok, true);
  if (!mixed.ok) return;

  assert.equal(mixed.totalMinusQty, minusQty);
  assert.equal(mixed.totalPlusQty, 3);
  assert.equal(mixed.totalLossValue, minusQty * prodA.purchasePrice);
  assert.equal(mixed.totalGainValue, 3 * prodB.purchasePrice);

  const journal = buildStockAdjustmentJournalLines({
    idPrefix: 'test-opn',
    location: 'TOKO',
    totalGainValue: mixed.totalGainValue,
    totalLossValue: mixed.totalLossValue,
  });
  assert.equal(journal.isBalanced, true);
  assert.equal(journal.totalDebit, mixed.totalGainValue + mixed.totalLossValue);
  assert.equal(journal.totalCredit, mixed.totalGainValue + mixed.totalLossValue);
  assert.equal(journal.lines.some((l) => l.accountCode === '5102' && l.debit === mixed.totalLossValue), true);
  assert.equal(journal.lines.some((l) => l.accountCode === '4109' && l.credit === mixed.totalGainValue), true);

  // Verifikasi Laba/Rugi & Neraca tetap seimbang dan Modal Disetor tidak bergeser
  const basePL = buildProfitLossReport({
    sales: [],
    expenses: [],
    depositTopups: [],
    purchases: [],
    rewardRedemptions: [],
    stockAdjustments: [],
  });
  const baseBS = buildBalanceSheetReport({
    asOfDate: '2026-12-07',
    cashAccounts: DEMO_CASH_ACCOUNTS,
    depositAccounts: DEMO_DEPOSIT_ACCOUNTS,
    customers: DEMO_CUSTOMERS,
    products: DEMO_PRODUCTS,
    purchases: [],
    expenses: [],
    profitLoss: basePL,
  });

  const updatedProducts = DEMO_PRODUCTS.map((p) => {
    if (p.id === prodA.id) {
      return { ...p, stockToko: actualA, stockQty: stocksA.stockGudang + actualA };
    }
    if (p.id === prodB.id) {
      return { ...p, stockToko: actualB, stockQty: stocksB.stockGudang + actualB };
    }
    return p;
  });

  const afterPL = buildProfitLossReport({
    sales: [],
    expenses: [],
    depositTopups: [],
    purchases: [],
    rewardRedemptions: [],
    stockAdjustments: [
      {
        id: 'adj-1',
        adjustmentNumber: 'OPN-20261207-001',
        adjustmentDate: '2026-12-07',
        location: 'TOKO',
        totalPlusQty: mixed.totalPlusQty,
        totalMinusQty: mixed.totalMinusQty,
        netValueDelta: mixed.netValueDelta,
        notes: 'Test opname',
        createdBy: 'Master Sistem',
        createdAt: '2026-12-07T08:00:00.000Z',
        items: mixed.items.map((it, idx) => ({
          id: `item-${idx}`,
          productId: it.product.id,
          sku: it.product.sku,
          itemName: it.product.name,
          location: 'TOKO',
          systemQty: it.systemQty,
          actualQty: it.actualQty,
          diffQty: it.diffQty,
          unitCost: it.unitCost,
          valueDelta: it.valueDelta,
          reason: it.reason,
        })),
      },
    ],
  });

  assert.equal(afterPL.stockOpnameGain, mixed.totalGainValue);
  assert.equal(afterPL.stockOpnameLoss, mixed.totalLossValue);
  assert.equal(afterPL.netProfit, mixed.totalGainValue - mixed.totalLossValue);

  const afterBS = buildBalanceSheetReport({
    asOfDate: '2026-12-07',
    cashAccounts: DEMO_CASH_ACCOUNTS,
    depositAccounts: DEMO_DEPOSIT_ACCOUNTS,
    customers: DEMO_CUSTOMERS,
    products: updatedProducts,
    purchases: [],
    expenses: [],
    profitLoss: afterPL,
  });

  assert.equal(afterBS.isBalanced, true);
  assert.equal(afterBS.capitalPaidIn, baseBS.capitalPaidIn);
});

test('SQL Migrasi 0014: tabel stock_adjustments, RPC emura_post_stock_adjustment, & reset', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase',
    'migrations',
    '0014_stock_opname_and_bulk_import_fixes.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.equal(sql.includes('CREATE TABLE IF NOT EXISTS public.stock_adjustments'), true);
  assert.equal(sql.includes('CREATE TABLE IF NOT EXISTS public.stock_adjustment_items'), true);
  assert.equal(sql.includes('CREATE OR REPLACE FUNCTION public.emura_post_stock_adjustment'), true);
  assert.equal(sql.includes("NOT IN ('MASTER', 'OWNER', 'ADMIN', 'GUDANG')"), true);
  assert.equal(sql.includes("'STOCK_OPNAME'"), true);
  assert.equal(sql.includes('DELETE FROM public.stock_adjustments'), true);
});

function buildDeflateZipForTest(entries: Array<{ name: string; data: Buffer }>): Uint8Array {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data);
    const crc = zlib.crc32(entry.data) >>> 0;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);
    localParts.push(localHeader, compressed);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10); // DEFLATE
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return new Uint8Array(Buffer.concat([...localParts, centralBuf, eocd]));
}

test('Impor XLSX DEFLATE (>130KB sharedStrings) & 5 template resmi berjalan tanpa deadlock', async () => {
  // 1. Uji semua 5 template resmi IMPORT_ENTITY_CONFIG round-trip melalui parseSpreadsheetFile
  const entities: ImportEntityType[] = ['barang', 'deposit', 'kas', 'supplier', 'pelanggan'];
  for (const entity of entities) {
    const cfg = IMPORT_ENTITY_CONFIG[entity];
    const xlsxBytes = buildXlsxUint8Array([
      {
        name: cfg.label.slice(0, 31),
        headers: cfg.headers,
        rows: cfg.sampleRows,
      },
    ]);
    const parsed = await parseSpreadsheetFile(entity, {
      name: `template-impor-${entity}-emura (1).xlsx`,
      arrayBuffer: async () => new Uint8Array(xlsxBytes).buffer,
    });
    assert.equal(parsed.entity, entity);
    assert.equal(parsed.errors.length, 0, `Errors pada template ${entity}: ${parsed.errors.join(', ')}`);
    assert.equal(parsed.records.length, cfg.sampleRows.length);
  }

  // 2. Uji file XLSX terkompresi DEFLATE ukuran besar (>130KB XML) + rPh phonetic + formula str + notasi ilmiah barcode
  const fillerSi = Array.from({ length: 4000 }, (_, i) => `<si><t>Dummy_${i}_PaddingText</t></si>`).join('');
  const sharedStringsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<si><t>SKU</t></si>' +
    '<si><t>Barcode</t></si>' +
    '<si><t>Nama Barang</t></si>' +
    '<si><t>Harga Beli</t></si>' +
    '<si><t>Harga Jual</t></si>' +
    '<si><t>Stok Gudang</t></si>' +
    '<si><t>Stok Toko</t></si>' +
    '<si><t>PRD-DEF-99</t></si>' +
    '<si><t>Perdana Sakti 20GB</t><rPh sb="0" eb="7"><t>perdana</t></rPh></si>' +
    fillerSi +
    '</sst>';

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets><sheet name="Barang" sheetId="1" r:id="rId1"/></sheets>' +
    '</workbook>';

  const relsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml"/>' +
    '</Relationships>';

  const sheetXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    '<row r="1"/>' +
    '<row r="2">' +
    '<c r="A2" t="s"><v>0</v></c>' +
    '<c r="B2" t="s"><v>1</v></c>' +
    '<c r="C2" t="s"><v>2</v></c>' +
    '<c r="D2" t="s"><v>3</v></c>' +
    '<c r="E2" t="s"><v>4</v></c>' +
    '<c r="F2" t="s"><v>5</v></c>' +
    '<c r="G2" t="s"><v>6</v></c>' +
    '</row>' +
    '<row r="3">' +
    '<c r="A3" t="s"><v>7</v></c>' +
    '<c r="B3" t="n"><v>8.99000112233E+11</v></c>' +
    '<c r="C3" t="s"><v>8</v></c>' +
    '<c r="D3" t="n"><v>35000</v></c>' +
    '<c r="E3" t="n"><v>42000</v></c>' +
    '<c r="F3" t="n"><v>15</v></c>' +
    '<c r="G3" t="n"><v>5</v></c>' +
    '</row>' +
    '<row r="4">' +
    '<c r="A4" t="str"><f>"PRD-FRM-01"</f><v>PRD-FRM-01</v></c>' +
    '<c r="B4" t="str"><v>899777666555</v></c>' +
    '<c r="C4" t="inlineStr"><is><t>Voucher Formula</t></is></c>' +
    '<c r="D4"><v>12000</v></c>' +
    '<c r="E4"><v>15000</v></c>' +
    '<c r="F4"><v>0</v></c>' +
    '<c r="G4"><v>10</v></c>' +
    '</row>' +
    '</sheetData></worksheet>';

  const deflateXlsx = buildDeflateZipForTest([
    { name: 'xl/sharedStrings.xml', data: Buffer.from(sharedStringsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(relsXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ]);

  const parsedDeflate = await parseSpreadsheetFile('barang', {
    name: 'excel-compressed-template.xlsx',
    arrayBuffer: async () => new Uint8Array(deflateXlsx).buffer,
  });
  assert.equal(parsedDeflate.entity, 'barang');
  if (parsedDeflate.entity !== 'barang') return;
  assert.equal(parsedDeflate.errors.length, 0);
  assert.equal(parsedDeflate.records.length, 2);
  assert.equal(parsedDeflate.records[0].sku, 'PRD-DEF-99');
  assert.equal(parsedDeflate.records[0].barcode, '899000112233');
  assert.equal(parsedDeflate.records[0].name, 'Perdana Sakti 20GB');
  assert.equal(parsedDeflate.records[1].sku, 'PRD-FRM-01');
  assert.equal(parsedDeflate.records[1].name, 'Voucher Formula');
  assert.equal(parsedDeflate.records[1].stockToko, 10);

  // 3. Tolak .xls lama dengan pesan jelas
  const legacyXls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00]);
  const legacyRes = await parseSpreadsheetFile('barang', {
    name: 'data-lama.xls',
    arrayBuffer: async () => legacyXls.buffer,
  });
  assert.equal(legacyRes.records.length, 0);
  assert.equal(legacyRes.errors[0].includes('.xls'), true);
});

test('Rekap Pendapatan Harian: Poin 1 total penjualan saldo terjual per saldo, Poin 2 uang tunai fisik per jenis, Poin 3 pengeluaran KAS, dan rumus selisih laci', () => {
  const targetDate = '2026-12-08';

  const deposits = [
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-a', code: 'DOM-A', provider: 'Telkomsel', accountName: 'Dompet Pulsa A', balance: 1_500_000, isActive: true },
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-b', code: 'DOM-B', provider: 'PLN', accountName: 'Token PLN', balance: 800_000, isActive: true },
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-off', code: 'DOM-OFF', provider: 'Nonaktif', accountName: 'Lama', balance: 999_000, isActive: false },
  ];

  const baseProd = DEMO_PRODUCTS[0];
  const sampleProducts = [
    { ...baseProd, id: 'p-1', sku: 'VCR-1', name: 'Voucher 10GB', jenisProduk: 'Voucher', productType: 'FISIK' as const },
    { ...baseProd, id: 'p-2', sku: 'KBL-1', name: 'Kabel Data', jenisProduk: 'Aksesoris', productType: 'FISIK' as const },
    { ...baseProd, id: 'p-3', sku: 'PLS-1', name: 'Pulsa 50K', jenisProduk: 'Saldo Digital', productType: 'SALDO_DIGITAL' as const },
  ];

  const sampleSales: SalesTransactionRecord[] = [
    // Nota hari target: campuran Fisik Voucher (30k) + Aksesoris (70k) + Saldo Digital (50k) = 150k, dibayar Tunai 90k + QRIS 60k
    // Poin 1 (Penjualan Saldo Terjual) dep-a = 50k
    // Poin 2 (Uang Tunai Fisik): porsi fisik = 100k / 150k * 90k = 60k -> Voucher = 18k, Aksesoris = 42k
    {
      id: 'sale-1',
      invoiceNumber: 'INV-1',
      createdAt: '2026-12-08T04:00:00.000Z', // 11:00 WIB
      cashierId: 'kasir-1',
      cashierName: 'Rina Kasir',
      cashierUsername: 'rina',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 150_000,
      discountTotal: 0,
      grandTotal: 150_000,
      cogsTotal: 110_000,
      cashAllocated: 90_000,
      qrisAllocated: 60_000,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [
        {
          id: 'it-1',
          productId: 'p-1',
          sku: 'VCR-1',
          itemName: 'Voucher 10GB',
          productType: 'FISIK',
          jenisProduk: 'Voucher',
          purchasePrice: 12_000,
          qty: 2,
          unitPrice: 15_000,
          lineTotal: 30_000,
        },
        {
          id: 'it-2',
          productId: 'p-2',
          sku: 'KBL-1',
          itemName: 'Kabel Data',
          productType: 'FISIK',
          jenisProduk: 'Aksesoris',
          purchasePrice: 38_000,
          qty: 1,
          unitPrice: 70_000,
          lineTotal: 70_000,
        },
        {
          id: 'it-3',
          productId: 'p-3',
          sku: 'PLS-1',
          itemName: 'Pulsa 50K',
          productType: 'SALDO_DIGITAL',
          depositAccountId: 'dep-a',
          purchasePrice: 48_000,
          qty: 1,
          unitPrice: 50_000,
          lineTotal: 50_000,
        },
      ],
    },
    // Nota hari target tapi bayar QRIS penuh (cashAllocated = 0) -> tidak masuk Poin 2
    {
      id: 'sale-qris',
      invoiceNumber: 'INV-2',
      createdAt: '2026-12-08T08:00:00.000Z',
      cashierId: 'kasir-1',
      cashierName: 'Rina Kasir',
      cashierUsername: 'rina',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 50_000,
      discountTotal: 0,
      grandTotal: 50_000,
      cogsTotal: 35_000,
      cashAllocated: 0,
      qrisAllocated: 50_000,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [
        {
          id: 'it-4',
          productId: 'p-1',
          sku: 'VCR-1',
          itemName: 'Voucher 10GB',
          productType: 'FISIK',
          jenisProduk: 'Voucher',
          purchasePrice: 17_500,
          qty: 2,
          unitPrice: 25_000,
          lineTotal: 50_000,
        },
      ],
    },
    // Penjualan Saldo Digital SETELAH targetDate (2026-12-09) -> tidak boleh masuk Poin 1 pada 2026-12-08
    {
      id: 'sale-next-day',
      invoiceNumber: 'INV-3',
      createdAt: '2026-12-09T03:00:00.000Z',
      cashierId: 'kasir-1',
      cashierName: 'Rina Kasir',
      cashierUsername: 'rina',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 110_000,
      discountTotal: 0,
      grandTotal: 110_000,
      cogsTotal: 100_000,
      cashAllocated: 110_000,
      qrisAllocated: 0,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [
        {
          id: 'it-5',
          productId: 'p-3',
          sku: 'PLS-1',
          itemName: 'Pulsa 100K',
          productType: 'SALDO_DIGITAL',
          depositAccountId: 'dep-a',
          purchasePrice: 100_000,
          qty: 1,
          unitPrice: 110_000,
          lineTotal: 110_000,
        },
      ],
    },
  ];

  const topups = [
    {
      id: 'tp-next',
      topupNumber: 'TOP-9',
      depositAccountId: 'dep-b',
      depositAccountName: 'Token PLN',
      cashAccountId: 'kas-tunai',
      cashAccountName: 'Kas Laci',
      nominal: 300_000,
      adminFee: 0,
      totalKasOut: 300_000,
      notes: '',
      createdBy: 'Owner',
      createdAt: '2026-12-09T05:00:00.000Z',
    },
  ];

  const cashAccounts = [
    { id: 'kas-tunai', code: 'KAS-1', name: 'Kas Laci Toko', type: 'TUNAI' as const, balance: 500_000, isActive: true },
    { id: 'kas-bank', code: 'BCA-1', name: 'Bank BCA', type: 'BANK' as const, balance: 2_000_000, isActive: true },
  ];

  const expenses = [
    // Masuk Poin 3 (KAS TUNAI di tanggal sama, bukan MODAL)
    {
      id: 'ex-1',
      expenseCode: 'BOP-01',
      entryType: 'OPERASIONAL' as const,
      description: 'Beli Kertas Struk',
      cashAccountId: 'kas-tunai',
      cashAccountName: 'Kas Laci Toko',
      amount: 25_000,
      entryDate: targetDate,
      createdBy: 'Kasir',
      createdAt: '2026-12-08T06:00:00.000Z',
    },
    // Tidak masuk Poin 3 (rekening BANK)
    {
      id: 'ex-bank',
      expenseCode: 'BOP-02',
      entryType: 'OPERASIONAL' as const,
      description: 'Listrik via Transfer',
      cashAccountId: 'kas-bank',
      cashAccountName: 'Bank BCA',
      amount: 150_000,
      entryDate: targetDate,
      createdBy: 'Keuangan',
      createdAt: '2026-12-08T06:30:00.000Z',
    },
    // Tidak masuk Poin 3 (MODAL)
    {
      id: 'ex-modal',
      expenseCode: 'MDL-01',
      entryType: 'MODAL' as const,
      description: 'Tambah Modal Laci',
      cashAccountId: 'kas-tunai',
      cashAccountName: 'Kas Laci Toko',
      amount: 200_000,
      entryDate: targetDate,
      createdBy: 'Owner',
      createdAt: '2026-12-08T01:00:00.000Z',
    },
  ];

  const comp = buildDailyCashierRecapComputation({
    recapDate: targetDate,
    cashierId: 'kasir-1',
    depositAccounts: deposits,
    salesTransactions: sampleSales,
    depositTopups: topups,
    expenses,
    cashAccounts,
    products: sampleProducts,
  });

  // Poin 1: Total Penjualan Saldo Terjual pada 2026-12-08 = dep-a Rp 50.000 + dep-b Rp 0 = Rp 50.000
  assert.equal(comp.point1Details.length, 2);
  const depALine = comp.point1Details.find((l) => l.depositAccountId === 'dep-a');
  const depBLine = comp.point1Details.find((l) => l.depositAccountId === 'dep-b');
  assert.equal(depALine?.soldAmount, 50_000);
  assert.equal(depALine?.closingBalance, 50_000);
  assert.equal(depALine?.transactionCount, 1);
  assert.equal(depBLine?.soldAmount, 0);
  assert.equal(comp.point1Total, 50_000);

  // Poin 2: Total fisik tunai = 60.000 (Voucher 18.000 + Aksesoris 42.000)
  assert.equal(comp.point2Total, 60_000);
  const voucherLine = comp.point2Details.find((l) => l.jenisProduk === 'Voucher');
  const aksLine = comp.point2Details.find((l) => l.jenisProduk === 'Aksesoris');
  assert.equal(voucherLine?.cashAmount, 18_000);
  assert.equal(aksLine?.cashAmount, 42_000);

  // Poin 3: hanya pengeluaran KAS TUNAI non-MODAL = 25.000
  assert.equal(comp.point3Details.length, 1);
  assert.equal(comp.point3Total, 25_000);

  // Total sistem = (50.000 + 60.000) - 25.000 = 85.000
  assert.equal(comp.systemTargetTotal, 85_000);

  // Uji rumus Selisih = ((Poin 1 + Poin 2) - Poin 3) - Uang di Laci
  const kurangEval = evaluateDailyCashierVariance({
    point1Total: comp.point1Total,
    point2Total: comp.point2Total,
    point3Total: comp.point3Total,
    drawerCashAmount: 80_000,
  });
  assert.equal(kurangEval.status, 'KURANG');
  assert.equal(kurangEval.isShortage, true);
  assert.equal(kurangEval.varianceAmount, 5_000);

  const lebihEval = evaluateDailyCashierVariance({
    point1Total: comp.point1Total,
    point2Total: comp.point2Total,
    point3Total: comp.point3Total,
    drawerCashAmount: 95_000,
  });
  assert.equal(lebihEval.status, 'LEBIH');
  assert.equal(lebihEval.isShortage, false);
  assert.equal(lebihEval.varianceAmount, -10_000);

  const pasEval = evaluateDailyCashierVariance({
    point1Total: comp.point1Total,
    point2Total: comp.point2Total,
    point3Total: comp.point3Total,
    drawerCashAmount: 85_000,
  });
  assert.equal(pasEval.status, 'PAS');
  assert.equal(pasEval.isShortage, false);
  assert.equal(pasEval.varianceAmount, 0);
});

test('Laporan Kekurangan Kasir & RBAC: filter per hari/bulan/range/nama kasir, blokir KASIR & GUDANG, backup JSON, & SQL 0015', () => {
  // RBAC: Rekap Harian tersedia bagi Kasir+; Kekurangan Kasir diblokir keras untuk KASIR & GUDANG
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'rekap_harian', null), true);
  assert.equal(resolveEffectiveModuleAccess('GUDANG', 'rekap_harian', null), false);
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'kekurangan_kasir', null), false);
  assert.equal(resolveEffectiveModuleAccess('GUDANG', 'kekurangan_kasir', null), false);
  // Bahkan override manual tetap tidak bisa membobol kekurangan_kasir untuk KASIR/GUDANG
  assert.equal(
    resolveEffectiveModuleAccess('KASIR', 'kekurangan_kasir', {
      userId: 'u-kasir',
      moduleAccess: { kekurangan_kasir: true },
      updatedAt: '',
      updatedBy: 'Master',
    }),
    false
  );
  assert.equal(canViewCashierShortageReport('KASIR'), false);
  assert.equal(canViewCashierShortageReport('GUDANG'), false);
  assert.equal(canViewCashierShortageReport('KEUANGAN'), true);
  assert.equal(canViewCashierShortageReport('ADMIN'), true);
  assert.equal(canViewCashierShortageReport('OWNER'), true);
  assert.equal(canViewCashierShortageReport('MASTER'), true);

  const sampleRecaps: DailyCashierRecapRecord[] = [
    {
      id: 'rkp-1',
      recapNumber: 'RKP-20261205-001',
      recapDate: '2026-12-05',
      cashierId: 'kasir-a',
      cashierName: 'Rina Kasir',
      cashierRole: 'KASIR',
      point1Total: 1_000_000,
      point2Total: 200_000,
      point3Total: 50_000,
      systemTargetTotal: 1_150_000,
      drawerCashAmount: 1_120_000,
      varianceAmount: 30_000,
      status: 'KURANG',
      notes: 'Kurang pecahan 30rb',
      point1Details: [],
      point2Details: [],
      point3Details: [],
      createdBy: 'Rina Kasir',
      createdAt: '2026-12-05T13:00:00.000Z',
    },
    {
      id: 'rkp-2',
      recapNumber: 'RKP-20261208-001',
      recapDate: '2026-12-08',
      cashierId: 'kasir-a',
      cashierName: 'Rina Kasir',
      cashierRole: 'KASIR',
      point1Total: 1_000_000,
      point2Total: 100_000,
      point3Total: 0,
      systemTargetTotal: 1_100_000,
      drawerCashAmount: 1_110_000,
      varianceAmount: -10_000,
      status: 'LEBIH',
      notes: '',
      point1Details: [],
      point2Details: [],
      point3Details: [],
      createdBy: 'Rina Kasir',
      createdAt: '2026-12-08T13:00:00.000Z',
    },
    {
      id: 'rkp-3',
      recapNumber: 'RKP-20261128-001',
      recapDate: '2026-11-28',
      cashierId: 'kasir-b',
      cashierName: 'Budi Kasir',
      cashierRole: 'KASIR',
      point1Total: 500_000,
      point2Total: 100_000,
      point3Total: 20_000,
      systemTargetTotal: 580_000,
      drawerCashAmount: 550_000,
      varianceAmount: 30_000,
      status: 'KURANG',
      notes: '',
      point1Details: [],
      point2Details: [],
      point3Details: [],
      createdBy: 'Budi Kasir',
      createdAt: '2026-11-28T13:00:00.000Z',
    },
  ];

  // Filter Bulanan 2026-12 -> 2 catatan milik Rina Kasir
  const monthly = filterAndSummarizeCashierRecaps({
    recaps: sampleRecaps,
    period: 'bulanan',
    dailyDate: '',
    monthlyValue: '2026-12',
    rangeStart: '',
    rangeEnd: '',
    cashierFilter: 'ALL',
  });
  assert.equal(monthly.records.length, 2);
  assert.equal(monthly.byCashier.length, 1);
  assert.equal(monthly.byCashier[0].cashierName, 'Rina Kasir');
  assert.equal(monthly.byCashier[0].shortageCount, 1);
  assert.equal(monthly.byCashier[0].totalShortageAmount, 30_000);
  assert.equal(monthly.byCashier[0].totalSurplusAmount, 10_000);
  assert.equal(monthly.totals.netVarianceAmount, 20_000);

  // Filter Harian 2026-12-05
  const daily = filterAndSummarizeCashierRecaps({
    recaps: sampleRecaps,
    period: 'harian',
    dailyDate: '2026-12-05',
    monthlyValue: '',
    rangeStart: '',
    rangeEnd: '',
    cashierFilter: 'ALL',
  });
  assert.equal(daily.records.length, 1);
  assert.equal(daily.records[0].status, 'KURANG');

  // Filter Range Tanggal lintas bulan & nama kasir Budi Kasir
  const rangeRes = filterAndSummarizeCashierRecaps({
    recaps: sampleRecaps,
    period: 'rentang',
    dailyDate: '',
    monthlyValue: '',
    rangeStart: '2026-11-01',
    rangeEnd: '2026-12-10',
    cashierFilter: 'Budi Kasir',
  });
  assert.equal(rangeRes.records.length, 1);
  assert.equal(rangeRes.byCashier[0].cashierName, 'Budi Kasir');
  assert.equal(rangeRes.byCashier[0].totalShortageAmount, 30_000);

  // Backup payload dengan dailyCashierRecaps lolos validasi
  const backup = buildBackupPayload({
    exportedBy: 'Master',
    tenantName: 'EMURA',
    data: {
      products: DEMO_PRODUCTS,
      cashAccounts: DEMO_CASH_ACCOUNTS,
      depositAccounts: DEMO_DEPOSIT_ACCOUNTS,
      suppliers: DEMO_SUPPLIERS,
      customers: DEMO_CUSTOMERS,
      discountRules: DEMO_DISCOUNT_RULES,
      customExpenseCategories: DEMO_CUSTOM_EXPENSE_CATEGORIES,
      salesTransactions: [],
      purchases: [],
      stockTransfers: [],
      dailyCashierRecaps: sampleRecaps,
      expenses: [],
      depositTopups: [],
      customerPayments: [],
      rewardRedemptions: [],
      journalEntries: [],
      permissionOverrides: [],
    },
  });
  const parsedBackup = parseAndValidateBackupJson(JSON.stringify(backup));
  assert.equal(parsedBackup.ok, true);
  if (parsedBackup.ok) {
    assert.equal(parsedBackup.payload.data.dailyCashierRecaps?.length, 3);
  }

  // Verifikasi struktur SQL Migrasi 0015
  const sql0015 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0015_daily_cashier_recaps.sql'),
    'utf8'
  );
  assert.equal(sql0015.includes('CREATE TABLE IF NOT EXISTS public.daily_cashier_recaps'), true);
  assert.equal(sql0015.includes('emura_save_daily_cashier_recap'), true);
  assert.equal(sql0015.includes("p_module = 'kekurangan_kasir' AND v_role IN ('KASIR', 'GUDANG')"), true);
  assert.equal(sql0015.includes('DELETE FROM public.daily_cashier_recaps WHERE tenant_id = v_tenant_id;'), true);
});

test('RBAC Admin Hapus POS per tanggal, Owner/Admin/Master backdate entry date, & integrasi rollback penuh', () => {
  // 1. RBAC Hapus Transaksi POS per Tanggal hanya ADMIN
  assert.equal(canDeletePosTransactions('ADMIN'), true);
  assert.equal(canDeletePosTransactions('MASTER'), false);
  assert.equal(canDeletePosTransactions('OWNER'), false);
  assert.equal(canDeletePosTransactions('KEUANGAN'), false);
  assert.equal(canDeletePosTransactions('KASIR'), false);
  assert.equal(canDeletePosTransactions('GUDANG'), false);

  // 2. RBAC Pilihan Tanggal Entry Sebelumnya khusus OWNER, ADMIN, MASTER
  assert.equal(canBackdatePosSale('OWNER'), true);
  assert.equal(canBackdatePosSale('ADMIN'), true);
  assert.equal(canBackdatePosSale('MASTER'), true);
  assert.equal(canBackdatePosSale('KEUANGAN'), false);
  assert.equal(canBackdatePosSale('KASIR'), false);
  assert.equal(canBackdatePosSale('GUDANG'), false);

  // 3. Rollback hapus 1 nota POS campuran (Barang Fisik + Saldo Digital + Cash + QRIS + Transfer + Voucher + Poin)
  const products = [
    {
      ...DEMO_PRODUCTS[0],
      id: 'prod-1',
      productType: 'FISIK' as const,
      stockGudang: 20,
      stockToko: 8,
      stockQty: 28,
      soldQty: 2,
      soldRevenue: 40_000,
      purchasePrice: 12_000,
      sellingPrice: 20_000,
    },
  ];
  const deposits = [
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-1', balance: 481_000 },
  ];
  const cashAccounts = [
    { id: 'kas-tunai', code: 'KAS-1', name: 'Kas Laci', type: 'TUNAI' as const, balance: 1_020_000, isActive: true },
    { id: 'kas-qris', code: 'QRS-1', name: 'QRIS Toko', type: 'QRIS' as const, balance: 230_000, isActive: true },
    { id: 'kas-bca', code: 'BCA-1', name: 'Bank BCA', type: 'BANK' as const, balance: 3_015_000, isActive: true },
  ];
  const customers = [
    {
      ...DEMO_CUSTOMERS[1],
      id: 'cust-1',
      invoiceCount: 1,
      totalBilled: 65_000,
      totalPaid: 65_000,
      receivableBalance: 0,
      pointsBalance: 16,
    },
  ];
  const rewardRedemptions = [
    {
      id: 'rw-1',
      redemptionNumber: 'RWD-1',
      redemptionDate: '2026-12-04',
      customerId: 'cust-1',
      customerName: 'Member',
      rewardType: 'DISKON_TAGIHAN' as const,
      pointsUsed: 5,
      discountAmount: 5_000,
      qty: 1,
      voucherCode: 'VCR-1',
      isUsed: true,
      notes: '',
      createdBy: 'Kasir',
      createdAt: '2026-12-04T03:00:00.000Z',
    },
  ];
  const saleToDelete: SalesTransactionRecord = {
    id: 'sale-1',
    invoiceNumber: 'INV-20261205-001',
    saleDate: '2026-12-05',
    customerId: 'cust-1',
    customerCode: 'CUST-001',
    customerName: 'Member',
    customerLevel: 'VIP',
    cashierId: 'kasir-1',
    cashierName: 'Rina Kasir',
    cashierUsername: 'rina',
    cashierRole: 'KASIR',
    subtotal: 70_000,
    discountTotal: 5_000,
    grandTotal: 65_000,
    cogsTotal: 43_000,
    cashAllocated: 20_000,
    qrisAllocated: 30_000,
    transferAllocated: 15_000,
    cashAccountId: 'kas-tunai',
    qrisAccountId: 'kas-qris',
    qrisAccountName: 'QRIS Toko',
    transferAccountId: 'kas-bca',
    transferAccountName: 'Bank BCA',
    receivableAmount: 0,
    changeDue: 0,
    paymentStatus: 'LUNAS',
    rewardRedemptionId: 'rw-1',
    rewardDiscountAmount: 5_000,
    createdAt: '2026-12-05T05:00:00.000Z',
    items: [
      {
        id: 'si-1',
        productId: 'prod-1',
        sku: 'SKU-1',
        itemName: 'Kabel Data',
        productType: 'FISIK',
        qty: 2,
        unitPrice: 20_000,
        purchasePrice: 12_000,
        lineTotal: 40_000,
      },
      {
        id: 'si-2',
        productId: '__DIRECT_DEPOSIT__',
        sku: 'DEP-DIRECT',
        itemName: 'Pulsa 20K',
        productType: 'SALDO_DIGITAL',
        depositAccountId: 'dep-1',
        depositAccountName: 'Dompet Pulsa',
        qty: 1,
        unitPrice: 25_000,
        purchasePrice: 19_000,
        lineTotal: 25_000,
      },
    ],
  };

  const rollback = rollbackPosSalesBatch({
    saleIdsToDelete: ['sale-1'],
    salesTransactions: [saleToDelete],
    salesRows: [
      {
        id: 'sale-1',
        createdAt: '2026-12-05T05:00:00.000Z',
        grandTotal: 65_000,
        cogsTotal: 43_000,
        cashierId: 'kasir-1',
        cashierName: 'Rina Kasir',
      },
    ],
    products,
    depositAccounts: deposits,
    cashAccounts,
    customers,
    rewardRedemptions,
    journalEntries: [
      {
        id: 'j-pos-1',
        referenceNumber: 'JRN-1',
        entryDate: '2026-12-05',
        referenceType: 'POS_SALE',
        referenceId: 'sale-1',
        description: 'POS',
        totalDebit: 0,
        totalCredit: 0,
        createdBy: 'Kasir',
        createdAt: '2026-12-05T05:00:00.000Z',
        lines: [],
      },
      {
        id: 'j-keep',
        referenceNumber: 'JRN-2',
        entryDate: '2026-12-05',
        referenceType: 'EXPENSE',
        referenceId: 'exp-1',
        description: 'Listrik',
        totalDebit: 0,
        totalCredit: 0,
        createdBy: 'Keuangan',
        createdAt: '2026-12-05T06:00:00.000Z',
        lines: [],
      },
    ],
  });

  assert.equal(rollback.deletedCount, 1);
  assert.equal(rollback.salesTransactions.length, 0);
  assert.equal(rollback.salesRows.length, 0);
  assert.equal(rollback.products[0].stockToko, 10);
  assert.equal(rollback.products[0].stockQty, 30);
  assert.equal(rollback.products[0].soldQty, 0);
  assert.equal(rollback.depositAccounts[0].balance, 500_000);
  assert.equal(rollback.cashAccounts[0].balance, 1_000_000);
  assert.equal(rollback.cashAccounts[1].balance, 200_000);
  assert.equal(rollback.cashAccounts[2].balance, 3_000_000);
  assert.equal(rollback.customers[0].invoiceCount, 0);
  assert.equal(rollback.customers[0].pointsBalance, 10);
  assert.equal(rollback.rewardRedemptions[0].isUsed, false);
  assert.equal(rollback.journalEntries.length, 1);
  assert.equal(rollback.journalEntries[0].id, 'j-keep');
});

test('HAPUS TRANSAKSI (Mode 1 Reset): mengembalikan Total Saldo KAS Konsolidasi, Saldo Digital, Stok & Poin ke saldo awal', () => {
  // Saldo awal sebelum transaksi: Tunai 1.000.000, QRIS 200.000, Bank BCA 3.000.000 (Total KAS = 4.200.000), Deposit 500.000
  // Setelah transaksi simulasi:
  // - POS: Tunai +50k, QRIS +30k, Transfer BCA +20k, Deposit -45k, Toko -2 unit, Cust +10 poin
  // - Purchase bayar 150k dari Bank BCA, +5 unit ke Gudang
  // - Mutasi 3 unit Gudang -> Toko
  // - Opname +1 unit Toko
  // - Topup Deposit +200k ke dep-1, bayar 202.5k (admin 2.5k) dari Bank BCA + synthetic expense ADM-DEP-1
  // - Biaya operasional 15k dari Kas Tunai
  // - Tambah Modal 500k ke Kas Tunai
  // - Transfer Internal 100k dari Kas Tunai -> Bank BCA
  // - Terima Piutang 40k ke Kas Tunai (+4 poin)
  // - Tukar Poin 5 poin + hadiah 1 unit Toko
  const cashAccounts = [
    { id: 'kas-tunai', code: 'KAS-1', name: 'Kas Laci', type: 'TUNAI' as const, balance: 1_475_000, isActive: true },
    { id: 'kas-qris', code: 'QRS-1', name: 'QRIS Toko', type: 'QRIS' as const, balance: 230_000, isActive: true },
    { id: 'kas-bca', code: 'BCA-1', name: 'Bank BCA', type: 'BANK' as const, balance: 2_767_500, isActive: true },
  ];
  const depositAccounts = [
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-1', balance: 655_000 },
  ];
  const products = [
    {
      ...DEMO_PRODUCTS[0],
      id: 'prod-1',
      productType: 'FISIK' as const,
      stockGudang: 22,
      stockToko: 11,
      stockQty: 33,
      soldQty: 2,
      soldRevenue: 40_000,
    },
  ];
  const customers = [
    {
      ...DEMO_CUSTOMERS[1],
      id: 'cust-1',
      invoiceCount: 3,
      totalBilled: 200_000,
      totalPaid: 140_000,
      receivableBalance: 60_000,
      pointsBalance: 14,
    },
  ];

  const resetOut = rollbackAllTransactionsForReset({
    cashAccounts,
    depositAccounts,
    products,
    customers,
    salesTransactions: [
      {
        id: 's1',
        invoiceNumber: 'INV-1',
        saleDate: '2026-12-08',
        customerId: 'cust-1',
        customerCode: 'CUST-001',
        customerName: 'Member',
        customerLevel: 'VIP',
        cashierId: 'u1',
        cashierName: 'Kasir',
        cashierUsername: 'kasir',
        cashierRole: 'KASIR',
        subtotal: 100_000,
        discountTotal: 0,
        grandTotal: 100_000,
        cogsTotal: 65_000,
        cashAllocated: 50_000,
        qrisAllocated: 30_000,
        transferAllocated: 20_000,
        cashAccountId: 'kas-tunai',
        qrisAccountId: 'kas-qris',
        transferAccountId: 'kas-bca',
        transferAccountName: 'Bank BCA',
        receivableAmount: 0,
        changeDue: 0,
        paymentStatus: 'LUNAS',
        createdAt: '2026-12-08T05:00:00.000Z',
        items: [
          {
            id: 'si1',
            productId: 'prod-1',
            sku: 'SKU-1',
            itemName: 'Produk',
            productType: 'FISIK',
            qty: 2,
            unitPrice: 20_000,
            purchasePrice: 10_000,
            lineTotal: 40_000,
          },
          {
            id: 'si2',
            productId: '__DIRECT_DEPOSIT__',
            sku: 'DEP',
            itemName: 'Pulsa',
            productType: 'SALDO_DIGITAL',
            depositAccountId: 'dep-1',
            qty: 1,
            unitPrice: 60_000,
            purchasePrice: 45_000,
            lineTotal: 60_000,
          },
        ],
      },
    ],
    purchases: [
      {
        id: 'po1',
        invoiceNumber: 'PO-1',
        supplierInvoiceNo: 'SUP-1',
        purchaseDate: '2026-12-08',
        supplierId: 'sup-1',
        supplierName: 'Supp',
        targetLocation: 'GUDANG',
        paymentMethod: 'TUNAI_KAS',
        cashAccountName: 'Bank BCA',
        subtotal: 150_000,
        otherCost: 0,
        grandTotal: 150_000,
        paidAmount: 150_000,
        remainingDebt: 0,
        cashAccountId: 'kas-bca',
        paymentStatus: 'LUNAS',
        notes: '',
        createdBy: 'Admin',
        createdAt: '2026-12-08T02:00:00.000Z',
        items: [
          {
            id: 'poi1',
            productId: 'prod-1',
            sku: 'SKU-1',
            itemName: 'Produk',
            categoryCode: 'UMM',
            qty: 5,
            unitCost: 30_000,
            lineTotal: 150_000,
          },
        ],
      },
    ],
    stockTransfers: [
      {
        id: 'tr1',
        transferNumber: 'MUT-1',
        transferDate: '2026-12-08',
        fromLocation: 'GUDANG',
        toLocation: 'TOKO',
        totalQty: 3,
        notes: '',
        createdBy: 'Admin',
        createdAt: '2026-12-08T03:00:00.000Z',
        items: [
          {
            id: 'tri1',
            productId: 'prod-1',
            sku: 'SKU-1',
            itemName: 'Produk',
            qty: 3,
          },
        ],
      },
    ],
    stockAdjustments: [
      {
        id: 'adj1',
        adjustmentNumber: 'OPN-1',
        adjustmentDate: '2026-12-08',
        location: 'TOKO',
        totalPlusQty: 1,
        totalMinusQty: 0,
        netValueDelta: 10_000,
        notes: '',
        createdBy: 'Admin',
        createdAt: '2026-12-08T04:00:00.000Z',
        items: [
          {
            id: 'adji1',
            productId: 'prod-1',
            sku: 'SKU-1',
            itemName: 'Produk',
            location: 'TOKO',
            systemQty: 10,
            actualQty: 11,
            diffQty: 1,
            unitCost: 10_000,
            valueDelta: 10_000,
            reason: 'Lebih',
          },
        ],
      },
    ],
    depositTopups: [
      {
        id: 'tp1',
        topupNumber: 'DEP-1',
        depositAccountId: 'dep-1',
        depositAccountName: 'Dompet',
        cashAccountId: 'kas-bca',
        cashAccountName: 'Bank BCA',
        nominal: 200_000,
        adminFee: 2_500,
        totalKasOut: 202_500,
        notes: '',
        createdBy: 'Owner',
        createdAt: '2026-12-08T01:00:00.000Z',
      },
    ],
    expenses: [
      {
        id: 'ex-adm',
        expenseCode: 'ADM-DEP-1',
        entryType: 'ADMIN_BANK',
        description: 'Biaya Admin Topup',
        cashAccountId: 'kas-bca',
        cashAccountName: 'Bank BCA',
        amount: 2_500,
        entryDate: '2026-12-08',
        createdBy: 'Owner',
        createdAt: '2026-12-08T01:00:00.000Z',
      },
      {
        id: 'ex-op',
        expenseCode: 'BOP-1',
        entryType: 'OPERASIONAL',
        description: 'Kertas',
        cashAccountId: 'kas-tunai',
        cashAccountName: 'Kas Laci',
        amount: 15_000,
        entryDate: '2026-12-08',
        createdBy: 'Kasir',
        createdAt: '2026-12-08T06:00:00.000Z',
      },
      {
        id: 'ex-mod',
        expenseCode: 'MDL-1',
        entryType: 'MODAL',
        description: 'Tambah Modal',
        cashAccountId: 'kas-tunai',
        cashAccountName: 'Kas Laci',
        amount: 500_000,
        entryDate: '2026-12-08',
        createdBy: 'Owner',
        createdAt: '2026-12-08T00:30:00.000Z',
      },
    ],
    customerPayments: [
      {
        id: 'cp1',
        paymentNumber: 'PAY-1',
        customerId: 'cust-1',
        customerName: 'Member',
        cashAccountId: 'kas-tunai',
        cashAccountName: 'Kas Laci',
        amount: 40_000,
        pointsEarned: 4,
        paymentDate: '2026-12-08',
        notes: '',
        createdBy: 'Kasir',
        createdAt: '2026-12-08T07:00:00.000Z',
      },
    ],
    rewardRedemptions: [
      {
        id: 'rw1',
        redemptionNumber: 'RWD-1',
        redemptionDate: '2026-12-08',
        customerId: 'cust-1',
        customerName: 'Member',
        rewardType: 'HADIAH_BARANG',
        pointsUsed: 5,
        discountAmount: 0,
        productId: 'prod-1',
        productName: 'Produk',
        qty: 1,
        isUsed: true,
        notes: '',
        createdBy: 'Kasir',
        createdAt: '2026-12-08T08:00:00.000Z',
      },
    ],
    journalEntries: [
      {
        id: 'j-int',
        referenceNumber: 'JRN-INT',
        entryDate: '2026-12-08',
        referenceType: 'INTERNAL_TRANSFER',
        referenceId: 'trf-1',
        description: 'Setor ke Bank',
        totalDebit: 100_000,
        totalCredit: 100_000,
        createdBy: 'Owner',
        createdAt: '2026-12-08T09:00:00.000Z',
        lines: [
          { id: 'jl-1', accountCode: '1102', accountName: 'Bank BCA', debit: 100_000, credit: 0 },
          { id: 'jl-2', accountCode: '1101', accountName: 'Kas Laci', debit: 0, credit: 100_000 },
        ],
      },
    ],
  });

  // Semua saldo kembali ke awal sebelum transaksi!
  assert.equal(resetOut.cashAccounts[0].balance, 1_000_000);
  assert.equal(resetOut.cashAccounts[1].balance, 200_000);
  assert.equal(resetOut.cashAccounts[2].balance, 3_000_000);
  const consolidatedKasAfter = resetOut.cashAccounts.reduce((s, a) => s + a.balance, 0);
  assert.equal(consolidatedKasAfter, 4_200_000);
  assert.equal(resetOut.depositAccounts[0].balance, 500_000);
  assert.equal(resetOut.products[0].stockGudang, 20);
  assert.equal(resetOut.products[0].stockToko, 10);
  assert.equal(resetOut.products[0].soldQty, 0);
  assert.equal(resetOut.customers[0].receivableBalance, 0);
  assert.equal(resetOut.customers[0].pointsBalance, 5);
});

test('Kasir POS Tanggal Entry Backdate, Tujuan Akun QRIS & Transfer, & SQL Migrasi 0016', () => {
  const qrisAcc = {
    id: 'kas-qris',
    code: 'QRS-1',
    name: 'QRIS Midtrans Toko',
    type: 'QRIS' as const,
    balance: 0,
    isActive: true,
  };
  const bcaAcc = {
    id: 'kas-bca',
    code: 'BCA-1',
    name: 'Bank BCA Utama',
    type: 'BANK' as const,
    balance: 0,
    isActive: true,
  };
  const backdatedSale: SalesTransactionRecord = {
    id: 's-back',
    invoiceNumber: 'INV-20261203-009',
    saleDate: '2026-12-03',
    customerId: null,
    customerCode: 'UMUM',
    customerName: 'UMUM',
    customerLevel: 'BARU',
    cashierId: 'owner-1',
    cashierName: 'Owner',
    cashierUsername: 'owner',
    cashierRole: 'OWNER',
    subtotal: 100_000,
    discountTotal: 0,
    grandTotal: 100_000,
    cogsTotal: 70_000,
    cashAllocated: 25_000,
    qrisAllocated: 35_000,
    transferAllocated: 40_000,
    cashAccountId: 'kas-tunai',
    qrisAccountId: qrisAcc.id,
    qrisAccountName: qrisAcc.name,
    transferAccountId: bcaAcc.id,
    transferAccountName: bcaAcc.name,
    receivableAmount: 0,
    changeDue: 0,
    paymentStatus: 'LUNAS',
    createdAt: '2026-12-09T07:00:00.000Z',
    items: [
      {
        id: 'it-1',
        productId: 'p1',
        sku: 'SKU-1',
        itemName: 'Barang',
        productType: 'FISIK',
        qty: 1,
        unitPrice: 100_000,
        purchasePrice: 70_000,
        lineTotal: 100_000,
      },
    ],
  };

  // Ringkasan pembayaran menampilkan tujuan akun QRIS dan Transfer
  assert.equal(
    describePaymentSummary(backdatedSale),
    'Tunai + QRIS (QRIS Midtrans Toko) + Transfer (Bank BCA Utama)'
  );

  // Filter laporan kasir mengikuti saleDate ('2026-12-03') meskipun createdAt ('2026-12-09')
  const matchDec03 = filterCashierTransactions({
    transactions: [backdatedSale],
    range: {
      period: 'harian',
      daysCount: 1,
      startDate: '2026-12-03',
      endDate: '2026-12-03',
      displayLabel: '03 Des 2026',
      isValid: true,
    },
    requestedCashierId: 'ALL',
    itemTypeFilter: 'ALL',
    currentUser: null,
  });
  assert.equal(matchDec03.summary.invoiceCount, 1);

  const matchDec09 = filterCashierTransactions({
    transactions: [backdatedSale],
    range: {
      period: 'harian',
      daysCount: 1,
      startDate: '2026-12-09',
      endDate: '2026-12-09',
      displayLabel: '09 Des 2026',
      isValid: true,
    },
    requestedCashierId: 'ALL',
    itemTypeFilter: 'ALL',
    currentUser: null,
  });
  assert.equal(matchDec09.summary.invoiceCount, 0);

  // Jurnal & Buku Kas mengarah ke akun QRIS Midtrans Toko & tanggal entry backdate
  const journalRes = buildPosSaleJournalLines({
    idPrefix: 'j-back',
    cashAllocated: backdatedSale.cashAllocated,
    qrisAllocated: backdatedSale.qrisAllocated,
    transferAllocated: backdatedSale.transferAllocated,
    receivableAmount: backdatedSale.receivableAmount,
    qrisAccount: qrisAcc,
    transferAccount: bcaAcc,
    grandTotal: backdatedSale.grandTotal,
    physicalCogs: 70_000,
    digitalCogs: 0,
  });
  assert.equal(journalRes.isBalanced, true);
  assert.equal(
    journalRes.lines.some((l) => l.accountName === 'QRIS Midtrans Toko' && l.debit === 35_000),
    true
  );
  assert.equal(
    journalRes.lines.some((l) => l.accountName === 'Bank BCA Utama' && l.debit === 40_000),
    true
  );

  const qrisLedger = buildCashLedgerReport({
    cashAccounts: [
      { id: 'kas-tunai', code: 'KAS-1', name: 'Kas Laci', type: 'TUNAI', balance: 0, isActive: true },
      qrisAcc,
      bcaAcc,
    ],
    sales: [backdatedSale],
    purchases: [],
    expenses: [],
    depositTopups: [],
    customerPayments: [],
    journals: [],
    cashAccountFilterId: qrisAcc.id,
  });
  assert.equal(qrisLedger.length, 1);
  assert.equal(qrisLedger[0].entryDate, '2026-12-03');
  assert.equal(qrisLedger[0].inflow, 35_000);
  assert.equal(qrisLedger[0].cashAccountName, 'QRIS Midtrans Toko');

  // Evaluasi Kode Promo mengikuti referenceDate backdate
  const promoDec01To05: DiscountCodeRecord = {
    id: 'prm-date',
    code: 'DESEMBER5',
    name: 'Promo Awal Bulan',
    promoMode: 'BERSYARAT',
    discountType: 'PERCENT',
    discountValue: 10,
    minSpend: 50_000,
    maxDiscountAmount: 20_000,
    targetScope: 'PHYSICAL_ONLY',
    targetProductIds: [],
    customerScope: 'ALL_CUSTOMERS',
    scheduleScope: 'DATE_RANGE',
    allowedDays: [],
    startDate: '2026-12-01',
    endDate: '2026-12-05',
    isActive: true,
  };
  const cartSample: CartItem[] = [
    {
      lineId: 'l1',
      product: { ...DEMO_PRODUCTS[0], productType: 'FISIK', sellingPrice: 100_000 },
      qty: 1,
      discountPerUnit: 0,
    },
  ];
  const validOnDec03 = resolvePromoCodeDiscount({
    codeInput: 'DESEMBER5',
    promoCodes: [promoDec01To05],
    items: cartSample,
    referenceDate: new Date('2026-12-03T12:00:00+07:00'),
  });
  assert.equal(validOnDec03.valid, true);
  assert.equal(validOnDec03.discountAmount, 10_000);

  const expiredOnDec09 = resolvePromoCodeDiscount({
    codeInput: 'DESEMBER5',
    promoCodes: [promoDec01To05],
    items: cartSample,
    referenceDate: new Date('2026-12-09T12:00:00+07:00'),
  });
  assert.equal(expiredOnDec09.valid, false);

  // Verifikasi SQL Migrasi 0016
  const sql0016 = fs.readFileSync(
    path.resolve(
      process.cwd(),
      'supabase',
      'migrations',
      '0016_pos_entry_date_payment_accounts_delete_and_clean_reset.sql'
    ),
    'utf8'
  );
  assert.equal(sql0016.includes('ADD COLUMN IF NOT EXISTS sale_date DATE'), true);
  assert.equal(sql0016.includes('ADD COLUMN IF NOT EXISTS qris_account_id UUID'), true);
  assert.equal(sql0016.includes('emura_list_pos_payment_accounts'), true);
  assert.equal(sql0016.includes('p_sale_date DATE DEFAULT NULL'), true);
  assert.equal(sql0016.includes('p_qris_account_id UUID DEFAULT NULL'), true);
  assert.equal(sql0016.includes("NOT IN ('OWNER', 'ADMIN', 'MASTER')"), true);
  assert.equal(sql0016.includes('emura_delete_pos_sales('), true);
  assert.equal(sql0016.includes('emura_delete_pos_sales_by_date('), true);
  assert.equal(sql0016.includes("COALESCE(v_role::TEXT, '') <> 'ADMIN'"), true);
  assert.equal(sql0016.includes('emura_reset_transactions_only()'), true);
  assert.equal(sql0016.includes('UPDATE public.cash_accounts'), true);
  assert.equal(sql0016.includes('UPDATE public.deposit_accounts'), true);
});

test('Pemulihan Saldo Digipos (1.499.881 <-> 1.309.881), Fallback Produk/Selisih & Pengaman Migrasi 0017', () => {
  const digiposAfterSale = {
    id: 'dep-digipos',
    code: 'DEP-DIGIPOS',
    provider: 'Digipos Telkomsel',
    accountName: '081200001111',
    balance: 1_309_881,
    isActive: true,
  };
  const kasTunai = {
    id: 'kas-tunai',
    code: 'KAS-1',
    name: 'Kas Laci Tunai',
    type: 'TUNAI' as const,
    balance: 1_205_000,
    isActive: true,
  };
  const digitalProduct = {
    ...DEMO_PRODUCTS[0],
    id: 'prod-digipos-190',
    sku: 'DIGI-190',
    itemName: 'Pulsa / Paket Digipos 190rb',
    productType: 'SALDO_DIGITAL' as const,
    depositAccountId: 'dep-digipos',
    purchasePrice: 190_000,
    sellingPrice: 205_000,
  };

  // Kasus 1: item.depositAccountId kosong & purchasePrice = 0, hanya tercatat product.depositAccountId dan opening-closing delta
  const legacySale: SalesTransactionRecord = {
    id: 'sale-nayla-1',
    invoiceNumber: 'INV-NAYLA-001',
    saleDate: '2026-12-10',
    customerId: null,
    customerCode: 'UMUM',
    customerName: 'UMUM',
    customerLevel: 'BARU',
    cashierId: 'kasir-nayla',
    cashierName: 'Nayla',
    cashierUsername: 'nayla',
    cashierRole: 'KASIR',
    subtotal: 205_000,
    discountTotal: 0,
    grandTotal: 205_000,
    cogsTotal: 190_000,
    cashAllocated: 205_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    cashAccountId: 'kas-tunai',
    transferAccountName: '',
    receivableAmount: 0,
    changeDue: 0,
    paymentStatus: 'LUNAS',
    createdAt: '2026-12-10T04:00:00.000Z',
    items: [
      {
        id: 'si-nayla-1',
        productId: digitalProduct.id,
        sku: digitalProduct.sku,
        itemName: digitalProduct.itemName,
        productType: 'SALDO_DIGITAL',
        // Sengaja dikosongkan untuk menguji fallback ke product.depositAccountId & selisih opening-closing
        depositAccountId: undefined,
        depositOpeningBalance: 1_499_881,
        depositClosingBalance: 1_309_881,
        qty: 1,
        unitPrice: 205_000,
        purchasePrice: 0,
        lineTotal: 205_000,
      },
    ],
  };

  // 1a. Hapus per-nota Admin memulihkan Digipos dari 1.309.881 kembali persis ke 1.499.881
  const singleRollback = rollbackPosSalesBatch({
    saleIdsToDelete: ['sale-nayla-1'],
    salesTransactions: [legacySale],
    salesRows: [],
    products: [digitalProduct],
    depositAccounts: [digiposAfterSale],
    cashAccounts: [kasTunai],
    customers: [],
    rewardRedemptions: [],
    journalEntries: [],
  });
  assert.equal(singleRollback.totalDepositRestored, 190_000);
  assert.equal(singleRollback.depositAccounts[0].balance, 1_499_881);
  assert.equal(singleRollback.cashAccounts[0].balance, 1_000_000);

  // 1b. Reset HAPUS TRANSAKSI juga memulihkan Digipos kembali persis ke 1.499.881
  const resetRollback = rollbackAllTransactionsForReset({
    cashAccounts: [kasTunai],
    depositAccounts: [digiposAfterSale],
    products: [digitalProduct],
    customers: [],
    salesTransactions: [legacySale],
    purchases: [],
    stockTransfers: [],
    stockAdjustments: [],
    expenses: [],
    depositTopups: [],
    customerPayments: [],
    rewardRedemptions: [],
    journalEntries: [],
  });
  assert.equal(resetRollback.depositAccounts[0].balance, 1_499_881);
  assert.equal(resetRollback.cashAccounts[0].balance, 1_000_000);

  // 2. Verifikasi SQL Migrasi 0017
  const sql0017 = fs.readFileSync(
    path.resolve(
      process.cwd(),
      'supabase',
      'migrations',
      '0017_versioned_reset_guard_and_deposit_balance_correction.sql'
    ),
    'utf8'
  );
  assert.equal(sql0017.includes('emura_get_schema_version()'), true);
  assert.equal(sql0017.includes('emura_reset_transactions_only_v2()'), true);
  assert.equal(sql0017.includes('emura_adjust_deposit_balance('), true);
  assert.equal(sql0017.includes("v_role NOT IN ('MASTER', 'OWNER', 'KEUANGAN')"), true);
  assert.equal(sql0017.includes('COALESCE(si.deposit_account_id, pr.deposit_account_id)'), true);
  assert.equal(sql0017.includes('si.deposit_opening_balance - si.deposit_closing_balance'), true);
  assert.equal(sql0017.includes('ADJUST_DEPOSIT_BALANCE'), true);
  assert.equal(sql0017.includes('RESET_TRANSACTIONS_V2'), true);

  // 3. Verifikasi EmuraDataContext hanya memanggil RPC v2 & memblokir fallback reset versi lama
  const ctxSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'context', 'EmuraDataContext.tsx'),
    'utf8'
  );
  assert.equal(ctxSource.includes("'emura_reset_transactions_only_v2'"), true);
  assert.equal(ctxSource.includes("'emura_reset_transactions_only'"), false);
  assert.equal(ctxSource.includes("'emura_get_schema_version'"), true);
  assert.equal(ctxSource.includes("'emura_adjust_deposit_balance'"), true);
});

test('Menu Penjualan (Harian/Bulanan/Range), RBAC & integrasi penuh hapus transaksi ke Laba/Rugi, Neraca, Buku Kas, Stok, Deposit, & Rekap Harian', () => {
  // 1. RBAC Menu Penjualan & izin hapus daftar
  assert.equal(resolveEffectiveModuleAccess('MASTER', 'penjualan', null), true);
  assert.equal(resolveEffectiveModuleAccess('OWNER', 'penjualan', null), true);
  assert.equal(resolveEffectiveModuleAccess('ADMIN', 'penjualan', null), true);
  assert.equal(resolveEffectiveModuleAccess('KEUANGAN', 'penjualan', null), true);
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'penjualan', null), true);
  assert.equal(resolveEffectiveModuleAccess('GUDANG', 'penjualan', null), false);

  assert.equal(canDeleteSalesFromList('MASTER'), true);
  assert.equal(canDeleteSalesFromList('OWNER'), true);
  assert.equal(canDeleteSalesFromList('ADMIN'), true);
  assert.equal(canDeleteSalesFromList('KEUANGAN'), false);
  assert.equal(canDeleteSalesFromList('KASIR'), false);
  assert.equal(canDeleteSalesFromList('GUDANG'), false);

  // 2. Simulasi state toko setelah 2 transaksi POS (1 campuran tgl 2026-12-08 oleh Nayla, 1 fisik tgl 2026-11-20 oleh Budi)
  const products = [
    {
      ...DEMO_PRODUCTS[0],
      id: 'prod-vcr',
      sku: 'VCR-10G',
      name: 'Voucher Data 10GB',
      jenisProduk: 'Voucher',
      productType: 'FISIK' as const,
      stockGudang: 10,
      stockToko: 7, // 10 awal -> terjual 2 (sale-a) & 1 (sale-b)
      stockQty: 17,
      soldQty: 3,
      soldRevenue: 75_000,
      purchasePrice: 18_000,
      sellingPrice: 25_000,
    },
  ];
  const deposits = [
    {
      ...DEMO_DEPOSIT_ACCOUNTS[0],
      id: 'dep-digipos',
      code: 'DGP-1',
      provider: 'Digipos',
      accountName: 'Digipos Utama',
      balance: 1_309_881, // 1.499.881 - 190.000 modal dari sale-a
      isActive: true,
    },
  ];
  const cashAccounts = [
    { id: 'kas-tunai', code: 'KAS-1', name: 'Kas Laci', type: 'TUNAI' as const, balance: 1_075_000, isActive: true }, // 1jt + 50k (sale-a) + 25k (sale-b)
    { id: 'kas-qris', code: 'QRS-1', name: 'QRIS Toko', type: 'QRIS' as const, balance: 300_000, isActive: true }, // 200k + 100k (sale-a)
    { id: 'kas-bca', code: 'BCA-1', name: 'Bank BCA', type: 'BANK' as const, balance: 3_105_000, isActive: true }, // 3jt + 105k (sale-a)
  ];
  const customers = [
    {
      ...DEMO_CUSTOMERS[1],
      id: 'cust-vip',
      code: 'CUST-VIP',
      name: 'Bima Member',
      invoiceCount: 1,
      totalBilled: 255_000,
      totalPaid: 255_000,
      receivableBalance: 0,
      pointsBalance: 25,
    },
  ];

  const salesTransactions: SalesTransactionRecord[] = [
    {
      id: 'sale-a',
      invoiceNumber: 'INV-20261208-001',
      saleDate: '2026-12-08',
      createdAt: '2026-12-08T05:00:00.000Z',
      cashierId: 'kasir-nayla',
      cashierName: 'Nayla',
      cashierUsername: 'nayla',
      cashierRole: 'KASIR',
      customerId: 'cust-vip',
      customerCode: 'CUST-VIP',
      customerName: 'Bima Member',
      customerLevel: 'VIP',
      paymentStatus: 'LUNAS',
      subtotal: 255_000,
      discountTotal: 0,
      grandTotal: 255_000,
      cogsTotal: 226_000, // 36k fisik + 190k deposit
      cashAllocated: 50_000,
      qrisAllocated: 100_000,
      transferAllocated: 105_000,
      receivableAmount: 0,
      changeDue: 0,
      cashAccountId: 'kas-tunai',
      qrisAccountId: 'kas-qris',
      qrisAccountName: 'QRIS Toko',
      transferAccountId: 'kas-bca',
      transferAccountName: 'Bank BCA',
      items: [
        {
          id: 'item-a1',
          productId: 'prod-vcr',
          sku: 'VCR-10G',
          itemName: 'Voucher Data 10GB',
          productType: 'FISIK',
          jenisProduk: 'Voucher',
          qty: 2,
          unitPrice: 25_000,
          purchasePrice: 18_000,
          lineTotal: 50_000,
        },
        {
          id: 'item-a2',
          productId: '__DIRECT_DEPOSIT__',
          sku: 'DEP-DIRECT',
          itemName: 'Isi Ulang Digipos 205K',
          productType: 'SALDO_DIGITAL',
          depositAccountId: 'dep-digipos',
          depositAccountName: 'Digipos',
          depositOpeningBalance: 1_499_881,
          depositClosingBalance: 1_309_881,
          qty: 1,
          unitPrice: 205_000,
          purchasePrice: 190_000,
          lineTotal: 205_000,
        },
      ],
    },
    {
      id: 'sale-b',
      invoiceNumber: 'INV-20261120-001',
      saleDate: '2026-11-20',
      createdAt: '2026-11-20T06:00:00.000Z',
      cashierId: 'kasir-budi',
      cashierName: 'Budi',
      cashierUsername: 'budi',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 25_000,
      discountTotal: 0,
      grandTotal: 25_000,
      cogsTotal: 18_000,
      cashAllocated: 25_000,
      qrisAllocated: 0,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      cashAccountId: 'kas-tunai',
      transferAccountName: '',
      items: [
        {
          id: 'item-b1',
          productId: 'prod-vcr',
          sku: 'VCR-10G',
          itemName: 'Voucher Data 10GB',
          productType: 'FISIK',
          jenisProduk: 'Voucher',
          qty: 1,
          unitPrice: 25_000,
          purchasePrice: 18_000,
          lineTotal: 25_000,
        },
      ],
    },
  ];

  const ownerUser = {
    id: 'owner-1',
    fullName: 'Owner Emura',
    email: 'owner@emura.id',
    username: 'owner',
    role: 'OWNER' as const,
    storeName: 'EMURA Pusat',
    tenantName: 'EMURA',
  };
  const naylaUser = {
    id: 'kasir-nayla',
    fullName: 'Nayla',
    email: 'nayla@emura.id',
    username: 'nayla',
    role: 'KASIR' as const,
    storeName: 'EMURA Pusat',
    tenantName: 'EMURA',
  };

  // Uji filter Harian, Bulanan, Range Tanggal, & isolasi KASIR
  const harianRes = filterSalesList({
    transactions: salesTransactions,
    period: 'harian',
    dailyDate: '2026-12-08',
    monthlyValue: '2026-12',
    rangeStart: '2026-12-01',
    rangeEnd: '2026-12-31',
    cashierId: 'ALL',
    itemTypeFilter: 'ALL',
    searchQuery: '',
    currentUser: ownerUser,
  });
  assert.equal(harianRes.invoices.length, 1);
  assert.equal(harianRes.totals.totalOmzet, 255_000);
  assert.equal(harianRes.totals.digitalOmzet, 205_000);
  assert.equal(harianRes.totals.physicalOmzet, 50_000);

  const bulananRes = filterSalesList({
    transactions: salesTransactions,
    period: 'bulanan',
    dailyDate: '2026-12-08',
    monthlyValue: '2026-11',
    rangeStart: '',
    rangeEnd: '',
    cashierId: 'ALL',
    itemTypeFilter: 'ALL',
    searchQuery: '',
    currentUser: ownerUser,
  });
  assert.equal(bulananRes.invoices.length, 1);
  assert.equal(bulananRes.invoices[0].id, 'sale-b');

  const rangeRes = filterSalesList({
    transactions: salesTransactions,
    period: 'rentang',
    dailyDate: '',
    monthlyValue: '',
    rangeStart: '2026-11-01',
    rangeEnd: '2026-12-31',
    cashierId: 'ALL',
    itemTypeFilter: 'ALL',
    searchQuery: '',
    currentUser: ownerUser,
  });
  assert.equal(rangeRes.invoices.length, 2);
  assert.equal(rangeRes.totals.totalOmzet, 280_000);

  // Kasir Nayla hanya melihat transaksinya sendiri meski range mencakup November
  const kasirRangeRes = filterSalesList({
    transactions: salesTransactions,
    period: 'rentang',
    dailyDate: '',
    monthlyValue: '',
    rangeStart: '2026-11-01',
    rangeEnd: '2026-12-31',
    cashierId: 'ALL',
    itemTypeFilter: 'ALL',
    searchQuery: '',
    currentUser: naylaUser,
  });
  assert.equal(kasirRangeRes.invoices.length, 1);
  assert.equal(kasirRangeRes.invoices[0].id, 'sale-a');

  // 3. Hapus sale-a dari Menu Penjualan -> verifikasi integrasi ke SEMUA laporan keuangan
  const rollback = rollbackPosSalesBatch({
    saleIdsToDelete: ['sale-a'],
    salesTransactions,
    salesRows: salesTransactions.map((tx) => ({
      id: tx.id,
      createdAt: tx.createdAt,
      saleDate: tx.saleDate,
      grandTotal: tx.grandTotal,
      cogsTotal: tx.cogsTotal,
      cashierId: tx.cashierId,
      cashierName: tx.cashierName,
    })),
    products,
    depositAccounts: deposits,
    cashAccounts,
    customers,
    rewardRedemptions: [],
    journalEntries: [
      {
        id: 'j-sale-a',
        entryDate: '2026-12-08',
        referenceType: 'POS_SALE',
        referenceId: 'sale-a',
        referenceNumber: 'INV-20261208-001',
        description: 'POS A',
        totalDebit: 481_000,
        totalCredit: 481_000,
        lines: [],
        createdBy: 'Nayla',
        createdAt: '2026-12-08T05:00:00.000Z',
      },
      {
        id: 'j-sale-b',
        entryDate: '2026-11-20',
        referenceType: 'POS_SALE',
        referenceId: 'sale-b',
        referenceNumber: 'INV-20261120-001',
        description: 'POS B',
        totalDebit: 43_000,
        totalCredit: 43_000,
        lines: [],
        createdBy: 'Budi',
        createdAt: '2026-11-20T06:00:00.000Z',
      },
    ],
  });

  // Saldo KAS & Digipos & Stok Toko & Pelanggan & Jurnal kembali sesuai sebelum sale-a
  assert.equal(rollback.depositAccounts[0].balance, 1_499_881);
  assert.equal(rollback.cashAccounts[0].balance, 1_025_000); // 1jt + 25k dari sale-b
  assert.equal(rollback.cashAccounts[1].balance, 200_000);
  assert.equal(rollback.cashAccounts[2].balance, 3_000_000);
  assert.equal(rollback.products[0].stockToko, 9);
  assert.equal(rollback.products[0].soldQty, 1);
  assert.equal(rollback.customers[0].pointsBalance, 0);
  assert.equal(rollback.journalEntries.length, 1);
  assert.equal(rollback.journalEntries[0].id, 'j-sale-b');

  // Laba/Rugi hanya tersisa sale-b (omzet 25.000, HPP 18.000, laba bersih 7.000)
  const pl = buildProfitLossReport({
    sales: rollback.salesTransactions,
    expenses: [],
    depositTopups: [],
    purchases: [],
    rewardRedemptions: rollback.rewardRedemptions,
  });
  assert.equal(pl.totalRevenue, 25_000);
  assert.equal(pl.revenueDigital, 0);
  assert.equal(pl.cogsTotal, 18_000);
  assert.equal(pl.netProfit, 7_000);

  // Neraca tetap seimbang
  const bs = buildBalanceSheetReport({
    asOfDate: '2026-12-08',
    cashAccounts: rollback.cashAccounts,
    depositAccounts: rollback.depositAccounts,
    customers: rollback.customers,
    products: rollback.products,
    purchases: [],
    expenses: [],
    profitLoss: pl,
  });
  assert.equal(bs.isBalanced, true);
  assert.equal(bs.depositTotal, 1_499_881);

  // Buku Kas tidak lagi memuat arus masuk sale-a (hanya sale-b 25.000)
  const ledger = buildCashLedgerReport({
    cashAccounts: rollback.cashAccounts,
    sales: rollback.salesTransactions,
    purchases: [],
    expenses: [],
    depositTopups: [],
    customerPayments: [],
    journals: rollback.journalEntries,
  });
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].referenceNumber, 'INV-20261120-001');
  assert.equal(ledger[0].inflow, 25_000);

  // Laporan Kasir & Rekap Harian 2026-12-08 otomatis nol setelah sale-a dihapus
  const cashierRep = filterCashierTransactions({
    transactions: rollback.salesTransactions,
    range: harianRes.range,
    requestedCashierId: 'ALL',
    itemTypeFilter: 'ALL',
    currentUser: ownerUser,
  });
  assert.equal(cashierRep.summary.invoiceCount, 0);
  assert.equal(cashierRep.summary.totalOmzet, 0);

  const recapAfterDelete = buildDailyCashierRecapComputation({
    recapDate: '2026-12-08',
    cashierId: 'ALL',
    depositAccounts: rollback.depositAccounts,
    salesTransactions: rollback.salesTransactions,
    depositTopups: [],
    expenses: [],
    cashAccounts: rollback.cashAccounts,
    products: rollback.products,
  });
  assert.equal(recapAfterDelete.point1Total, 0);
  assert.equal(recapAfterDelete.point2Total, 0);
  assert.equal(recapAfterDelete.systemTargetTotal, 0);

  // 4. Verifikasi SQL Migrasi 0018
  const sql0018 = fs.readFileSync(
    path.resolve(
      process.cwd(),
      'supabase',
      'migrations',
      '0018_penjualan_module_and_sales_delete_rbac.sql'
    ),
    'utf8'
  );
  assert.equal(sql0018.includes("WHEN 'penjualan' THEN v_role IN ('MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR')"), true);
  assert.equal(sql0018.includes("NOT IN ('ADMIN', 'OWNER', 'MASTER')"), true);
  assert.equal(sql0018.includes("'version', '0018'"), true);
  assert.equal(sql0018.includes("'penjualan_ready', TRUE"), true);
});

test('Setoran Modal Pemilik, Transfer Antar Saldo Digital (Seabank -> Shopeepay), Reset, Backup & SQL 0019', () => {
  // 1. Jurnal GL Setoran Modal ke BANK BCA
  const bcaAcc = {
    id: 'kas-bca',
    code: 'BCA',
    name: 'BANK BCA',
    type: 'BANK' as const,
    balance: 0,
    isActive: true,
  };
  const modalGl = buildExpenseOrCapitalJournalLines({
    idPrefix: 'mdl-1',
    entryType: 'MODAL',
    description: 'Modal Pemilik',
    amount: 2_000_000,
    cashAccount: bcaAcc,
  });
  assert.equal(modalGl.totalDebit, 2_000_000);
  assert.equal(modalGl.totalCredit, 2_000_000);
  assert.equal(modalGl.lines[0].accountCode, '1102');
  assert.equal(modalGl.lines[1].accountCode, '3101');

  // 2. Jurnal GL Transfer Antar Saldo Digital (Seabank (25) -> Shopeepay + Admin 2.500 & tanpa Admin)
  const trfWithFeeGl = buildDepositTransferJournalLines({
    idPrefix: 'dtrf-1',
    fromDepositLabel: 'Seabank (25)',
    toDepositLabel: 'Shopeepay',
    amount: 500_000,
    adminFee: 2_500,
  });
  assert.equal(trfWithFeeGl.totalDebit, 502_500);
  assert.equal(trfWithFeeGl.totalCredit, 502_500);
  assert.equal(trfWithFeeGl.lines.length, 3);
  assert.equal(trfWithFeeGl.lines[0].accountCode, '1302');
  assert.equal(trfWithFeeGl.lines[0].debit, 500_000);
  assert.equal(trfWithFeeGl.lines[1].accountCode, '6105');
  assert.equal(trfWithFeeGl.lines[1].debit, 2_500);
  assert.equal(trfWithFeeGl.lines[2].accountCode, '1302');
  assert.equal(trfWithFeeGl.lines[2].credit, 502_500);

  const trfNoFeeGl = buildDepositTransferJournalLines({
    idPrefix: 'dtrf-2',
    fromDepositLabel: 'Seabank (25)',
    toDepositLabel: 'Shopeepay',
    amount: 300_000,
    adminFee: 0,
  });
  assert.equal(trfNoFeeGl.lines.length, 2);
  assert.equal(trfNoFeeGl.totalDebit, 300_000);
  assert.equal(trfNoFeeGl.totalCredit, 300_000);

  // 3. Integrasi Laba/Rugi, Neraca (Breakdown Modal Awal vs Tambahan Modal), Buku Kas & Rekap Harian
  const modalExpenses = [
    {
      id: 'exp-modal-1',
      expenseCode: 'MDL-20261207-001',
      entryType: 'MODAL' as const,
      customCategoryId: null,
      description: 'Modal Pemilik',
      cashAccountId: 'kas-bca',
      cashAccountName: 'BANK BCA',
      amount: 2_000_000,
      entryDate: '2026-12-07',
      createdBy: 'Owner',
      createdAt: '2026-12-07T08:00:00.000Z',
    },
  ];
  const depositTransfers = [
    {
      id: 'dtrf-rec-1',
      transferNumber: 'DTRF-20261207-001',
      transferDate: '2026-12-07',
      fromDepositAccountId: 'dep-seabank',
      fromDepositAccountName: 'Seabank (25)',
      toDepositAccountId: 'dep-shopee',
      toDepositAccountName: 'Shopeepay',
      amount: 500_000,
      adminFee: 2_500,
      totalFromOut: 502_500,
      notes: 'Isi saldo Shopeepay dari Seabank 25',
      createdBy: 'Owner',
      createdAt: '2026-12-07T09:00:00.000Z',
    },
  ];

  // Saldo sesudah transaksi: BCA 2.000.000, Seabank (1.500.000 - 502.500 = 997.500), Shopeepay (200.000 + 500.000 = 700.000)
  const postCash = [{ ...bcaAcc, balance: 2_000_000 }];
  const postDeposits = [
    {
      id: 'dep-seabank',
      code: 'SEABANK25',
      provider: 'Seabank',
      accountName: 'Seabank (25)',
      balance: 997_500,
      isActive: true,
    },
    {
      id: 'dep-shopee',
      code: 'SHOPEEPAY',
      provider: 'Shopeepay',
      accountName: 'Shopeepay',
      balance: 700_000,
      isActive: true,
    },
  ];

  const pl = buildProfitLossReport({
    sales: [],
    expenses: modalExpenses,
    depositTopups: [],
    depositTransfers,
    purchases: [],
    rewardRedemptions: [],
  });
  assert.equal(pl.totalRevenue, 0);
  assert.equal(pl.adminBankExpenses, 2_500);
  assert.equal(pl.netProfit, -2_500);

  const bs = buildBalanceSheetReport({
    asOfDate: '2026-12-07',
    cashAccounts: postCash,
    depositAccounts: postDeposits,
    customers: [],
    products: [],
    purchases: [],
    expenses: modalExpenses,
    profitLoss: pl,
  });
  assert.equal(bs.isBalanced, true);
  assert.equal(bs.cashTotal, 2_000_000);
  assert.equal(bs.depositTotal, 1_697_500);
  assert.equal(bs.capitalPaidIn, 3_700_000);
  assert.equal(bs.openingCapital, 1_700_000);
  assert.equal(bs.recordedCapitalAdditions, 2_000_000);

  const ledger = buildCashLedgerReport({
    cashAccounts: postCash,
    sales: [],
    purchases: [],
    expenses: modalExpenses,
    depositTopups: [],
    customerPayments: [],
    journals: [],
  });
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].sourceType, 'SETOR_MODAL');
  assert.equal(ledger[0].inflow, 2_000_000);

  const recap = buildDailyCashierRecapComputation({
    recapDate: '2026-12-07',
    cashierId: 'ALL',
    depositAccounts: postDeposits,
    salesTransactions: [],
    depositTopups: [],
    expenses: modalExpenses,
    cashAccounts: postCash,
    products: [],
  });
  // Setoran Modal tidak boleh masuk pengeluaran harian kasir (Poin 3 = 0)
  assert.equal(recap.point3Total, 0);

  // 4. Rollback HAPUS TRANSAKSI mengembalikan saldo BCA (0) dan Seabank (1.500.000) / Shopeepay (200.000)
  const rolled = rollbackAllTransactionsForReset({
    cashAccounts: postCash,
    depositAccounts: postDeposits,
    products: [],
    customers: [],
    salesTransactions: [],
    purchases: [],
    stockTransfers: [],
    stockAdjustments: [],
    expenses: modalExpenses,
    depositTopups: [],
    depositTransfers,
    customerPayments: [],
    rewardRedemptions: [],
    journalEntries: [],
  });
  assert.equal(rolled.cashAccounts[0].balance, 0);
  assert.equal(rolled.depositAccounts[0].balance, 1_500_000);
  assert.equal(rolled.depositAccounts[1].balance, 200_000);

  // 5. Backup JSON mencakup depositTransfers dan tervalidasi checksum
  const backup = buildBackupPayload({
    exportedBy: 'Master',
    tenantName: 'EMURA',
    data: {
      products: [],
      cashAccounts: postCash,
      depositAccounts: postDeposits,
      suppliers: [],
      customers: [],
      discountRules: [],
      customExpenseCategories: [],
      salesTransactions: [],
      purchases: [],
      stockTransfers: [],
      expenses: modalExpenses,
      depositTopups: [],
      depositTransfers,
      customerPayments: [],
      rewardRedemptions: [],
      journalEntries: [],
      permissionOverrides: [],
    },
  });
  const parsedBackup = parseAndValidateBackupJson(JSON.stringify(backup));
  assert.equal(parsedBackup.ok, true);
  if (parsedBackup.ok) {
    assert.equal(parsedBackup.payload.data.depositTransfers?.length, 1);
  }

  // 6. Verifikasi SQL Migrasi 0019 bebas v_cat RECORD unassigned & lengkap RPC
  const sql0019 = fs.readFileSync(
    path.resolve(
      process.cwd(),
      'supabase',
      'migrations',
      '0019_fix_expense_modal_vcat_and_deposit_transfers.sql'
    ),
    'utf8'
  );
  assert.equal(sql0019.includes('v_cat RECORD'), false);
  assert.equal(sql0019.includes('v_cat_id UUID'), true);
  assert.equal(sql0019.includes('DROP FUNCTION IF EXISTS public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE)'), true);
  assert.equal(sql0019.includes('DROP FUNCTION IF EXISTS public.emura_post_expense(TEXT, TEXT, UUID, NUMERIC, DATE, UUID)'), true);
  assert.equal(sql0019.includes('CREATE TABLE IF NOT EXISTS public.deposit_transfers'), true);
  assert.equal(sql0019.includes('CREATE OR REPLACE FUNCTION public.emura_post_deposit_transfer'), true);
  assert.equal(sql0019.includes('DELETE FROM public.deposit_transfers'), true);
  assert.equal(sql0019.includes("'version', '0019'"), true);
  assert.equal(sql0019.includes("'expense_vcat_fixed', TRUE"), true);
  assert.equal(sql0019.includes("'deposit_transfer_ready', TRUE"), true);
});

test('Edit & Hapus Mutasi Internal, Transfer Saldo Digital, Biaya & Modal, Utang Supplier (AP) & Faktur Pembelian + SQL 0020', () => {
  // --- A. Mutasi Internal Antar Rekening KAS ---
  const kasTunai = {
    id: 'kas-tunai',
    code: 'TUNAI',
    name: 'KAS LACI TOKO',
    type: 'TUNAI' as const,
    balance: 2_500_000,
    isActive: true,
  };
  const kasBca = {
    id: 'kas-bca',
    code: 'BCA',
    name: 'BANK BCA',
    type: 'BANK' as const,
    balance: 1_500_000,
    isActive: true,
  };
  const kasBri = {
    id: 'kas-bri',
    code: 'BRI',
    name: 'BANK BRI',
    type: 'BANK' as const,
    balance: 500_000,
    isActive: true,
  };

  // Simulasi mutasi awal: KAS LACI TOKO -> BANK BCA Rp 500.000
  const initIntGl = buildInternalTransferJournalLines({
    idPrefix: 'int-1',
    amount: 500_000,
    fromCashAccount: kasTunai,
    toCashAccount: kasBca,
  });
  const initJournalInt = {
    id: 'j-int-1',
    entryDate: '2026-12-09',
    referenceType: 'INTERNAL_TRANSFER' as const,
    referenceId: 'int-1',
    referenceNumber: 'MUT-20261209-001',
    description: 'Mutasi Internal: KAS LACI TOKO → BANK BCA (Setor kasir)',
    totalDebit: initIntGl.totalDebit,
    totalCredit: initIntGl.totalCredit,
    lines: initIntGl.lines,
    createdBy: 'Owner',
    createdAt: '2026-12-09T09:00:00.000Z',
  };
  const postIntCash = [
    { ...kasTunai, balance: 2_000_000 },
    { ...kasBca, balance: 2_000_000 },
    kasBri,
  ];

  // Edit Mutasi: pindah ke BANK BRI nominal Rp 750.000 pada tanggal 2026-12-10
  const editedInt = updateInternalCashTransfer({
    journalId: 'j-int-1',
    fromCashAccountId: 'kas-tunai',
    toCashAccountId: 'kas-bri',
    amount: 750_000,
    entryDate: '2026-12-10',
    notes: 'Revisi pindah ke BRI',
    cashAccounts: postIntCash,
    journalEntries: [initJournalInt],
  });
  assert.equal(editedInt.ok, true);
  assert.equal(editedInt.data?.cashAccounts[0].balance, 1_750_000); // 2.500.000 - 750.000
  assert.equal(editedInt.data?.cashAccounts[1].balance, 1_500_000); // BCA kembali 1.500.000
  assert.equal(editedInt.data?.cashAccounts[2].balance, 1_250_000); // 500.000 + 750.000
  assert.equal(editedInt.data?.updatedJournal.entryDate, '2026-12-10');
  assert.equal(editedInt.data?.updatedJournal.totalDebit, 750_000);

  // Guard: gagal hapus jika saldo tujuan kurang dari nominal mutasi masuk
  const lowDestCash = editedInt.data!.cashAccounts.map((c) =>
    c.id === 'kas-bri' ? { ...c, balance: 100_000 } : c
  );
  const failDelInt = deleteInternalCashTransfer({
    journalId: 'j-int-1',
    cashAccounts: lowDestCash,
    journalEntries: editedInt.data!.journalEntries,
  });
  assert.equal(failDelInt.ok, false);

  // Hapus Mutasi: saldo kembali ke awal (2.500.000 / 1.500.000 / 500.000) & jurnal hilang
  const delInt = deleteInternalCashTransfer({
    journalId: 'j-int-1',
    cashAccounts: editedInt.data!.cashAccounts,
    journalEntries: editedInt.data!.journalEntries,
  });
  assert.equal(delInt.ok, true);
  assert.equal(delInt.data?.cashAccounts[0].balance, 2_500_000);
  assert.equal(delInt.data?.cashAccounts[1].balance, 1_500_000);
  assert.equal(delInt.data?.cashAccounts[2].balance, 500_000);
  assert.equal(delInt.data?.journalEntries.length, 0);

  // --- B. Transfer Antar Saldo Digital (Seabank -> Shopeepay + Biaya Admin) ---
  const depSeabank = {
    id: 'dep-sb',
    code: 'SB25',
    provider: 'Seabank',
    accountName: 'Seabank (25)',
    balance: 997_500, // Awal 1.500.000 - (500.000 + 2.500)
    isActive: true,
  };
  const depShopee = {
    id: 'dep-sp',
    code: 'SPAY',
    provider: 'Shopeepay',
    accountName: 'Shopeepay',
    balance: 700_000, // Awal 200.000 + 500.000
    isActive: true,
  };
  const depTransferRec = {
    id: 'dtrf-1',
    transferNumber: 'DTRF-20261209-001',
    transferDate: '2026-12-09',
    fromDepositAccountId: 'dep-sb',
    fromDepositAccountName: 'Seabank (25)',
    toDepositAccountId: 'dep-sp',
    toDepositAccountName: 'Shopeepay',
    amount: 500_000,
    adminFee: 2_500,
    totalFromOut: 502_500,
    notes: 'Isi Shopeepay',
    createdBy: 'Owner',
    createdAt: '2026-12-09T10:00:00.000Z',
  };
  const depTrfGl = buildDepositTransferJournalLines({
    idPrefix: 'dtrf-1',
    fromDepositLabel: 'Seabank (25)',
    toDepositLabel: 'Shopeepay',
    amount: 500_000,
    adminFee: 2_500,
  });
  const depTrfJournal = {
    id: 'j-dtrf-1',
    entryDate: '2026-12-09',
    referenceType: 'DEPOSIT_TRANSFER' as const,
    referenceId: 'dtrf-1',
    referenceNumber: 'DTRF-20261209-001',
    description: 'Transfer Saldo Digital Seabank (25) → Shopeepay Rp500.000 + Admin Rp2.500',
    totalDebit: depTrfGl.totalDebit,
    totalCredit: depTrfGl.totalCredit,
    lines: depTrfGl.lines,
    createdBy: 'Owner',
    createdAt: '2026-12-09T10:00:00.000Z',
  };

  // Edit transfer: ubah nominal jadi Rp 300.000 tanpa admin
  const editedDepTrf = updateDepositTransferRecord({
    transferId: 'dtrf-1',
    fromDepositAccountId: 'dep-sb',
    toDepositAccountId: 'dep-sp',
    amount: 300_000,
    adminFee: 0,
    transferDate: '2026-12-10',
    notes: 'Koreksi tanpa admin',
    depositAccounts: [depSeabank, depShopee],
    depositTransfers: [depTransferRec],
    journalEntries: [depTrfJournal],
  });
  assert.equal(editedDepTrf.ok, true);
  assert.equal(editedDepTrf.data?.depositAccounts[0].balance, 1_200_000); // 1.500.000 - 300.000
  assert.equal(editedDepTrf.data?.depositAccounts[1].balance, 500_000); // 200.000 + 300.000
  assert.equal(editedDepTrf.data?.journalEntries[0].lines.length, 2);

  // Hapus transfer: saldo kembali ke awal (1.500.000 & 200.000), admin di Laba/Rugi jadi 0
  const delDepTrf = deleteDepositTransferRecord({
    transferId: 'dtrf-1',
    depositAccounts: editedDepTrf.data!.depositAccounts,
    depositTransfers: editedDepTrf.data!.depositTransfers,
    journalEntries: editedDepTrf.data!.journalEntries,
  });
  assert.equal(delDepTrf.ok, true);
  assert.equal(delDepTrf.data?.depositAccounts[0].balance, 1_500_000);
  assert.equal(delDepTrf.data?.depositAccounts[1].balance, 200_000);
  assert.equal(delDepTrf.data?.depositTransfers.length, 0);
  assert.equal(delDepTrf.data?.journalEntries.length, 0);

  // --- C. Biaya & Modal (OPERASIONAL <-> CUSTOM <-> MODAL + Proteksi ADM-DEP) ---
  const listricCat = {
    id: 'cat-listrik',
    code: 'EXP-LISTRIK',
    name: 'Biaya Listrik & Internet',
    accountCode: '6102',
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
  const expOper = {
    id: 'exp-1',
    expenseCode: 'BOP-20261209-001',
    entryType: 'OPERASIONAL' as const,
    customCategoryId: null,
    description: 'Token Listrik Salah Jenis',
    cashAccountId: 'kas-tunai',
    cashAccountName: 'KAS LACI TOKO',
    amount: 200_000,
    entryDate: '2026-12-09',
    createdBy: 'Owner',
    createdAt: '2026-12-09T11:00:00.000Z',
  };
  const expSynth = {
    id: 'exp-adm-topup',
    expenseCode: 'ADM-DEP-20261209-001',
    entryType: 'ADMIN_BANK' as const,
    customCategoryId: null,
    description: 'Biaya Admin Top Up Deposit',
    cashAccountId: 'kas-bca',
    cashAccountName: 'BANK BCA',
    amount: 2_500,
    entryDate: '2026-12-09',
    createdBy: 'Owner',
    createdAt: '2026-12-09T11:00:00.000Z',
  };
  const expGlInit = buildExpenseOrCapitalJournalLines({
    idPrefix: 'exp-1',
    entryType: 'OPERASIONAL',
    description: expOper.description,
    amount: 200_000,
    cashAccount: kasTunai,
  });
  const expJournal = {
    id: 'j-exp-1',
    entryDate: '2026-12-09',
    referenceType: 'EXPENSE' as const,
    referenceId: 'exp-1',
    referenceNumber: 'BOP-20261209-001',
    description: 'OPERASIONAL: Token Listrik Salah Jenis (KAS LACI TOKO)',
    totalDebit: expGlInit.totalDebit,
    totalCredit: expGlInit.totalCredit,
    lines: expGlInit.lines,
    createdBy: 'Owner',
    createdAt: '2026-12-09T11:00:00.000Z',
  };

  // Proteksi ADM-DEP tidak bisa diedit atau dihapus langsung
  assert.equal(isSyntheticTopupExpense(expSynth, []), true);
  assert.equal(
    deleteExpenseRecord({
      expenseId: 'exp-adm-topup',
      expenses: [expOper, expSynth],
      cashAccounts: [kasTunai, kasBca],
      journalEntries: [expJournal],
    }).ok,
    false
  );

  // Edit exp-1 dari OPERASIONAL (Tunai 200rb keluar) -> SETORAN MODAL (BCA +1.000.000 masuk)
  const cashAfterExp1 = [
    { ...kasTunai, balance: 2_300_000 }, // 2.500.000 - 200.000
    kasBca,
  ];
  const editedToModal = updateExpenseRecord({
    expenseId: 'exp-1',
    entryType: 'MODAL',
    customCategoryId: null,
    description: 'Koreksi ternyata Setoran Modal BCA',
    cashAccountId: 'kas-bca',
    amount: 1_000_000,
    entryDate: '2026-12-10',
    expenses: [expOper],
    cashAccounts: cashAfterExp1,
    customExpenseCategories: [listricCat],
    journalEntries: [expJournal],
  });
  assert.equal(editedToModal.ok, true);
  assert.equal(editedToModal.data?.cashAccounts[0].balance, 2_500_000); // Tunai pulih!
  assert.equal(editedToModal.data?.cashAccounts[1].balance, 2_500_000); // BCA 1.5jt + 1jt
  assert.equal(editedToModal.data?.journalEntries[0].referenceType, 'CAPITAL');

  // Edit lagi ke CUSTOM Listrik via Tunai Rp 150.000 -> cek Laba/Rugi & Buku Kas
  const editedToCustom = updateExpenseRecord({
    expenseId: 'exp-1',
    entryType: 'CUSTOM',
    customCategoryId: 'cat-listrik',
    description: 'Token Listrik 150rb',
    cashAccountId: 'kas-tunai',
    amount: 150_000,
    entryDate: '2026-12-10',
    expenses: editedToModal.data!.expenses,
    cashAccounts: editedToModal.data!.cashAccounts,
    customExpenseCategories: [listricCat],
    journalEntries: editedToModal.data!.journalEntries,
  });
  assert.equal(editedToCustom.ok, true);
  assert.equal(editedToCustom.data?.cashAccounts[0].balance, 2_350_000);
  assert.equal(editedToCustom.data?.cashAccounts[1].balance, 1_500_000);
  assert.equal(editedToCustom.data?.journalEntries[0].referenceType, 'EXPENSE');

  const plExp = buildProfitLossReport({
    sales: [],
    expenses: editedToCustom.data!.expenses,
    depositTopups: [],
    purchases: [],
    rewardRedemptions: [],
  });
  assert.equal(plExp.customExpenses, 150_000);

  // Hapus biaya -> Tunai kembali ke 2.500.000 & beban di Laba/Rugi kembali 0
  const delExp = deleteExpenseRecord({
    expenseId: 'exp-1',
    expenses: editedToCustom.data!.expenses,
    cashAccounts: editedToCustom.data!.cashAccounts,
    journalEntries: editedToCustom.data!.journalEntries,
  });
  assert.equal(delExp.ok, true);
  assert.equal(delExp.data?.cashAccounts[0].balance, 2_500_000);
  assert.equal(delExp.data?.expenses.length, 0);
  assert.equal(delExp.data?.journalEntries.length, 0);

  // --- D. Utang Supplier (AP): Edit Faktur, Edit Pelunasan & Batal Lunas, Hapus Faktur ---
  const supplier1 = {
    id: 'sup-1',
    code: 'SUP-01',
    name: 'PT Distributor Prima',
    phone: '0812',
    address: 'Jakarta',
    paymentTermDays: 14,
    isActive: true,
  };
  const prodSim = {
    id: 'prod-sim',
    sku: 'SP-TSEL-10GB',
    barcode: '888001',
    name: 'Perdana Telkomsel 10GB',
    productType: 'FISIK' as const,
    categoryCode: 'KARTU_PERDANA',
    categoryName: 'Kartu Perdana',
    brandName: 'Telkomsel',
    supplierName: 'PT Distributor Prima',
    unitName: 'Pcs',
    purchasePrice: 30_000,
    sellingPrice: 38_000,
    stockQty: 15, // 5 lama + 10 dari PO-1
    stockGudang: 15,
    stockToko: 0,
    minimumStock: 5,
    rackLocation: 'RAK-A1',
    soldQty: 0,
    soldRevenue: 0,
    expiryDate: '2027-06-30',
    warrantyMonths: 0,
    isActive: true,
  };
  const po1 = {
    id: 'po-1',
    invoiceNumber: 'PO-20261209-001',
    supplierInvoiceNo: 'SJ-001',
    purchaseDate: '2026-12-09',
    supplierId: 'sup-1',
    supplierName: 'PT Distributor Prima',
    targetLocation: 'GUDANG' as const,
    paymentMethod: 'KREDIT' as const,
    cashAccountId: 'kas-bca', // Sudah dilunasi dari BCA
    cashAccountName: 'BANK BCA',
    paymentStatus: 'LUNAS' as const,
    subtotal: 300_000,
    otherCost: 10_000,
    grandTotal: 310_000,
    paidAmount: 310_000,
    remainingDebt: 0,
    notes: 'Batch awal',
    items: [
      {
        id: 'po1-i1',
        productId: 'prod-sim',
        sku: 'SP-TSEL-10GB',
        itemName: 'Perdana Telkomsel 10GB',
        categoryCode: 'KARTU_PERDANA',
        qty: 10,
        unitCost: 30_000,
        lineTotal: 300_000,
        expiryDate: '2027-06-30',
      },
    ],
    createdBy: 'Owner',
    createdAt: '2026-12-09T08:00:00.000Z',
  };
  const poJournal = {
    id: 'j-po-1',
    entryDate: '2026-12-09',
    referenceType: 'PURCHASE' as const,
    referenceId: 'po-1',
    referenceNumber: 'PO-20261209-001',
    description: 'Pembelian [GUDANG] PO-20261209-001',
    totalDebit: 310_000,
    totalCredit: 310_000,
    lines: [],
    createdBy: 'Owner',
    createdAt: '2026-12-09T08:00:00.000Z',
  };
  const apPayJournal = {
    id: 'j-ap-1',
    entryDate: '2026-12-09',
    referenceType: 'AP_PAYMENT' as const,
    referenceId: 'po-1',
    referenceNumber: 'AP-PO-20261209-001',
    description: 'Pelunasan Utang PO-20261209-001 via BANK BCA',
    totalDebit: 310_000,
    totalCredit: 310_000,
    lines: [],
    createdBy: 'Owner',
    createdAt: '2026-12-09T12:00:00.000Z',
  };
  const cashAfterAp = [
    { ...kasTunai, balance: 2_500_000 },
    { ...kasBca, balance: 1_190_000 }, // 1.500.000 - 310.000
    { ...kasBri, balance: 500_000 },
  ];

  // D1. Edit Pelunasan AP: pindah dari BCA ke BRI pada tanggal 2026-12-10
  const editedAp = updatePurchaseApPaymentRecord({
    purchaseId: 'po-1',
    cashAccountId: 'kas-bri',
    paymentDate: '2026-12-10',
    purchases: [po1],
    cashAccounts: cashAfterAp,
    journalEntries: [poJournal, apPayJournal],
  });
  assert.equal(editedAp.ok, true);
  assert.equal(editedAp.data?.cashAccounts[1].balance, 1_500_000); // BCA pulih
  assert.equal(editedAp.data?.cashAccounts[2].balance, 190_000); // BRI terpotong 310.000
  assert.equal(editedAp.data?.updatedPurchase.cashAccountId, 'kas-bri');
  assert.equal(editedAp.data?.journalEntries[1].entryDate, '2026-12-10');

  // D2. Batal Lunas AP: utang kembali aktif BELUM_LUNAS (310.000), BRI pulih ke 500.000, AP_PAYMENT terhapus
  const canceledAp = cancelPurchaseApPaymentRecord({
    purchaseId: 'po-1',
    purchases: editedAp.data!.purchases,
    cashAccounts: editedAp.data!.cashAccounts,
    journalEntries: editedAp.data!.journalEntries,
  });
  assert.equal(canceledAp.ok, true);
  assert.equal(canceledAp.data?.updatedPurchase.paymentStatus, 'BELUM_LUNAS');
  assert.equal(canceledAp.data?.updatedPurchase.remainingDebt, 310_000);
  assert.equal(canceledAp.data?.cashAccounts[2].balance, 500_000);
  assert.equal(canceledAp.data?.journalEntries.length, 1);

  // D3. Edit Faktur Pembelian: ubah masuk langsung ke TOKO, qty 12 @ 32.000, ongkir 16.000, bayar TUNAI_KAS dari TUNAI
  const editedPo = updatePurchaseRecord({
    purchaseId: 'po-1',
    supplierId: 'sup-1',
    supplierInvoiceNo: 'SJ-001-REV',
    purchaseDate: '2026-12-10',
    targetLocation: 'TOKO',
    paymentMethod: 'TUNAI_KAS',
    cashAccountId: 'kas-tunai',
    otherCost: 16_000,
    notes: 'Revisi masuk toko tunai',
    items: [
      {
        productId: 'prod-sim',
        qty: 12,
        unitCost: 32_000,
        expiryDate: '2027-08-31',
      },
    ],
    purchases: canceledAp.data!.purchases,
    suppliers: [supplier1],
    products: [prodSim],
    cashAccounts: canceledAp.data!.cashAccounts,
    journalEntries: canceledAp.data!.journalEntries,
  });
  assert.equal(editedPo.ok, true);
  assert.equal(editedPo.data?.products[0].stockGudang, 5); // 15 - 10 lama = 5
  assert.equal(editedPo.data?.products[0].stockToko, 12); // +12 langsung ke TOKO
  assert.equal(editedPo.data?.updatedPurchase.grandTotal, 400_000); // 12 * 32.000 + 16.000
  assert.equal(editedPo.data?.updatedPurchase.paymentStatus, 'LUNAS');
  assert.equal(editedPo.data?.cashAccounts[0].balance, 2_100_000); // 2.500.000 - 400.000

  // Cek Neraca tetap seimbang setelah seluruh edit
  const bsAfterPoEdit = buildBalanceSheetReport({
    asOfDate: '2026-12-10',
    cashAccounts: editedPo.data!.cashAccounts,
    depositAccounts: [],
    customers: [],
    products: editedPo.data!.products,
    purchases: editedPo.data!.purchases,
    expenses: [],
    profitLoss: buildProfitLossReport({
      sales: [],
      expenses: [],
      depositTopups: [],
      purchases: editedPo.data!.purchases,
      rewardRedemptions: [],
    }),
  });
  assert.equal(bsAfterPoEdit.isBalanced, true);

  // D4. Guard: gagal hapus faktur jika stok TOKO sudah berkurang (misal tersisa 4 unit < 12 unit)
  const lowTokoProducts = editedPo.data!.products.map((p) => ({
    ...p,
    stockToko: 4,
    stockQty: (p.stockGudang ?? 0) + 4,
  }));
  assert.equal(
    deletePurchaseRecord({
      purchaseId: 'po-1',
      purchases: editedPo.data!.purchases,
      products: lowTokoProducts,
      cashAccounts: editedPo.data!.cashAccounts,
      journalEntries: editedPo.data!.journalEntries,
    }).ok,
    false
  );

  // D5. Hapus Faktur Pembelian: stok TOKO kembali 0, Gudang tetap 5, KAS Tunai kembali 2.500.000, jurnal hilang
  const delPo = deletePurchaseRecord({
    purchaseId: 'po-1',
    purchases: editedPo.data!.purchases,
    products: editedPo.data!.products,
    cashAccounts: editedPo.data!.cashAccounts,
    journalEntries: editedPo.data!.journalEntries,
  });
  assert.equal(delPo.ok, true);
  assert.equal(delPo.data?.products[0].stockGudang, 5);
  assert.equal(delPo.data?.products[0].stockToko, 0);
  assert.equal(delPo.data?.cashAccounts[0].balance, 2_500_000);
  assert.equal(delPo.data?.purchases.length, 0);
  assert.equal(delPo.data?.journalEntries.length, 0);

  // --- E. Verifikasi SQL Migrasi 0020 & integrasi context ---
  const sql0020 = fs.readFileSync(
    path.resolve(
      process.cwd(),
      'supabase',
      'migrations',
      '0020_edit_delete_internal_expense_ap.sql'
    ),
    'utf8'
  );
  assert.equal(sql0020.includes("'version', '0020'"), true);
  assert.equal(sql0020.includes("'edit_delete_accounting_ready', TRUE"), true);
  for (const fnName of [
    'emura_update_internal_transfer',
    'emura_delete_internal_transfer',
    'emura_update_deposit_transfer',
    'emura_delete_deposit_transfer',
    'emura_update_expense',
    'emura_delete_expense',
    'emura_cancel_purchase_ap_payment',
    'emura_update_purchase_ap_payment',
    'emura_update_purchase',
    'emura_delete_purchase',
  ]) {
    assert.equal(sql0020.includes(`CREATE OR REPLACE FUNCTION public.${fnName}`), true);
  }

  const ctxSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'context', 'EmuraDataContext.tsx'),
    'utf8'
  );
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_update_internal_transfer'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_delete_internal_transfer'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_update_deposit_transfer'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_delete_deposit_transfer'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_update_expense'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_delete_expense'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_cancel_purchase_ap_payment'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_update_purchase_ap_payment'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_update_purchase'"), true);
  assert.equal(ctxSource.includes("supabaseClient.rpc('emura_delete_purchase'"), true);
});

test('Pencarian Barang POS: telko, telkomsel, 7gb, 7gb/7hr, telkomsel 7gb, SKU lengkap, ranking & pagination bertahap', () => {
  const baseProd = {
    ...DEMO_PRODUCTS[0],
    productType: 'FISIK' as const,
    categoryCode: 'VCR',
    categoryName: 'Voucher Data',
    brandName: 'Telkomsel',
    stockGudang: 10,
    stockToko: 12,
    stockQty: 22,
    isActive: true,
  };

  // Simulasi katalog besar: 28 produk Telkomsel dengan awalan nama lebih dulu secara abjad (A..U)
  // ditambah target "Voucher Telkomsel 7GB/7hr" yang berada jauh di belakang (> batas 8 atau 15 per halaman)
  const manyTelkomselProducts = Array.from({ length: 28 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    return {
      ...baseProd,
      id: `p-tsel-${num}`,
      sku: `SKU-TSEL-DATA-${num}`,
      barcode: `8991000000${num}`,
      name: `Data Telkomsel Paket ${num}GB/30hr`,
      sellingPrice: 25_000 + idx * 1_000,
    };
  });

  const targetVoucher7Gb = {
    ...baseProd,
    id: 'p-vcr-tsel-7gb-7hr',
    sku: 'VCR-TSEL-7GB-7HR',
    barcode: '899777888999',
    name: 'Voucher Telkomsel 7GB/7hr',
    sellingPrice: 28_000,
    stockToko: 15,
    stockQty: 25,
  };

  const outOfStockVoucher = {
    ...baseProd,
    id: 'p-vcr-tsel-7gb-empty',
    sku: 'VCR-TSEL-7GB-HABIS',
    barcode: '899777888000',
    name: 'Voucher Telkomsel 7GB/7hr Promo',
    sellingPrice: 27_500,
    stockToko: 0,
    stockQty: 5,
  };

  const telcoPrefixProduct = {
    ...baseProd,
    id: 'p-telko-prefix',
    sku: 'SKU-TELKO-01',
    barcode: '899111222333',
    name: 'Telkom Orbit Starter 10GB',
    brandName: 'Telkomsel',
    sellingPrice: 120_000,
  };

  const catalog = [
    ...manyTelkomselProducts,
    outOfStockVoucher,
    targetVoucher7Gb,
    telcoPrefixProduct,
  ];

  // 1. Uji "telko" -> seluruh produk Telkomsel / Telkom ditemukan lewat pagination bertahap (pageSize=15)
  const page1 = searchPosProductsPaged(catalog, 'telko', { offset: 0, limit: 15 });
  const page2 = searchPosProductsPaged(catalog, 'telko', { offset: 15, limit: 15 });
  const page3 = searchPosProductsPaged(catalog, 'telko', { offset: 30, limit: 15 });
  assert.equal(page1.items.length, 15);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.totalMatched, 31);
  // Produk dengan awalan "Telko..." harus menjadi prioritas teratas
  assert.equal(page1.items[0].id, 'p-telko-prefix');
  assert.equal(page2.items.length, 15);
  assert.equal(page2.hasMore, true);
  assert.equal(page3.items.length, 1);
  assert.equal(page3.hasMore, false);

  const allTelkoIds = new Set([
    ...page1.items.map((p) => p.id),
    ...page2.items.map((p) => p.id),
    ...page3.items.map((p) => p.id),
  ]);
  assert.equal(allTelkoIds.size, 31);
  // "Voucher Telkomsel 7GB/7hr" sebelumnya hilang saat limit=8; kini pasti ditemukan via pagination
  assert.equal(allTelkoIds.has('p-vcr-tsel-7gb-7hr'), true);

  // 2. Uji "telkomsel" (case-insensitive) -> menemukan semua produk Telkomsel melalui pagination
  const tselPage1 = searchPosProductsPaged(catalog, 'TELKOMSEL', { offset: 0, limit: 15 });
  const tselPage2 = searchPosProductsPaged(catalog, 'TELKOMSEL', { offset: 15, limit: 15 });
  const combinedTselIds = new Set([
    ...tselPage1.items.map((p) => p.id),
    ...tselPage2.items.map((p) => p.id),
  ]);
  assert.equal(tselPage1.totalMatched, 31); // termasuk brand Telkomsel pada Telkom Orbit
  assert.equal(combinedTselIds.has('p-vcr-tsel-7gb-7hr'), true);

  // 3. Uji "7gb" -> "Voucher Telkomsel 7GB/7hr" ditemukan langsung & stok tersedia di atas stok 0
  const res7gb = searchPosProductsPaged(catalog, '7gb', { offset: 0, limit: 15 });
  assert.equal(res7gb.items.some((p) => p.id === 'p-vcr-tsel-7gb-7hr'), true);
  const idxInStock = res7gb.items.findIndex((p) => p.id === 'p-vcr-tsel-7gb-7hr');
  const idxOutStock = res7gb.items.findIndex((p) => p.id === 'p-vcr-tsel-7gb-empty');
  assert.equal(idxInStock >= 0 && idxOutStock >= 0 && idxInStock < idxOutStock, true);

  // 4. Uji "7gb/7hr" -> cocok persis dan muncul paling atas (yang punya stok di atas yang kosong)
  const res7gb7hr = searchPosProductsPaged(catalog, '7gb/7hr', { offset: 0, limit: 15 });
  assert.equal(res7gb7hr.items[0]?.id, 'p-vcr-tsel-7gb-7hr');
  assert.equal(res7gb7hr.totalMatched, 2);

  // 5. Uji "telkomsel 7gb" dan urutan kata terbalik "7gb telkomsel" (multi-kata tidak berurutan, case-insensitive)
  const resMulti = searchPosProductsPaged(catalog, 'telkomsel 7gb', { offset: 0, limit: 15 });
  assert.equal(resMulti.items[0]?.id, 'p-vcr-tsel-7gb-7hr');
  const resReversed = searchPosProductsPaged(catalog, '7GB telkomsel', { offset: 0, limit: 15 });
  assert.equal(resReversed.items[0]?.id, 'p-vcr-tsel-7gb-7hr');
  const resPartialMulti = searchPosProductsPaged(catalog, '7hr telko', { offset: 0, limit: 15 });
  assert.equal(resPartialMulti.items[0]?.id, 'p-vcr-tsel-7gb-7hr');

  // 6. Uji Kode SKU lengkap & scanner barcode (Enter exact match + findPosProductsByQuery)
  const resSku = searchPosProductsPaged(catalog, 'vcr-tsel-7gb-7hr', { offset: 0, limit: 15 });
  assert.equal(resSku.items[0]?.id, 'p-vcr-tsel-7gb-7hr');
  assert.equal(findExactBarcodeOrSkuMatch(catalog, 'VCR-TSEL-7GB-7HR')?.id, 'p-vcr-tsel-7gb-7hr');
  assert.equal(findExactBarcodeOrSkuMatch(catalog, '899777888999')?.id, 'p-vcr-tsel-7gb-7hr');

  // 7. Uji pemilihan anchor token untuk query Supabase bertahap tanpa menarik semua produk
  assert.equal(pickAnchorSearchToken('telkomsel 7gb'), '7gb');
  assert.equal(pickAnchorSearchToken('7gb/7hr'), '7gb/7hr');
  assert.equal(pickAnchorSearchToken('telko'), 'telko');

  // 8. Verifikasi koneksi query bertahap di EmuraDataContext & komponen autocomplete di PosPage
  const ctxCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'context', 'EmuraDataContext.tsx'),
    'utf8'
  );
  assert.equal(ctxCode.includes('const searchPosProducts = useCallback'), true);
  assert.equal(ctxCode.includes('const lookupPosProductByExactCode = useCallback'), true);
  assert.equal(ctxCode.includes('.range(serverCursor, rangeEnd)'), true);

  const posPageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PosPage.tsx'),
    'utf8'
  );
  assert.equal(posPageCode.includes('POS_SEARCH_PAGE_SIZE'), true);
  assert.equal(posPageCode.includes('handleLoadMoreRowMatches'), true);
  assert.equal(posPageCode.includes('Muat lebih banyak'), true);
  assert.equal(posPageCode.includes('lookupPosProductByExactCode'), true);
});

test('Laporan Pendapatan Harian (Bagian 1): seluruh akun saldo digital tampil (terjual, tidak terjual, saldo 0, topup saja), pisah modal vs margin, dan cek saldo aktual non-destruktif', () => {
  const targetDate = '2026-12-10';
  const deposits = [
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-digi', code: 'DIGI', provider: 'Digipos', accountName: 'DIGIPOS', balance: 1_200_000, isActive: true },
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-dompul', code: 'DMP', provider: 'XL', accountName: 'Dompul/RITA', balance: 500_000, isActive: true },
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-zero', code: 'ZERO', provider: 'Bank', accountName: 'Bill Platina', balance: 0, isActive: true },
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-seabank', code: 'SEA', provider: 'SeaBank', accountName: 'SEABANK', balance: 250_000, isActive: true },
    { ...DEMO_DEPOSIT_ACCOUNTS[0], id: 'dep-shopee', code: 'SHP', provider: 'ShopeePay', accountName: 'SHOPEEPAY', balance: 300_000, isActive: true },
  ];

  const baseProd = DEMO_PRODUCTS[0];
  const products = [
    { ...baseProd, id: 'dig-1', sku: 'PULSA-50', name: 'Pulsa Telkomsel 50K', productType: 'SALDO_DIGITAL' as const, depositAccountId: 'dep-digi', purchasePrice: 48_500, sellingPrice: 52_000 },
  ];

  // Topup ke Dompul tanpa penjualan pada targetDate, plus topup setelah targetDate ke DIGIPOS
  const topups = [
    {
      id: 'top-1',
      topupNumber: 'TOP-001',
      depositAccountId: 'dep-dompul',
      depositAccountName: 'Dompul/RITA',
      cashAccountId: 'kas-1',
      cashAccountName: 'Kas Laci',
      nominal: 200_000,
      adminFee: 0,
      totalKasOut: 200_000,
      notes: 'Tambah saldo Dompul',
      createdBy: 'Owner',
      createdAt: '2026-12-10T03:00:00.000Z',
    },
    {
      id: 'top-after',
      topupNumber: 'TOP-002',
      depositAccountId: 'dep-digi',
      depositAccountName: 'DIGIPOS',
      cashAccountId: 'kas-1',
      cashAccountName: 'Kas Laci',
      nominal: 300_000,
      adminFee: 0,
      totalKasOut: 300_000,
      notes: 'Topup besoknya',
      createdBy: 'Owner',
      createdAt: '2026-12-11T04:00:00.000Z',
    },
  ];

  // Transfer antar saldo digital: SEABANK -> SHOPEEPAY 150.000 + admin 1.000 pada targetDate
  const depTransfers = [
    {
      id: 'dtr-1',
      transferNumber: 'DTR-001',
      transferDate: targetDate,
      fromDepositAccountId: 'dep-seabank',
      fromDepositAccountName: 'SEABANK',
      toDepositAccountId: 'dep-shopee',
      toDepositAccountName: 'SHOPEEPAY',
      amount: 150_000,
      adminFee: 1_000,
      totalFromOut: 151_000,
      notes: 'Isi ShopeePay dari SeaBank',
      createdBy: 'Master',
      createdAt: '2026-12-10T05:00:00.000Z',
    },
  ];

  // Penjualan DIGIPOS pada 2026-12-10 10:00 WIB (Shift PAGI):
  // Harga jual ke pelanggan Rp 52.000, modal saldo terpotong Rp 48.500 -> Saldo Terjual wajib Rp 48.500!
  const sales: SalesTransactionRecord[] = [
    {
      id: 'sale-dig-1',
      invoiceNumber: 'INV-DIG-1',
      saleDate: targetDate,
      createdAt: '2026-12-10T03:00:00.000Z', // 10:00 WIB
      cashierId: 'kasir-1',
      cashierName: 'Nayla',
      cashierUsername: 'nayla',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 52_000,
      discountTotal: 0,
      grandTotal: 52_000,
      cogsTotal: 48_500,
      cashAllocated: 52_000,
      qrisAllocated: 0,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [
        {
          id: 'sli-1',
          productId: 'dig-1',
          sku: 'PULSA-50',
          itemName: 'Pulsa Telkomsel 50K',
          productType: 'SALDO_DIGITAL',
          depositAccountId: 'dep-digi',
          purchasePrice: 48_500,
          qty: 1,
          unitPrice: 52_000,
          lineTotal: 52_000,
          depositOpeningBalance: 948_500,
          depositClosingBalance: 900_000,
        },
      ],
    },
  ];

  const depositChecks: DailyDepositCheckRecord[] = [
    {
      id: 'dc-1',
      recapDate: targetDate,
      shiftCode: 'ALL',
      cashierScope: 'ALL',
      depositAccountId: 'dep-digi',
      accountName: 'DIGIPOS',
      systemOpeningBalance: 948_500,
      systemInAmount: 0,
      systemSoldAmount: 48_500,
      systemAdjustmentAmount: 0,
      systemClosingBalance: 900_000,
      actualBalance: 895_000, // Kurang Rp 5.000
      varianceAmount: -5_000,
      status: 'KEKURANGAN',
      checkedByName: 'Nayla',
      updatedAt: '2026-12-10T12:00:00.000Z',
    },
    {
      id: 'dc-zero',
      recapDate: targetDate,
      shiftCode: 'ALL',
      cashierScope: 'ALL',
      depositAccountId: 'dep-zero',
      accountName: 'Bill Platina',
      systemOpeningBalance: 0,
      systemInAmount: 0,
      systemSoldAmount: 0,
      systemAdjustmentAmount: 0,
      systemClosingBalance: 0,
      actualBalance: 0, // Nol eksplisit harus SESUAI, bukan Belum Diisi
      varianceAmount: 0,
      status: 'SESUAI',
      checkedByName: 'Nayla',
      updatedAt: '2026-12-10T12:00:00.000Z',
    },
  ];

  const reportAll = buildDailyDigitalDepositReportRows({
    recapDate: targetDate,
    depositAccounts: deposits,
    products,
    salesTransactions: sales,
    depositTopups: topups,
    depositTransfers: depTransfers,
    depositChecks,
    activityFilter: 'ALL',
  });

  // Semua 5 akun tampil (termasuk tidak terjual & saldo 0 & topup saja)
  assert.equal(reportAll.allRows.length, 5);
  assert.equal(reportAll.filteredRows.length, 5);

  const rowDigi = reportAll.allRows.find((r) => r.depositAccountId === 'dep-digi');
  assert.ok(rowDigi);
  // Balance saat ini 1.200.000, dikurangi topup besok 300.000 -> Closing 2026-12-10 = 900.000
  // Terjual 48.500 (bukan 52.000 harga jual!) -> Opening 2026-12-10 = 948.500
  assert.equal(rowDigi.closingBalance, 900_000);
  assert.equal(rowDigi.soldAmount, 48_500);
  assert.equal(rowDigi.salesRevenue, 52_000);
  assert.equal(rowDigi.estimatedMargin, 3_500);
  assert.equal(rowDigi.openingBalance, 948_500);
  assert.equal(rowDigi.actualBalance, 895_000);
  assert.equal(rowDigi.varianceAmount, -5_000);
  assert.equal(rowDigi.status, 'KEKURANGAN');

  const rowDompul = reportAll.allRows.find((r) => r.depositAccountId === 'dep-dompul');
  assert.ok(rowDompul);
  assert.equal(rowDompul.openingBalance, 300_000);
  assert.equal(rowDompul.inAmount, 200_000);
  assert.equal(rowDompul.soldAmount, 0);
  assert.equal(rowDompul.closingBalance, 500_000);
  assert.equal(rowDompul.actualBalance, null);
  assert.equal(rowDompul.status, 'BELUM_DIPERIKSA');

  const rowZero = reportAll.allRows.find((r) => r.depositAccountId === 'dep-zero');
  assert.ok(rowZero);
  assert.equal(rowZero.openingBalance, 0);
  assert.equal(rowZero.closingBalance, 0);
  assert.equal(rowZero.actualBalance, 0);
  assert.equal(rowZero.status, 'SESUAI');

  const rowSea = reportAll.allRows.find((r) => r.depositAccountId === 'dep-seabank');
  const rowShopee = reportAll.allRows.find((r) => r.depositAccountId === 'dep-shopee');
  assert.ok(rowSea && rowShopee);
  assert.equal(rowSea.adjustmentAmount, 0);
  assert.equal(rowSea.openingBalance, 250_000);
  assert.equal(rowSea.inAmount, 0);
  assert.equal(rowSea.soldAmount, 0);
  assert.equal(rowSea.closingBalance, 250_000);
  assert.equal(rowShopee.inAmount, 150_000);
  assert.equal(rowShopee.openingBalance, 150_000);
  assert.equal(rowShopee.closingBalance, 300_000);

  // Filter Terjual / Tidak Terjual & Pencarian
  const onlySold = buildDailyDigitalDepositReportRows({
    recapDate: targetDate,
    depositAccounts: deposits,
    products,
    salesTransactions: sales,
    depositTopups: topups,
    depositTransfers: depTransfers,
    activityFilter: 'TERJUAL',
  });
  assert.equal(onlySold.filteredRows.length, 1);
  assert.equal(onlySold.filteredRows[0].depositAccountId, 'dep-digi');

  const onlyUnsold = buildDailyDigitalDepositReportRows({
    recapDate: targetDate,
    depositAccounts: deposits,
    products,
    salesTransactions: sales,
    depositTopups: topups,
    depositTransfers: depTransfers,
    activityFilter: 'TIDAK_TERJUAL',
    searchQuery: 'platina',
  });
  assert.equal(onlyUnsold.filteredRows.length, 1);
  assert.equal(onlyUnsold.filteredRows[0].depositAccountId, 'dep-zero');

  // Validasi input negatif ditolak, kosong = null, nol diizinkan
  assert.deepEqual(parseOptionalNonNegativeInput(''), { valid: true, value: null });
  assert.deepEqual(parseOptionalNonNegativeInput('0'), { valid: true, value: 0 });
  assert.equal(parseOptionalNonNegativeInput('-500').valid, false);
});

test('Laporan Pendapatan Harian (Bagian 2): seluruh barang fisik, mutasi beli/transfer/opname/hadiah, multi-satuan tidak dicampur, & pagination >100 SKU', () => {
  const targetDate = '2026-12-10';
  const baseProd = DEMO_PRODUCTS[0];
  const pA = {
    ...baseProd,
    id: 'phy-a',
    sku: 'VCR-TSEL-7GB',
    barcode: '899000111',
    name: 'Voucher Telkomsel 7GB/7hr',
    productType: 'FISIK' as const,
    unitName: 'PCS',
    stockToko: 18,
    stockGudang: 20,
    stockQty: 38,
    isActive: true,
  };
  const pB = {
    ...baseProd,
    id: 'phy-b',
    sku: 'KRT-BOX-01',
    barcode: '899000222',
    name: 'Kartu Perdana Paket',
    productType: 'FISIK' as const,
    unitName: 'BOX',
    stockToko: 4,
    stockGudang: 10,
    stockQty: 14,
    isActive: true,
  };
  const extraCatalog = Array.from({ length: 123 }, (_, i) => ({
    ...baseProd,
    id: `phy-extra-${i + 1}`,
    sku: `SKU-EX-${String(i + 1).padStart(3, '0')}`,
    barcode: `888000${String(i + 1).padStart(3, '0')}`,
    name: `Produk Fisik Katalog ${i + 1}`,
    productType: 'FISIK' as const,
    unitName: i % 2 === 0 ? 'PCS' : 'PACK',
    stockToko: 0,
    stockGudang: 0,
    stockQty: 0,
    isActive: true,
  }));

  const allProducts = [pA, pB, ...extraCatalog];

  // Pembelian ke TOKO (pA +5 pcs) dan ke GUDANG (pB +2 box) pada targetDate
  const purchases = [
    {
      id: 'pur-toko',
      invoiceNumber: 'PB-01',
      supplierInvoiceNo: 'SUP-01',
      purchaseDate: targetDate,
      supplierId: 'sup-1',
      supplierName: 'Supplier A',
      targetLocation: 'TOKO' as const,
      paymentMethod: 'TUNAI_KAS' as const,
      cashAccountId: 'kas-1',
      cashAccountName: 'Kas Laci',
      paymentStatus: 'LUNAS' as const,
      subtotal: 100_000,
      otherCost: 0,
      grandTotal: 100_000,
      paidAmount: 100_000,
      remainingDebt: 0,
      notes: '',
      createdBy: 'Admin',
      createdAt: '2026-12-10T02:00:00.000Z',
      items: [
        {
          id: 'pi-1',
          productId: 'phy-a',
          sku: pA.sku,
          itemName: pA.name,
          categoryCode: 'VCR',
          qty: 5,
          unitCost: 20_000,
          lineTotal: 100_000,
        },
      ],
    },
    {
      id: 'pur-gudang',
      invoiceNumber: 'PB-02',
      supplierInvoiceNo: 'SUP-02',
      purchaseDate: targetDate,
      supplierId: 'sup-1',
      supplierName: 'Supplier A',
      targetLocation: 'GUDANG' as const,
      paymentMethod: 'TUNAI_KAS' as const,
      cashAccountId: 'kas-1',
      cashAccountName: 'Kas Laci',
      paymentStatus: 'LUNAS' as const,
      subtotal: 200_000,
      otherCost: 0,
      grandTotal: 200_000,
      paidAmount: 200_000,
      remainingDebt: 0,
      notes: '',
      createdBy: 'Admin',
      createdAt: '2026-12-10T02:30:00.000Z',
      items: [
        {
          id: 'pi-2',
          productId: 'phy-b',
          sku: pB.sku,
          itemName: pB.name,
          categoryCode: 'KRT',
          qty: 2,
          unitCost: 100_000,
          lineTotal: 200_000,
        },
      ],
    },
  ];

  // Transfer Gudang -> Toko (+3 pcs pA), Opname Toko (-1 pcs pA)
  const stockTransfers = [
    {
      id: 'trf-1',
      transferNumber: 'TRF-1',
      transferDate: targetDate,
      fromLocation: 'GUDANG' as const,
      toLocation: 'TOKO' as const,
      notes: '',
      createdBy: 'Gudang',
      totalQty: 3,
      createdAt: '2026-12-10T03:00:00.000Z',
      items: [{ id: 'ti-1', productId: 'phy-a', sku: pA.sku, itemName: pA.name, qty: 3 }],
    },
  ];

  const stockAdjustments = [
    {
      id: 'adj-1',
      adjustmentNumber: 'OPN-1',
      adjustmentDate: targetDate,
      location: 'TOKO' as const,
      notes: 'Rusak 1',
      totalPlusQty: 0,
      totalMinusQty: 1,
      netValueDelta: -20_000,
      createdBy: 'Admin',
      createdAt: '2026-12-10T04:00:00.000Z',
      items: [
        {
          id: 'ai-1',
          productId: 'phy-a',
          sku: pA.sku,
          itemName: pA.name,
          location: 'TOKO' as const,
          systemQty: 19,
          actualQty: 18,
          diffQty: -1,
          unitCost: 20_000,
          valueDelta: -20_000,
          reason: 'Rusak',
        },
      ],
    },
  ];

  // Terjual 4 pcs pA pada targetDate
  const sales: SalesTransactionRecord[] = [
    {
      id: 'sale-phy-1',
      invoiceNumber: 'INV-PHY-1',
      saleDate: targetDate,
      createdAt: '2026-12-10T08:00:00.000Z', // 15:00 WIB (SIANG)
      cashierId: 'kasir-1',
      cashierName: 'Nayla',
      cashierUsername: 'nayla',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 120_000,
      discountTotal: 0,
      grandTotal: 120_000,
      cogsTotal: 80_000,
      cashAllocated: 120_000,
      qrisAllocated: 0,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [
        {
          id: 'sli-phy-1',
          productId: 'phy-a',
          sku: pA.sku,
          itemName: pA.name,
          productType: 'FISIK',
          purchasePrice: 20_000,
          qty: 4,
          unitPrice: 30_000,
          lineTotal: 120_000,
        },
      ],
    },
  ];

  const stockChecks: DailyStockCheckRecord[] = [
    {
      id: 'sc-1',
      recapDate: targetDate,
      shiftCode: 'ALL',
      cashierScope: 'ALL',
      productId: 'phy-a',
      sku: pA.sku,
      itemName: pA.name,
      unitName: 'PCS',
      systemOpeningQty: 15,
      systemPurchasedQty: 5,
      systemSoldQty: 4,
      systemAdjustmentQty: 2,
      systemClosingQty: 18,
      actualQty: 17, // kurang 1
      varianceQty: -1,
      status: 'KEKURANGAN',
      checkedByName: 'Nayla',
      updatedAt: '2026-12-10T11:00:00.000Z',
    },
  ];

  const page1 = buildDailyPhysicalStockReportRows({
    recapDate: targetDate,
    products: allProducts,
    salesTransactions: sales,
    purchases,
    stockTransfers,
    stockAdjustments,
    stockChecks,
    page: 1,
    pageSize: 20,
  });

  // 125 barang fisik, 7 halaman
  assert.equal(page1.allRows.length, 125);
  assert.equal(page1.pagedRows.length, 20);
  assert.equal(page1.totalPages, 7);

  const page7 = buildDailyPhysicalStockReportRows({
    recapDate: targetDate,
    products: allProducts,
    salesTransactions: sales,
    purchases,
    stockTransfers,
    stockAdjustments,
    stockChecks,
    page: 7,
    pageSize: 20,
  });
  assert.equal(page7.pagedRows.length, 5);

  // Cek pA: Closing=18, Beli Toko=5, Terjual=4, Adj=(+3 - 1)=+2 -> Opening = 18 - (5 - 4 + 2) = 15
  const rowA = page1.allRows.find((r) => r.productId === 'phy-a');
  assert.ok(rowA);
  assert.equal(rowA.openingQty, 15);
  assert.equal(rowA.purchasedQty, 5);
  assert.equal(rowA.soldQty, 4);
  assert.equal(rowA.adjustmentQty, 2);
  assert.equal(rowA.closingQty, 18);
  assert.equal(rowA.actualQty, 17);
  assert.equal(rowA.varianceQty, -1);
  assert.equal(rowA.status, 'KEKURANGAN');

  // Cek pB: Beli ke Gudang TIDAK menaikkan purchasedQty Toko (tetap 0) dan ada catatan Gudang
  const rowB = page1.allRows.find((r) => r.productId === 'phy-b');
  assert.ok(rowB);
  assert.equal(rowB.purchasedQty, 0);
  assert.equal(rowB.gudangPurchasedQty, 2);
  assert.equal(rowB.closingQty, 4);
  assert.equal(rowB.actualQty, null);
  assert.equal(rowB.status, 'BELUM_DIPERIKSA');

  // Ringkasan satuan terpisah (BOX, PACK, PCS tidak digabung menjadi satu angka)
  assert.equal(page1.unitSummaries.map((u) => u.unitName).join(','), 'BOX,PACK,PCS');
  const boxSummary = page1.unitSummaries.find((u) => u.unitName === 'BOX');
  const pcsSummary = page1.unitSummaries.find((u) => u.unitName === 'PCS');
  assert.equal(boxSummary?.totalClosing, 4);
  assert.equal(pcsSummary?.totalSold, 4);

  // Pencarian multi-kata tidak berurutan (nama, SKU, barcode)
  const searchUnordered = buildDailyPhysicalStockReportRows({
    recapDate: targetDate,
    products: allProducts,
    salesTransactions: sales,
    purchases,
    stockTransfers,
    stockAdjustments,
    searchQuery: '7hr telkomsel',
  });
  assert.equal(searchUnordered.filteredRows.length, 1);
  assert.equal(searchUnordered.filteredRows[0].productId, 'phy-a');

  const searchByBarcode = buildDailyPhysicalStockReportRows({
    recapDate: targetDate,
    products: allProducts,
    salesTransactions: sales,
    purchases,
    stockTransfers,
    stockAdjustments,
    searchQuery: '899000222',
  });
  assert.equal(searchByBarcode.filteredRows.length, 1);
  assert.equal(searchByBarcode.filteredRows[0].productId, 'phy-b');
});

test('Laporan Pendapatan Harian (Bagian 3 & 4): Biaya Pengeluaran soft-delete tanpa double count, split bayar campuran laci tunai saja, shift filter, & selisih kas', () => {
  const targetDate = '2026-12-10';
  const cashAccounts = [
    { id: 'kas-tunai', code: 'KAS-1', name: 'Kas Laci Toko', type: 'TUNAI' as const, balance: 1_000_000, isActive: true },
    { id: 'kas-bca', code: 'BCA-1', name: 'Bank BCA', type: 'BANK' as const, balance: 2_000_000, isActive: true },
  ];

  // Bagian 3: Biaya Pengeluaran
  const dailyCashExpenses: DailyCashExpenseRecord[] = [
    {
      id: 'dce-1',
      recapDate: targetDate,
      shiftCode: 'SHIFT_1',
      cashierId: 'kasir-1',
      cashierName: 'Nayla',
      cashAccountId: 'kas-tunai',
      description: 'Beli kertas struk',
      amount: 25_000,
      paymentMethod: 'TUNAI',
      linkedExpenseId: 'exp-linked-1',
      idempotencyKey: 'k-1',
      isDeleted: false,
      createdBy: 'kasir-1',
      createdByName: 'Nayla',
      createdAt: '2026-12-10T03:00:00.000Z',
    },
    {
      id: 'dce-2-deleted',
      recapDate: targetDate,
      shiftCode: 'SHIFT_1',
      cashierId: 'kasir-1',
      cashierName: 'Nayla',
      cashAccountId: 'kas-tunai',
      description: 'Salah input parkir',
      amount: 10_000,
      paymentMethod: 'TUNAI',
      linkedExpenseId: null,
      idempotencyKey: 'k-2',
      isDeleted: true,
      deletedAt: '2026-12-10T03:30:00.000Z',
      deletedByName: 'Nayla',
      deleteReason: 'Salah nominal',
      createdBy: 'kasir-1',
      createdByName: 'Nayla',
      createdAt: '2026-12-10T03:10:00.000Z',
    },
  ];

  const expenses = [
    // Linked ke dce-1 -> wajib terdeduplikasi (tidak dihitung 2x!)
    {
      id: 'exp-linked-1',
      expenseCode: 'BOP-01',
      entryType: 'OPERASIONAL' as const,
      description: 'Beli kertas struk',
      cashAccountId: 'kas-tunai',
      cashAccountName: 'Kas Laci Toko',
      amount: 25_000,
      entryDate: targetDate,
      createdBy: 'Nayla',
      createdAt: '2026-12-10T03:00:00.000Z',
    },
    // Pengeluaran dari modul Akuntansi (tidak terkait dce) via BANK -> tidak masuk tunai laci
    {
      id: 'exp-bank-1',
      expenseCode: 'BOP-02',
      entryType: 'OPERASIONAL' as const,
      description: 'Bayar internet bank',
      cashAccountId: 'kas-bca',
      cashAccountName: 'Bank BCA',
      amount: 200_000,
      entryDate: targetDate,
      createdBy: 'Admin',
      createdAt: '2026-12-10T04:00:00.000Z',
    },
  ];

  const expReport = buildDailyOperationalExpenses({
    recapDate: targetDate,
    shiftCode: 'SHIFT_1',
    cashierId: 'kasir-1',
    cashierName: 'Nayla',
    dailyCashExpenses,
    expenses,
    cashAccounts,
  });

  assert.equal(expReport.activeRows.length, 1);
  assert.equal(expReport.cancelledRows.length, 1);
  assert.equal(expReport.totalCashExpenses, 25_000);

  // Bagian 4: Penjualan tunai + campuran (QRIS/Transfer/Piutang dikecualikan dari laci)
  const sales: SalesTransactionRecord[] = [
    // Shift 1 (09:30 WIB): Tunai 60.000 + QRIS 40.000
    {
      id: 's-shift1-1',
      invoiceNumber: 'INV-P1',
      saleDate: targetDate,
      createdAt: '2026-12-10T02:30:00.000Z',
      cashierId: 'kasir-1',
      cashierName: 'Nayla',
      cashierUsername: 'nayla',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 100_000,
      discountTotal: 0,
      grandTotal: 100_000,
      cogsTotal: 80_000,
      cashAllocated: 60_000,
      qrisAllocated: 40_000,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [],
    },
    // Shift 2 (17:00 WIB): Transfer 150.000 (tunai 0) -> tidak masuk Shift 1 & tidak masuk kas laci
    {
      id: 's-shift2-1',
      invoiceNumber: 'INV-S1',
      saleDate: targetDate,
      createdAt: '2026-12-10T10:00:00.000Z',
      cashierId: 'kasir-1',
      cashierName: 'Nayla',
      cashierUsername: 'nayla',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 150_000,
      discountTotal: 0,
      grandTotal: 150_000,
      cogsTotal: 120_000,
      cashAllocated: 0,
      qrisAllocated: 0,
      transferAllocated: 150_000,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: 'Bank BCA',
      items: [],
    },
  ];

  assert.equal(resolveSaleShiftCode(sales[0]), 'SHIFT_1');
  assert.equal(resolveSaleShiftCode(sales[1]), 'SHIFT_2');

  // Saat Uang Tunai Aktual kosong (null) -> status BELUM_DIPERIKSA
  const reconUnchecked = buildDailyDrawerReconciliation({
    recapDate: targetDate,
    cashierId: 'kasir-1',
    shiftCode: 'SHIFT_1',
    openingDrawerCash: 100_000,
    otherCashMutation: 0,
    actualDrawerCash: null,
    salesTransactions: sales,
    cashExpensesTotal: expReport.totalCashExpenses,
  });
  // Expected = 100.000 (awal) + 60.000 (tunai) - 25.000 (biaya) = 135.000
  assert.equal(reconUnchecked.cashSalesTotal, 60_000);
  assert.equal(reconUnchecked.qrisSalesTotal, 40_000);
  assert.equal(reconUnchecked.expectedDrawerCash, 135_000);
  assert.equal(reconUnchecked.status, 'BELUM_DIPERIKSA');
  assert.equal(reconUnchecked.drawerVariance, null);

  // Saat Uang Tunai Aktual = 130.000 -> Kurang 5.000 (Actual - Expected = -5000; legacyVariance = +5000)
  const reconKurang = buildDailyDrawerReconciliation({
    recapDate: targetDate,
    cashierId: 'kasir-1',
    shiftCode: 'SHIFT_1',
    openingDrawerCash: 100_000,
    otherCashMutation: 0,
    actualDrawerCash: 130_000,
    salesTransactions: sales,
    cashExpensesTotal: expReport.totalCashExpenses,
  });
  assert.equal(reconKurang.status, 'KURANG');
  assert.equal(reconKurang.drawerVariance, -5_000);
  assert.equal(reconKurang.legacyStatus, 'KURANG');
  assert.equal(reconKurang.legacyVarianceAmount, 5_000);

  // Saat Uang Tunai Aktual = 0 pada ekspektasi > 0 -> valid, bukan null
  const reconZero = buildDailyDrawerReconciliation({
    recapDate: targetDate,
    cashierId: 'kasir-1',
    shiftCode: 'SHIFT_1',
    openingDrawerCash: 100_000,
    otherCashMutation: 0,
    actualDrawerCash: 0,
    salesTransactions: sales,
    cashExpensesTotal: expReport.totalCashExpenses,
  });
  assert.equal(reconZero.actualDrawerCash, 0);
  assert.equal(reconZero.status, 'KURANG');
  assert.equal(reconZero.drawerVariance, -135_000);
});

test('SQL Migrasi 0021 & UI RekapHarianPage Sistem Tab: default Laporan Saldo, tab Laporan Barang penuh, tanpa 2 kolom & tanpa filter aktivitas', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase',
    'migrations',
    '0021_daily_operational_report.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.equal(sql.includes("'version', '0021'"), true);
  assert.equal(sql.includes("'daily_operational_report_ready', TRUE"), true);
  assert.equal(sql.includes('CREATE TABLE IF NOT EXISTS public.daily_deposit_checks'), true);
  assert.equal(sql.includes('CREATE TABLE IF NOT EXISTS public.daily_stock_checks'), true);
  assert.equal(sql.includes('CREATE TABLE IF NOT EXISTS public.daily_cash_expenses'), true);
  assert.equal(sql.includes('emura_get_daily_operational_movements'), true);
  assert.equal(sql.includes('emura_upsert_daily_deposit_check'), true);
  assert.equal(sql.includes('emura_upsert_daily_stock_check'), true);
  assert.equal(sql.includes('emura_add_daily_cash_expense'), true);
  assert.equal(sql.includes('emura_cancel_daily_cash_expense'), true);
  assert.equal(sql.includes('emura_save_daily_cashier_recap_v2'), true);
  assert.equal(sql.includes('emura_is_recap_shift_closed'), true);
  assert.equal(sql.includes("v_role <> 'MASTER' AND public.emura_is_recap_shift_closed"), true);
  assert.equal(sql.includes('DELETE FROM public.daily_deposit_checks'), true);
  assert.equal(sql.includes('DELETE FROM public.daily_stock_checks'), true);
  assert.equal(sql.includes('DELETE FROM public.daily_cash_expenses'), true);

  const pageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'RekapHarianPage.tsx'),
    'utf8'
  );
  // Judul, deskripsi, dan filter utama tetap utuh
  assert.equal(pageCode.includes('Laporan Pendapatan Harian'), true);
  assert.equal(
    pageCode.includes(
      'Laporan saldo digital, penjualan barang fisik, biaya pengeluaran, dan pemeriksaan kas harian berdasarkan tanggal serta shift kasir.'
    ),
    true
  );
  assert.equal(pageCode.includes('Tanggal Rekap'), true);
  assert.equal(pageCode.includes('Kasir Aktif'), true);
  assert.equal(pageCode.includes('Shift Operasional'), true);
  assert.equal(pageCode.includes('Segarkan'), true);

  // Tata letak dua kolom berdampingan dihapus, diganti sistem Tab penuh aksesibel
  assert.equal(pageCode.includes('lg:grid-cols-2'), false);
  assert.equal(pageCode.includes("useState<DailyReportTab>('SALDO')"), true);
  assert.equal(pageCode.includes('role="tablist"'), true);
  assert.equal(pageCode.includes('role="tab"'), true);
  assert.equal(pageCode.includes('role="tabpanel"'), true);
  assert.equal(pageCode.includes('Laporan Saldo'), true);
  assert.equal(pageCode.includes('Laporan Barang'), true);
  assert.equal(pageCode.includes("activeTab === 'SALDO'"), true);
  assert.equal(pageCode.includes("activeTab === 'BARANG'"), true);
  assert.equal(pageCode.includes('handleTabKeyDown'), true);
  assert.equal(pageCode.includes('lg:min-w-0'), true);
  assert.equal(pageCode.includes('overflow-x-auto'), true);

  // Filter aktivitas Semua / Terjual / Tidak Terjual dihapus dari kedua panel
  assert.equal(pageCode.includes('depFilter'), false);
  assert.equal(pageCode.includes('physFilter'), false);
  assert.equal(pageCode.includes('TIDAK_TERJUAL'), false);
  assert.equal(pageCode.includes('OperationalActivityFilter'), false);

  // Pencarian independen & pelindungan draft belum disimpan saat pindah tab / ganti filter
  assert.equal(pageCode.includes('depSearch'), true);
  assert.equal(pageCode.includes('physSearch'), true);
  assert.equal(pageCode.includes('depDrafts'), true);
  assert.equal(pageCode.includes('physDrafts'), true);
  assert.equal(pageCode.includes('beforeunload'), true);
  assert.equal(pageCode.includes('pendingScopeChange'), true);

  // Bagian 1, 2, 3, 4 lengkap & tetap tersedia di bawah area tab
  assert.equal(pageCode.includes('1. Laporan Penjualan Saldo Digital'), true);
  assert.equal(pageCode.includes('2. Laporan Penjualan Barang Fisik'), true);
  assert.equal(pageCode.includes('3. Biaya Pengeluaran'), true);
  assert.equal(pageCode.includes('4. Jumlah Uang di Laci'), true);
  assert.equal(pageCode.includes('Total Biaya Pengeluaran:'), true);
  assert.equal(pageCode.includes('Simpan Rekap'), true);
});

test('Pemisahan Menu Mutasi Stok (Gudang -> Toko): Draft, Proses, Edit, Batal Soft-Cancel, Idempotensi, 0-Stock Block, & KPI', () => {
  const products = [
    {
      ...DEMO_PRODUCTS[0],
      id: 'p-gdg-1',
      sku: 'PRD-001',
      name: 'Kartu Perdana Telkomsel 3GB',
      productType: 'FISIK' as const,
      stockGudang: 25,
      stockToko: 5,
      stockQty: 30,
      purchasePrice: 12_000,
      isActive: true,
    },
    {
      ...DEMO_PRODUCTS[0],
      id: 'p-gdg-zero',
      sku: 'PRD-002',
      name: 'Voucher XL 10GB',
      productType: 'FISIK' as const,
      stockGudang: 0,
      stockToko: 10,
      stockQty: 10,
      purchasePrice: 20_000,
      isActive: true,
    },
  ];

  // Pencarian mutasi menampilkan produk stok 0 agar kasir/gudang jelas melihat stoknya 0 (bukan hilang misterius)
  const searchZero = filterAndSortPhysicalProductsForMutasi(products, 'voucher xl');
  assert.equal(searchZero.length, 1);
  assert.equal(searchZero[0].id, 'p-gdg-zero');
  assert.equal(resolveProductStocks(searchZero[0]).stockGudang, 0);

  // Format penomoran MTS-YYYYMMDD-XXXX
  const docNo1 = getNextStockTransferNumber([], '2026-12-12');
  assert.equal(docNo1, 'MTS-20261212-0001');

  // Simpan sebagai DRAFT -> TIDAK mengubah stok Gudang ataupun Toko
  const draftRes = saveOrUpdateMutasiDraftLocal({
    transferDate: '2026-12-12',
    notes: 'Persiapan display pagi',
    items: [{ productId: 'p-gdg-1', qty: 10 }],
    products,
    transfers: [],
    actorName: 'Staf Gudang',
    actorUsername: 'gudang1',
    actorRole: 'GUDANG',
    idempotencyKey: 'idem-mut-1',
  });
  assert.equal(draftRes.ok, true);
  if (!draftRes.ok) return;
  assert.equal(draftRes.record.transferNumber, 'MTS-20261212-0001');
  assert.equal(draftRes.record.status, 'DRAFT');
  assert.equal(draftRes.record.fromLocation, 'GUDANG');
  assert.equal(draftRes.record.toLocation, 'TOKO');

  // Duplikat idempotencyKey tidak menggandakan dokumen
  const dupDraft = saveOrUpdateMutasiDraftLocal({
    transferDate: '2026-12-12',
    notes: 'Klik dobel',
    items: [{ productId: 'p-gdg-1', qty: 10 }],
    products,
    transfers: draftRes.transfers,
    actorName: 'Staf Gudang',
    idempotencyKey: 'idem-mut-1',
  });
  assert.equal(dupDraft.ok, true);
  if (!dupDraft.ok) return;
  assert.equal(dupDraft.transfers.length, 1);

  // Blokir jika barang Gudang berstok 0 dicoba diproses
  const zeroBlock = processStockTransferLocal({
    transferDate: '2026-12-12',
    items: [{ productId: 'p-gdg-zero', qty: 2 }],
    products,
    transfers: draftRes.transfers,
    actorName: 'Staf Gudang',
  });
  assert.equal(zeroBlock.ok, false);

  // Proses Draft -> Stok Gudang 25->15, Stok Toko 5->15, snapshot before/after lengkap
  const procRes = processStockTransferLocal({
    transferId: draftRes.record.id,
    products,
    transfers: draftRes.transfers,
    actorName: 'Staf Gudang',
    actorUsername: 'gudang1',
    actorRole: 'GUDANG',
  });
  assert.equal(procRes.ok, true);
  if (!procRes.ok) return;
  assert.equal(procRes.record.status, 'DIPROSES');
  assert.equal(procRes.products[0].stockGudang, 15);
  assert.equal(procRes.products[0].stockToko, 15);
  assert.equal(procRes.record.items[0].beforeGudang, 25);
  assert.equal(procRes.record.items[0].afterGudang, 15);
  assert.equal(procRes.record.items[0].beforeToko, 5);
  assert.equal(procRes.record.items[0].afterToko, 15);

  // Idempotensi proses ulang dokumen DIPROSES tidak memotong stok dua kali
  const reProc = processStockTransferLocal({
    transferId: procRes.record.id,
    products: procRes.products,
    transfers: procRes.transfers,
    actorName: 'Staf Gudang',
  });
  assert.equal(reProc.ok, true);
  if (!reProc.ok) return;
  assert.equal(reProc.products[0].stockGudang, 15);
  assert.equal(reProc.products[0].stockToko, 15);

  // Edit dokumen DIPROSES: ubah qty 10 -> 14 (delta +4): Gudang 15->11, Toko 15->19
  const editRes = updateStockTransferLocal({
    transferId: procRes.record.id,
    transferDate: '2026-12-12',
    notes: 'Revisi tambah 4 pcs',
    items: [{ productId: 'p-gdg-1', qty: 14 }],
    products: procRes.products,
    transfers: procRes.transfers,
    actorName: 'Admin',
  });
  assert.equal(editRes.ok, true);
  if (!editRes.ok) return;
  assert.equal(editRes.products[0].stockGudang, 11);
  assert.equal(editRes.products[0].stockToko, 19);

  // Edit blokir jika mengurangi stok Toko lebih kecil dari stok terjual
  const soldProducts = editRes.products.map((p, idx) =>
    idx === 0 ? { ...p, stockToko: 2, stockQty: (p.stockGudang ?? 0) + 2 } : p
  );
  const editBlocked = updateStockTransferLocal({
    transferId: editRes.record.id,
    transferDate: '2026-12-12',
    items: [{ productId: 'p-gdg-1', qty: 5 }],
    products: soldProducts,
    transfers: editRes.transfers,
    actorName: 'Admin',
  });
  assert.equal(editBlocked.ok, false);

  // Batalkan mutasi DIPROSES -> stok kembali Toko 19->5, Gudang 11->25, status DIBATALKAN
  const cancelRes = cancelStockTransferLocal({
    transferId: editRes.record.id,
    reason: 'Salah pilih barang',
    products: editRes.products,
    transfers: editRes.transfers,
    actorName: 'Admin',
  });
  assert.equal(cancelRes.ok, true);
  if (!cancelRes.ok) return;
  assert.equal(cancelRes.record.status, 'DIBATALKAN');
  assert.equal(cancelRes.products[0].stockGudang, 25);
  assert.equal(cancelRes.products[0].stockToko, 5);

  // KPI Mutasi hanya menghitung dokumen DIPROSES, bukan DRAFT/DIBATALKAN
  const kpi = computeMutasiKpiSummary(cancelRes.transfers, cancelRes.products);
  assert.equal(kpi.validDocumentCount, 0);
  assert.equal(kpi.cancelledDocumentCount, 1);
  assert.equal(kpi.totalMutatedUnits, 0);
  assert.equal(kpi.totalGudangStock, 25);
});

test('Pemisahan Menu Stok Opname (Gudang vs Toko Terpisah): Null Belum Diperiksa vs 0, Konflik Stok, GL, Pembatalan, & RBAC', () => {
  // RBAC: Gudang/Admin/Owner/Master/Kasir (draft toko) bisa akses opname; Kasir tidak bisa mutasi/approve/proses; Keuangan diblokir opname & mutasi
  assert.equal(resolveEffectiveModuleAccess('GUDANG', 'mutasi', null), true);
  assert.equal(resolveEffectiveModuleAccess('GUDANG', 'stok_opname', null), true);
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'mutasi', null), false);
  assert.equal(resolveEffectiveModuleAccess('KASIR', 'stok_opname', null), true);
  assert.equal(resolveEffectiveModuleAccess('KEUANGAN', 'stok_opname', null), false);
  assert.equal(resolveEffectiveModuleAccess('KEUANGAN', 'saldo_digital', null), true);
  assert.equal(resolveEffectiveModuleAccess('GUDANG', 'saldo_digital', null), false);

  assert.equal(canApproveStockOpname('KASIR'), false);
  assert.equal(canProcessStockOpname('KASIR'), false);
  assert.equal(canApproveStockOpname('GUDANG'), false);
  assert.equal(canProcessStockOpname('GUDANG'), false);
  assert.equal(canApproveStockOpname('ADMIN'), true);
  assert.equal(canProcessStockOpname('OWNER'), true);
  assert.equal(canCancelProcessedStockOpname('MASTER'), true);
  assert.equal(canCancelProcessedStockOpname('GUDANG'), false);

  // Format penomoran OPN-YYYYMMDD-XXXX
  assert.equal(getNextStockAdjustmentNumber([], '2026-12-12'), 'OPN-20261212-0001');

  const products = [
    {
      ...DEMO_PRODUCTS[0],
      id: 'opn-p1',
      sku: 'ACC-01',
      name: 'Adapter 20W',
      productType: 'FISIK' as const,
      stockGudang: 12,
      stockToko: 4,
      stockQty: 16,
      purchasePrice: 50_000,
      isActive: true,
    },
    {
      ...DEMO_PRODUCTS[0],
      id: 'opn-p2',
      sku: 'ACC-02',
      name: 'Headset Kabel',
      productType: 'FISIK' as const,
      stockGudang: 8,
      stockToko: 3,
      stockQty: 11,
      purchasePrice: 30_000,
      isActive: true,
    },
  ];

  // Null actualQty -> BELUM_DIPERIKSA; 0 actualQty -> KEKURANGAN (bukan null)
  assert.equal(resolveOpnameItemStatusCheck(4, null), 'BELUM_DIPERIKSA');
  assert.equal(resolveOpnameItemStatusCheck(4, 0), 'KEKURANGAN');
  assert.equal(resolveOpnameItemStatusCheck(4, 4), 'SESUAI');
  assert.equal(resolveOpnameItemStatusCheck(4, 6), 'KELEBIHAN');

  // Draft Opname pada lokasi TOKO (tidak menjumlahkan Gudang 12):
  // opn-p1 actual = 6 (Lebih +2), opn-p2 actual = null (Belum Diperiksa)
  const draftOpn = saveOrUpdateOpnameDraftLocal({
    adjustmentDate: '2026-12-12',
    location: 'TOKO',
    notes: 'Opname rak aksesoris Toko',
    items: [
      { productId: 'opn-p1', actualQty: 6, reason: 'Barang retur display' },
      { productId: 'opn-p2', actualQty: null, reason: '' },
    ],
    products,
    adjustments: [],
    actorName: 'Staf Gudang',
    actorRole: 'GUDANG',
  });
  assert.equal(draftOpn.ok, true);
  if (!draftOpn.ok) return;
  assert.equal(draftOpn.record.status, 'DRAFT');
  assert.equal(draftOpn.record.items[0].systemQty, 4); // Stok TOKO saja, bukan 16
  assert.equal(draftOpn.record.items[0].actualQty, 6);
  assert.equal(draftOpn.record.items[0].diffQty, 2);
  assert.equal(draftOpn.record.items[0].statusCheck, 'KELEBIHAN');
  assert.equal(draftOpn.record.items[1].actualQty, null);
  assert.equal(draftOpn.record.items[1].statusCheck, 'BELUM_DIPERIKSA');

  // Proteksi konflik stok berubah saat stok Toko berubah sebelum diproses
  const changedProducts = products.map((p) =>
    p.id === 'opn-p1' ? { ...p, stockToko: 3, stockQty: 15 } : p
  );
  const conflicts = detectOpnameStaleStockConflicts({
    location: 'TOKO',
    items: draftOpn.record.items,
    products: changedProducts,
  });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].snapshotSystemQty, 4);
  assert.equal(conflicts[0].liveSystemQty, 3);

  const blockedByConflict = processStockAdjustmentLocal({
    adjustmentId: draftOpn.record.id,
    products: changedProducts,
    adjustments: draftOpn.adjustments,
    journalEntries: [],
    actorName: 'Admin',
  });
  assert.equal(blockedByConflict.ok, false);

  // Proses pada stok sinkron (4) -> stok Toko naik 4->6, stok Gudang tetap 12, item null tidak disentuh, Jurnal GL terbuat
  const processedOpn = processStockAdjustmentLocal({
    adjustmentId: draftOpn.record.id,
    products,
    adjustments: draftOpn.adjustments,
    journalEntries: [],
    actorName: 'Admin',
    actorRole: 'ADMIN',
  });
  assert.equal(processedOpn.ok, true);
  if (!processedOpn.ok) return;
  assert.equal(processedOpn.record.status, 'DIPROSES');
  assert.equal(processedOpn.products[0].stockToko, 6);
  assert.equal(processedOpn.products[0].stockGudang, 12);
  assert.equal(processedOpn.products[1].stockToko, 3);
  assert.equal(processedOpn.journalEntries.length, 1);
  assert.equal(processedOpn.journalEntries[0].referenceType, 'STOCK_OPNAME');
  assert.equal(processedOpn.journalEntries[0].totalDebit, 100_000);

  // Laporan Harian & Laba/Rugi hanya memperhitungkan dokumen DIPROSES (menghiraukan DRAFT & DIBATALKAN)
  const draftOnlyOpn = saveOrUpdateOpnameDraftLocal({
    adjustmentDate: '2026-12-12',
    location: 'TOKO',
    items: [{ productId: 'opn-p2', actualQty: 0, reason: 'Hilang' }],
    products: processedOpn.products,
    adjustments: processedOpn.adjustments,
    actorName: 'Staf',
  });
  assert.equal(draftOnlyOpn.ok, true);
  if (!draftOnlyOpn.ok) return;

  const pnl = buildProfitLossReport({
    sales: [],
    expenses: [],
    depositTopups: [],
    purchases: [],
    rewardRedemptions: [],
    stockAdjustments: draftOnlyOpn.adjustments,
  });
  // Hanya dokumen DIPROSES (+100.000) masuk pendapatan selisih, draft (-90.000) diabaikan
  assert.equal(pnl.stockOpnameGain, 100_000);
  assert.equal(pnl.stockOpnameLoss, 0);

  const dailyRows = buildDailyPhysicalStockReportRows({
    recapDate: '2026-12-12',
    products: processedOpn.products,
    salesTransactions: [],
    purchases: [],
    stockTransfers: [],
    stockAdjustments: draftOnlyOpn.adjustments,
  });
  const rowP1 = dailyRows.allRows.find((r) => r.productId === 'opn-p1');
  const rowP2 = dailyRows.allRows.find((r) => r.productId === 'opn-p2');
  assert.equal(rowP1?.adjustmentQty, 2);
  assert.equal(rowP2?.adjustmentQty, 0);

  // Pembatalan Stok Opname DIPROSES -> stok Toko balik 6->4 & Jurnal GL STOCK_OPNAME terhapus
  const cancelOpn = cancelStockAdjustmentLocal({
    adjustmentId: processedOpn.record.id,
    reason: 'Audit ulang salah input',
    products: processedOpn.products,
    adjustments: draftOnlyOpn.adjustments,
    journalEntries: processedOpn.journalEntries,
    actorName: 'Master',
  });
  assert.equal(cancelOpn.ok, true);
  if (!cancelOpn.ok) return;
  assert.equal(cancelOpn.record.status, 'DIBATALKAN');
  assert.equal(cancelOpn.products[0].stockToko, 4);
  assert.equal(cancelOpn.journalEntries.length, 0);
});

test('SQL Migrasi 0022 & Pemisahan Navigasi/Halaman Pembelian, Mutasi Stok, Stok Opname, dan Saldo Digital', () => {
  const sql0022 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0022_separate_mutasi_stok_and_opname_workflow.sql'),
    'utf8'
  );
  assert.equal(sql0022.includes("'version', '0022'"), true);
  assert.equal(sql0022.includes("'mutasi_opname_separated_ready', TRUE"), true);
  assert.equal(sql0022.includes('emura_save_stock_transfer_draft'), true);
  assert.equal(sql0022.includes('emura_process_stock_transfer'), true);
  assert.equal(sql0022.includes('emura_update_stock_transfer'), true);
  assert.equal(sql0022.includes('emura_cancel_stock_transfer'), true);
  assert.equal(sql0022.includes('emura_save_stock_adjustment_draft'), true);
  assert.equal(sql0022.includes('emura_submit_stock_adjustment_approval'), true);
  assert.equal(sql0022.includes('emura_review_stock_adjustment'), true);
  assert.equal(sql0022.includes('emura_resync_stock_adjustment_snapshot'), true);
  assert.equal(sql0022.includes('emura_process_stock_adjustment'), true);
  assert.equal(sql0022.includes('emura_cancel_stock_adjustment'), true);
  assert.equal(sql0022.includes('emura_reset_transactions_only_v2'), true);

  const appShellCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'AppShell.tsx'),
    'utf8'
  );
  assert.equal(appShellCode.includes("path: '/pembelian'"), true);
  assert.equal(appShellCode.includes("path: '/mutasi'"), true);
  assert.equal(appShellCode.includes("path: '/stok-opname'"), true);
  assert.equal(appShellCode.includes("path: '/saldo-digital'"), true);

  const appTsxCode = fs.readFileSync(path.resolve(process.cwd(), 'src', 'App.tsx'), 'utf8');
  assert.equal(appTsxCode.includes('<MutasiStokPage />'), true);
  assert.equal(appTsxCode.includes('<StokOpnamePage />'), true);
  assert.equal(appTsxCode.includes('<SaldoDigitalPage />'), true);
  assert.equal(appTsxCode.includes('initialTab="mutasi"'), false);

  const pembelianCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PembelianPage.tsx'),
    'utf8'
  );
  assert.equal(pembelianCode.includes('submitStockTransfer'), false);
  assert.equal(pembelianCode.includes('submitStockAdjustment'), false);
  assert.equal(pembelianCode.includes('submitDepositTopup'), false);
});

test('RBAC tanggal pembelian manual hanya untuk MASTER, OWNER, dan ADMIN', () => {
  assert.equal(canSelectManualPurchaseDate('MASTER'), true);
  assert.equal(canSelectManualPurchaseDate('OWNER'), true);
  assert.equal(canSelectManualPurchaseDate('ADMIN'), true);
  assert.equal(canSelectManualPurchaseDate('KEUANGAN'), false);
  assert.equal(canSelectManualPurchaseDate('KASIR'), false);
  assert.equal(canSelectManualPurchaseDate('GUDANG'), false);
});

test('Edit & Hapus Top Up Saldo Deposit sinkron penuh dengan saldo deposit, kas, biaya admin bank, GL, dan laporan tanggal manual', () => {
  const depositAccounts = [
    {
      id: 'dep-a',
      code: 'DEP-A',
      provider: 'TELKOMSEL',
      accountName: 'Saldo DigiPos A',
      balance: 2_500_000,
    },
    {
      id: 'dep-b',
      code: 'DEP-B',
      provider: 'TRI',
      accountName: 'Saldo Rita B',
      balance: 1_000_000,
    },
  ];
  const cashAccounts = [
    {
      id: 'kas-bca',
      code: 'KAS-BCA',
      name: 'Bank BCA',
      type: 'BANK' as const,
      balance: 4_000_000,
    },
    {
      id: 'kas-bri',
      code: 'KAS-BRI',
      name: 'Bank BRI',
      type: 'BANK' as const,
      balance: 3_000_000,
    },
  ];

  const initialTopup = {
    id: 'tp-1',
    topupNumber: 'DEP-20261210-0001',
    topupDate: '2026-12-10',
    depositAccountId: 'dep-a',
    depositAccountName: 'Saldo DigiPos A',
    cashAccountId: 'kas-bca',
    cashAccountName: 'Bank BCA',
    nominal: 1_000_000,
    adminFee: 5_000,
    totalKasOut: 1_005_000,
    notes: 'Topup pagi',
    createdBy: 'Master',
    createdAt: '2026-12-12T03:00:00.000Z',
  };

  const initialExpenses = [
    {
      id: 'exp-adm-1',
      expenseCode: 'ADM-DEP-20261210-0001',
      entryType: 'ADMIN_BANK' as const,
      description: 'Biaya Admin Top Up Saldo DigiPos A (DEP-20261210-0001)',
      cashAccountId: 'kas-bca',
      cashAccountName: 'Bank BCA',
      amount: 5_000,
      entryDate: '2026-12-10',
      createdBy: 'Master',
      createdAt: '2026-12-12T03:00:00.000Z',
    },
  ];

  const initialGl = buildDepositTopupJournalLines({
    idPrefix: 'tp-1',
    depositLabel: 'Saldo DigiPos A',
    nominal: 1_000_000,
    adminFee: 5_000,
    cashAccount: cashAccounts[0],
  });
  const initialJournals = [
    {
      id: 'je-tp-1',
      entryDate: '2026-12-10',
      referenceType: 'DEPOSIT_TOPUP' as const,
      referenceId: 'tp-1',
      referenceNumber: 'DEP-20261210-0001',
      description: 'Top Up Deposit Saldo DigiPos A',
      totalDebit: initialGl.totalDebit,
      totalCredit: initialGl.totalCredit,
      lines: initialGl.lines,
      createdBy: 'Master',
      createdAt: '2026-12-12T03:00:00.000Z',
    },
  ];

  // Cek laporan harian & buku kas memakai topupDate ('2026-12-10'), bukan createdAt ('2026-12-12')
  const ledgerBefore = buildCashLedgerReport({
    sales: [],
    purchases: [],
    expenses: initialExpenses,
    depositTopups: [initialTopup],
    customerPayments: [],
    journals: initialJournals,
    cashAccounts,
  });
  assert.equal(ledgerBefore.find((e) => e.referenceNumber === 'DEP-20261210-0001')?.entryDate, '2026-12-10');

  const dailyOnBackdate = buildDailyDigitalDepositReportRows({
    recapDate: '2026-12-10',
    depositAccounts,
    products: [],
    salesTransactions: [],
    depositTopups: [initialTopup],
  });
  assert.equal(
    dailyOnBackdate.allRows.find((r) => r.depositAccountId === 'dep-a')?.inAmount,
    1_000_000
  );

  // Guard saldo KAS tidak cukup saat edit nominal melebihi saldo rekening kas baru
  const failKas = updateDepositTopupRecord({
    topupId: 'tp-1',
    depositAccountId: 'dep-b',
    cashAccountId: 'kas-bri',
    nominal: 5_000_000,
    adminFee: 0,
    topupDate: '2026-12-11',
    depositTopups: [initialTopup],
    depositAccounts,
    cashAccounts,
    expenses: initialExpenses,
    journalEntries: initialJournals,
  });
  assert.equal(failKas.ok, false);

  // Guard saldo deposit tidak cukup saat mengurangi nominal lebih besar dari saldo tersisa
  const failDep = updateDepositTopupRecord({
    topupId: 'tp-1',
    depositAccountId: 'dep-a',
    cashAccountId: 'kas-bca',
    nominal: 100_000,
    adminFee: 0,
    topupDate: '2026-12-11',
    depositTopups: [initialTopup],
    depositAccounts: [{ ...depositAccounts[0], balance: 400_000 }, depositAccounts[1]],
    cashAccounts,
    expenses: initialExpenses,
    journalEntries: initialJournals,
  });
  assert.equal(failDep.ok, false);

  // Edit sukses: pindah akun deposit A -> B, pindah kas BCA -> BRI, nominal 1jt -> 1.5jt, admin 5rb -> 2.5rb, tanggal 10 -> 11
  const editRes = updateDepositTopupRecord({
    topupId: 'tp-1',
    depositAccountId: 'dep-b',
    cashAccountId: 'kas-bri',
    nominal: 1_500_000,
    adminFee: 2_500,
    topupDate: '2026-12-11',
    notes: 'Revisi rekening & tanggal',
    depositTopups: [initialTopup],
    depositAccounts,
    cashAccounts,
    expenses: initialExpenses,
    journalEntries: initialJournals,
  });
  assert.equal(editRes.ok, true);
  if (!editRes.ok || !editRes.data) return;

  assert.equal(editRes.data.updatedTopup.topupDate, '2026-12-11');
  assert.equal(editRes.data.updatedTopup.depositAccountId, 'dep-b');
  assert.equal(editRes.data.updatedTopup.cashAccountId, 'kas-bri');
  assert.equal(editRes.data.updatedTopup.totalKasOut, 1_502_500);

  // Saldo dep-a: 2.5jt - 1jt = 1.5jt; dep-b: 1jt + 1.5jt = 2.5jt
  assert.equal(editRes.data.depositAccounts.find((d) => d.id === 'dep-a')?.balance, 1_500_000);
  assert.equal(editRes.data.depositAccounts.find((d) => d.id === 'dep-b')?.balance, 2_500_000);
  // Saldo kas-bca: 4jt + 1.005jt = 5.005jt; kas-bri: 3jt - 1.5025jt = 1.4975jt
  assert.equal(editRes.data.cashAccounts.find((c) => c.id === 'kas-bca')?.balance, 5_005_000);
  assert.equal(editRes.data.cashAccounts.find((c) => c.id === 'kas-bri')?.balance, 1_497_500);

  // Biaya admin bank ikut tersinkron
  assert.equal(editRes.data.expenses.length, 1);
  assert.equal(editRes.data.expenses[0].amount, 2_500);
  assert.equal(editRes.data.expenses[0].entryDate, '2026-12-11');
  assert.equal(editRes.data.expenses[0].cashAccountId, 'kas-bri');

  // Jurnal GL DEPOSIT_TOPUP ikut tersinkron
  assert.equal(editRes.data.journalEntries.length, 1);
  assert.equal(editRes.data.journalEntries[0].entryDate, '2026-12-11');
  assert.equal(editRes.data.journalEntries[0].totalDebit, 1_502_500);
  assert.equal(editRes.data.journalEntries[0].totalCredit, 1_502_500);

  // Edit ulang adminFee jadi 0 -> biaya admin sintetis terhapus otomatis
  const editZeroAdmin = updateDepositTopupRecord({
    topupId: 'tp-1',
    depositAccountId: 'dep-b',
    cashAccountId: 'kas-bri',
    nominal: 1_500_000,
    adminFee: 0,
    topupDate: '2026-12-11',
    notes: 'Tanpa admin',
    depositTopups: editRes.data.depositTopups,
    depositAccounts: editRes.data.depositAccounts,
    cashAccounts: editRes.data.cashAccounts,
    expenses: editRes.data.expenses,
    journalEntries: editRes.data.journalEntries,
  });
  assert.equal(editZeroAdmin.ok, true);
  if (!editZeroAdmin.ok || !editZeroAdmin.data) return;
  assert.equal(editZeroAdmin.data.expenses.length, 0);
  assert.equal(editZeroAdmin.data.cashAccounts.find((c) => c.id === 'kas-bri')?.balance, 1_500_000);

  // Hapus top up -> kembalikan saldo deposit B, kembalikan kas BRI, dan hapus GL
  const delRes = deleteDepositTopupRecord({
    topupId: 'tp-1',
    depositTopups: editZeroAdmin.data.depositTopups,
    depositAccounts: editZeroAdmin.data.depositAccounts,
    cashAccounts: editZeroAdmin.data.cashAccounts,
    expenses: editZeroAdmin.data.expenses,
    journalEntries: editZeroAdmin.data.journalEntries,
  });
  assert.equal(delRes.ok, true);
  if (!delRes.ok || !delRes.data) return;
  assert.equal(delRes.data.depositTopups.length, 0);
  assert.equal(delRes.data.depositAccounts.find((d) => d.id === 'dep-b')?.balance, 1_000_000);
  assert.equal(delRes.data.cashAccounts.find((c) => c.id === 'kas-bri')?.balance, 3_000_000);
  assert.equal(delRes.data.journalEntries.length, 0);
});

test('SQL Migrasi 0023 & integrasi UI Top Up Saldo Digital & Pengaturan', () => {
  const sql0023 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0023_purchase_and_reset_fixes.sql'),
    'utf8'
  );
  assert.equal(sql0023.includes("'version', '0023'"), true);
  assert.equal(sql0023.includes("'purchase_reset_fixes_ready', TRUE"), true);
  assert.equal(sql0023.includes("'deposit_topup_edit_delete_ready', TRUE"), true);
  assert.equal(sql0023.includes('s.cash_account_id'), false);
  assert.equal(sql0023.includes('v_default_tunai_id'), true);
  assert.equal(sql0023.includes('v_cash_id'), true);
  assert.equal(sql0023.includes('v_new_cash_id'), true);
  assert.equal(sql0023.includes('ADD COLUMN IF NOT EXISTS topup_date DATE'), true);
  assert.equal(sql0023.includes('emura_post_deposit_topup'), true);
  assert.equal(sql0023.includes('emura_update_deposit_topup'), true);
  assert.equal(sql0023.includes('emura_delete_deposit_topup'), true);

  const sqlMigrationsCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'data', 'sqlMigrations.ts'),
    'utf8'
  );
  assert.equal(sqlMigrationsCode.includes('SQL_MIGRATION_0023_CONTENT'), true);

  const pengaturanCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PengaturanPage.tsx'),
    'utf8'
  );
  assert.equal(pengaturanCode.includes("'0023'"), true);

  const saldoDigitalCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'SaldoDigitalPage.tsx'),
    'utf8'
  );
  assert.equal(saldoDigitalCode.includes('canSelectManualPurchaseDate'), true);
  assert.equal(saldoDigitalCode.includes('updateDepositTopup'), true);
  assert.equal(saldoDigitalCode.includes('deleteDepositTopup'), true);
  assert.equal(saldoDigitalCode.includes('id="dep-date"'), true);
});

test('Tata letak ringkas Bagian 3 (kiri 50%) & Bagian 4 (kanan 50%) pada RekapHarianPage', () => {
  const pageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'RekapHarianPage.tsx'),
    'utf8'
  );

  // Grid 50/50 untuk Bagian 3 (kiri) dan Bagian 4 (kanan) tanpa merusak sistem tab Bagian 1 & 2
  const idx3 = pageCode.indexOf('3. Biaya Pengeluaran');
  const idx4 = pageCode.indexOf('4. Jumlah Uang di Laci');
  assert.equal(idx3 > 0 && idx4 > idx3, true);
  assert.equal(pageCode.includes('lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]'), true);

  // Teks deskripsi panjang dihapus dari header & baris laci
  assert.equal(pageCode.includes('Modal uang kembalian awal di laci pada permulaan shift.'), false);
  assert.equal(pageCode.includes('Isi positif (+) jika ada tambahan kas tunai laci'), false);
  assert.equal(pageCode.includes('Kosong berarti Belum Diperiksa. Isi nominal hasil hitung fisik'), false);
  assert.equal(pageCode.includes('Rumus: Uang Tunai Aktual'), false);

  // Form Bagian 3: Keterangan & Nominal sejajar (grid-cols-12) dan tombol Tambah penuh di bawahnya
  assert.equal(pageCode.includes('id="daily-exp-desc"'), true);
  assert.equal(pageCode.includes('id="daily-exp-amount"'), true);
  assert.equal(pageCode.includes('Tambah Biaya Pengeluaran'), true);
  assert.equal(pageCode.includes('id="opening-drawer-cash-input"'), true);
  assert.equal(pageCode.includes('id="other-cash-mutation-input"'), true);
  assert.equal(pageCode.includes('id="drawer-cash-input"'), true);
  assert.equal(pageCode.includes('data-testid="variance-status-row"'), true);
});

test('Integrasi Rumus Saldo Digital (Awal + Masuk - Terjual = Akhir) & bersih tanpa keterangan di bawah Nama Saldo', () => {
  const targetDate = '2026-12-13';
  const deposits = [
    {
      ...DEMO_DEPOSIT_ACCOUNTS[0],
      id: 'dep-digi',
      code: 'DEP-DIGIPOS',
      provider: 'DIGIPOS',
      accountName: 'DIGIPOS',
      balance: 2_000_000,
      isActive: true,
    },
    {
      ...DEMO_DEPOSIT_ACCOUNTS[0],
      id: 'dep-xl',
      code: 'DEP-XL',
      provider: 'XL',
      accountName: 'Dompul/RITA',
      balance: 500_000,
      isActive: true,
    },
  ];
  const products = [
    {
      ...DEMO_PRODUCTS[0],
      id: 'dig-p1',
      sku: 'TSEL-100',
      name: 'Pulsa 100K',
      productType: 'SALDO_DIGITAL' as const,
      depositAccountId: 'dep-digi',
      purchasePrice: 98_000,
      sellingPrice: 102_000,
    },
  ];
  const topups = [
    {
      id: 'tp-digi-1',
      topupNumber: 'DEP-01',
      topupDate: targetDate,
      depositAccountId: 'dep-digi',
      depositAccountName: 'DIGIPOS',
      cashAccountId: 'kas-1',
      cashAccountName: 'BCA',
      nominal: 500_000,
      adminFee: 0,
      totalKasOut: 500_000,
      notes: '',
      createdBy: 'Owner',
      createdAt: '2026-12-13T02:00:00.000Z',
    },
  ];
  const depositTransfers = [
    {
      id: 'trf-xl-1',
      transferNumber: 'DTR-01',
      transferDate: targetDate,
      fromDepositAccountId: 'dep-xl',
      fromDepositAccountName: 'Dompul/RITA',
      toDepositAccountId: 'dep-digi',
      toDepositAccountName: 'DIGIPOS',
      amount: 100_000,
      adminFee: 0,
      totalFromOut: 100_000,
      notes: '',
      createdBy: 'Owner',
      createdAt: '2026-12-13T03:00:00.000Z',
    },
  ];
  const depositBalanceAdjustments = [
    // Penambahan saldo manual +200.000 ke DIGIPOS dan koreksi kurang -25.000 pada Dompul/RITA
    { depositAccountId: 'dep-digi', entryDate: targetDate, delta: 200_000 },
    { depositAccountId: 'dep-xl', entryDate: targetDate, delta: -25_000 },
  ];
  const sales: SalesTransactionRecord[] = [
    {
      id: 'sale-1',
      invoiceNumber: 'INV-01',
      saleDate: targetDate,
      createdAt: '2026-12-13T04:00:00.000Z',
      cashierId: 'kasir-1',
      cashierName: 'Kasir',
      cashierUsername: 'kasir',
      cashierRole: 'KASIR',
      customerId: null,
      customerCode: 'UMUM',
      customerName: 'UMUM',
      customerLevel: 'BARU',
      paymentStatus: 'LUNAS',
      subtotal: 102_000,
      discountTotal: 0,
      grandTotal: 102_000,
      cogsTotal: 98_000,
      cashAllocated: 102_000,
      qrisAllocated: 0,
      transferAllocated: 0,
      receivableAmount: 0,
      changeDue: 0,
      transferAccountName: '',
      items: [
        {
          id: 'si-1',
          productId: 'dig-p1',
          sku: 'TSEL-100',
          itemName: 'Pulsa 100K',
          productType: 'SALDO_DIGITAL',
          depositAccountId: 'dep-digi',
          purchasePrice: 98_000,
          qty: 1,
          unitPrice: 102_000,
          lineTotal: 102_000,
        },
      ],
    },
  ];

  const report = buildDailyDigitalDepositReportRows({
    recapDate: targetDate,
    depositAccounts: deposits,
    products,
    salesTransactions: sales,
    depositTopups: topups,
    depositTransfers,
    depositBalanceAdjustments,
  });

  const digi = report.allRows.find((r) => r.depositAccountId === 'dep-digi');
  const xl = report.allRows.find((r) => r.depositAccountId === 'dep-xl');
  assert.ok(digi && xl);

  // DIGIPOS: Top Up 500k + Transfer Masuk 100k + Penambahan Saldo 200k = 800k Saldo Masuk; Terjual 98k; Akhir 2.000k -> Awal 1.298k
  assert.equal(digi.inAmount, 800_000);
  assert.equal(digi.soldAmount, 98_000);
  assert.equal(digi.closingBalance, 2_000_000);
  assert.equal(digi.openingBalance, 1_298_000);
  assert.equal(digi.openingBalance + digi.inAmount - digi.soldAmount, digi.closingBalance);

  // Dompul/RITA: transfer keluar & koreksi kurang disesuaikan ke Saldo Awal agar Awal + Masuk - Terjual = Akhir
  assert.equal(xl.inAmount, 0);
  assert.equal(xl.soldAmount, 0);
  assert.equal(xl.closingBalance, 500_000);
  assert.equal(xl.openingBalance, 500_000);
  assert.equal(xl.openingBalance + xl.inAmount - xl.soldAmount, xl.closingBalance);

  // Cek UI RekapHarianPage Tab 1 tanpa keterangan di bawah Nama Saldo & tanpa Penyesuaian di Saldo Terjual
  const pageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'RekapHarianPage.tsx'),
    'utf8'
  );
  const tab1Slice = pageCode.slice(
    pageCode.indexOf('id="panel-laporan-saldo"'),
    pageCode.indexOf('id="panel-laporan-barang"')
  );
  assert.equal(tab1Slice.includes('{row.code}'), false);
  assert.equal(tab1Slice.includes('row.provider'), false);
  assert.equal(tab1Slice.includes('row.adjustmentNote'), false);
  assert.equal(tab1Slice.includes('Dicek {row.checkedByName}'), false);
  assert.equal(tab1Slice.includes('Penyesuaian {row.adjustmentAmount'), false);
});

test('Form Pembelian Barang Fisik memakai pencarian Kode Barang, box SKU terkunci, status stok sejajar di kanan, input garansi tanpa label ganda, supplier nama saja, Cash default, dan riwayat tanpa SKU', () => {
  const pembelianCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PembelianPage.tsx'),
    'utf8'
  );

  // Judul modul & halaman memakai "Pembelian dan Penerimaan Barang Supplier"
  assert.equal(pembelianCode.includes('Pembelian dan Penerimaan Barang Supplier'), true);
  assert.equal(pembelianCode.includes('Pembelian Barang & Penerimaan Supplier'), false);

  // Pencarian Kode Barang memakai searchPosProductsPaged dan listbox dropdown
  assert.equal(pembelianCode.includes('searchPosProductsPaged'), true);
  assert.equal(pembelianCode.includes('role="listbox"'), true);
  assert.equal(pembelianCode.includes('handlePickSearchProduct'), true);

  // Box SKU Barang Fisik terkunci (readOnly + disabled) dengan box status stok Gudang & Toko sejajar di sebelah kanan
  assert.equal(pembelianCode.includes('aria-label={`Pilih SKU baris'), false);
  assert.equal(pembelianCode.includes('aria-label={`SKU barang fisik baris'), true);
  assert.equal(pembelianCode.includes('cursor-not-allowed rounded-lg border border-slate-200 bg-slate-50'), true);
  assert.equal(pembelianCode.includes('flex items-center gap-2'), true);
  assert.equal(pembelianCode.includes('aria-label={`Status stok gudang dan toko baris'), true);

  // Kode Barang (SKU: ...) di bawah SKU Barang Fisik tidak dimunculkan; hanya stok Gudang & Toko di box tersendiri
  assert.equal(pembelianCode.includes('SKU: {line.product.sku}'), false);
  assert.equal(pembelianCode.includes('`Gudang: ${formatNumberId(stocks.stockGudang)} · Toko: ${formatNumberId('), true);

  // Input tanggal Masa Aktif / Masa Garansi selalu aktif tanpa label ganda di atas kotak tanggal
  assert.equal(pembelianCode.includes('Stok fisik umum'), false);
  assert.equal(pembelianCode.includes('Masa Garansi Habis'), false);
  assert.equal(pembelianCode.includes('Masa Aktif Habis *'), false);
  assert.equal(pembelianCode.includes('aria-label={`Masa aktif atau masa garansi baris'), true);

  // Dropdown Supplier hanya menampilkan nama tanpa kode ID
  assert.equal(pembelianCode.includes('{sup.code} — {sup.name}'), false);
  assert.equal(pembelianCode.includes('{sup.name}'), true);

  // Metode Pembayaran default Cash (TUNAI_KAS) dengan opsi Cash lalu Kredit
  assert.equal(pembelianCode.includes("useState<PurchasePaymentMethod>('TUNAI_KAS')"), true);
  assert.equal(pembelianCode.includes('<option value="TUNAI_KAS">Cash</option>'), true);
  assert.equal(pembelianCode.includes('<option value="KREDIT">Kredit</option>'), true);
  assert.ok(
    pembelianCode.indexOf('<option value="TUNAI_KAS">Cash</option>') <
      pembelianCode.indexOf('<option value="KREDIT">Kredit</option>')
  );

  // Riwayat Faktur Pembelian menampilkan nama item tanpa kode SKU barang
  assert.equal(pembelianCode.includes('{item.sku} — {item.itemName}'), false);
  assert.equal(pembelianCode.includes('<span>{item.itemName}</span>'), true);
});

test('Edit Faktur Pembelian menyimpan tanggal Masa Garansi (warrantyUntil) langsung untuk barang kategori umum maupun aksesoris', () => {
  const supplier1 = {
    id: 'sup-1',
    code: 'SUP-01',
    name: 'Distributor Jaya',
    phone: '081234',
    address: 'Jakarta',
    paymentTermDays: 7,
    isActive: true,
  };
  const prodUmum = {
    id: 'prod-umum',
    sku: 'PRD-AXS-001',
    barcode: '899001',
    name: 'Perdana Axis 3gb',
    productType: 'FISIK' as const,
    categoryCode: 'KARTU',
    categoryName: 'Kartu Sim',
    brandName: 'Axis',
    unitName: 'PCS',
    supplierName: 'Distributor Jaya',
    purchasePrice: 17_500,
    sellingPrice: 22_000,
    stockQty: 10,
    stockGudang: 7,
    stockToko: 3,
    minimumStock: 2,
    rackLocation: 'A1',
    soldQty: 0,
    soldRevenue: 0,
    isActive: true,
  };
  const prodAks = {
    id: 'prod-aks',
    sku: 'AKS-CHG-001',
    barcode: '899002',
    name: 'Charger Robot 20W',
    productType: 'FISIK' as const,
    categoryCode: 'AKS',
    categoryName: 'Aksesoris',
    brandName: 'Robot',
    unitName: 'PCS',
    supplierName: 'Distributor Jaya',
    purchasePrice: 35_000,
    sellingPrice: 55_000,
    stockQty: 5,
    stockGudang: 5,
    stockToko: 0,
    minimumStock: 1,
    rackLocation: 'B1',
    warrantyMonths: 6,
    soldQty: 0,
    soldRevenue: 0,
    isActive: true,
  };
  const existingPo = {
    id: 'po-w1',
    invoiceNumber: 'PO-20261213-0001',
    supplierInvoiceNo: 'INV-10',
    purchaseDate: '2026-12-13',
    supplierId: 'sup-1',
    supplierName: 'Distributor Jaya',
    targetLocation: 'GUDANG' as const,
    paymentMethod: 'KREDIT' as const,
    cashAccountId: null,
    cashAccountName: 'Kredit (Utang Supplier / AP)',
    paymentStatus: 'BELUM_LUNAS' as const,
    subtotal: 175_000,
    otherCost: 0,
    grandTotal: 175_000,
    paidAmount: 0,
    remainingDebt: 175_000,
    notes: '',
    createdBy: 'Master',
    createdAt: '2026-12-13T01:00:00.000Z',
    items: [
      {
        id: 'po-w1-item-1',
        productId: 'prod-umum',
        sku: 'PRD-AXS-001',
        itemName: 'Perdana Axis 3gb',
        categoryCode: 'KARTU',
        qty: 10,
        unitCost: 17_500,
        lineTotal: 175_000,
      },
    ],
  };

  const edited = updatePurchaseRecord({
    purchaseId: 'po-w1',
    supplierId: 'sup-1',
    supplierInvoiceNo: 'INV-10',
    purchaseDate: '2026-12-13',
    targetLocation: 'GUDANG',
    paymentMethod: 'KREDIT',
    cashAccountId: null,
    otherCost: 0,
    notes: 'Set tanggal garansi habis manual',
    items: [
      {
        productId: 'prod-umum',
        qty: 10,
        unitCost: 17_500,
        warrantyUntil: '2027-06-30',
      },
      {
        productId: 'prod-aks',
        qty: 2,
        unitCost: 35_000,
        warrantyUntil: '2027-12-31',
      },
    ],
    purchases: [existingPo],
    suppliers: [supplier1],
    products: [prodUmum, prodAks],
    cashAccounts: [
      { id: 'kas-1', code: 'KAS-01', name: 'Kas Laci', type: 'TUNAI', balance: 1_000_000 },
    ],
    journalEntries: [
      {
        id: 'je-po-w1',
        entryDate: '2026-12-13',
        referenceType: 'PURCHASE',
        referenceId: 'po-w1',
        referenceNumber: 'PO-20261213-0001',
        description: 'Pembelian awal',
        totalDebit: 175_000,
        totalCredit: 175_000,
        lines: [],
        createdBy: 'Master',
        createdAt: '2026-12-13T01:00:00.000Z',
      },
    ],
  });

  assert.equal(edited.ok, true);
  assert.equal(edited.data?.updatedPurchase.items[0].warrantyUntil, '2027-06-30');
  assert.equal(edited.data?.updatedPurchase.items[1].warrantyUntil, '2027-12-31');
});

test('RekapHarianPage Tab 2 rapi tanpa keterangan di bawah Nama Barang, Jumlah Terjual merah saat > 0, dan 2 Shift Operasional (08:00-16:00 & 16:01-22:00 WIB)', () => {
  // 1. Verifikasi batas menit shift WIB: 08:00 - 16:00 WIB = SHIFT_1, 16:01 - 22:00 WIB = SHIFT_2
  assert.equal(resolveSaleShiftCode({ createdAt: '2026-12-13T01:00:00.000Z' }), 'SHIFT_1'); // 08:00 WIB
  assert.equal(resolveSaleShiftCode({ createdAt: '2026-12-13T08:59:00.000Z' }), 'SHIFT_1'); // 15:59 WIB
  assert.equal(resolveSaleShiftCode({ createdAt: '2026-12-13T09:00:00.000Z' }), 'SHIFT_1'); // 16:00 WIB
  assert.equal(resolveSaleShiftCode({ createdAt: '2026-12-13T09:01:00.000Z' }), 'SHIFT_2'); // 16:01 WIB
  assert.equal(resolveSaleShiftCode({ createdAt: '2026-12-13T15:00:00.000Z' }), 'SHIFT_2'); // 22:00 WIB

  // Normalisasi kode shift lama & label baru
  assert.equal(normalizeShiftCode('PAGI'), 'SHIFT_1');
  assert.equal(normalizeShiftCode('SIANG'), 'SHIFT_2');
  assert.equal(normalizeShiftCode('MALAM'), 'SHIFT_2');
  assert.equal(formatShiftLabel('SHIFT_1'), 'Shift 1 (08:00 - 16:00 WIB)');
  assert.equal(formatShiftLabel('SHIFT_2'), 'Shift 2 (16:01 - 22:00 WIB)');
  assert.equal(formatShiftLabel('ALL'), 'Semua Shift');

  // 2. Verifikasi UI RekapHarianPage
  const pageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'RekapHarianPage.tsx'),
    'utf8'
  );

  // Dropdown Shift Operasional hanya 2 shift (08:00-16:00 WIB dan 16:01-22:00 WIB)
  assert.equal(pageCode.includes('Shift Pagi'), false);
  assert.equal(pageCode.includes('Shift Siang'), false);
  assert.equal(pageCode.includes('Shift Malam'), false);
  assert.equal(pageCode.includes('<option value="SHIFT_1">Shift 1 (08:00 - 16:00 WIB)</option>'), true);
  assert.equal(pageCode.includes('<option value="SHIFT_2">Shift 2 (16:01 - 22:00 WIB)</option>'), true);

  // Panel Laporan Barang tidak menampilkan keterangan di bawah Nama Barang & mewarnai Jumlah Barang Terjual merah saat soldQty > 0
  const tab2Slice = pageCode.slice(
    pageCode.indexOf('id="panel-laporan-barang"'),
    pageCode.indexOf('BAGIAN 3 & 4:')
  );
  assert.equal(tab2Slice.includes('{row.sku}'), false);
  assert.equal(tab2Slice.includes('{row.barcode'), false);
  assert.equal(tab2Slice.includes('row.adjustmentNote'), false);
  assert.equal(tab2Slice.includes('Dicek {row.checkedByName}'), false);
  assert.equal(tab2Slice.includes('row.soldQty > 0'), true);
  assert.equal(tab2Slice.includes('text-red-600'), true);
});

test('MasterPage memakai judul Master Data, tab Daftar Barang, dan kolom Kategori tanpa Supplier pada MasterProductsTab', () => {
  const masterPageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'MasterPage.tsx'),
    'utf8'
  );
  assert.equal(masterPageCode.includes('Master Data Terintegrasi'), false);
  assert.equal(masterPageCode.includes('Master Data'), true);
  assert.equal(masterPageCode.includes("label: 'Barang & SKU'"), false);
  assert.equal(masterPageCode.includes("label: 'Daftar Barang'"), true);

  const productsTabCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'master', 'MasterProductsTab.tsx'),
    'utf8'
  );
  assert.equal(productsTabCode.includes('Kategori / Supplier'), false);
  assert.equal(productsTabCode.includes('<th className="px-4 py-3 font-semibold">Kategori</th>'), true);
  const tableStart = productsTabCode.indexOf('<th className="px-4 py-3 font-semibold">SKU</th>');
  const tableEnd = productsTabCode.indexOf('</table>', tableStart);
  const tableSlice = productsTabCode.slice(tableStart, tableEnd);
  assert.equal(tableSlice.includes('item.supplierName'), false);
  assert.equal(tableSlice.includes('item.categoryName'), true);
});

test('Kasir Penjualan (POS): Nama Kasir untuk Master & Owner terintegrasi ke Laporan Kasir, dan tampilan barang fisik rapi dengan Stok Toko di kanan nama tanpa deskripsi di bawah', () => {
  // 1. RBAC penugasan kasir di POS: hanya MASTER dan OWNER yang diizinkan
  assert.equal(canAssignCashierInPos('MASTER'), true);
  assert.equal(canAssignCashierInPos('OWNER'), true);
  assert.equal(canAssignCashierInPos('ADMIN'), false);
  assert.equal(canAssignCashierInPos('KEUANGAN'), false);
  assert.equal(canAssignCashierInPos('KASIR'), false);
  assert.equal(canAssignCashierInPos('GUDANG'), false);

  // 2. Integrasi ke Laporan Kasir: Transaksi yang di-entry Master/Owner atas nama Kasir tertentu
  // tercatat langsung di bawah kasir tersebut dan muncul pada filter transaksi kasir
  const assignedTx: SalesTransactionRecord = {
    id: 'tx-pos-kasir-assign-001',
    invoiceNumber: 'INV-20261213-099',
    customerId: null,
    customerCode: 'UMUM',
    customerName: 'Pelanggan Umum',
    customerLevel: 'BARU',
    paymentStatus: 'LUNAS',
    subtotal: 50_000,
    discountTotal: 0,
    grandTotal: 50_000,
    cogsTotal: 41_000,
    cashAllocated: 50_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    receivableAmount: 0,
    changeDue: 0,
    cashAccountId: 'acc-kas-utama',
    qrisAccountId: null,
    transferAccountId: null,
    transferAccountName: '-',
    promoCode: null,
    items: [
      {
        id: 'line-001',
        productId: 'PRD-TSEL-001',
        sku: 'VCR-TSEL-003',
        itemName: 'Voucher Telkomsel 7gb/1hr',
        productType: 'FISIK',
        qty: 5,
        purchasePrice: 8_200,
        unitPrice: 10_000,
        lineTotal: 50_000,
      },
    ],
    cashierId: 'user-kasir-siti',
    cashierName: 'Siti Kasir',
    cashierUsername: 'siti_kasir',
    cashierRole: 'KASIR',
    createdAt: '2026-12-13T10:00:00.000Z',
  };

  const reportKasirSiti = filterCashierTransactions({
    transactions: [assignedTx],
    range: {
      period: 'harian',
      daysCount: 1,
      startDate: '2026-12-13',
      endDate: '2026-12-13',
      displayLabel: '13 Des 2026',
      isValid: true,
    },
    requestedCashierId: 'user-kasir-siti',
    itemTypeFilter: 'ALL',
    currentUser: {
      id: 'user-kasir-siti',
      fullName: 'Siti Kasir',
      username: 'siti_kasir',
      email: 'siti@emura.id',
      role: 'KASIR',
      storeName: 'Toko Utama',
      tenantName: 'PT Emura',
    },
  });

  assert.equal(reportKasirSiti.invoices.length, 1);
  assert.equal(reportKasirSiti.summary.invoiceCount, 1);
  assert.equal(reportKasirSiti.summary.totalOmzet, 50_000);
  assert.equal(reportKasirSiti.summary.cashTotal, 50_000);
  assert.equal(reportKasirSiti.summary.physicalQty, 5);

  // Jika kasir lain yang melihat laporannya sendiri, transaksi ini tidak muncul
  const reportKasirBudi = filterCashierTransactions({
    transactions: [assignedTx],
    range: {
      period: 'harian',
      daysCount: 1,
      startDate: '2026-12-13',
      endDate: '2026-12-13',
      displayLabel: '13 Des 2026',
      isValid: true,
    },
    requestedCashierId: 'user-kasir-budi',
    itemTypeFilter: 'ALL',
    currentUser: {
      id: 'user-kasir-budi',
      fullName: 'Budi Kasir',
      username: 'budi_kasir',
      email: 'budi@emura.id',
      role: 'KASIR',
      storeName: 'Toko Utama',
      tenantName: 'PT Emura',
    },
  });
  assert.equal(reportKasirBudi.invoices.length, 0);
  assert.equal(reportKasirBudi.summary.totalOmzet, 0);

  // 3. Verifikasi UI PosPage: Pilihan Nama Kasir di Header & Sidebar
  const posPageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PosPage.tsx'),
    'utf8'
  );
  assert.equal(posPageCode.includes('pos-header-cashier-select'), true);
  assert.equal(posPageCode.includes('pos-sidebar-cashier-select'), true);
  assert.equal(posPageCode.includes('canAssignCashierInPos'), true);

  // 4. Verifikasi UI PosPage: Tampilan Barang Fisik terpilih hanya memunculkan Nama Barang
  // dan Stok Toko di sebelah kanan sebagai keterangan, tanpa baris deskripsi SKU/barcode di bawahnya
  const fisikSelectedBlock = posPageCode.slice(
    posPageCode.indexOf("row.mode === 'FISIK' ? ("),
    posPageCode.indexOf('{/* Kolom Qty */}')
  );
  assert.equal(fisikSelectedBlock.includes('selectedProd.name'), true);
  assert.equal(fisikSelectedBlock.includes('Stok Toko:'), true);
  // Baris keterangan di bawah nama sudah dihapus (tidak ada sku/barcode di bawah)
  assert.equal(fisikSelectedBlock.includes('{selectedProd.sku}'), false);
  assert.equal(fisikSelectedBlock.includes('{selectedProd.barcode'), false);

  // 5. Verifikasi migrasi SQL 0024
  const sql0024 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0024_pos_cashier_assignment.sql'),
    'utf8'
  );
  assert.equal(sql0024.includes('cashier_id UUID REFERENCES auth.users(id)'), true);
  assert.equal(sql0024.includes('sales_select_policy'), true);
  assert.equal(sql0024.includes('OR cashier_id = auth.uid()'), true);
});

test('Form Daftar Penjualan (Kasir POS): Fitur edit transaksi penjualan khusus untuk level MASTER dan OWNER', () => {
  assert.equal(canEditSalesFromList('MASTER'), true);
  assert.equal(canEditSalesFromList('OWNER'), true);
  assert.equal(canEditSalesFromList('ADMIN'), false);
  assert.equal(canEditSalesFromList('KEUANGAN'), false);
  assert.equal(canEditSalesFromList('KASIR'), false);
  assert.equal(canEditSalesFromList('GUDANG'), false);

  const penjualanPageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PenjualanPage.tsx'),
    'utf8'
  );
  assert.equal(penjualanPageCode.includes('canEditSalesFromList'), true);
  assert.equal(penjualanPageCode.includes('edit-cashier-select'), true);
  assert.equal(penjualanPageCode.includes('edit-sale-date'), true);
  assert.equal(penjualanPageCode.includes('updatePosSale'), true);

  const sql0025 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0025_pos_sale_update_rpc.sql'),
    'utf8'
  );
  assert.equal(sql0025.includes('emura_update_pos_sale'), true);
  assert.equal(sql0025.includes('MASTER'), true);
  assert.equal(sql0025.includes('OWNER'), true);
});

test('Edit lengkap nota Daftar Penjualan POS: rincian item, pembayaran, RBAC, rollback-reapply & sinkronisasi semua modul', () => {
  const basePhysical = {
    ...DEMO_PRODUCTS.find((p) => p.productType === 'FISIK')!,
    id: 'PRD-EDIT-FISIK-1',
    name: 'Kartu Perdana Edit Test',
    purchasePrice: 8_000,
    sellingPrice: 10_000,
    stockGudang: 5,
    stockToko: 0, // seluruh stok toko sudah terpakai oleh nota yang akan diedit
    stockQty: 5,
    soldQty: 2,
    soldRevenue: 20_000,
    isActive: true,
  };

  const baseDeposit = {
    ...DEMO_DEPOSIT_ACCOUNTS[0],
    id: 'DEP-EDIT-1',
    provider: 'DIGIPOS',
    accountName: 'Digipos Utama',
    balance: 500_000, // saldo setelah modal 48.000 dipotong oleh nota lama
    isActive: true,
  };

  const tunaiAcc = {
    ...DEMO_CASH_ACCOUNTS.find((c) => c.type === 'TUNAI')!,
    id: 'CASH-TUNAI-1',
    name: 'KAS Tunai Kasir',
    type: 'TUNAI' as const,
    balance: 1_070_000, // termasuk Rp70.000 dari nota lama
    isActive: true,
  };
  const qrisAcc = {
    ...DEMO_CASH_ACCOUNTS.find((c) => c.type === 'QRIS')!,
    id: 'CASH-QRIS-1',
    name: 'QRIS Toko Utama',
    type: 'QRIS' as const,
    balance: 200_000,
    isActive: true,
  };
  const bankAcc = {
    ...DEMO_CASH_ACCOUNTS.find((c) => c.type === 'BANK')!,
    id: 'CASH-BANK-1',
    name: 'Transfer BCA Utama',
    type: 'BANK' as const,
    balance: 300_000,
    isActive: true,
  };

  const umumCust = {
    ...DEMO_CUSTOMERS[0],
    id: 'CUST-UMUM-1',
    code: 'UMUM',
    name: 'UMUM / CASH',
    level: 'BARU' as const,
    customDiscountPercent: 0,
    invoiceCount: 1,
    totalBilled: 70_000,
    totalPaid: 70_000,
    receivableBalance: 0,
    pointsBalance: 7,
  };
  const memberCust = {
    ...DEMO_CUSTOMERS[1],
    id: 'CUST-VIP-1',
    code: 'PLG-002',
    name: 'Toko Sinar Baru',
    level: 'BARU' as const,
    customDiscountPercent: 0,
    invoiceCount: 0,
    totalBilled: 0,
    totalPaid: 0,
    receivableBalance: 0,
    pointsBalance: 0,
  };

  const appUsers: AppUserRecord[] = [
    {
      id: 'USR-OWNER',
      email: 'owner@emura.id',
      username: 'owner',
      fullName: 'Owner Emura',
      role: 'OWNER',
      storeName: 'Toko Utama',
      isActive: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'USR-KASIR-SITI',
      email: 'siti@emura.id',
      username: 'siti_kasir',
      fullName: 'Siti Kasir',
      role: 'KASIR',
      storeName: 'Toko Utama',
      isActive: true,
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ];

  const originalSale: SalesTransactionRecord = {
    id: 'sale-edit-001',
    invoiceNumber: 'INV-20261212-0099',
    createdAt: '2026-12-12T04:30:00.000Z',
    saleDate: '2026-12-12',
    cashierId: 'USR-OWNER',
    cashierName: 'Owner Emura',
    cashierUsername: 'owner',
    cashierRole: 'OWNER',
    customerId: umumCust.id,
    customerCode: umumCust.code,
    customerName: umumCust.name,
    customerLevel: umumCust.level,
    paymentStatus: 'LUNAS',
    subtotal: 70_000,
    discountTotal: 0,
    promoCode: null,
    grandTotal: 70_000,
    cogsTotal: 64_000, // 2*8.000 + 1*48.000
    cashAllocated: 70_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    receivableAmount: 0,
    changeDue: 0,
    cashAccountId: tunaiAcc.id,
    qrisAccountId: null,
    qrisAccountName: '',
    transferAccountId: null,
    transferAccountName: '',
    rewardRedemptionId: null,
    rewardDiscountAmount: 0,
    items: [
      {
        id: 'line-old-1',
        productId: basePhysical.id,
        sku: basePhysical.sku,
        itemName: basePhysical.name,
        productType: 'FISIK',
        qty: 2,
        purchasePrice: 8_000,
        unitPrice: 10_000,
        lineTotal: 20_000,
      },
      {
        id: 'line-old-2',
        productId: null,
        sku: 'DEP-DIRECT',
        itemName: 'Topup Dana 50K',
        productType: 'SALDO_DIGITAL',
        depositAccountId: baseDeposit.id,
        depositAccountName: 'DIGIPOS · Digipos Utama',
        depositOpeningBalance: 548_000,
        depositClosingBalance: 500_000,
        qty: 1,
        purchasePrice: 48_000,
        unitPrice: 50_000,
        lineTotal: 50_000,
      },
    ],
  };

  const initialSalesRows: SalesSummaryRecord[] = [
    {
      id: originalSale.id,
      createdAt: originalSale.createdAt,
      saleDate: originalSale.saleDate,
      grandTotal: 70_000,
      cogsTotal: 64_000,
      hasDigitalItem: true,
      digitalAmount: 50_000,
      physicalAmount: 20_000,
      cashierId: originalSale.cashierId,
      cashierName: originalSale.cashierName,
    },
  ];

  const initialJournals: JournalEntryRecord[] = [
    {
      id: 'je-sale-edit-001',
      entryDate: '2026-12-12',
      referenceType: 'POS_SALE',
      referenceId: originalSale.id,
      referenceNumber: originalSale.invoiceNumber,
      description: 'Penjualan POS lama',
      totalDebit: 134_000,
      totalCredit: 134_000,
      lines: [],
      createdBy: 'Owner Emura',
      createdAt: originalSale.createdAt,
    },
  ];

  // 1. RBAC: role non-MASTER/OWNER ditolak tanpa mengubah state
  for (const blockedRole of ['ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG'] as const) {
    const denied = updatePosSaleRecord({
      saleId: originalSale.id,
      actorRole: blockedRole,
      actorName: 'Tester',
      input: { cashierId: 'USR-KASIR-SITI' },
      appUsers,
      salesTransactions: [originalSale],
      salesRows: initialSalesRows,
      products: [basePhysical],
      depositAccounts: [baseDeposit],
      cashAccounts: [tunaiAcc, qrisAcc, bankAcc],
      customers: [umumCust, memberCust],
      discountRules: [],
      discountCodes: [],
      rewardRedemptions: [],
      journalEntries: initialJournals,
      todayYmd: '2026-12-14',
    });
    assert.equal(denied.ok, false);
  }

  // 2. Edit lengkap: ganti kasir, tanggal, pelanggan terdaftar, ubah qty fisik (1 dari stok 2 hasil rollback)
  //    + ubah saldo digital (modal 95.000, jual 100.000) + ubah bayar ke CAMPUR (QRIS 60.000 + Transfer 50.000)
  const edited = updatePosSaleRecord({
    saleId: originalSale.id,
    actorRole: 'OWNER',
    actorName: 'Owner Emura',
    input: {
      cashierId: 'USR-KASIR-SITI',
      saleDate: '2026-12-13',
      customerId: memberCust.id,
      isUnpaidMode: false,
      cashTendered: 0,
      qrisAmount: 60_000,
      transferAmount: 50_000,
      qrisAccountId: qrisAcc.id,
      transferAccountId: bankAcc.id,
      items: [
        {
          productId: basePhysical.id,
          qty: 1,
          customSellingPrice: 10_000,
          customPurchasePrice: 8_000,
          discountPerUnit: 0,
        },
        {
          productId: null,
          isDirectDeposit: true,
          depositAccountId: baseDeposit.id,
          customItemName: 'Transfer Saldo 100K',
          customPurchasePrice: 95_000,
          customSellingPrice: 100_000,
          qty: 1,
          discountPerUnit: 0,
        },
      ],
    },
    appUsers,
    salesTransactions: [originalSale],
    salesRows: initialSalesRows,
    products: [basePhysical],
    depositAccounts: [baseDeposit],
    cashAccounts: [tunaiAcc, qrisAcc, bankAcc],
    customers: [umumCust, memberCust],
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: [],
    journalEntries: initialJournals,
    todayYmd: '2026-12-14',
  });

  assert.equal(edited.ok, true);
  if (!edited.ok || !edited.data) throw new Error(edited.message);

  // Nomor nota, id, & createdAt asli wajib tetap dipertahankan
  assert.equal(edited.data.updatedSale.id, originalSale.id);
  assert.equal(edited.data.updatedSale.invoiceNumber, originalSale.invoiceNumber);
  assert.equal(edited.data.updatedSale.createdAt, originalSale.createdAt);
  assert.equal(edited.data.updatedSale.saleDate, '2026-12-13');
  assert.equal(edited.data.updatedSale.cashierId, 'USR-KASIR-SITI');
  assert.equal(edited.data.updatedSale.cashierName, 'Siti Kasir');
  assert.equal(edited.data.updatedSale.grandTotal, 110_000);
  assert.equal(edited.data.updatedSale.cogsTotal, 103_000); // 8.000 + 95.000
  assert.equal(edited.data.updatedSale.cashAllocated, 0);
  assert.equal(edited.data.updatedSale.qrisAllocated, 60_000);
  assert.equal(edited.data.updatedSale.transferAllocated, 50_000);
  assert.equal(edited.data.updatedSale.qrisAccountId, qrisAcc.id);
  assert.equal(edited.data.updatedSale.transferAccountId, bankAcc.id);

  // Stok fisik: rollback +2 (jadi 2), kurangi 1 => sisa 1; terjual 1, omzet 10.000
  const updatedProd = edited.data.products.find((p) => p.id === basePhysical.id)!;
  assert.equal(updatedProd.stockToko, 1);
  assert.equal(updatedProd.stockGudang, 5);
  assert.equal(updatedProd.stockQty, 6);
  assert.equal(updatedProd.soldQty, 1);
  assert.equal(updatedProd.soldRevenue, 10_000);

  // Saldo deposit: 500.000 + 48.000 (rollback) - 95.000 (baru) = 453.000
  const updatedDep = edited.data.depositAccounts.find((d) => d.id === baseDeposit.id)!;
  assert.equal(updatedDep.balance, 453_000);
  const digitalItem = edited.data.updatedSale.items.find((i) => i.productType === 'SALDO_DIGITAL')!;
  assert.equal(digitalItem.depositOpeningBalance, 548_000);
  assert.equal(digitalItem.depositClosingBalance, 453_000);

  // Rekening KAS: Tunai kembali ke 1.000.000; QRIS +60.000 = 260.000; Bank +50.000 = 350.000
  assert.equal(edited.data.cashAccounts.find((c) => c.id === tunaiAcc.id)!.balance, 1_000_000);
  assert.equal(edited.data.cashAccounts.find((c) => c.id === qrisAcc.id)!.balance, 260_000);
  assert.equal(edited.data.cashAccounts.find((c) => c.id === bankAcc.id)!.balance, 350_000);

  // Pelanggan lama (UMUM) ter-rollback ke 0, pelanggan baru menerima tagihan, lunas & 11 poin
  const nextUmum = edited.data.customers.find((c) => c.id === umumCust.id)!;
  assert.equal(nextUmum.invoiceCount, 0);
  assert.equal(nextUmum.totalBilled, 0);
  assert.equal(nextUmum.totalPaid, 0);
  assert.equal(nextUmum.pointsBalance, 0);
  const nextMember = edited.data.customers.find((c) => c.id === memberCust.id)!;
  assert.equal(nextMember.invoiceCount, 1);
  assert.equal(nextMember.totalBilled, 110_000);
  assert.equal(nextMember.totalPaid, 110_000);
  assert.equal(nextMember.pointsBalance, 11);

  // Jurnal GL seimbang & salesRows tersinkronisasi
  assert.equal(edited.data.salesRows.length, 1);
  assert.equal(edited.data.salesRows[0].grandTotal, 110_000);
  assert.equal(edited.data.salesRows[0].cashierId, 'USR-KASIR-SITI');
  const updatedJournal = edited.data.journalEntries.find(
    (j) => j.referenceType === 'POS_SALE' && j.referenceId === originalSale.id
  )!;
  assert.equal(updatedJournal.entryDate, '2026-12-13');
  assert.equal(updatedJournal.totalDebit, updatedJournal.totalCredit);
  assert.equal(updatedJournal.totalDebit, 213_000); // 110.000 + 103.000 COGS

  // 3. Ubah dari LUNAS -> PIUTANG (Belum Dibayar) pada pelanggan terdaftar
  const editedPiutang = updatePosSaleRecord({
    saleId: originalSale.id,
    actorRole: 'MASTER',
    actorName: 'Master Sistem',
    input: {
      customerId: memberCust.id,
      isUnpaidMode: true,
      cashTendered: 0,
      qrisAmount: 0,
      transferAmount: 0,
    },
    appUsers,
    salesTransactions: edited.data.salesTransactions,
    salesRows: edited.data.salesRows,
    products: edited.data.products,
    depositAccounts: edited.data.depositAccounts,
    cashAccounts: edited.data.cashAccounts,
    customers: edited.data.customers,
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: edited.data.rewardRedemptions,
    journalEntries: edited.data.journalEntries,
    todayYmd: '2026-12-14',
  });
  assert.equal(editedPiutang.ok, true);
  if (!editedPiutang.ok || !editedPiutang.data) throw new Error(editedPiutang.message);
  assert.equal(editedPiutang.data.updatedSale.paymentStatus, 'BELUM_DIBAYAR');
  assert.equal(editedPiutang.data.updatedSale.receivableAmount, 110_000);
  // Saldo QRIS dan Bank sebelumnya otomatis kembali ke 200.000 & 300.000
  assert.equal(editedPiutang.data.cashAccounts.find((c) => c.id === qrisAcc.id)!.balance, 200_000);
  assert.equal(editedPiutang.data.cashAccounts.find((c) => c.id === bankAcc.id)!.balance, 300_000);
  const memberWithAr = editedPiutang.data.customers.find((c) => c.id === memberCust.id)!;
  assert.equal(memberWithAr.receivableBalance, 110_000);
  assert.equal(memberWithAr.totalPaid, 0);
  const piutangJournal = editedPiutang.data.journalEntries.find(
    (j) => j.referenceType === 'POS_SALE' && j.referenceId === originalSale.id
  )!;
  assert.equal(
    piutangJournal.lines.some((l) => l.accountCode === '1201' && l.debit === 110_000),
    true
  );

  // 4. Validasi gagal: Piutang untuk UMUM, stok toko kurang, atau saldo deposit kurang
  const umumPiutangRejected = updatePosSaleRecord({
    saleId: originalSale.id,
    actorRole: 'MASTER',
    input: {
      customerId: umumCust.id,
      isUnpaidMode: true,
    },
    appUsers,
    salesTransactions: editedPiutang.data.salesTransactions,
    salesRows: editedPiutang.data.salesRows,
    products: editedPiutang.data.products,
    depositAccounts: editedPiutang.data.depositAccounts,
    cashAccounts: editedPiutang.data.cashAccounts,
    customers: editedPiutang.data.customers,
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: [],
    journalEntries: editedPiutang.data.journalEntries,
    todayYmd: '2026-12-14',
  });
  assert.equal(umumPiutangRejected.ok, false);

  const stockExceeded = updatePosSaleRecord({
    saleId: originalSale.id,
    actorRole: 'OWNER',
    input: {
      items: [{ productId: basePhysical.id, qty: 99 }],
    },
    appUsers,
    salesTransactions: editedPiutang.data.salesTransactions,
    salesRows: editedPiutang.data.salesRows,
    products: editedPiutang.data.products,
    depositAccounts: editedPiutang.data.depositAccounts,
    cashAccounts: editedPiutang.data.cashAccounts,
    customers: editedPiutang.data.customers,
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: [],
    journalEntries: editedPiutang.data.journalEntries,
    todayYmd: '2026-12-14',
  });
  assert.equal(stockExceeded.ok, false);

  const depositExceeded = updatePosSaleRecord({
    saleId: originalSale.id,
    actorRole: 'OWNER',
    input: {
      items: [
        {
          productId: null,
          isDirectDeposit: true,
          depositAccountId: baseDeposit.id,
          customItemName: 'Over Deposit',
          customPurchasePrice: 1_500_000,
          customSellingPrice: 1_600_000,
          qty: 1,
        },
      ],
    },
    appUsers,
    salesTransactions: editedPiutang.data.salesTransactions,
    salesRows: editedPiutang.data.salesRows,
    products: editedPiutang.data.products,
    depositAccounts: editedPiutang.data.depositAccounts,
    cashAccounts: editedPiutang.data.cashAccounts,
    customers: editedPiutang.data.customers,
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: [],
    journalEntries: editedPiutang.data.journalEntries,
    todayYmd: '2026-12-14',
  });
  assert.equal(depositExceeded.ok, false);

  // 5. Verifikasi kontrol UI lengkap di PenjualanPage.tsx & RPC 0025
  const penjualanPageCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PenjualanPage.tsx'),
    'utf8'
  );
  assert.equal(penjualanPageCode.includes('Tambah Barang Fisik'), true);
  assert.equal(penjualanPageCode.includes('Tambah Saldo Digital'), true);
  assert.equal(penjualanPageCode.includes('edit-cash-tendered'), true);
  assert.equal(penjualanPageCode.includes('edit-qris-account'), true);
  assert.equal(penjualanPageCode.includes('edit-transfer-account'), true);

  const sql0025 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0025_pos_sale_update_rpc.sql'),
    'utf8'
  );
  assert.equal(sql0025.includes('DELETE FROM public.sale_items'), true);
  assert.equal(sql0025.includes('UPDATE public.deposit_accounts'), true);
  assert.equal(sql0025.includes('UPDATE public.cash_accounts'), true);
  assert.equal(sql0025.includes('INSERT INTO public.journal_lines'), true);
  assert.equal(sql0025.includes('NOTIFY pgrst'), true);
});

test('Tab SQL Migrasi menampilkan 0025_pos_sale_update_rpc.sql & otomatis menghapus migrasi yang sudah dijalankan', () => {
  const sqlMigrationsCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'data', 'sqlMigrations.ts'),
    'utf8'
  );
  assert.equal(sqlMigrationsCode.includes('0025_pos_sale_update_rpc.sql'), true);
  assert.equal(sqlMigrationsCode.includes('0024_pos_cashier_assignment.sql'), true);
  assert.equal(sqlMigrationsCode.includes('BASELINE_EXECUTED_MIGRATION_IDS'), true);
  assert.equal(sqlMigrationsCode.includes('getPendingSqlMigrations'), true);

  const pengaturanCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'PengaturanPage.tsx'),
    'utf8'
  );
  assert.equal(pengaturanCode.includes('getPendingSqlMigrations(executedMigrationIds)'), true);
  assert.equal(pengaturanCode.includes('Cek Status Database'), true);
  assert.equal(pengaturanCode.includes('Semua Migrasi SQL Sudah Dijalankan'), true);

  const contextCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'context', 'EmuraDataContext.tsx'),
    'utf8'
  );
  assert.equal(contextCode.includes('detected0024Ready'), true);
  assert.equal(contextCode.includes('detected0025Ready'), true);
  assert.equal(contextCode.includes('executedMigrationIds'), true);

  const sql0025 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0025_pos_sale_update_rpc.sql'),
    'utf8'
  );
  assert.equal(sql0025.includes('emura_get_schema_version'), true);
  assert.equal(sql0025.includes("'version', '0025'"), true);
  assert.equal(sql0025.includes("'pos_sale_update_ready', TRUE"), true);
  assert.equal(sql0025.includes("'pos_sale_update_v2_ready', TRUE"), true);
  assert.equal(sql0025.includes('v_promo RECORD'), false);
  assert.equal(sql0025.includes('v_customer RECORD'), false);
  assert.equal(sql0025.includes('v_reward RECORD'), false);
});

test('Pemilihan rekening KAS TUNAI pada POS & Edit Nota menegakkan tipe TUNAI dengan default KAS TUNAI dan terintegrasi ke Buku Kas, GL, Hapus & Reset', () => {
  const cashAccounts: CashAccount[] = [
    {
      id: 'kas-brankas',
      code: 'TUNAI-BRANKAS',
      name: 'Brankas Cadangan',
      type: 'TUNAI',
      balance: 500_000,
      isActive: true,
    },
    {
      id: 'kas-tunai-main',
      code: 'KAS-TUNAI',
      name: 'KAS TUNAI',
      type: 'TUNAI',
      balance: 1_000_000,
      isActive: true,
    },
    {
      id: 'bank-bca',
      code: 'BCA',
      name: 'Bank BCA',
      type: 'BANK',
      balance: 2_500_000,
      isActive: true,
    },
    {
      id: 'qris-main',
      code: 'QRIS-01',
      name: 'QRIS Utama',
      type: 'QRIS',
      balance: 400_000,
      isActive: true,
    },
  ];

  // 1. Default TUNAI wajib memilih KAS TUNAI meski muncul di urutan kedua
  const sortedTunai = sortTunaiCashAccounts(cashAccounts);
  assert.equal(sortedTunai.length, 2);
  assert.equal(sortedTunai[0].id, 'kas-tunai-main');
  assert.equal(resolvePosTargetCashAccount(cashAccounts, 'TUNAI')?.id, 'kas-tunai-main');

  // 2. Jika explicitId bukan tipe TUNAI (misal Bank BCA), channel TUNAI menolak dan fallback ke KAS TUNAI
  assert.equal(resolvePosTargetCashAccount(cashAccounts, 'TUNAI', 'bank-bca')?.id, 'kas-tunai-main');
  assert.equal(resolvePosTargetCashAccount(cashAccounts, 'TUNAI', 'kas-brankas')?.id, 'kas-brankas');

  // 3. Edit Nota: menolak non-TUNAI untuk cashAccountId, berhasil memindahkan saldo & GL antar rekening TUNAI
  const appUsers: AppUserRecord[] = [
    {
      id: 'u-master',
      email: 'master@emura.id',
      username: 'master',
      fullName: 'Master Sistem',
      role: 'MASTER',
      storeName: 'EMURA',
      isActive: true,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];
  const product: ProductItem = {
    id: 'prod-1',
    sku: 'ACC-01',
    barcode: '8991',
    name: 'Kabel Data USB-C',
    productType: 'FISIK',
    categoryCode: 'AKS',
    categoryName: 'Aksesoris',
    brandName: 'EMURA',
    unitName: 'PCS',
    supplierName: 'Supp',
    purchasePrice: 15_000,
    sellingPrice: 30_000,
    stockQty: 20,
    stockGudang: 10,
    stockToko: 10,
    minimumStock: 2,
    rackLocation: 'A1',
    soldQty: 2,
    soldRevenue: 60_000,
    isActive: true,
  };
  const customers: CustomerRecord[] = [
    {
      id: 'cust-umum',
      code: 'UMUM',
      name: 'UMUM / CASH',
      phone: '-',
      level: 'BARU',
      customDiscountPercent: 0,
      invoiceCount: 1,
      totalBilled: 60_000,
      totalPaid: 60_000,
      receivableBalance: 0,
      pointsBalance: 0,
      consentGranted: false,
      isActive: true,
    },
  ];
  const sale: SalesTransactionRecord = {
    id: 'sale-tunai-1',
    invoiceNumber: 'INV-20261214-TUNAI',
    saleDate: '2026-12-14',
    createdAt: '2026-12-14T10:00:00Z',
    cashierId: 'u-master',
    cashierName: 'Master Sistem',
    cashierUsername: 'master',
    cashierRole: 'MASTER',
    customerId: 'cust-umum',
    customerCode: 'UMUM',
    customerName: 'UMUM / CASH',
    customerLevel: 'BARU',
    paymentStatus: 'LUNAS',
    subtotal: 60_000,
    discountTotal: 0,
    grandTotal: 60_000,
    cogsTotal: 30_000,
    cashAllocated: 60_000,
    qrisAllocated: 0,
    transferAllocated: 0,
    receivableAmount: 0,
    changeDue: 0,
    cashAccountId: 'kas-tunai-main',
    cashAccountName: 'KAS TUNAI',
    qrisAccountId: null,
    qrisAccountName: '',
    transferAccountId: null,
    transferAccountName: '',
    items: [
      {
        id: 'si-1',
        productId: 'prod-1',
        sku: 'ACC-01',
        itemName: 'Kabel Data USB-C',
        productType: 'FISIK',
        qty: 2,
        unitPrice: 30_000,
        purchasePrice: 15_000,
        lineTotal: 60_000,
        profitAmount: 30_000,
      },
    ],
  };

  const invalidCashChoice = updatePosSaleRecord({
    saleId: sale.id,
    actorRole: 'MASTER',
    input: { cashAccountId: 'bank-bca', cashTendered: 60_000 },
    appUsers,
    salesTransactions: [sale],
    salesRows: [],
    products: [product],
    depositAccounts: [],
    cashAccounts,
    customers,
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: [],
    journalEntries: [],
    todayYmd: '2026-12-14',
  });
  assert.equal(invalidCashChoice.ok, false);

  const movedToBrankas = updatePosSaleRecord({
    saleId: sale.id,
    actorRole: 'OWNER',
    input: { cashAccountId: 'kas-brankas', cashTendered: 60_000 },
    appUsers,
    salesTransactions: [sale],
    salesRows: [],
    products: [product],
    depositAccounts: [],
    cashAccounts,
    customers,
    discountRules: [],
    discountCodes: [],
    rewardRedemptions: [],
    journalEntries: [],
    todayYmd: '2026-12-14',
  });
  assert.equal(movedToBrankas.ok, true);
  if (!movedToBrankas.ok || !movedToBrankas.data) throw new Error(movedToBrankas.message);

  // KAS TUNAI berkurang 60rb (1.000.000 -> 940.000) dan Brankas Cadangan bertambah 60rb (500.000 -> 560.000)
  assert.equal(movedToBrankas.data.cashAccounts.find((c) => c.id === 'kas-tunai-main')!.balance, 940_000);
  assert.equal(movedToBrankas.data.cashAccounts.find((c) => c.id === 'kas-brankas')!.balance, 560_000);
  assert.equal(movedToBrankas.data.updatedSale.cashAccountId, 'kas-brankas');
  assert.equal(movedToBrankas.data.updatedSale.cashAccountName, 'Brankas Cadangan');

  // GL & Buku Kas mencatat nama & ID rekening KAS TUNAI terpilih
  const editedJournal = movedToBrankas.data.journalEntries[0];
  assert.equal(
    editedJournal.lines.some((l) => l.accountCode === '1101' && l.accountName === 'Brankas Cadangan' && l.debit === 60_000),
    true
  );
  assert.equal(describePaymentSummary(movedToBrankas.data.updatedSale).includes('Brankas Cadangan'), true);

  const ledgerBrankas = buildCashLedgerReport({
    cashAccounts: movedToBrankas.data.cashAccounts,
    sales: movedToBrankas.data.salesTransactions,
    purchases: [],
    expenses: [],
    depositTopups: [],
    customerPayments: [],
    journals: [],
    cashAccountFilterId: 'kas-brankas',
  });
  assert.equal(ledgerBrankas.length, 1);
  assert.equal(ledgerBrankas[0].cashAccountId, 'kas-brankas');
  assert.equal(ledgerBrankas[0].inflow, 60_000);

  // Hapus & Reset mengembalikan saldo rekening Brankas Cadangan persis ke 500.000
  const afterDelete = rollbackPosSalesBatch({
    saleIdsToDelete: [sale.id],
    salesTransactions: movedToBrankas.data.salesTransactions,
    salesRows: movedToBrankas.data.salesRows,
    products: movedToBrankas.data.products,
    depositAccounts: movedToBrankas.data.depositAccounts,
    cashAccounts: movedToBrankas.data.cashAccounts,
    customers: movedToBrankas.data.customers,
    rewardRedemptions: movedToBrankas.data.rewardRedemptions,
    journalEntries: movedToBrankas.data.journalEntries,
  });
  assert.equal(afterDelete.cashAccounts.find((c) => c.id === 'kas-brankas')!.balance, 500_000);
  assert.equal(afterDelete.cashAccounts.find((c) => c.id === 'kas-tunai-main')!.balance, 940_000);

  const afterReset = rollbackAllTransactionsForReset({
    salesTransactions: movedToBrankas.data.salesTransactions,
    purchases: [],
    expenses: [],
    depositTopups: [],
    depositTransfers: [],
    customerPayments: [],
    stockTransfers: [],
    stockAdjustments: [],
    rewardRedemptions: [],
    journalEntries: [],
    cashAccounts: movedToBrankas.data.cashAccounts,
    depositAccounts: movedToBrankas.data.depositAccounts,
    products: movedToBrankas.data.products,
    customers: movedToBrankas.data.customers,
  });
  assert.equal(afterReset.cashAccounts.find((c) => c.id === 'kas-brankas')!.balance, 500_000);

  // Verifikasi UI PosPage, PenjualanPage, Context & Migrasi 0026
  const posCode = fs.readFileSync(path.resolve(process.cwd(), 'src', 'pages', 'PosPage.tsx'), 'utf8');
  assert.equal(posCode.includes('pay-cash-acc'), true);
  assert.equal(posCode.includes('pay-cash-acc-mix'), true);
  assert.equal(posCode.includes('sortTunaiCashAccounts'), true);

  const penjualanCode = fs.readFileSync(path.resolve(process.cwd(), 'src', 'pages', 'PenjualanPage.tsx'), 'utf8');
  assert.equal(penjualanCode.includes('edit-cash-account'), true);
  assert.equal(penjualanCode.includes('sortTunaiCashAccounts'), true);

  const sqlMigrationsCode = fs.readFileSync(path.resolve(process.cwd(), 'src', 'data', 'sqlMigrations.ts'), 'utf8');
  assert.equal(sqlMigrationsCode.includes('0026_pos_cash_account_selection.sql'), true);

  const contextCode = fs.readFileSync(path.resolve(process.cwd(), 'src', 'context', 'EmuraDataContext.tsx'), 'utf8');
  assert.equal(contextCode.includes('detected0026Ready'), true);
  assert.equal(contextCode.includes('p_cash_account_id'), true);

  const sql0026 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase', 'migrations', '0026_pos_cash_account_selection.sql'),
    'utf8'
  );
  assert.equal(sql0026.includes('emura_resolve_default_tunai_account_id'), true);
  assert.equal(sql0026.includes('ADD COLUMN IF NOT EXISTS cash_account_id'), true);
  assert.equal(sql0026.includes("'version', '0026'"), true);
  assert.equal(sql0026.includes("'pos_cash_account_selection_ready', TRUE"), true);
  assert.equal(sql0026.includes("'pos_sale_update_v2_ready', TRUE"), true);
  assert.equal(sql0026.includes('v_promo RECORD'), false);
  assert.equal(sql0026.includes('v_customer RECORD'), false);
  assert.equal(sql0026.includes('v_reward RECORD'), false);
  assert.equal(sql0026.includes('NOTIFY pgrst'), true);
});

test('Menu Laporan Kas menampilkan semua uang dalam rekening KAS dan dibatasi khusus Master, Owner, dan akun izin Keuangan', () => {
  // 1. Verifikasi RBAC izin Keuangan (Master, Owner, Keuangan = ya; Kasir, Admin, Gudang = tidak kecuali override)
  assert.equal(resolveEffectiveSensitiveFinance('MASTER'), true);
  assert.equal(resolveEffectiveSensitiveFinance('OWNER'), true);
  assert.equal(resolveEffectiveSensitiveFinance('KEUANGAN'), true);
  assert.equal(resolveEffectiveSensitiveFinance('ADMIN'), false);
  assert.equal(resolveEffectiveSensitiveFinance('KASIR'), false);
  assert.equal(resolveEffectiveSensitiveFinance('GUDANG'), false);
  assert.equal(
    resolveEffectiveSensitiveFinance('ADMIN', {
      userId: 'u-adm',
      moduleAccess: {},
      sensitiveFinanceAllowed: true,
      updatedAt: '2026-12-14T00:00:00Z',
      updatedBy: 'Master Sistem',
    }),
    true
  );

  // 2. Verifikasi tab Laporan Kas, guard akses, ringkasan, tabel & ekspor di LaporanPage.tsx
  const laporanCode = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'LaporanPage.tsx'),
    'utf8'
  );
  assert.equal(laporanCode.includes("'kas'"), true);
  assert.equal(laporanCode.includes("setTab('kas')"), true);
  assert.equal(laporanCode.includes('Laporan Kas'), true);
  assert.equal(laporanCode.includes('Total Semua Uang Dalam Rekening Kas'), true);
  assert.equal(laporanCode.includes('Daftar Semua Uang Dalam Rekening Kas'), true);
  assert.equal(laporanCode.includes('allowSensitiveFinance && tab === \'kas\''), true);
  assert.equal(laporanCode.includes('emura_laporan_kas'), true);
});







