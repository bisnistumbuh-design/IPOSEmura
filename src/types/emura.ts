export type EmuraRole =
  | 'MASTER'
  | 'OWNER'
  | 'ADMIN'
  | 'KEUANGAN'
  | 'KASIR'
  | 'GUDANG';

export type ModuleId =
  | 'dashboard'
  | 'pos'
  | 'penjualan'
  | 'pembelian'
  | 'mutasi'
  | 'stok_opname'
  | 'saldo_digital'
  | 'master'
  | 'akuntansi'
  | 'laporan'
  | 'rekap_harian'
  | 'kekurangan_kasir'
  | 'pelanggan'
  | 'pengaturan';

export type PermissionAction =
  | 'VIEW'
  | 'CREATE'
  | 'EDIT'
  | 'APPROVE'
  | 'VOID'
  | 'EXPORT'
  | 'ADMIN';

export type PeriodFilter = 'harian' | 'mingguan' | 'bulanan' | 'tahunan' | 'rentang';

export type ProductType = 'FISIK' | 'SALDO_DIGITAL';

export type CustomerLevel = 'BARU' | 'LOYAL' | 'VIP';

export type DiscountType = 'PERCENT' | 'NOMINAL';

export interface DemoUser {
  id: string;
  fullName: string;
  email: string;
  username: string;
  role: EmuraRole;
  storeName: string;
  tenantName: string;
  tenantId?: string;
  storeId?: string;
}

export type ProductLifecycleType = 'EXPIRY' | 'WARRANTY' | 'NONE';

export type ExpiryWarningStatus = 'TANPA_TANGGAL' | 'KEDALUWARSA' | 'SEGERA_KEDALUWARSA' | 'AKTIF';

export type StockLocation = 'GUDANG' | 'TOKO';

export interface ProductKindRecord {
  id: string;
  name: string;
  stockMode: ProductType;
  isActive: boolean;
}

export interface ProductCategoryRecord {
  id: string;
  code: string;
  name: string;
  jenisProduk?: string;
  productType: ProductType;
  lifecycleType: ProductLifecycleType;
  isActive: boolean;
  description?: string;
}

export interface ProductItem {
  id: string;
  sku: string;
  barcode: string;
  name: string;
  jenisProduk?: string;
  productType: ProductType;
  categoryCode: string;
  categoryName: string;
  depositAccountId?: string | null;
  depositAccountName?: string;
  brandName: string;
  unitName: string;
  supplierName: string;
  purchasePrice: number;
  sellingPrice: number;
  stockQty: number;
  stockGudang?: number;
  stockToko?: number;
  minimumStock: number;
  rackLocation: string;
  expiryDate?: string;
  warrantyMonths?: number;
  soldQty: number;
  soldRevenue: number;
  isActive: boolean;
}

export interface CashAccount {
  id: string;
  code: string;
  name: string;
  type: 'TUNAI' | 'BANK' | 'EWALLET' | 'QRIS';
  balance: number;
  isActive?: boolean;
}

export interface DepositAccount {
  id: string;
  code: string;
  provider: string;
  accountName: string;
  balance: number;
  isActive?: boolean;
}

export interface SupplierRecord {
  id: string;
  code: string;
  name: string;
  phone: string;
  address: string;
  paymentTermDays: number;
  isActive: boolean;
}

export interface CustomerDiscountRule {
  id: string;
  level: CustomerLevel;
  name: string;
  discountType: DiscountType;
  discountValue: number;
  minSpend: number;
  maxDiscountAmount: number | null;
  description: string;
  isActive: boolean;
}

export type PromoTargetScope = 'ALL_ITEMS' | 'PHYSICAL_ONLY' | 'SPECIFIC_PRODUCTS';
export type PromoScheduleScope = 'ANY_DAY' | 'SPECIFIC_DAYS' | 'DATE_RANGE';
export type PromoMode = 'UMUM' | 'BERSYARAT';
export type PromoCustomerScope = 'ALL_CUSTOMERS' | 'MEMBERS_ONLY' | 'SPECIFIC_LEVELS';

export interface DiscountCodeRecord {
  id: string;
  code: string;
  name: string;
  promoMode?: PromoMode;
  discountType: DiscountType;
  discountValue: number;
  minSpend: number;
  maxDiscountAmount: number | null;
  targetScope: PromoTargetScope;
  targetProductIds: string[];
  customerScope?: PromoCustomerScope;
  allowedCustomerLevels?: CustomerLevel[];
  scheduleScope: PromoScheduleScope;
  allowedDays: number[]; // 0 = Minggu ... 6 = Sabtu (Asia/Jakarta)
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  isActive: boolean;
  description?: string;
}

export interface CustomerRecord {
  id: string;
  code: string;
  name: string;
  phone: string;
  level: CustomerLevel;
  customDiscountPercent: number;
  invoiceCount: number;
  totalBilled: number;
  totalPaid: number;
  receivableBalance: number;
  pointsBalance: number;
  consentGranted: boolean;
  isActive?: boolean;
}

export interface AppUserRecord {
  id: string;
  email: string;
  username: string;
  fullName: string;
  role: EmuraRole;
  storeName: string;
  isActive: boolean;
  createdAt: string;
}

export interface CartItem {
  lineId?: string;
  product: ProductItem;
  qty: number;
  discountPerUnit: number;
  depositAccountId?: string | null;
  isDirectDeposit?: boolean;
  customItemName?: string;
  customPurchasePrice?: number;
  customSellingPrice?: number;
}

export interface AuditLogItem {
  id: string;
  timestamp: string;
  actorName: string;
  actorRole: EmuraRole;
  module: string;
  action: string;
  summary: string;
}

export interface SalesSummaryRecord {
  id: string;
  createdAt: string;
  saleDate?: string;
  grandTotal: number;
  cogsTotal: number;
  hasDigitalItem?: boolean;
  digitalAmount?: number;
  physicalAmount?: number;
  cashierId?: string;
  cashierName?: string;
}

export interface SaleLineItemRecord {
  id: string;
  productId: string | null;
  sku: string;
  itemName: string;
  jenisProduk?: string;
  productType: ProductType;
  depositAccountId?: string | null;
  depositAccountName?: string;
  depositOpeningBalance?: number;
  depositClosingBalance?: number;
  profitAmount?: number;
  qty: number;
  unitPrice: number;
  purchasePrice: number;
  lineTotal: number;
}

export interface SalesTransactionRecord {
  id: string;
  invoiceNumber: string;
  createdAt: string;
  saleDate?: string;
  cashierId: string;
  cashierName: string;
  cashierUsername: string;
  cashierRole: EmuraRole;
  customerId: string | null;
  customerCode: string;
  customerName: string;
  customerLevel: CustomerLevel;
  paymentStatus: 'LUNAS' | 'BELUM_DIBAYAR' | 'SEBAGIAN' | 'VOID';
  subtotal: number;
  discountTotal: number;
  promoCode?: string | null;
  promoDiscountAmount?: number;
  grandTotal: number;
  cogsTotal: number;
  cashAllocated: number;
  qrisAllocated: number;
  transferAllocated: number;
  receivableAmount: number;
  changeDue: number;
  cashAccountId?: string | null;
  cashAccountName?: string;
  qrisAccountId?: string | null;
  qrisAccountName?: string;
  transferAccountId?: string | null;
  transferAccountName: string;
  rewardRedemptionId?: string | null;
  rewardDiscountAmount?: number;
  items: SaleLineItemRecord[];
}

export type PurchasePaymentMethod = 'KREDIT' | 'TUNAI_KAS';

export type PurchasePaymentStatus = 'LUNAS' | 'BELUM_LUNAS';

export interface PurchaseLineRecord {
  id: string;
  productId: string;
  sku: string;
  itemName: string;
  categoryCode: string;
  qty: number;
  unitCost: number;
  lineTotal: number;
  expiryDate?: string;
  warrantyMonths?: number;
  warrantyUntil?: string;
}

export interface PurchaseRecord {
  id: string;
  invoiceNumber: string;
  supplierInvoiceNo: string;
  purchaseDate: string;
  supplierId: string;
  supplierName: string;
  targetLocation?: StockLocation;
  paymentMethod: PurchasePaymentMethod;
  cashAccountId: string | null;
  cashAccountName: string;
  paymentStatus: PurchasePaymentStatus;
  subtotal: number;
  otherCost: number;
  grandTotal: number;
  paidAmount: number;
  remainingDebt: number;
  notes: string;
  createdBy: string;
  createdAt: string;
  items: PurchaseLineRecord[];
}

export type StockTransferStatus = 'DRAFT' | 'DIPROSES' | 'DIBATALKAN';

export interface StockTransferItemRecord {
  id: string;
  productId: string;
  sku: string;
  itemName: string;
  qty: number;
  beforeGudang?: number;
  afterGudang?: number;
  beforeToko?: number;
  afterToko?: number;
}

export interface StockTransferRecord {
  id: string;
  transferNumber: string;
  transferDate: string;
  fromLocation: StockLocation;
  toLocation: StockLocation;
  status?: StockTransferStatus;
  idempotencyKey?: string;
  notes: string;
  createdBy: string;
  createdByUsername?: string;
  createdByRole?: EmuraRole;
  totalQty?: number;
  createdAt: string;
  processedAt?: string;
  processedBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelReason?: string;
  items: StockTransferItemRecord[];
}

export type StockAdjustmentStatus =
  | 'DRAFT'
  | 'MENUNGGU_PERSETUJUAN'
  | 'DISETUJUI'
  | 'DITOLAK'
  | 'DIPROSES'
  | 'DIBATALKAN';

export type OpnameItemCheckStatus =
  | 'BELUM_DIPERIKSA'
  | 'SESUAI'
  | 'KELEBIHAN'
  | 'KEKURANGAN';

export interface StockAdjustmentItemRecord {
  id: string;
  productId: string;
  sku: string;
  itemName: string;
  location: StockLocation;
  systemQty: number;
  actualQty: number | null;
  diffQty: number;
  unitCost: number;
  valueDelta: number;
  reason: string;
  statusCheck?: OpnameItemCheckStatus;
  snapshotUpdatedAt?: string;
}

export interface StockAdjustmentRecord {
  id: string;
  adjustmentNumber: string;
  adjustmentDate: string;
  location: StockLocation;
  status?: StockAdjustmentStatus;
  idempotencyKey?: string;
  stockSnapshotAt?: string;
  notes: string;
  totalPlusQty: number;
  totalMinusQty: number;
  netValueDelta: number;
  createdBy: string;
  createdByUsername?: string;
  createdByRole?: EmuraRole;
  createdAt: string;
  submittedAt?: string;
  submittedBy?: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectedReason?: string;
  processedAt?: string;
  processedBy?: string;
  updatedAt?: string;
  updatedBy?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  cancelReason?: string;
  items: StockAdjustmentItemRecord[];
}

export type JournalRefType =
  | 'POS_SALE'
  | 'PURCHASE'
  | 'AP_PAYMENT'
  | 'AR_PAYMENT'
  | 'REWARD_REDEMPTION'
  | 'DEPOSIT_TOPUP'
  | 'DEPOSIT_TRANSFER'
  | 'INTERNAL_TRANSFER'
  | 'EXPENSE'
  | 'CAPITAL'
  | 'STOCK_OPNAME';

export interface JournalLineRecord {
  id: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
}

export interface JournalEntryRecord {
  id: string;
  entryDate: string;
  referenceType: JournalRefType;
  referenceId: string;
  referenceNumber: string;
  description: string;
  totalDebit: number;
  totalCredit: number;
  lines: JournalLineRecord[];
  createdBy: string;
  createdAt: string;
}

export type ExpenseCategoryType = 'OPERASIONAL' | 'ADMIN_BANK' | 'PRIVE' | 'MODAL' | 'CUSTOM';

export interface CustomExpenseCategory {
  id: string;
  code: string;
  name: string;
  accountCode: string;
  isActive: boolean;
  createdAt?: string;
}

export interface ExpenseRecord {
  id: string;
  expenseCode: string;
  entryType: ExpenseCategoryType;
  customCategoryId?: string | null;
  customCategoryName?: string;
  accountCode?: string;
  description: string;
  cashAccountId: string;
  cashAccountName: string;
  amount: number;
  entryDate: string;
  createdBy: string;
  createdAt: string;
}

export interface DepositTopupRecord {
  id: string;
  topupNumber: string;
  topupDate?: string;
  depositAccountId: string;
  depositAccountName: string;
  cashAccountId: string;
  cashAccountName: string;
  nominal: number;
  adminFee: number;
  totalKasOut: number;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface DepositTransferRecord {
  id: string;
  transferNumber: string;
  transferDate: string;
  fromDepositAccountId: string;
  fromDepositAccountName: string;
  toDepositAccountId: string;
  toDepositAccountName: string;
  amount: number;
  adminFee: number;
  totalFromOut: number;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface CustomerPaymentRecord {
  id: string;
  paymentNumber: string;
  paymentDate: string;
  customerId: string;
  customerName: string;
  cashAccountId: string;
  cashAccountName: string;
  amount: number;
  pointsEarned: number;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export type RewardType = 'DISKON_TAGIHAN' | 'HADIAH_BARANG';

export interface RewardRedemptionRecord {
  id: string;
  redemptionNumber: string;
  redemptionDate: string;
  customerId: string;
  customerName: string;
  rewardType: RewardType;
  pointsUsed: number;
  discountAmount: number;
  voucherCode?: string;
  productId?: string | null;
  productSku?: string;
  productName?: string;
  qty: number;
  isUsed: boolean;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface UserPermissionOverride {
  userId: string;
  moduleAccess: Partial<Record<ModuleId, boolean>>;
  sensitiveFinanceAllowed?: boolean | null;
  updatedAt: string;
  updatedBy: string;
}

export interface BalanceSheetReport {
  asOfDate: string;
  cashTotal: number;
  depositTotal: number;
  receivableTotal: number;
  inventoryGudangValue: number;
  inventoryTokoValue: number;
  inventoryTotalValue: number;
  totalAssets: number;
  payableTotal: number;
  totalLiabilities: number;
  capitalPaidIn: number;
  openingCapital?: number;
  recordedCapitalAdditions?: number;
  priveDrawings: number;
  retainedNetProfit: number;
  totalEquity: number;
  totalLiabilitiesAndEquity: number;
  isBalanced: boolean;
}

export interface CashLedgerEntry {
  id: string;
  entryDate: string;
  referenceNumber: string;
  sourceType: string;
  cashAccountId: string;
  cashAccountName: string;
  description: string;
  inflow: number;
  outflow: number;
  createdBy: string;
}

export type RecapVarianceStatus = 'KURANG' | 'LEBIH' | 'PAS';

export interface DailyRecapDepositLine {
  depositAccountId: string;
  code: string;
  accountName: string;
  provider: string;
  closingBalance: number;
  soldAmount?: number;
  soldQty?: number;
  transactionCount?: number;
}

export interface DailyRecapPhysicalKindLine {
  jenisProduk: string;
  transactionCount: number;
  totalQty: number;
  cashAmount: number;
}

export interface DailyRecapExpenseLine {
  expenseId: string;
  expenseCode: string;
  entryDate: string;
  entryType: ExpenseCategoryType;
  cashAccountId: string;
  cashAccountName: string;
  description: string;
  amount: number;
}

export type DailyShiftCode = 'ALL' | 'SHIFT_1' | 'SHIFT_2';

export type OperationalCheckStatus =
  | 'BELUM_DIPERIKSA'
  | 'SESUAI'
  | 'KELEBIHAN'
  | 'KEKURANGAN';

export interface DailyDepositCheckRecord {
  id: string;
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierScope: string;
  depositAccountId: string;
  accountName: string;
  systemOpeningBalance: number;
  systemInAmount: number;
  systemSoldAmount: number;
  systemAdjustmentAmount: number;
  systemClosingBalance: number;
  actualBalance: number | null;
  varianceAmount: number;
  status: OperationalCheckStatus;
  notes?: string;
  checkedBy?: string;
  checkedByName?: string;
  updatedAt: string;
}

export interface DailyStockCheckRecord {
  id: string;
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierScope: string;
  productId: string;
  sku: string;
  itemName: string;
  unitName: string;
  systemOpeningQty: number;
  systemPurchasedQty: number;
  systemSoldQty: number;
  systemAdjustmentQty: number;
  systemClosingQty: number;
  actualQty: number | null;
  varianceQty: number;
  status: OperationalCheckStatus;
  notes?: string;
  approvedBy?: string;
  approvedAt?: string;
  checkedBy?: string;
  checkedByName?: string;
  updatedAt: string;
}

export interface DailyCashExpenseRecord {
  id: string;
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierId: string;
  cashierName: string;
  cashAccountId?: string | null;
  description: string;
  amount: number;
  paymentMethod: 'TUNAI' | 'NON_TUNAI';
  linkedExpenseId?: string | null;
  idempotencyKey: string;
  isDeleted: boolean;
  deletedAt?: string;
  deletedBy?: string;
  deletedByName?: string;
  deleteReason?: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
}

export interface DailyCashierRecapRecord {
  id: string;
  recapNumber: string;
  recapDate: string;
  shiftCode?: DailyShiftCode;
  shiftStatus?: 'OPEN' | 'CLOSED';
  cashierId: string;
  cashierName: string;
  cashierUsername?: string;
  cashierRole?: EmuraRole;
  openingDrawerCash?: number;
  cashSalesTotal?: number;
  otherCashMutation?: number;
  actualDrawerChecked?: boolean;
  point1Total: number;
  point2Total: number;
  point3Total: number;
  systemTargetTotal: number;
  drawerCashAmount: number;
  varianceAmount: number;
  status: RecapVarianceStatus;
  notes: string;
  point1Details: DailyRecapDepositLine[];
  point2Details: DailyRecapPhysicalKindLine[];
  point3Details: DailyRecapExpenseLine[];
  createdBy: string;
  createdAt: string;
}

export type BackupFormatVersion = 'emura-backup-v2';

export interface EmuraBackupPayload {
  format: BackupFormatVersion;
  exportedAt: string;
  exportedBy: string;
  tenantName: string;
  counts: {
    products: number;
    cashAccounts: number;
    depositAccounts: number;
    suppliers: number;
    customers: number;
    salesTransactions: number;
    purchases: number;
  };
  checksum: string;
  data: {
    productCategories?: ProductCategoryRecord[];
    productKinds?: ProductKindRecord[];
    discountCodes?: DiscountCodeRecord[];
    products: ProductItem[];
    cashAccounts: CashAccount[];
    depositAccounts: DepositAccount[];
    suppliers: SupplierRecord[];
    customers: CustomerRecord[];
    discountRules: CustomerDiscountRule[];
    customExpenseCategories: CustomExpenseCategory[];
    salesTransactions: SalesTransactionRecord[];
    purchases: PurchaseRecord[];
    stockTransfers: StockTransferRecord[];
    stockAdjustments?: StockAdjustmentRecord[];
    dailyCashierRecaps?: DailyCashierRecapRecord[];
    dailyDepositChecks?: DailyDepositCheckRecord[];
    dailyStockChecks?: DailyStockCheckRecord[];
    dailyCashExpenses?: DailyCashExpenseRecord[];
    expenses: ExpenseRecord[];
    depositTopups: DepositTopupRecord[];
    depositTransfers?: DepositTransferRecord[];
    customerPayments: CustomerPaymentRecord[];
    rewardRedemptions: RewardRedemptionRecord[];
    journalEntries: JournalEntryRecord[];
    permissionOverrides: UserPermissionOverride[];
  };
}

