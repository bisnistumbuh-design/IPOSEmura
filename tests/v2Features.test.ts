import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  aggregateStockTransferItems,
  buildBalanceSheetReport,
  buildCashLedgerReport,
  buildCustomerPaymentJournalLines,
  buildDepositTopupJournalLines,
  buildExpenseOrCapitalJournalLines,
  buildPosSaleJournalLines,
  buildProfitLossReport,
  buildRewardRedemptionJournalLines,
  findCanonicalCategory,
  formatDepositDropdownLabel,
  resolveDepositBalanceName,
  resolveProductLifecycleType,
  resolveProductStocks,
  summarizeStockTransfersByProduct,
  validatePhysicalStoreStockAvailability,
} from '../src/utils/purchaseAndAccounting';
import {
  mapMatrixToImportRecords,
  parseCsvMatrix,
  parseXlsxMatrix,
} from '../src/utils/spreadsheetImporter';
import { buildXlsxUint8Array } from '../src/utils/reportExporter';
import {
  buildBackupPayload,
  parseAndValidateBackupJson,
} from '../src/utils/backupSerializer';
import {
  canManageStockTransfer,
  resolveEffectiveModuleAccess,
  resolveEffectiveSensitiveFinance,
} from '../src/utils/rbac';
import {
  calculateCartSummary,
  findExactBarcodeOrSkuMatch,
  findPosProductsByQuery,
  formatPromoTermsSummary,
  getCartLineName,
  getCartLinePurchasePrice,
  getCartLineUnitPrice,
  getJakartaDateParts,
  resolvePromoCodeDiscount,
} from '../src/utils/posCalculator';
import type { CartItem, DiscountCodeRecord } from '../src/types/emura';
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






