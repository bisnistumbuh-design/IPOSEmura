import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEMO_APP_USERS,
  DEMO_CUSTOM_EXPENSE_CATEGORIES,
  DEMO_PRODUCT_CATEGORIES,
} from '../data/demoData';
import { BASELINE_EXECUTED_MIGRATION_IDS } from '../data/sqlMigrations';
import { createEphemeralSupabaseClient, isSupabaseConfigured, supabaseClient } from '../lib/supabase';
import type {
  AppUserRecord,
  AuditLogItem,
  CashAccount,
  CustomExpenseCategory,
  CustomerDiscountRule,
  CustomerLevel,
  CustomerPaymentRecord,
  CustomerRecord,
  DailyCashExpenseRecord,
  DailyCashierRecapRecord,
  DailyDepositCheckRecord,
  DailyRecapDepositLine,
  DailyRecapExpenseLine,
  DailyRecapPhysicalKindLine,
  DailyShiftCode,
  DailyStockCheckRecord,
  DepositAccount,
  DepositTopupRecord,
  DepositTransferRecord,
  DiscountCodeRecord,
  DiscountType,
  EmuraBackupPayload,
  EmuraRole,
  ExpenseCategoryType,
  ExpenseRecord,
  JournalEntryRecord,
  JournalLineRecord,
  ModuleId,
  OperationalCheckStatus,
  OpnameItemCheckStatus,
  ProductCategoryRecord,
  ProductItem,
  ProductKindRecord,
  ProductLifecycleType,
  ProductType,
  PromoCustomerScope,
  PromoMode,
  PromoScheduleScope,
  PromoTargetScope,
  PurchaseLineRecord,
  PurchasePaymentMethod,
  PurchaseRecord,
  RecapVarianceStatus,
  RewardRedemptionRecord,
  RewardType,
  SaleLineItemRecord,
  SalesSummaryRecord,
  SalesTransactionRecord,
  StockAdjustmentItemRecord,
  StockAdjustmentRecord,
  StockAdjustmentStatus,
  StockLocation,
  StockTransferItemRecord,
  StockTransferRecord,
  StockTransferStatus,
  SupplierRecord,
  UserPermissionOverride,
} from '../types/emura';
import { buildBackupPayload } from '../utils/backupSerializer';
import {
  type DailyOperationalServerMovements,
  type DepositBalanceAuditDelta,
  evaluateDailyCashierVariance,
  roundQty,
  toJakartaYmd,
} from '../utils/dailyRecapCalculator';
import { formatRupiah } from '../utils/formatters';
import {
  calculateCartSummary,
  calculateSplitPayment,
  findExactBarcodeOrSkuMatch,
  normalizePosSearchTokens,
  normalizePromoCode,
  pickAnchorSearchToken,
  type PosProductSearchPage,
  resolveCustomerDiscount,
  resolvePromoCodeDiscount,
  roundCurrency,
  searchPosProductsPaged,
} from '../utils/posCalculator';
import {
  buildApPaymentJournalLines,
  buildCustomerPaymentJournalLines,
  buildDepositTopupJournalLines,
  buildDepositTransferJournalLines,
  buildExpenseOrCapitalJournalLines,
  buildInternalTransferJournalLines,
  buildPosSaleJournalLines,
  buildPurchaseJournalLines,
  buildRewardRedemptionJournalLines,
  calculatePurchaseSummary,
  computeWarrantyUntil,
  findCanonicalCategory,
  normalizeCategoryCode,
  normalizeCategoryNameKey,
  resolveDepositBalanceName,
  resolveProductLifecycleType,
  resolveProductStocks,
  validatePhysicalStoreStockAvailability,
} from '../utils/purchaseAndAccounting';
import {
  canApproveStockOpname,
  canAssignCashierInPos,
  canBackdatePosSale,
  canCancelProcessedStockOpname,
  canDeletePosTransactions,
  canDeleteSalesFromList,
  canEditSalesFromList,
  canManageAppUsers,
  canManageCatalogAndSuppliers,
  canManageCustomersAndDiscounts,
  canManageFinanceAccounts,
  canProcessStockOpname,
  canResetMasterData,
  canSelectManualPurchaseDate,
  resolveEffectiveModuleAccess,
  resolveEffectiveSensitiveFinance,
} from '../utils/rbac';
import {
  cancelStockAdjustmentLocal,
  cancelStockTransferLocal,
  processStockAdjustmentLocal,
  processStockTransferLocal,
  resolveOpnameItemStatusCheck,
  resolveStockAdjustmentStatus,
  saveOrUpdateMutasiDraftLocal,
  saveOrUpdateOpnameDraftLocal,
  updateStockTransferLocal,
} from '../utils/stockWorkflow';
import {
  cancelPurchaseApPaymentRecord,
  deleteDepositTopupRecord,
  deleteDepositTransferRecord,
  deleteExpenseRecord,
  deleteInternalCashTransfer,
  deletePurchaseRecord,
  resolvePosTargetCashAccount,
  resolveSaleTransactionYmd,
  rollbackAllTransactionsForReset,
  rollbackPosSalesBatch,
  updateDepositTopupRecord,
  updateDepositTransferRecord,
  updateExpenseRecord,
  updateInternalCashTransfer,
  updatePosSaleRecord,
  updatePurchaseApPaymentRecord,
  updatePurchaseRecord,
  type UpdatePosSaleInput,
  type UpdatePosSaleLineInput,
} from '../utils/transactionReversal';

export type { UpdatePosSaleInput, UpdatePosSaleLineInput };
import type { ParsedImportResult } from '../utils/spreadsheetImporter';
import { useAuth } from './AuthContext';

export interface MutationResult {
  ok: boolean;
  message: string;
}

export interface ProductKindInput {
  name: string;
  stockMode: ProductType;
  isActive: boolean;
}

export interface ProductCategoryInput {
  code: string;
  name: string;
  jenisProduk?: string;
  productType: ProductType;
  lifecycleType: ProductLifecycleType;
  isActive: boolean;
  description?: string;
}

export interface ProductInput {
  sku: string;
  barcode: string;
  name: string;
  jenisProduk?: string;
  productType: 'FISIK' | 'SALDO_DIGITAL';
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
  isActive: boolean;
}

export interface DepositAccountInput {
  code: string;
  provider: string;
  accountName: string;
  balance: number;
  isActive: boolean;
}

export interface CashAccountInput {
  code: string;
  name: string;
  type: 'TUNAI' | 'BANK' | 'EWALLET' | 'QRIS';
  balance: number;
  isActive: boolean;
}

export interface SupplierInput {
  code: string;
  name: string;
  phone: string;
  address: string;
  paymentTermDays: number;
  isActive: boolean;
}

export interface CustomerInput {
  code: string;
  name: string;
  phone: string;
  level: CustomerLevel;
  customDiscountPercent: number;
  consentGranted: boolean;
  isActive: boolean;
}

export interface DiscountRuleInput {
  level: CustomerLevel;
  name: string;
  discountType: 'PERCENT' | 'NOMINAL';
  discountValue: number;
  minSpend: number;
  maxDiscountAmount: number | null;
  description: string;
  isActive: boolean;
}

export interface DiscountCodeInput {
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
  allowedDays: number[];
  startDate?: string;
  endDate?: string;
  description?: string;
  isActive: boolean;
}

export interface AppUserInput {
  email: string;
  username: string;
  fullName: string;
  role: EmuraRole;
  isActive: boolean;
  initialPassword?: string;
}

export interface PosSaleLineInput {
  productId: string;
  qty: number;
  discountPerUnit?: number;
  depositAccountId?: string | null;
  isDirectDeposit?: boolean;
  customItemName?: string;
  customPurchasePrice?: number;
  customSellingPrice?: number;
}

export interface PosSaleInput {
  customerId: string | null;
  items: PosSaleLineInput[];
  isUnpaidMode: boolean;
  cashTendered: number;
  qrisAmount: number;
  transferAmount: number;
  cashAccountId?: string | null;
  qrisAccountId?: string | null;
  transferAccountId: string | null;
  saleDate?: string;
  cashierId?: string | null;
  rewardRedemptionId?: string | null;
  promoCode?: string | null;
  idempotencyKey: string;
}

export interface PosSaleResult extends MutationResult {
  transaction?: SalesTransactionRecord;
}

export interface PurchaseLineInput {
  productId: string;
  qty: number;
  unitCost: number;
  expiryDate?: string;
  warrantyMonths?: number;
  warrantyUntil?: string;
}

export interface PurchaseInput {
  supplierId: string;
  supplierInvoiceNo?: string;
  purchaseDate: string;
  targetLocation?: StockLocation;
  paymentMethod: PurchasePaymentMethod;
  cashAccountId: string | null;
  otherCost?: number;
  notes?: string;
  items: PurchaseLineInput[];
}

export interface PurchaseResult extends MutationResult {
  purchase?: PurchaseRecord;
}

export interface StockTransferInput {
  transferId?: string | null;
  transferDate: string;
  notes?: string;
  items: Array<{ productId: string; qty: number }>;
  idempotencyKey?: string;
}

export interface CustomExpenseCategoryInput {
  code: string;
  name: string;
  accountCode: string;
}

export interface CustomerPaymentInput {
  customerId: string;
  cashAccountId: string;
  amount: number;
  paymentDate: string;
  notes?: string;
}

export interface RewardRedemptionInput {
  customerId: string;
  rewardType: RewardType;
  pointsUsed: number;
  discountAmount?: number;
  productId?: string | null;
  qty?: number;
  notes?: string;
}

export interface DepositTopupInput {
  depositAccountId: string;
  cashAccountId: string;
  nominal: number;
  adminFee: number;
  topupDate?: string;
  notes?: string;
}

export interface DepositTransferInput {
  fromDepositAccountId: string;
  toDepositAccountId: string;
  amount: number;
  adminFee: number;
  transferDate?: string;
  notes?: string;
}

export interface InternalTransferInput {
  fromCashAccountId: string;
  toCashAccountId: string;
  amount: number;
  entryDate?: string;
  notes?: string;
}

export interface ExpenseInput {
  entryType: ExpenseCategoryType;
  customCategoryId?: string | null;
  description: string;
  cashAccountId: string;
  amount: number;
  entryDate: string;
}

export interface StockAdjustmentInput {
  adjustmentId?: string | null;
  adjustmentDate: string;
  location: StockLocation;
  notes?: string;
  idempotencyKey?: string;
  items: Array<{
    productId: string;
    actualQty: number | null;
    reason?: string;
    expectedSystemQty?: number;
  }>;
}

export interface DailyCashierRecapInput {
  recapDate: string;
  cashierId?: string;
  point1Total: number;
  point2Total: number;
  point3Total: number;
  drawerCashAmount: number;
  notes?: string;
  point1Details: DailyRecapDepositLine[];
  point2Details: DailyRecapPhysicalKindLine[];
  point3Details: DailyRecapExpenseLine[];
}

export interface DailyCashierRecapResult extends MutationResult {
  recap?: DailyCashierRecapRecord;
}

export interface SaveDailyDepositCheckInput {
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierScope: string;
  depositAccountId: string;
  systemOpeningBalance: number;
  systemInAmount: number;
  systemSoldAmount: number;
  systemAdjustmentAmount: number;
  systemClosingBalance: number;
  actualBalance: number | null;
  notes?: string;
}

export interface SaveDailyStockCheckInput {
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierScope: string;
  productId: string;
  systemOpeningQty: number;
  systemPurchasedQty: number;
  systemSoldQty: number;
  systemAdjustmentQty: number;
  systemClosingQty: number;
  actualQty: number | null;
  notes?: string;
}

export interface AddDailyCashExpenseInput {
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierId?: string;
  description: string;
  amount: number;
  idempotencyKey?: string;
  paymentMethod?: 'TUNAI' | 'NON_TUNAI';
}

export interface SubmitDailyOperationalRecapInput {
  recapDate: string;
  shiftCode: DailyShiftCode;
  cashierId?: string;
  openingDrawerCash: number;
  cashSalesTotal: number;
  expensesTotal: number;
  otherCashMutation: number;
  drawerCashAmount: number | null;
  closeShift?: boolean;
  notes?: string;
  point1Total: number;
  point1Details: DailyRecapDepositLine[];
  point2Details: DailyRecapPhysicalKindLine[];
  point3Details: DailyRecapExpenseLine[];
  depositChecksSnapshot?: DailyDepositCheckRecord[];
  stockChecksSnapshot?: DailyStockCheckRecord[];
}

interface EmuraDataContextValue {
  productKinds: ProductKindRecord[];
  productCategories: ProductCategoryRecord[];
  products: ProductItem[];
  depositAccounts: DepositAccount[];
  cashAccounts: CashAccount[];
  suppliers: SupplierRecord[];
  customers: CustomerRecord[];
  discountRules: CustomerDiscountRule[];
  discountCodes: DiscountCodeRecord[];
  appUsers: AppUserRecord[];
  auditLogs: AuditLogItem[];
  salesRows: SalesSummaryRecord[];
  salesTransactions: SalesTransactionRecord[];
  purchases: PurchaseRecord[];
  stockTransfers: StockTransferRecord[];
  stockAdjustments: StockAdjustmentRecord[];
  dailyCashierRecaps: DailyCashierRecapRecord[];
  dailyDepositChecks: DailyDepositCheckRecord[];
  dailyStockChecks: DailyStockCheckRecord[];
  dailyCashExpenses: DailyCashExpenseRecord[];
  depositBalanceAuditDeltas: DepositBalanceAuditDelta[];
  customExpenseCategories: CustomExpenseCategory[];
  customerPayments: CustomerPaymentRecord[];
  rewardRedemptions: RewardRedemptionRecord[];
  permissionOverrides: UserPermissionOverride[];
  currentUserOverride: UserPermissionOverride | null;
  journalEntries: JournalEntryRecord[];
  expenses: ExpenseRecord[];
  depositTopups: DepositTopupRecord[];
  depositTransfers: DepositTransferRecord[];
  isLoading: boolean;
  syncNotice: string | null;
  schemaVersion: string | null;
  executedMigrationIds: string[];
  isResetV2Ready: boolean;
  refreshAll: () => Promise<void>;

  canAccessModule: (moduleId: ModuleId) => boolean;
  canViewSensitiveFinance: () => boolean;
  getUserEffectivePermissions: (userId: string) => {
    moduleAccess: Record<ModuleId, boolean>;
    sensitiveFinanceAllowed: boolean;
    hasOverride: boolean;
  };

  addProductKind: (input: ProductKindInput) => Promise<MutationResult>;
  deleteProductKind: (id: string) => Promise<MutationResult>;

  addProductCategory: (input: ProductCategoryInput) => Promise<MutationResult>;
  updateProductCategory: (id: string, input: ProductCategoryInput) => Promise<MutationResult>;
  deleteProductCategory: (id: string) => Promise<MutationResult>;

  addProduct: (input: ProductInput) => Promise<MutationResult>;
  updateProduct: (id: string, input: ProductInput) => Promise<MutationResult>;
  deleteProduct: (id: string) => Promise<MutationResult>;

  addDepositAccount: (input: DepositAccountInput) => Promise<MutationResult>;
  updateDepositAccount: (id: string, input: DepositAccountInput) => Promise<MutationResult>;
  adjustDepositBalance: (
    depositAccountId: string,
    newBalance: number,
    reason: string
  ) => Promise<MutationResult>;
  deleteDepositAccount: (id: string) => Promise<MutationResult>;

  addCashAccount: (input: CashAccountInput) => Promise<MutationResult>;
  updateCashAccount: (id: string, input: CashAccountInput) => Promise<MutationResult>;
  deleteCashAccount: (id: string) => Promise<MutationResult>;

  addSupplier: (input: SupplierInput) => Promise<MutationResult>;
  updateSupplier: (id: string, input: SupplierInput) => Promise<MutationResult>;
  deleteSupplier: (id: string) => Promise<MutationResult>;

  addCustomer: (input: CustomerInput) => Promise<MutationResult>;
  updateCustomer: (id: string, input: CustomerInput) => Promise<MutationResult>;
  deleteCustomer: (id: string) => Promise<MutationResult>;

  addDiscountRule: (input: DiscountRuleInput) => Promise<MutationResult>;
  updateDiscountRule: (id: string, input: DiscountRuleInput) => Promise<MutationResult>;
  deleteDiscountRule: (id: string) => Promise<MutationResult>;

  addDiscountCode: (input: DiscountCodeInput) => Promise<MutationResult>;
  updateDiscountCode: (id: string, input: DiscountCodeInput) => Promise<MutationResult>;
  deleteDiscountCode: (id: string) => Promise<MutationResult>;

  addAppUser: (input: AppUserInput) => Promise<MutationResult>;
  updateAppUser: (id: string, input: Omit<AppUserInput, 'initialPassword'>) => Promise<MutationResult>;
  deleteAppUser: (id: string) => Promise<MutationResult>;

  resetTransactionsOnly: () => Promise<MutationResult>;
  resetAllMasterData: () => Promise<MutationResult>;
  searchPosProducts: (params: {
    query: string;
    offset?: number;
    limit?: number;
  }) => Promise<PosProductSearchPage>;
  lookupPosProductByExactCode: (code: string) => Promise<ProductItem | null>;
  submitPosSale: (input: PosSaleInput) => Promise<PosSaleResult>;
  deletePosSalesByIds: (saleIds: string[], reason?: string) => Promise<MutationResult>;
  deletePosSalesByDate: (targetDate: string, reason?: string) => Promise<MutationResult>;
  updatePosSale: (saleId: string, input: UpdatePosSaleInput) => Promise<MutationResult>;
  submitPurchase: (input: PurchaseInput) => Promise<PurchaseResult>;
  updatePurchase: (purchaseId: string, input: PurchaseInput) => Promise<PurchaseResult>;
  deletePurchase: (purchaseId: string) => Promise<MutationResult>;
  submitStockTransfer: (input: StockTransferInput) => Promise<MutationResult>;
  saveStockTransferDraft: (input: StockTransferInput) => Promise<MutationResult>;
  processStockTransfer: (input: {
    transferId?: string | null;
    transferDate?: string;
    notes?: string;
    items?: Array<{ productId: string; qty: number }>;
    idempotencyKey?: string;
  }) => Promise<MutationResult>;
  updateStockTransfer: (transferId: string, input: StockTransferInput) => Promise<MutationResult>;
  cancelStockTransfer: (transferId: string, reason?: string) => Promise<MutationResult>;
  submitStockAdjustment: (input: StockAdjustmentInput) => Promise<MutationResult>;
  saveStockAdjustmentDraft: (input: StockAdjustmentInput) => Promise<MutationResult>;
  submitStockAdjustmentApproval: (adjustmentId: string) => Promise<MutationResult>;
  reviewStockAdjustment: (
    adjustmentId: string,
    decision: 'DISETUJUI' | 'DITOLAK',
    reason?: string
  ) => Promise<MutationResult>;
  resyncStockAdjustmentSnapshot: (adjustmentId: string) => Promise<MutationResult>;
  processStockAdjustment: (input: {
    adjustmentId?: string | null;
    adjustmentDate?: string;
    location?: StockLocation;
    notes?: string;
    items?: Array<{
      productId: string;
      actualQty: number | null;
      reason?: string;
      expectedSystemQty?: number;
    }>;
    idempotencyKey?: string;
  }) => Promise<MutationResult>;
  cancelStockAdjustment: (adjustmentId: string, reason?: string) => Promise<MutationResult>;
  submitDailyCashierRecap: (input: DailyCashierRecapInput) => Promise<DailyCashierRecapResult>;
  fetchDailyOperationalMovements: (
    recapDate: string
  ) => Promise<DailyOperationalServerMovements | null>;
  saveDailyDepositCheck: (input: SaveDailyDepositCheckInput) => Promise<MutationResult>;
  saveDailyStockCheck: (input: SaveDailyStockCheckInput) => Promise<MutationResult>;
  addDailyCashExpense: (input: AddDailyCashExpenseInput) => Promise<MutationResult>;
  cancelDailyCashExpense: (expenseId: string, reason?: string) => Promise<MutationResult>;
  submitDailyOperationalRecap: (
    input: SubmitDailyOperationalRecapInput
  ) => Promise<DailyCashierRecapResult>;
  payPurchaseDebt: (purchaseId: string, cashAccountId: string) => Promise<MutationResult>;
  cancelPurchaseApPayment: (purchaseId: string) => Promise<MutationResult>;
  updatePurchaseApPayment: (
    purchaseId: string,
    cashAccountId: string,
    paymentDate?: string
  ) => Promise<MutationResult>;
  submitDepositTopup: (input: DepositTopupInput) => Promise<MutationResult>;
  updateDepositTopup: (topupId: string, input: DepositTopupInput) => Promise<MutationResult>;
  deleteDepositTopup: (topupId: string) => Promise<MutationResult>;
  submitDepositTransfer: (input: DepositTransferInput) => Promise<MutationResult>;
  updateDepositTransfer: (
    transferId: string,
    input: DepositTransferInput
  ) => Promise<MutationResult>;
  deleteDepositTransfer: (transferId: string) => Promise<MutationResult>;
  submitInternalTransfer: (input: InternalTransferInput) => Promise<MutationResult>;
  updateInternalTransfer: (
    journalId: string,
    input: InternalTransferInput
  ) => Promise<MutationResult>;
  deleteInternalTransfer: (journalId: string) => Promise<MutationResult>;
  addCustomExpenseCategory: (input: CustomExpenseCategoryInput) => Promise<MutationResult>;
  submitExpense: (input: ExpenseInput) => Promise<MutationResult>;
  updateExpense: (expenseId: string, input: ExpenseInput) => Promise<MutationResult>;
  deleteExpense: (expenseId: string) => Promise<MutationResult>;
  submitCustomerPayment: (input: CustomerPaymentInput) => Promise<MutationResult>;
  redeemCustomerReward: (input: RewardRedemptionInput) => Promise<MutationResult>;
  importMasterBatch: (
    result: ParsedImportResult,
    options?: { updateExisting?: boolean }
  ) => Promise<MutationResult>;
  saveUserPermissionOverride: (
    userId: string,
    moduleAccess: Partial<Record<ModuleId, boolean>>,
    sensitiveFinanceAllowed: boolean | null,
    resetToDefault?: boolean
  ) => Promise<MutationResult>;
  exportFullBackup: () => EmuraBackupPayload;
  restoreFullBackupJson: (payload: EmuraBackupPayload) => Promise<MutationResult>;
}

const EmuraDataContext = createContext<EmuraDataContextValue | null>(null);

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function makeCode(raw: string, fallbackPrefix: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return cleaned || `${fallbackPrefix}-${Date.now().toString().slice(-4)}`;
}

const ALL_MODULE_IDS: ModuleId[] = [
  'dashboard',
  'pos',
  'penjualan',
  'pembelian',
  'master',
  'akuntansi',
  'laporan',
  'rekap_harian',
  'kekurangan_kasir',
  'pelanggan',
  'pengaturan',
];

export function EmuraDataProvider({ children }: { children: React.ReactNode }) {
  const { user, isDemoMode } = useAuth();

  const [productKinds, setProductKinds] = useState<ProductKindRecord[]>([]);
  const [productCategories, setProductCategories] = useState<ProductCategoryRecord[]>(() =>
    isSupabaseConfigured ? [] : DEMO_PRODUCT_CATEGORIES
  );
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [depositAccounts, setDepositAccounts] = useState<DepositAccount[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccount[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [discountRules, setDiscountRules] = useState<CustomerDiscountRule[]>([]);
  const [discountCodes, setDiscountCodes] = useState<DiscountCodeRecord[]>([]);
  const [appUsers, setAppUsers] = useState<AppUserRecord[]>(() =>
    isSupabaseConfigured ? [] : DEMO_APP_USERS
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [salesRows, setSalesRows] = useState<SalesSummaryRecord[]>([]);
  const [salesTransactions, setSalesTransactions] = useState<SalesTransactionRecord[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [stockTransfers, setStockTransfers] = useState<StockTransferRecord[]>([]);
  const [stockAdjustments, setStockAdjustments] = useState<StockAdjustmentRecord[]>([]);
  const [dailyCashierRecaps, setDailyCashierRecaps] = useState<DailyCashierRecapRecord[]>([]);
  const [dailyDepositChecks, setDailyDepositChecks] = useState<DailyDepositCheckRecord[]>([]);
  const [dailyStockChecks, setDailyStockChecks] = useState<DailyStockCheckRecord[]>([]);
  const [dailyCashExpenses, setDailyCashExpenses] = useState<DailyCashExpenseRecord[]>([]);
  const [depositBalanceAuditDeltas, setDepositBalanceAuditDeltas] = useState<
    DepositBalanceAuditDelta[]
  >([]);
  const [customExpenseCategories, setCustomExpenseCategories] = useState<CustomExpenseCategory[]>(() =>
    isSupabaseConfigured ? [] : DEMO_CUSTOM_EXPENSE_CATEGORIES
  );
  const [customerPayments, setCustomerPayments] = useState<CustomerPaymentRecord[]>([]);
  const [rewardRedemptions, setRewardRedemptions] = useState<RewardRedemptionRecord[]>([]);
  const [permissionOverrides, setPermissionOverrides] = useState<UserPermissionOverride[]>([]);
  const [journalEntries, setJournalEntries] = useState<JournalEntryRecord[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [depositTopups, setDepositTopups] = useState<DepositTopupRecord[]>([]);
  const [depositTransfers, setDepositTransfers] = useState<DepositTransferRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [schemaVersion, setSchemaVersion] = useState<string | null>(() =>
    isDemoMode ? '0023' : null
  );
  const [executedMigrationIds, setExecutedMigrationIds] = useState<string[]>(() => [
    ...BASELINE_EXECUTED_MIGRATION_IDS,
  ]);
  const [isResetV2Ready, setIsResetV2Ready] = useState<boolean>(() => isDemoMode);
  const productMetaRef = React.useRef<{
    catMap: Map<string, { code: string; name: string; jenisProduk?: string }>;
    brandMap: Map<string, string>;
    unitMap: Map<string, string>;
    supMap: Map<string, string>;
    depShortNameMap: Map<string, string>;
  }>({
    catMap: new Map(),
    brandMap: new Map(),
    unitMap: new Map(),
    supMap: new Map(),
    depShortNameMap: new Map(),
  });

  const registerLocalProductKind = useCallback((rawName?: string, stockMode: ProductType = 'FISIK') => {
    const clean = (rawName ?? '').trim().replace(/\s+/g, ' ');
    if (!clean) return;
    setProductKinds((prev) => {
      if (prev.some((k) => k.name.trim().toLowerCase() === clean.toLowerCase())) return prev;
      return [
        ...prev,
        {
          id: makeId('jns'),
          name: clean,
          stockMode,
          isActive: true,
        },
      ];
    });
  }, []);

  const currentUserOverride = useMemo(
    () => (user ? permissionOverrides.find((o) => o.userId === user.id) ?? null : null),
    [permissionOverrides, user]
  );

  const canAccessModule = useCallback(
    (moduleId: ModuleId): boolean => {
      if (!user) return false;
      return resolveEffectiveModuleAccess(user.role, moduleId, currentUserOverride);
    },
    [user, currentUserOverride]
  );

  const canViewSensitiveFinance = useCallback((): boolean => {
    if (!user) return false;
    return resolveEffectiveSensitiveFinance(user.role, currentUserOverride);
  }, [user, currentUserOverride]);

  const getUserEffectivePermissions = useCallback(
    (userId: string) => {
      const targetUser = appUsers.find((u) => u.id === userId);
      const override = permissionOverrides.find((o) => o.userId === userId) ?? null;
      const role: EmuraRole = targetUser?.role ?? 'KASIR';
      const moduleAccess = ALL_MODULE_IDS.reduce((acc, modId) => {
        acc[modId] = resolveEffectiveModuleAccess(role, modId, override);
        return acc;
      }, {} as Record<ModuleId, boolean>);
      return {
        moduleAccess,
        sensitiveFinanceAllowed: resolveEffectiveSensitiveFinance(role, override),
        hasOverride: Boolean(override),
      };
    },
    [appUsers, permissionOverrides]
  );

  const appendLocalAudit = useCallback(
    (module: string, action: string, summary: string) => {
      if (!user) return;
      setAuditLogs((prev) => [
        {
          id: makeId('aud'),
          timestamp: new Date().toISOString(),
          actorName: user.fullName,
          actorRole: user.role,
          module,
          action,
          summary,
        },
        ...prev,
      ]);
    },
    [user]
  );

  const recordSupabaseAudit = useCallback(
    async (moduleCode: string, action: string, entityName: string, entityId: string, reason: string, afterData: unknown) => {
      if (!supabaseClient || !user?.tenantId) return;
      await supabaseClient.from('audit_events').insert({
        tenant_id: user.tenantId,
        actor_id: user.id,
        module_code: moduleCode,
        action,
        entity_name: entityName,
        entity_id: entityId,
        reason,
        after_data: afterData,
      });
    },
    [user]
  );

  const resolveDefaultStoreId = useCallback(async (): Promise<string | null> => {
    if (user?.storeId) return user.storeId;
    if (!supabaseClient || !user?.tenantId) return null;
    const { data } = await supabaseClient
      .from('stores')
      .select('id')
      .eq('tenant_id', user.tenantId)
      .limit(1)
      .maybeSingle();
    return data?.id ?? null;
  }, [user]);

  const ensureCategoryId = useCallback(
    async (
      tenantId: string,
      code: string,
      name: string,
      productType: ProductType = 'FISIK',
      jenisProduk?: string
    ): Promise<string | null> => {
      if (!supabaseClient) return null;
      const safeCode = normalizeCategoryCode(code) || makeCode(code, 'CAT').slice(0, 24);
      const cleanName = name.trim().replace(/\s+/g, ' ') || safeCode;
      const cleanJenis = jenisProduk?.trim() || undefined;

      const { data: allCats } = await supabaseClient
        .from('categories')
        .select('id, code, name')
        .eq('tenant_id', tenantId);

      const normName = normalizeCategoryNameKey(cleanName);
      const matched = (allCats ?? []).find(
        (c) =>
          normalizeCategoryCode(c.code) === safeCode ||
          normalizeCategoryNameKey(c.name) === normName
      );
      if (matched?.id) return matched.id;

      const lifecycleType = resolveProductLifecycleType(safeCode, cleanName, productType);
      let { data: created, error } = await supabaseClient
        .from('categories')
        .insert({
          tenant_id: tenantId,
          code: safeCode,
          name: cleanName,
          ...(cleanJenis ? { jenis_produk: cleanJenis } : {}),
          product_type: productType,
          lifecycle_type: productType === 'SALDO_DIGITAL' ? 'NONE' : lifecycleType,
          is_active: true,
        })
        .select('id')
        .single();

      if (error && error.message.includes('jenis_produk')) {
        ({ data: created, error } = await supabaseClient
          .from('categories')
          .insert({
            tenant_id: tenantId,
            code: safeCode,
            name: cleanName,
            product_type: productType,
            lifecycle_type: productType === 'SALDO_DIGITAL' ? 'NONE' : lifecycleType,
            is_active: true,
          })
          .select('id')
          .single());
      }

      if (error && (error.message.includes('product_type') || error.message.includes('lifecycle_type'))) {
        const { data: fallback } = await supabaseClient
          .from('categories')
          .insert({ tenant_id: tenantId, code: safeCode, name: cleanName, is_active: true })
          .select('id')
          .single();
        return fallback?.id ?? null;
      }

      return created?.id ?? null;
    },
    []
  );

  const ensureUnitId = useCallback(async (tenantId: string, unitName: string): Promise<string | null> => {
    if (!supabaseClient) return null;
    const safeCode = makeCode(unitName, 'PCS').slice(0, 24);
    const { data: existing } = await supabaseClient
      .from('units')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('code', safeCode)
      .maybeSingle();
    if (existing?.id) return existing.id;

    const { data: created } = await supabaseClient
      .from('units')
      .insert({ tenant_id: tenantId, code: safeCode, name: unitName.trim() || safeCode, is_active: true })
      .select('id')
      .single();
    return created?.id ?? null;
  }, []);

  const ensureBrandId = useCallback(async (tenantId: string, brandName: string): Promise<string | null> => {
    if (!supabaseClient || !brandName.trim()) return null;
    const safeCode = makeCode(brandName, 'BRD').slice(0, 24);
    const { data: existing } = await supabaseClient
      .from('brands')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('code', safeCode)
      .maybeSingle();
    if (existing?.id) return existing.id;

    const { data: created } = await supabaseClient
      .from('brands')
      .insert({ tenant_id: tenantId, code: safeCode, name: brandName.trim(), is_active: true })
      .select('id')
      .single();
    return created?.id ?? null;
  }, []);

  const ensureSupplierId = useCallback(async (tenantId: string, supplierName: string): Promise<string | null> => {
    if (!supabaseClient || !supplierName.trim()) return null;
    const { data: existing } = await supabaseClient
      .from('suppliers')
      .select('id')
      .eq('tenant_id', tenantId)
      .ilike('name', supplierName.trim())
      .limit(1)
      .maybeSingle();
    if (existing?.id) return existing.id;

    const safeCode = makeCode(supplierName, 'SUP').slice(0, 32);
    const { data: created } = await supabaseClient
      .from('suppliers')
      .insert({
        tenant_id: tenantId,
        code: safeCode,
        name: supplierName.trim(),
        is_active: true,
      })
      .select('id')
      .single();
    return created?.id ?? null;
  }, []);

  const refreshAll = useCallback(async () => {
    if (!user) return;
    if (isDemoMode || !isSupabaseConfigured || !supabaseClient) {
      setSyncNotice(null);
      setSchemaVersion('0023');
      setExecutedMigrationIds([...BASELINE_EXECUTED_MIGRATION_IDS]);
      setIsResetV2Ready(true);
      return;
    }

    setIsLoading(true);
    setSyncNotice(null);

    try {
      const fetchAllProductsPaged = async () => {
        const pageSize = 500;
        const rows: Array<Record<string, any>> = [];
        let offset = 0;
        while (offset < 25000) {
          const { data, error } = await supabaseClient!
            .from('products')
            .select('*')
            .order('created_at', { ascending: false })
            .range(offset, offset + pageSize - 1);
          if (error) {
            return { data: rows.length > 0 ? rows : null, error };
          }
          if (!data || data.length === 0) break;
          rows.push(...data);
          if (data.length < pageSize) break;
          offset += pageSize;
        }
        return { data: rows, error: null };
      };

      const [
        prodRes,
        catRes,
        brandRes,
        unitRes,
        supRes,
        depRes,
        cashRes,
        custRes,
        ruleRes,
        salesRes,
        saleItemsRes,
        auditRes,
        depAdjustAuditRes,
        purchRes,
        purchItemsRes,
        journalRes,
        journalLinesRes,
        expenseRes,
        topupRes,
        transferRes,
        transferItemsRes,
        customCatRes,
        custPayRes,
        rewardRes,
        overrideRes,
        kindRes,
        promoRes,
        adjRes,
        adjItemsRes,
        recapRes,
        depChecksRes,
        stockChecksRes,
        cashExpRes,
        depTransferRes,
        schemaProbeRes,
        salesCashierProbeRes,
      ] = await Promise.all([
        fetchAllProductsPaged(),
        supabaseClient.from('categories').select('*').order('code'),
        supabaseClient.from('brands').select('id, code, name'),
        supabaseClient.from('units').select('id, code, name'),
        supabaseClient.from('suppliers').select('*').order('name'),
        supabaseClient.from('deposit_accounts').select('*').order('code'),
        supabaseClient.from('cash_accounts').select('*').order('code'),
        supabaseClient.from('customers').select('*').order('name'),
        supabaseClient.from('customer_discount_rules').select('*').order('customer_level'),
        supabaseClient.from('sales').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('sale_items').select('*').order('created_at', { ascending: true }),
        supabaseClient.from('audit_events').select('*').order('created_at', { ascending: false }).limit(25),
        supabaseClient
          .from('audit_events')
          .select('entity_id, created_at, after_data')
          .eq('action', 'ADJUST_DEPOSIT_BALANCE')
          .eq('entity_name', 'deposit_accounts')
          .order('created_at', { ascending: false }),
        supabaseClient.from('purchases').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('purchase_items').select('*').order('created_at', { ascending: true }),
        supabaseClient.from('journal_entries').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('journal_lines').select('*').order('created_at', { ascending: true }),
        supabaseClient.from('expenses').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('deposit_topups').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('stock_transfers').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('stock_transfer_items').select('*').order('created_at', { ascending: true }),
        supabaseClient.from('custom_expense_categories').select('*').order('code'),
        supabaseClient.from('customer_payments').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('reward_redemptions').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('user_permission_overrides').select('*'),
        supabaseClient.from('product_kinds').select('*').order('name'),
        supabaseClient.from('discount_codes').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('stock_adjustments').select('*').order('created_at', { ascending: false }),
        supabaseClient.from('stock_adjustment_items').select('*').order('created_at', { ascending: true }),
        supabaseClient
          .from('daily_cashier_recaps')
          .select('*')
          .order('recap_date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabaseClient
          .from('daily_deposit_checks')
          .select('*')
          .order('updated_at', { ascending: false }),
        supabaseClient
          .from('daily_stock_checks')
          .select('*')
          .order('updated_at', { ascending: false }),
        supabaseClient
          .from('daily_cash_expenses')
          .select('*')
          .order('created_at', { ascending: false }),
        supabaseClient.from('deposit_transfers').select('*').order('created_at', { ascending: false }),
        supabaseClient.rpc('emura_get_schema_version'),
        supabaseClient.from('sales').select('cashier_id').limit(1),
      ]);

      const schemaData =
        !schemaProbeRes.error &&
        schemaProbeRes.data &&
        typeof schemaProbeRes.data === 'object'
          ? (schemaProbeRes.data as Record<string, unknown>)
          : null;
      const detectedSchemaVersion = schemaData?.version ? String(schemaData.version) : null;
      const detectedVersionNum = Number(detectedSchemaVersion ?? '0') || 0;
      const detectedResetV2Ready = Boolean(schemaData?.reset_v2_ready);
      const detected0019Ready =
        detectedVersionNum >= 19 ||
        (Boolean(schemaData?.expense_vcat_fixed) && Boolean(schemaData?.deposit_transfer_ready));
      const detected0020Ready =
        detectedVersionNum >= 20 ||
        Boolean(schemaData?.edit_delete_accounting_ready) ||
        Boolean(schemaData?.edit_delete_integrated_ready);
      const detected0021Ready =
        detectedVersionNum >= 21 || Boolean(schemaData?.daily_operational_report_ready);
      const detected0022Ready =
        detectedVersionNum >= 22 || Boolean(schemaData?.mutasi_opname_separated_ready);
      const detected0023Ready =
        detectedVersionNum >= 23 ||
        (Boolean(schemaData?.purchase_reset_fixes_ready) &&
          Boolean(schemaData?.deposit_topup_edit_delete_ready));
      const detected0024Ready =
        detectedVersionNum >= 24 ||
        Boolean(schemaData?.pos_cashier_assignment_ready) ||
        !salesCashierProbeRes.error;
      const detected0025Ready =
        detectedVersionNum >= 26 || Boolean(schemaData?.pos_sale_update_v2_ready);
      const detected0026Ready =
        detectedVersionNum >= 26 || Boolean(schemaData?.pos_cash_account_selection_ready);

      const detectedExecutedSet = new Set<string>(BASELINE_EXECUTED_MIGRATION_IDS);
      if (detected0024Ready) detectedExecutedSet.add('0024');
      if (detected0025Ready) detectedExecutedSet.add('0025');
      if (detected0026Ready) detectedExecutedSet.add('0026');

      setSchemaVersion(detectedSchemaVersion);
      setExecutedMigrationIds(Array.from(detectedExecutedSet));
      setIsResetV2Ready(detectedResetV2Ready);

      const loadedDepositList: DepositAccount[] = (depRes.data ?? []).map((d) => ({
        id: d.id,
        code: d.code,
        provider: d.provider_name,
        accountName: d.account_name,
        balance: Number(d.current_balance ?? 0),
        isActive: Boolean(d.is_active),
      }));
      if (depRes.data) {
        setDepositAccounts(loadedDepositList);
      }
      const depShortNameMap = new Map<string, string>(
        loadedDepositList.map((d) => [d.id, resolveDepositBalanceName(d)])
      );
      const depNameMap = new Map<string, string>(
        loadedDepositList.map((d) => [d.id, resolveDepositBalanceName(d)])
      );

      const loadedCategories: ProductCategoryRecord[] = [];
      const seenCatCodes = new Set<string>();
      const seenCatNames = new Set<string>();
      for (const c of catRes.data ?? []) {
        const code = normalizeCategoryCode(String(c.code ?? 'UMM')) || 'UMM';
        const name = String(c.name ?? code).trim() || code;
        const nameKey = normalizeCategoryNameKey(name);
        if (seenCatCodes.has(code) || seenCatNames.has(nameKey)) continue;
        seenCatCodes.add(code);
        seenCatNames.add(nameKey);
        const inferredType: ProductType =
          c.product_type === 'SALDO_DIGITAL' || code === 'SLD' || nameKey.includes('saldo digital')
            ? 'SALDO_DIGITAL'
            : 'FISIK';
        const inferredLife: ProductLifecycleType =
          inferredType === 'SALDO_DIGITAL'
            ? 'NONE'
            : c.lifecycle_type === 'EXPIRY' || c.lifecycle_type === 'WARRANTY' || c.lifecycle_type === 'NONE'
            ? c.lifecycle_type
            : resolveProductLifecycleType(code, name, inferredType);
        loadedCategories.push({
          id: String(c.id),
          code,
          name,
          jenisProduk: c.jenis_produk ? String(c.jenis_produk) : undefined,
          productType: inferredType,
          lifecycleType: inferredLife,
          isActive: c.is_active !== false,
          description: c.description ? String(c.description) : undefined,
        });
      }
      if (!catRes.error) {
        setProductCategories(loadedCategories);
      }

      if (!kindRes.error && kindRes.data) {
        setProductKinds(
          kindRes.data.map((k) => ({
            id: String(k.id),
            name: String(k.name),
            stockMode: k.stock_mode === 'SALDO_DIGITAL' ? 'SALDO_DIGITAL' : 'FISIK',
            isActive: k.is_active !== false,
          }))
        );
      }

      const catMap = new Map<string, { code: string; name: string; jenisProduk?: string }>(
        (catRes.data ?? []).map((c) => [
          c.id,
          { code: c.code, name: c.name, jenisProduk: c.jenis_produk ? String(c.jenis_produk) : undefined },
        ])
      );
      const brandMap = new Map<string, string>(
        (brandRes.data ?? []).map((b) => [b.id, b.name])
      );
      const unitMap = new Map<string, string>(
        (unitRes.data ?? []).map((u) => [u.id, u.name])
      );
      const supMap = new Map<string, string>(
        (supRes.data ?? []).map((s) => [s.id, s.name])
      );
      productMetaRef.current = {
        catMap,
        brandMap,
        unitMap,
        supMap,
        depShortNameMap,
      };

      const itemsBySaleId = new Map<string, SaleLineItemRecord[]>();
      const soldStatsByProductId = new Map<string, { qty: number; rev: number }>();

      if (!saleItemsRes.error && saleItemsRes.data) {
        for (const si of saleItemsRes.data) {
          const depId = si.deposit_account_id ? String(si.deposit_account_id) : null;
          const unitPriceNum = Number(si.unit_price ?? 0);
          const purchasePriceNum = Number(si.purchase_price ?? 0);
          const lineTotalNum = Number(si.line_total ?? 0);
          const qtyNum = Number(si.qty ?? 0);
          const item: SaleLineItemRecord = {
            id: si.id,
            productId: si.product_id ? String(si.product_id) : null,
            sku: si.sku,
            itemName: si.item_name,
            jenisProduk: si.jenis_produk ? String(si.jenis_produk) : undefined,
            productType: si.product_type,
            depositAccountId: depId,
            depositAccountName:
              (si.deposit_account_name ? String(si.deposit_account_name) : undefined) ??
              (depId ? depShortNameMap.get(depId) : undefined),
            depositOpeningBalance:
              si.deposit_opening_balance !== null && si.deposit_opening_balance !== undefined
                ? Number(si.deposit_opening_balance)
                : undefined,
            depositClosingBalance:
              si.deposit_closing_balance !== null && si.deposit_closing_balance !== undefined
                ? Number(si.deposit_closing_balance)
                : undefined,
            qty: qtyNum,
            unitPrice: unitPriceNum,
            purchasePrice: purchasePriceNum,
            lineTotal: lineTotalNum,
            profitAmount:
              si.profit_amount !== null && si.profit_amount !== undefined
                ? Number(si.profit_amount)
                : roundCurrency(lineTotalNum - purchasePriceNum * qtyNum),
          };
          const arr = itemsBySaleId.get(si.sale_id) ?? [];
          arr.push(item);
          itemsBySaleId.set(si.sale_id, arr);

          if (si.product_id) {
            const prevStat = soldStatsByProductId.get(si.product_id) ?? { qty: 0, rev: 0 };
            soldStatsByProductId.set(si.product_id, {
              qty: prevStat.qty + item.qty,
              rev: prevStat.rev + item.lineTotal,
            });
          }
        }
      }

      if (prodRes.data) {
        setProducts(
          prodRes.data.map((p) => {
            const cat = catMap.get(p.category_id);
            const stat = soldStatsByProductId.get(p.item_id);
            const rawQty = Number(p.stock_qty ?? 0);
            const hasDual = p.stock_gudang !== undefined && p.stock_toko !== undefined;
            const stockGudang = p.product_type === 'SALDO_DIGITAL' ? 0 : Number(p.stock_gudang ?? 0);
            const stockToko =
              p.product_type === 'SALDO_DIGITAL'
                ? rawQty
                : hasDual
                ? Number(p.stock_toko ?? 0)
                : rawQty;
            const depId = p.deposit_account_id ? String(p.deposit_account_id) : null;
            return {
              id: p.item_id,
              sku: p.sku,
              barcode: p.barcode ?? '',
              name: p.item_name,
              jenisProduk: p.jenis_produk ? String(p.jenis_produk) : cat?.jenisProduk,
              productType: p.product_type,
              categoryCode: cat?.code ?? 'UMM',
              categoryName: cat?.name ?? 'Umum',
              depositAccountId: depId,
              depositAccountName: depId ? depShortNameMap.get(depId) : undefined,
              brandName: p.brand_id ? brandMap.get(p.brand_id) ?? 'GENERIC' : 'GENERIC',
              unitName: unitMap.get(p.uom_id) ?? 'PCS',
              supplierName: p.supplier_id ? supMap.get(p.supplier_id) ?? '-' : '-',
              purchasePrice: Number(p.purchase_price ?? 0),
              sellingPrice: Number(p.selling_price ?? 0),
              stockQty: p.product_type === 'SALDO_DIGITAL' ? stockToko : hasDual ? stockGudang + stockToko : rawQty,
              stockGudang,
              stockToko,
              minimumStock: Number(p.minimum_stock ?? 0),
              rackLocation: p.rack_location ?? '-',
              expiryDate: p.expiry_date ?? undefined,
              warrantyMonths: Number(p.warranty_months ?? 0) || undefined,
              soldQty: stat?.qty ?? 0,
              soldRevenue: stat?.rev ?? 0,
              isActive: Boolean(p.is_active),
            };
          })
        );
      }

      if (supRes.data) {
        setSuppliers(
          supRes.data.map((s) => ({
            id: s.id,
            code: s.code,
            name: s.name,
            phone: s.phone ?? '-',
            address: s.address ?? '-',
            paymentTermDays: Number(s.payment_term_days ?? 0),
            isActive: Boolean(s.is_active),
          }))
        );
      }

      let loadedCashList: CashAccount[] = (cashRes.data ?? []).map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        type: c.account_type,
        balance: Number(c.current_balance ?? 0),
        isActive: Boolean(c.is_active),
      }));
      if (loadedCashList.length === 0) {
        const safeAccRes = await supabaseClient.rpc('emura_list_pos_payment_accounts');
        if (!safeAccRes.error && Array.isArray(safeAccRes.data)) {
          loadedCashList = safeAccRes.data.map((c: Record<string, unknown>) => ({
            id: String(c.id),
            code: String(c.code ?? ''),
            name: String(c.name ?? 'Kas'),
            type: (c.account_type as CashAccount['type']) ?? 'TUNAI',
            balance: 0,
            isActive: c.is_active !== false,
          }));
        }
      }
      if (loadedCashList.length > 0 || !cashRes.error) {
        setCashAccounts(loadedCashList);
      }
      const cashNameMap = new Map<string, string>(loadedCashList.map((c) => [c.id, c.name]));

      const loadedCustomers: CustomerRecord[] = (custRes.data ?? []).map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        phone: c.phone ?? '-',
        level: (c.customer_level ?? 'BARU') as CustomerLevel,
        customDiscountPercent: Number(c.custom_discount_percent ?? 0),
        invoiceCount: 0,
        totalBilled: 0,
        totalPaid: Number(c.total_paid ?? 0),
        receivableBalance: Number(c.receivable_balance ?? 0),
        pointsBalance: Number(c.points_balance ?? 0),
        consentGranted: Boolean(c.consent_granted),
        isActive: Boolean(c.is_active),
      }));
      if (custRes.data) {
        setCustomers(loadedCustomers);
      }
      const custMap = new Map<string, CustomerRecord>(loadedCustomers.map((c) => [c.id, c]));

      if (!ruleRes.error && ruleRes.data) {
        setDiscountRules(
          ruleRes.data.map((r) => ({
            id: r.id,
            level: r.customer_level as CustomerLevel,
            name: r.rule_name,
            discountType: r.discount_type,
            discountValue: Number(r.discount_value ?? 0),
            minSpend: Number(r.min_spend ?? 0),
            maxDiscountAmount: r.max_discount_amount !== null ? Number(r.max_discount_amount) : null,
            description: r.description ?? '',
            isActive: Boolean(r.is_active),
          }))
        );
      }

      if (!promoRes.error && promoRes.data) {
        setDiscountCodes(
          promoRes.data.map((dc) => {
            const targetScope: PromoTargetScope =
              dc.target_scope === 'SPECIFIC_PRODUCTS'
                ? 'SPECIFIC_PRODUCTS'
                : dc.target_scope === 'PHYSICAL_ONLY'
                ? 'PHYSICAL_ONLY'
                : 'ALL_ITEMS';
            const customerScope: PromoCustomerScope =
              dc.customer_scope === 'MEMBERS_ONLY' || dc.customer_scope === 'SPECIFIC_LEVELS'
                ? dc.customer_scope
                : 'ALL_CUSTOMERS';
            const scheduleScope: PromoScheduleScope =
              dc.schedule_scope === 'SPECIFIC_DAYS' || dc.schedule_scope === 'DATE_RANGE'
                ? dc.schedule_scope
                : 'ANY_DAY';
            const minSpend = Number(dc.min_spend ?? 0);
            const inferredMode: PromoMode =
              dc.promo_mode === 'UMUM' || dc.promo_mode === 'BERSYARAT'
                ? dc.promo_mode
                : targetScope === 'ALL_ITEMS' &&
                  customerScope === 'ALL_CUSTOMERS' &&
                  scheduleScope === 'ANY_DAY' &&
                  minSpend <= 0
                ? 'UMUM'
                : 'BERSYARAT';
            return {
              id: String(dc.id),
              code: String(dc.code),
              name: String(dc.name),
              promoMode: inferredMode,
              discountType: dc.discount_type === 'NOMINAL' ? 'NOMINAL' : 'PERCENT',
              discountValue: Number(dc.discount_value ?? 0),
              minSpend,
              maxDiscountAmount: dc.max_discount_amount !== null ? Number(dc.max_discount_amount) : null,
              targetScope,
              targetProductIds: Array.isArray(dc.target_product_ids)
                ? dc.target_product_ids.map((x: unknown) => String(x))
                : [],
              customerScope,
              allowedCustomerLevels: Array.isArray(dc.allowed_customer_levels)
                ? dc.allowed_customer_levels.map((lv: unknown) => String(lv) as CustomerLevel)
                : [],
              scheduleScope,
              allowedDays: Array.isArray(dc.allowed_days)
                ? dc.allowed_days.map((d: unknown) => Number(d)).filter((n: number) => Number.isInteger(n))
                : [],
              startDate: dc.start_date ? String(dc.start_date) : undefined,
              endDate: dc.end_date ? String(dc.end_date) : undefined,
              description: dc.description ? String(dc.description) : undefined,
              isActive: dc.is_active !== false,
              createdAt: String(dc.created_at ?? new Date().toISOString()),
            };
          })
        );
      }

      if (
        ruleRes.error ||
        saleItemsRes.error ||
        purchRes.error ||
        journalLinesRes.error ||
        topupRes.error ||
        transferRes.error ||
        customCatRes.error ||
        custPayRes.error ||
        rewardRes.error ||
        overrideRes.error ||
        kindRes.error ||
        promoRes.error ||
        adjRes.error ||
        recapRes.error ||
        depChecksRes.error ||
        stockChecksRes.error ||
        cashExpRes.error ||
        depTransferRes.error ||
        !detectedResetV2Ready ||
        !detected0019Ready ||
        !detected0020Ready ||
        !detected0021Ready ||
        !detected0022Ready ||
        !detected0023Ready ||
        !detected0024Ready ||
        !detected0025Ready ||
        !detected0026Ready
      ) {
        setSyncNotice(
          recapRes.error
            ? 'Fitur Rekap Pendapatan Harian & Laporan Kekurangan Kasir belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan.'
            : adjRes.error
              ? 'Fitur Penyesuaian Stok (Stok Opname) belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan.'
              : kindRes.error || promoRes.error
                ? 'Sebagian fitur terbaru (Jenis Produk Custom & Kode Diskon Promo) belum dimigrasi. Jalankan SQL Migrasi 0010_custom_jenis_deposit_pos_and_promo_codes.sql di Pengaturan.'
                : !detectedResetV2Ready
                  ? 'Pengaman HAPUS TRANSAKSI v2 & Koreksi Saldo Deposit belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
                  : depTransferRes.error || !detected0019Ready
                    ? 'Perbaikan Setoran Modal & Transfer Antar Saldo Digital belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
                    : !detected0020Ready
                      ? 'Fitur Edit & Hapus Mutasi Internal, Biaya & Modal, serta Utang Supplier belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
                      : depChecksRes.error || stockChecksRes.error || cashExpRes.error || !detected0021Ready
                        ? 'Fitur Laporan Pendapatan Harian (Cek Saldo Digital, Stok Aktual & Biaya Laci Shift) belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
                        : !detected0022Ready
                          ? 'Pemisahan Menu Mutasi Stok & Stok Opname (Workflow Draft, Approval & Batal Aman) belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
                          : !detected0023Ready
                            ? 'Perbaikan Pembelian Kredit, HAPUS TRANSAKSI, serta Tanggal Manual + Edit & Hapus Top Up Saldo Deposit belum dimigrasi di Supabase. Jalankan SQL Migrasi 0023_purchase_and_reset_fixes.sql di Pengaturan → SQL Migrasi.'
                            : !detected0024Ready
                              ? 'Fitur Penugasan Nama Kasir Penjualan (POS) belum dimigrasi di Supabase. Jalankan SQL Migrasi 0024 di Pengaturan → SQL Migrasi.'
                              : !detected0025Ready
                                ? 'Fitur Edit Lengkap Nota Penjualan POS (Item, Pembayaran & Sinkronisasi Sistem) belum dimigrasi di Supabase. Jalankan SQL Migrasi 0025_pos_sale_update_rpc.sql di Pengaturan → SQL Migrasi.'
                                : !detected0026Ready
                                  ? 'Pemilihan rekening KAS TUNAI pada Kasir POS & Edit Nota belum dimigrasi di Supabase. Jalankan SQL Migrasi 0026_pos_cash_account_selection.sql di Pengaturan → SQL Migrasi.'
                                  : 'Sebagian tabel/RPC terbaru belum dimigrasi di Supabase. Jalankan migrasi SQL terbaru melalui tab SQL Migrasi di Pengaturan.'
        );
      }

      let loadedUsers: AppUserRecord[] = [];
      if (user.role === 'MASTER' || user.role === 'OWNER') {
        const rpcRes = await supabaseClient.rpc('emura_master_list_users');
        if (!rpcRes.error && Array.isArray(rpcRes.data)) {
          loadedUsers = rpcRes.data.map((u: Record<string, unknown>) => ({
            id: String(u.id),
            email: String(u.email ?? '-'),
            username: String(u.username ?? '-'),
            fullName: String(u.full_name ?? '-'),
            role: String(u.role ?? 'KASIR') as EmuraRole,
            storeName: String(u.store_name ?? 'EMURA Pusat Jakarta'),
            isActive: Boolean(u.is_active),
            createdAt: String(u.created_at ?? new Date().toISOString()),
          }));
        }
      }
      if (loadedUsers.length === 0) {
        const { data: profData } = await supabaseClient
          .from('profiles')
          .select('id, username, full_name, role, is_active, created_at')
          .order('created_at');
        if (profData) {
          loadedUsers = profData.map((p) => ({
            id: p.id,
            email: p.id === user.id ? user.email : `${p.username}@emura.id`,
            username: p.username,
            fullName: p.full_name,
            role: p.role as EmuraRole,
            storeName: user.storeName,
            isActive: Boolean(p.is_active),
            createdAt: p.created_at,
          }));
        }
      }
      if (loadedUsers.length > 0) {
        setAppUsers(loadedUsers);
      }
      const userMap = new Map<string, AppUserRecord>(loadedUsers.map((u) => [u.id, u]));

      if (salesRes.data) {
        const activeSales = salesRes.data.filter((s) => s.payment_status !== 'VOID');
        const txList: SalesTransactionRecord[] = activeSales.map((s) => {
          const items = itemsBySaleId.get(s.id) ?? [];
          const cashierId = (s as Record<string, unknown>).cashier_id
            ? String((s as Record<string, unknown>).cashier_id)
            : s.created_by;
          const cashierProf = userMap.get(cashierId) ?? userMap.get(s.created_by);
          const cust = s.customer_id ? custMap.get(s.customer_id) : undefined;
          return {
            id: s.id,
            invoiceNumber: s.invoice_number,
            saleDate: s.sale_date ? String(s.sale_date) : toJakartaYmd(s.created_at),
            createdAt: s.created_at,
            cashierId,
            cashierName: s.cashier_name ?? cashierProf?.fullName ?? (cashierId === user.id ? user.fullName : 'Kasir'),
            cashierUsername: cashierProf?.username ?? 'kasir',
            cashierRole: cashierProf?.role ?? 'KASIR',
            customerId: s.customer_id ?? null,
            customerCode: cust?.code ?? 'UMUM',
            customerName: cust?.name ?? 'UMUM / CASH',
            customerLevel: cust?.level ?? 'BARU',
            paymentStatus: s.payment_status,
            subtotal: Number(s.subtotal ?? 0),
            discountTotal: Number(s.discount_total ?? 0),
            grandTotal: Number(s.grand_total ?? 0),
            cogsTotal: Number(s.cogs_total ?? 0),
            cashAllocated: Number(s.cash_allocated ?? 0),
            qrisAllocated: Number(s.qris_allocated ?? 0),
            transferAllocated: Number(s.transfer_allocated ?? 0),
            receivableAmount: Number(s.receivable_amount ?? 0),
            changeDue: Number(s.change_due ?? 0),
            cashAccountId: (s as Record<string, unknown>).cash_account_id
              ? String((s as Record<string, unknown>).cash_account_id)
              : null,
            cashAccountName: (s as Record<string, unknown>).cash_account_id
              ? cashNameMap.get(String((s as Record<string, unknown>).cash_account_id)) ?? ''
              : '',
            qrisAccountId: s.qris_account_id ?? null,
            qrisAccountName: s.qris_account_id ? cashNameMap.get(s.qris_account_id) ?? '' : '',
            transferAccountId: s.transfer_account_id ?? null,
            transferAccountName: s.transfer_account_id ? cashNameMap.get(s.transfer_account_id) ?? '' : '',
            rewardRedemptionId: s.reward_redemption_id ?? null,
            rewardDiscountAmount: Number(s.reward_discount_amount ?? 0),
            promoCode: s.promo_code ? String(s.promo_code) : undefined,
            promoDiscountAmount: Number(s.promo_discount_amount ?? 0) || undefined,
            items,
          };
        });
        setSalesTransactions(txList);

        setSalesRows(
          txList.map((tx) => {
            const digitalAmount = tx.items
              .filter((i) => i.productType === 'SALDO_DIGITAL')
              .reduce((sum, i) => sum + i.lineTotal, 0);
            const physicalAmount = tx.items
              .filter((i) => i.productType === 'FISIK')
              .reduce((sum, i) => sum + i.lineTotal, 0);
            return {
              id: tx.id,
              createdAt: tx.createdAt,
              saleDate: tx.saleDate,
              grandTotal: tx.grandTotal,
              cogsTotal: tx.cogsTotal,
              hasDigitalItem: tx.items.some((i) => i.productType === 'SALDO_DIGITAL'),
              digitalAmount: tx.items.length > 0 ? digitalAmount : undefined,
              physicalAmount: tx.items.length > 0 ? physicalAmount : undefined,
              cashierId: tx.cashierId,
              cashierName: tx.cashierName,
            };
          })
        );
      }

      if (!purchRes.error && purchRes.data) {
        const itemsByPurchaseId = new Map<string, PurchaseLineRecord[]>();
        for (const pi of purchItemsRes.data ?? []) {
          const line: PurchaseLineRecord = {
            id: pi.id,
            productId: pi.product_id,
            sku: pi.sku,
            itemName: pi.item_name,
            categoryCode: pi.category_code ?? 'UMM',
            qty: Number(pi.qty ?? 0),
            unitCost: Number(pi.unit_cost ?? 0),
            lineTotal: Number(pi.line_total ?? 0),
            expiryDate: pi.expiry_date ?? undefined,
            warrantyMonths: Number(pi.warranty_months ?? 0) || undefined,
            warrantyUntil: pi.warranty_until ?? undefined,
          };
          const arr = itemsByPurchaseId.get(pi.purchase_id) ?? [];
          arr.push(line);
          itemsByPurchaseId.set(pi.purchase_id, arr);
        }
        setPurchases(
          purchRes.data.map((pr) => ({
            id: pr.id,
            invoiceNumber: pr.invoice_number,
            supplierInvoiceNo: pr.supplier_invoice_no ?? '-',
            purchaseDate: pr.purchase_date ?? String(pr.created_at).slice(0, 10),
            supplierId: pr.supplier_id,
            supplierName: pr.supplier_name ?? supMap.get(pr.supplier_id) ?? '-',
            targetLocation: (pr.target_location ?? 'GUDANG') as StockLocation,
            paymentMethod: pr.payment_method,
            cashAccountId: pr.cash_account_id ?? null,
            cashAccountName: pr.cash_account_id ? cashNameMap.get(pr.cash_account_id) ?? 'Rekening KAS' : 'Kredit (AP)',
            paymentStatus: pr.payment_status,
            subtotal: Number(pr.subtotal ?? 0),
            otherCost: Number(pr.other_cost ?? 0),
            grandTotal: Number(pr.grand_total ?? 0),
            paidAmount: Number(pr.paid_amount ?? 0),
            remainingDebt: Number(pr.remaining_debt ?? 0),
            notes: pr.notes ?? '',
            createdBy: userMap.get(pr.created_by)?.fullName ?? 'Pengguna',
            createdAt: pr.created_at,
            items: itemsByPurchaseId.get(pr.id) ?? [],
          }))
        );
      }

      if (!transferRes.error && transferRes.data) {
        const itemsByTransferId = new Map<string, StockTransferItemRecord[]>();
        for (const ti of transferItemsRes.data ?? []) {
          const item: StockTransferItemRecord = {
            id: ti.id,
            productId: ti.product_id,
            sku: ti.sku,
            itemName: ti.item_name,
            qty: Number(ti.qty ?? 0),
            beforeGudang:
              ti.before_gudang !== null && ti.before_gudang !== undefined
                ? Number(ti.before_gudang)
                : undefined,
            afterGudang:
              ti.after_gudang !== null && ti.after_gudang !== undefined
                ? Number(ti.after_gudang)
                : undefined,
            beforeToko:
              ti.before_toko !== null && ti.before_toko !== undefined
                ? Number(ti.before_toko)
                : undefined,
            afterToko:
              ti.after_toko !== null && ti.after_toko !== undefined
                ? Number(ti.after_toko)
                : undefined,
          };
          const arr = itemsByTransferId.get(ti.transfer_id) ?? [];
          arr.push(item);
          itemsByTransferId.set(ti.transfer_id, arr);
        }
        setStockTransfers(
          transferRes.data.map((tr) => {
            const items = itemsByTransferId.get(tr.id) ?? [];
            const actorProfile = userMap.get(tr.created_by);
            const fallbackActorName =
              tr.created_by === user.id ? user.fullName : actorProfile?.fullName ?? 'Pengguna';
            const totalQtyComputed =
              Number(tr.total_qty ?? 0) || items.reduce((sum, item) => sum + item.qty, 0);
            return {
              id: tr.id,
              transferNumber: tr.transfer_number,
              transferDate: tr.transfer_date ?? String(tr.created_at).slice(0, 10),
              fromLocation: (tr.from_location ?? 'GUDANG') as StockLocation,
              toLocation: (tr.to_location ?? 'TOKO') as StockLocation,
              status: (tr.status ? String(tr.status) : 'DIPROSES') as StockTransferStatus,
              idempotencyKey: tr.idempotency_key ? String(tr.idempotency_key) : undefined,
              notes: tr.notes ?? '',
              createdBy: tr.created_by_name ? String(tr.created_by_name) : fallbackActorName,
              createdByUsername: tr.created_by_username
                ? String(tr.created_by_username)
                : actorProfile?.username ?? (tr.created_by === user.id ? user.username : undefined),
              createdByRole: (tr.created_by_role
                ? String(tr.created_by_role)
                : actorProfile?.role ?? (tr.created_by === user.id ? user.role : undefined)) as
                | EmuraRole
                | undefined,
              totalQty: Math.round(totalQtyComputed * 1000) / 1000,
              createdAt: tr.created_at,
              processedAt: tr.processed_at ? String(tr.processed_at) : undefined,
              processedBy: tr.processed_by_name ? String(tr.processed_by_name) : undefined,
              updatedAt: tr.updated_at ? String(tr.updated_at) : undefined,
              updatedBy: tr.updated_by_name ? String(tr.updated_by_name) : undefined,
              cancelledAt: tr.cancelled_at ? String(tr.cancelled_at) : undefined,
              cancelledBy: tr.cancelled_by_name ? String(tr.cancelled_by_name) : undefined,
              cancelReason: tr.cancel_reason ? String(tr.cancel_reason) : undefined,
              items,
            };
          })
        );
      }

      if (!adjRes.error && adjRes.data) {
        const itemsByAdjId = new Map<string, StockAdjustmentItemRecord[]>();
        for (const ai of adjItemsRes.data ?? []) {
          const parsedActual =
            ai.actual_qty === null || ai.actual_qty === undefined ? null : Number(ai.actual_qty);
          const sysQty = Number(ai.system_qty ?? 0);
          const item: StockAdjustmentItemRecord = {
            id: String(ai.id),
            productId: String(ai.product_id),
            sku: String(ai.sku),
            itemName: String(ai.item_name),
            location: (ai.location ?? 'TOKO') as StockLocation,
            systemQty: sysQty,
            actualQty: parsedActual,
            diffQty: Number(ai.diff_qty ?? 0),
            unitCost: Number(ai.unit_cost ?? 0),
            valueDelta: Number(ai.value_delta ?? 0),
            reason: ai.reason ? String(ai.reason) : '',
            statusCheck: (ai.status_check
              ? String(ai.status_check)
              : resolveOpnameItemStatusCheck(sysQty, parsedActual)) as OpnameItemCheckStatus,
            snapshotUpdatedAt: ai.snapshot_updated_at ? String(ai.snapshot_updated_at) : undefined,
          };
          const arr = itemsByAdjId.get(ai.adjustment_id) ?? [];
          arr.push(item);
          itemsByAdjId.set(ai.adjustment_id, arr);
        }
        setStockAdjustments(
          adjRes.data.map((adj) => {
            const items = itemsByAdjId.get(adj.id) ?? [];
            const actorProfile = userMap.get(adj.created_by);
            const fallbackActorName =
              adj.created_by === user.id ? user.fullName : actorProfile?.fullName ?? 'Pengguna';
            return {
              id: String(adj.id),
              adjustmentNumber: String(adj.adjustment_number),
              adjustmentDate: adj.adjustment_date ?? String(adj.created_at).slice(0, 10),
              location: (adj.location ?? 'TOKO') as StockLocation,
              status: (adj.status ? String(adj.status) : 'DIPROSES') as StockAdjustmentStatus,
              idempotencyKey: adj.idempotency_key ? String(adj.idempotency_key) : undefined,
              stockSnapshotAt: adj.stock_snapshot_at ? String(adj.stock_snapshot_at) : undefined,
              notes: adj.notes ? String(adj.notes) : '',
              totalPlusQty: Number(adj.total_plus_qty ?? 0),
              totalMinusQty: Number(adj.total_minus_qty ?? 0),
              netValueDelta: Number(adj.net_value_delta ?? 0),
              createdBy: adj.created_by_name ? String(adj.created_by_name) : fallbackActorName,
              createdByUsername: adj.created_by_username
                ? String(adj.created_by_username)
                : actorProfile?.username ?? (adj.created_by === user.id ? user.username : undefined),
              createdByRole: (adj.created_by_role
                ? String(adj.created_by_role)
                : actorProfile?.role ?? (adj.created_by === user.id ? user.role : undefined)) as
                | EmuraRole
                | undefined,
              createdAt: String(adj.created_at),
              submittedAt: adj.submitted_at ? String(adj.submitted_at) : undefined,
              submittedBy: adj.submitted_by_name ? String(adj.submitted_by_name) : undefined,
              approvedAt: adj.approved_at ? String(adj.approved_at) : undefined,
              approvedBy: adj.approved_by_name ? String(adj.approved_by_name) : undefined,
              rejectedAt: adj.rejected_at ? String(adj.rejected_at) : undefined,
              rejectedBy: adj.rejected_by_name ? String(adj.rejected_by_name) : undefined,
              rejectedReason: adj.rejected_reason ? String(adj.rejected_reason) : undefined,
              processedAt: adj.processed_at ? String(adj.processed_at) : undefined,
              processedBy: adj.processed_by_name ? String(adj.processed_by_name) : undefined,
              updatedAt: adj.updated_at ? String(adj.updated_at) : undefined,
              updatedBy: adj.updated_by_name ? String(adj.updated_by_name) : undefined,
              cancelledAt: adj.cancelled_at ? String(adj.cancelled_at) : undefined,
              cancelledBy: adj.cancelled_by_name ? String(adj.cancelled_by_name) : undefined,
              cancelReason: adj.cancel_reason ? String(adj.cancel_reason) : undefined,
              items,
            };
          })
        );
      }

      if (!customCatRes.error && customCatRes.data) {
        setCustomExpenseCategories(
          customCatRes.data.map((cc) => ({
            id: cc.id,
            code: cc.code,
            name: cc.name,
            accountCode: cc.account_code ?? '6109',
            isActive: Boolean(cc.is_active),
            createdAt: cc.created_at,
          }))
        );
      }

      if (!custPayRes.error && custPayRes.data) {
        setCustomerPayments(
          custPayRes.data.map((cp) => ({
            id: cp.id,
            paymentNumber: cp.payment_number,
            paymentDate: cp.payment_date ?? String(cp.created_at).slice(0, 10),
            customerId: cp.customer_id,
            customerName: cp.customer_name,
            cashAccountId: cp.cash_account_id,
            cashAccountName: cp.cash_account_name ?? cashNameMap.get(cp.cash_account_id) ?? 'Rekening KAS',
            amount: Number(cp.amount ?? 0),
            pointsEarned: Number(cp.points_earned ?? 0),
            notes: cp.notes ?? '',
            createdBy: userMap.get(cp.created_by)?.fullName ?? 'Pengguna',
            createdAt: cp.created_at,
          }))
        );
      }

      if (!rewardRes.error && rewardRes.data) {
        setRewardRedemptions(
          rewardRes.data.map((rw) => ({
            id: rw.id,
            redemptionNumber: rw.redemption_number,
            redemptionDate: rw.redemption_date ?? String(rw.created_at).slice(0, 10),
            customerId: rw.customer_id,
            customerName: rw.customer_name,
            rewardType: rw.reward_type as RewardType,
            pointsUsed: Number(rw.points_used ?? 0),
            discountAmount: Number(rw.discount_amount ?? 0),
            voucherCode: rw.voucher_code ?? undefined,
            productId: rw.product_id ?? null,
            productSku: rw.product_sku ?? undefined,
            productName: rw.product_name ?? undefined,
            qty: Number(rw.qty ?? 0),
            isUsed: Boolean(rw.is_used),
            notes: rw.notes ?? '',
            createdBy: userMap.get(rw.created_by)?.fullName ?? 'Pengguna',
            createdAt: rw.created_at,
          }))
        );
      }

      if (!overrideRes.error && overrideRes.data) {
        setPermissionOverrides(
          overrideRes.data.map((ov) => ({
            userId: ov.user_id,
            moduleAccess: (ov.module_access ?? {}) as Partial<Record<ModuleId, boolean>>,
            sensitiveFinanceAllowed:
              typeof ov.sensitive_finance_allowed === 'boolean'
                ? ov.sensitive_finance_allowed
                : null,
            updatedAt: ov.updated_at,
            updatedBy: userMap.get(ov.updated_by)?.fullName ?? 'Master',
          }))
        );
      }

      if (!journalRes.error && journalRes.data) {
        const linesByJournalId = new Map<string, JournalLineRecord[]>();
        for (const jl of journalLinesRes.data ?? []) {
          const line: JournalLineRecord = {
            id: jl.id,
            accountCode: jl.account_code,
            accountName: jl.account_name,
            debit: Number(jl.debit ?? 0),
            credit: Number(jl.credit ?? 0),
          };
          const arr = linesByJournalId.get(jl.journal_entry_id) ?? [];
          arr.push(line);
          linesByJournalId.set(jl.journal_entry_id, arr);
        }
        setJournalEntries(
          journalRes.data.map((je) => {
            const lines = linesByJournalId.get(je.id) ?? [];
            const totalDebit = roundCurrency(lines.reduce((s, l) => s + l.debit, 0));
            const totalCredit = roundCurrency(lines.reduce((s, l) => s + l.credit, 0));
            return {
              id: je.id,
              entryDate: je.entry_date ?? String(je.created_at).slice(0, 10),
              referenceType: je.reference_type,
              referenceId: je.reference_id,
              referenceNumber: je.reference_number ?? '-',
              description: je.description,
              totalDebit,
              totalCredit,
              lines,
              createdBy: userMap.get(je.created_by)?.fullName ?? 'Sistem',
              createdAt: je.created_at,
            };
          })
        );
      }

      if (!expenseRes.error && expenseRes.data) {
        setExpenses(
          expenseRes.data.map((ex) => ({
            id: ex.id,
            expenseCode: ex.expense_code,
            entryType: (ex.entry_type ?? 'OPERASIONAL') as ExpenseCategoryType,
            customCategoryId: ex.custom_category_id ?? null,
            customCategoryName: ex.custom_category_name ?? undefined,
            accountCode: ex.account_code ?? undefined,
            description: ex.description,
            cashAccountId: ex.cash_account_id,
            cashAccountName: cashNameMap.get(ex.cash_account_id) ?? 'Rekening KAS',
            amount: Number(ex.amount ?? 0),
            entryDate: ex.entry_date ?? String(ex.created_at).slice(0, 10),
            createdBy: userMap.get(ex.created_by)?.fullName ?? 'Keuangan',
            createdAt: ex.created_at,
          }))
        );
      }

      if (!topupRes.error && topupRes.data) {
        setDepositTopups(
          topupRes.data.map((tp) => ({
            id: tp.id,
            topupNumber: tp.topup_number,
            topupDate: tp.topup_date ? String(tp.topup_date) : toJakartaYmd(String(tp.created_at)),
            depositAccountId: tp.deposit_account_id,
            depositAccountName: depNameMap.get(tp.deposit_account_id) ?? 'Akun Deposit',
            cashAccountId: tp.cash_account_id,
            cashAccountName: cashNameMap.get(tp.cash_account_id) ?? 'Rekening KAS',
            nominal: Number(tp.nominal ?? 0),
            adminFee: Number(tp.admin_fee ?? 0),
            totalKasOut: Number(tp.nominal ?? 0) + Number(tp.admin_fee ?? 0),
            notes: tp.notes ?? '',
            createdBy: userMap.get(tp.created_by)?.fullName ?? 'Pengguna',
            createdAt: tp.created_at,
          }))
        );
      }

      if (!depTransferRes.error && depTransferRes.data) {
        setDepositTransfers(
          depTransferRes.data.map((trf) => ({
            id: String(trf.id),
            transferNumber: String(trf.transfer_number),
            transferDate: trf.transfer_date
              ? String(trf.transfer_date)
              : String(trf.created_at).slice(0, 10),
            fromDepositAccountId: String(trf.from_deposit_account_id),
            fromDepositAccountName:
              depNameMap.get(String(trf.from_deposit_account_id)) ?? 'Akun Deposit Sumber',
            toDepositAccountId: String(trf.to_deposit_account_id),
            toDepositAccountName:
              depNameMap.get(String(trf.to_deposit_account_id)) ?? 'Akun Deposit Tujuan',
            amount: Number(trf.amount ?? 0),
            adminFee: Number(trf.admin_fee ?? 0),
            totalFromOut:
              Number(trf.amount ?? 0) + Number(trf.admin_fee ?? 0),
            notes: trf.notes ? String(trf.notes) : '',
            createdBy: userMap.get(trf.created_by)?.fullName ?? 'Pengguna',
            createdAt: String(trf.created_at),
          }))
        );
      }

      if (!recapRes.error && recapRes.data) {
        const safeJsonArray = <T,>(raw: unknown): T[] => {
          if (Array.isArray(raw)) return raw as T[];
          if (typeof raw === 'string') {
            try {
              const parsed = JSON.parse(raw);
              return Array.isArray(parsed) ? (parsed as T[]) : [];
            } catch {
              return [];
            }
          }
          return [];
        };

        setDailyCashierRecaps(
          recapRes.data.map((rc) => ({
            id: String(rc.id),
            recapNumber: String(rc.recap_number),
            recapDate: rc.recap_date ? String(rc.recap_date) : String(rc.created_at).slice(0, 10),
            shiftCode: rc.shift_code ? (String(rc.shift_code) as DailyShiftCode) : 'ALL',
            shiftStatus: rc.shift_status === 'CLOSED' ? 'CLOSED' : 'OPEN',
            cashierId: String(rc.cashier_id),
            cashierName: String(rc.cashier_name ?? 'Kasir'),
            cashierUsername: rc.cashier_username ? String(rc.cashier_username) : undefined,
            cashierRole: rc.cashier_role ? (String(rc.cashier_role) as EmuraRole) : undefined,
            openingDrawerCash:
              rc.opening_drawer_cash !== null && rc.opening_drawer_cash !== undefined
                ? Number(rc.opening_drawer_cash)
                : 0,
            cashSalesTotal:
              rc.cash_sales_total !== null && rc.cash_sales_total !== undefined
                ? Number(rc.cash_sales_total)
                : 0,
            otherCashMutation:
              rc.other_cash_mutation !== null && rc.other_cash_mutation !== undefined
                ? Number(rc.other_cash_mutation)
                : 0,
            actualDrawerChecked:
              typeof rc.actual_drawer_checked === 'boolean' ? rc.actual_drawer_checked : true,
            point1Total: Number(rc.point1_total ?? 0),
            point2Total: Number(rc.point2_total ?? 0),
            point3Total: Number(rc.point3_total ?? 0),
            systemTargetTotal: Number(rc.system_target_total ?? 0),
            drawerCashAmount: Number(rc.drawer_cash_amount ?? 0),
            varianceAmount: Number(rc.variance_amount ?? 0),
            status: (String(rc.status ?? 'PAS') as RecapVarianceStatus),
            notes: rc.notes ? String(rc.notes) : '',
            point1Details: safeJsonArray<DailyRecapDepositLine>(rc.point1_details),
            point2Details: safeJsonArray<DailyRecapPhysicalKindLine>(rc.point2_details),
            point3Details: safeJsonArray<DailyRecapExpenseLine>(rc.point3_details),
            createdBy: userMap.get(rc.created_by)?.fullName ?? String(rc.cashier_name ?? 'Kasir'),
            createdAt: String(rc.created_at),
          }))
        );
      }

      if (!depChecksRes.error && depChecksRes.data) {
        setDailyDepositChecks(
          depChecksRes.data.map((dc) => ({
            id: String(dc.id),
            recapDate: dc.recap_date ? String(dc.recap_date) : String(dc.created_at).slice(0, 10),
            shiftCode: (dc.shift_code ? String(dc.shift_code) : 'ALL') as DailyShiftCode,
            cashierScope: String(dc.cashier_scope ?? 'ALL'),
            depositAccountId: String(dc.deposit_account_id),
            accountName: String(dc.account_name ?? ''),
            systemOpeningBalance: Number(dc.system_opening_balance ?? 0),
            systemInAmount: Number(dc.system_in_amount ?? 0),
            systemSoldAmount: Number(dc.system_sold_amount ?? 0),
            systemAdjustmentAmount: Number(dc.system_adjustment_amount ?? 0),
            systemClosingBalance: Number(dc.system_closing_balance ?? 0),
            actualBalance:
              dc.actual_balance !== null && dc.actual_balance !== undefined
                ? Number(dc.actual_balance)
                : null,
            varianceAmount: Number(dc.variance_amount ?? 0),
            status: String(dc.status ?? 'BELUM_DIPERIKSA') as OperationalCheckStatus,
            notes: dc.notes ? String(dc.notes) : undefined,
            checkedBy: dc.checked_by ? String(dc.checked_by) : undefined,
            checkedByName: dc.checked_by_name ? String(dc.checked_by_name) : undefined,
            updatedAt: String(dc.updated_at ?? dc.created_at),
          }))
        );
      }

      if (!stockChecksRes.error && stockChecksRes.data) {
        setDailyStockChecks(
          stockChecksRes.data.map((sc) => ({
            id: String(sc.id),
            recapDate: sc.recap_date ? String(sc.recap_date) : String(sc.created_at).slice(0, 10),
            shiftCode: (sc.shift_code ? String(sc.shift_code) : 'ALL') as DailyShiftCode,
            cashierScope: String(sc.cashier_scope ?? 'ALL'),
            productId: String(sc.product_id),
            sku: String(sc.sku ?? ''),
            itemName: String(sc.item_name ?? ''),
            unitName: String(sc.unit_name ?? 'PCS'),
            systemOpeningQty: Number(sc.system_opening_qty ?? 0),
            systemPurchasedQty: Number(sc.system_purchased_qty ?? 0),
            systemSoldQty: Number(sc.system_sold_qty ?? 0),
            systemAdjustmentQty: Number(sc.system_adjustment_qty ?? 0),
            systemClosingQty: Number(sc.system_closing_qty ?? 0),
            actualQty:
              sc.actual_qty !== null && sc.actual_qty !== undefined ? Number(sc.actual_qty) : null,
            varianceQty: Number(sc.variance_qty ?? 0),
            status: String(sc.status ?? 'BELUM_DIPERIKSA') as OperationalCheckStatus,
            notes: sc.notes ? String(sc.notes) : undefined,
            approvedBy: sc.approved_by ? String(sc.approved_by) : undefined,
            approvedAt: sc.approved_at ? String(sc.approved_at) : undefined,
            checkedBy: sc.checked_by ? String(sc.checked_by) : undefined,
            checkedByName: sc.checked_by_name ? String(sc.checked_by_name) : undefined,
            updatedAt: String(sc.updated_at ?? sc.created_at),
          }))
        );
      }

      if (!cashExpRes.error && cashExpRes.data) {
        setDailyCashExpenses(
          cashExpRes.data.map((ce) => ({
            id: String(ce.id),
            recapDate: ce.recap_date ? String(ce.recap_date) : String(ce.created_at).slice(0, 10),
            shiftCode: (ce.shift_code ? String(ce.shift_code) : 'ALL') as DailyShiftCode,
            cashierId: String(ce.cashier_id),
            cashierName: String(ce.cashier_name ?? 'Kasir'),
            cashAccountId: ce.cash_account_id ? String(ce.cash_account_id) : null,
            description: String(ce.description ?? ''),
            amount: Number(ce.amount ?? 0),
            paymentMethod: ce.payment_method === 'NON_TUNAI' ? 'NON_TUNAI' : 'TUNAI',
            linkedExpenseId: ce.linked_expense_id ? String(ce.linked_expense_id) : null,
            idempotencyKey: String(ce.idempotency_key ?? ce.id),
            isDeleted: Boolean(ce.is_deleted),
            deletedAt: ce.deleted_at ? String(ce.deleted_at) : undefined,
            deletedBy: ce.deleted_by ? String(ce.deleted_by) : undefined,
            deletedByName: ce.deleted_by_name ? String(ce.deleted_by_name) : undefined,
            deleteReason: ce.delete_reason ? String(ce.delete_reason) : undefined,
            createdBy: String(ce.created_by),
            createdByName: String(ce.created_by_name ?? ce.cashier_name ?? 'Kasir'),
            createdAt: String(ce.created_at),
          }))
        );
      }

      if (!depAdjustAuditRes.error && depAdjustAuditRes.data) {
        setDepositBalanceAuditDeltas(
          depAdjustAuditRes.data
            .map((ev) => {
              const afterObj =
                ev.after_data && typeof ev.after_data === 'object'
                  ? (ev.after_data as Record<string, unknown>)
                  : {};
              const deltaVal = Number(afterObj.delta ?? 0);
              return {
                depositAccountId: String(ev.entity_id ?? ''),
                entryDate: toJakartaYmd(String(ev.created_at ?? '')),
                delta: Number.isFinite(deltaVal) ? roundCurrency(deltaVal) : 0,
              };
            })
            .filter((d) => Boolean(d.depositAccountId) && Math.abs(d.delta) >= 0.005)
        );
      }

      if (auditRes.data && auditRes.data.length > 0) {
        setAuditLogs(
          auditRes.data.map((a) => ({
            id: a.id,
            timestamp: a.created_at,
            actorName:
              userMap.get(a.actor_id)?.fullName ??
              (a.actor_id === user.id ? user.fullName : String(a.actor_id ?? 'Sistem').slice(0, 8)),
            actorRole: userMap.get(a.actor_id)?.role ?? user.role,
            module: a.module_code,
            action: a.action,
            summary: a.reason ?? a.entity_name,
          }))
        );
      }
    } catch (err) {
      setSyncNotice(
        err instanceof Error ? `Gagal sinkronisasi data Supabase: ${err.message}` : 'Gagal sinkronisasi data.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [isDemoMode, user]);

  useEffect(() => {
    if (!user) return;
    if (isDemoMode) {
      setAppUsers((prev) => (prev.length > 0 ? prev : DEMO_APP_USERS));
      setSyncNotice(null);
      setSchemaVersion('0023');
      setExecutedMigrationIds([...BASELINE_EXECUTED_MIGRATION_IDS]);
      setIsResetV2Ready(true);
      return;
    }
    void refreshAll();
  }, [isDemoMode, user?.id, refreshAll]);

  // --- CRUD JENIS PRODUK CUSTOM (BEBAS ISI, TANPA PRESET MENGUNCI) ---
  const addProductKind = async (input: ProductKindInput): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menambah jenis produk.' };
    }
    const cleanName = input.name.trim().replace(/\s+/g, ' ');
    if (!cleanName) {
      return { ok: false, message: 'Nama Jenis Produk wajib diisi.' };
    }
    const duplicate = productKinds.find(
      (k) => k.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      return {
        ok: false,
        message: `Jenis Produk "${duplicate.name}" sudah tersedia.`,
      };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: ProductKindRecord = {
        id: makeId('jns'),
        name: cleanName,
        stockMode: input.stockMode,
        isActive: input.isActive,
      };
      setProductKinds((prev) => [...prev, created]);
      appendLocalAudit('Master Data', 'CREATE_PRODUCT_KIND', `Tambah jenis produk custom: ${cleanName}`);
      return { ok: true, message: `Jenis Produk "${cleanName}" berhasil ditambahkan.` };
    }

    const { error } = await supabaseClient.from('product_kinds').insert({
      tenant_id: user.tenantId,
      name: cleanName,
      stock_mode: input.stockMode,
      is_active: input.isActive,
      created_by: user.id,
    });
    if (error) {
      return { ok: false, message: error.message };
    }
    await refreshAll();
    return { ok: true, message: `Jenis Produk "${cleanName}" berhasil disimpan ke database.` };
  };

  const deleteProductKind = async (id: string): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus jenis produk.' };
    }
    const target = productKinds.find((k) => k.id === id);
    if (!target) return { ok: false, message: 'Jenis produk tidak ditemukan.' };

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setProductKinds((prev) => prev.filter((k) => k.id !== id));
      appendLocalAudit('Master Data', 'DELETE_PRODUCT_KIND', `Hapus jenis produk: ${target.name}`);
      return { ok: true, message: `Jenis Produk "${target.name}" berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('product_kinds').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await refreshAll();
    return { ok: true, message: `Jenis Produk "${target.name}" berhasil dihapus.` };
  };

  // --- CRUD KATEGORI PRODUK CUSTOM (ANTI-DUPLIKASI) ---
  const addProductCategory = async (input: ProductCategoryInput): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengelola kategori produk.' };
    }
    const cleanCode = normalizeCategoryCode(input.code);
    const cleanName = input.name.trim().replace(/\s+/g, ' ');
    const cleanJenis = input.jenisProduk?.trim().replace(/\s+/g, ' ') || undefined;
    if (!cleanCode || !cleanName) {
      return { ok: false, message: 'Kode dan Nama Kategori wajib diisi.' };
    }

    const normName = normalizeCategoryNameKey(cleanName);
    const duplicate =
      productCategories.find(
        (c) => normalizeCategoryCode(c.code) === cleanCode || normalizeCategoryNameKey(c.name) === normName
      ) ?? findCanonicalCategory(productCategories, cleanCode, cleanName);
    if (duplicate) {
      return {
        ok: false,
        message: `Kategori "${duplicate.name} (${duplicate.code})" sudah tersedia. Gunakan kategori tersebut agar tidak terjadi duplikasi.`,
      };
    }

    const safeLifecycle: ProductLifecycleType =
      input.productType === 'SALDO_DIGITAL' ? 'NONE' : input.lifecycleType;

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: ProductCategoryRecord = {
        id: makeId('cat'),
        code: cleanCode,
        name: cleanName,
        jenisProduk: cleanJenis,
        productType: input.productType,
        lifecycleType: safeLifecycle,
        isActive: input.isActive,
        description: input.description?.trim() || undefined,
      };
      setProductCategories((prev) => [...prev, created]);
      if (cleanJenis) registerLocalProductKind(cleanJenis, input.productType);
      appendLocalAudit('Master Data', 'CREATE_CATEGORY', `Tambah kategori ${cleanCode} (${cleanName})`);
      return { ok: true, message: `Kategori ${cleanName} (${cleanCode}) berhasil ditambahkan.` };
    }

    let { error } = await supabaseClient.rpc('emura_upsert_product_category', {
      p_id: null,
      p_code: cleanCode,
      p_name: cleanName,
      p_product_type: input.productType,
      p_lifecycle_type: safeLifecycle,
      p_is_active: input.isActive,
      p_description: input.description?.trim() || null,
      p_jenis_produk: cleanJenis || null,
    });

    if (error && error.message.includes('p_jenis_produk')) {
      ({ error } = await supabaseClient.rpc('emura_upsert_product_category', {
        p_id: null,
        p_code: cleanCode,
        p_name: cleanName,
        p_product_type: input.productType,
        p_lifecycle_type: safeLifecycle,
        p_is_active: input.isActive,
        p_description: input.description?.trim() || null,
      }));
    }

    if (error) {
      return { ok: false, message: error.message };
    }
    await refreshAll();
    return { ok: true, message: `Kategori ${cleanName} (${cleanCode}) berhasil disimpan ke database.` };
  };

  const updateProductCategory = async (
    id: string,
    input: ProductCategoryInput
  ): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengubah kategori produk.' };
    }
    const existing = productCategories.find((c) => c.id === id);
    if (!existing) {
      return { ok: false, message: 'Kategori tidak ditemukan.' };
    }
    const cleanCode = normalizeCategoryCode(input.code);
    const cleanName = input.name.trim().replace(/\s+/g, ' ');
    if (!cleanCode || !cleanName) {
      return { ok: false, message: 'Kode dan Nama Kategori wajib diisi.' };
    }

    const normName = normalizeCategoryNameKey(cleanName);
    const otherCategories = productCategories.filter((c) => c.id !== id);
    const duplicate =
      otherCategories.find(
        (c) =>
          normalizeCategoryCode(c.code) === cleanCode ||
          normalizeCategoryNameKey(c.name) === normName
      ) ?? findCanonicalCategory(otherCategories, cleanCode, cleanName);
    if (duplicate) {
      return {
        ok: false,
        message: `Kategori lain dengan kode "${duplicate.code}" atau nama "${duplicate.name}" sudah ada.`,
      };
    }

    const cleanJenis = input.jenisProduk?.trim().replace(/\s+/g, ' ') || undefined;
    const safeLifecycle: ProductLifecycleType =
      input.productType === 'SALDO_DIGITAL' ? 'NONE' : input.lifecycleType;

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const oldCode = normalizeCategoryCode(existing.code);
      setProductCategories((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                code: cleanCode,
                name: cleanName,
                jenisProduk: cleanJenis,
                productType: input.productType,
                lifecycleType: safeLifecycle,
                isActive: input.isActive,
                description: input.description?.trim() || undefined,
              }
            : c
        )
      );
      setProducts((prev) =>
        prev.map((p) =>
          normalizeCategoryCode(p.categoryCode) === oldCode
            ? {
                ...p,
                categoryCode: cleanCode,
                categoryName: cleanName,
                ...(cleanJenis && !p.jenisProduk ? { jenisProduk: cleanJenis } : {}),
              }
            : p
        )
      );
      if (cleanJenis) registerLocalProductKind(cleanJenis, input.productType);
      appendLocalAudit('Master Data', 'UPDATE_CATEGORY', `Edit kategori ${cleanCode} (${cleanName})`);
      return { ok: true, message: `Kategori ${cleanName} (${cleanCode}) berhasil diperbarui.` };
    }

    let { error } = await supabaseClient.rpc('emura_upsert_product_category', {
      p_id: id,
      p_code: cleanCode,
      p_name: cleanName,
      p_product_type: input.productType,
      p_lifecycle_type: safeLifecycle,
      p_is_active: input.isActive,
      p_description: input.description?.trim() || null,
      p_jenis_produk: cleanJenis || null,
    });

    if (error && error.message.includes('p_jenis_produk')) {
      ({ error } = await supabaseClient.rpc('emura_upsert_product_category', {
        p_id: id,
        p_code: cleanCode,
        p_name: cleanName,
        p_product_type: input.productType,
        p_lifecycle_type: safeLifecycle,
        p_is_active: input.isActive,
        p_description: input.description?.trim() || null,
      }));
    }

    if (error) {
      return { ok: false, message: error.message };
    }
    await refreshAll();
    return { ok: true, message: `Kategori ${cleanName} (${cleanCode}) berhasil diperbarui.` };
  };

  const deleteProductCategory = async (id: string): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus kategori produk.' };
    }
    const target = productCategories.find((c) => c.id === id);
    if (!target) {
      return { ok: false, message: 'Kategori tidak ditemukan.' };
    }
    const usedCount = products.filter(
      (p) =>
        normalizeCategoryCode(p.categoryCode) === normalizeCategoryCode(target.code) ||
        normalizeCategoryNameKey(p.categoryName) === normalizeCategoryNameKey(target.name)
    ).length;
    if (usedCount > 0) {
      return {
        ok: false,
        message: `Kategori "${target.name}" masih digunakan oleh ${usedCount} produk. Ubah kategori produk tersebut terlebih dahulu.`,
      };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setProductCategories((prev) => prev.filter((c) => c.id !== id));
      appendLocalAudit('Master Data', 'DELETE_CATEGORY', `Hapus kategori ${target.code} (${target.name})`);
      return { ok: true, message: `Kategori ${target.name} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.rpc('emura_delete_product_category', {
      p_category_id: id,
    });
    if (error) return { ok: false, message: error.message };
    await refreshAll();
    return { ok: true, message: `Kategori ${target.name} berhasil dihapus.` };
  };

  // --- CRUD SKU BARANG ---
  const addProduct = async (input: ProductInput): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menambah SKU barang.' };
    }
    const cleanSku = input.sku.trim().toUpperCase();
    const cleanName = input.name.trim();
    if (!cleanSku || !cleanName) {
      return { ok: false, message: 'SKU dan nama barang wajib diisi.' };
    }
    if (products.some((p) => p.sku.toUpperCase() === cleanSku)) {
      return { ok: false, message: `SKU ${cleanSku} sudah terdaftar.` };
    }

    const matchedCat = findCanonicalCategory(
      productCategories,
      input.categoryCode,
      input.categoryName,
      input.productType
    );
    const cleanJenis = input.jenisProduk?.trim().replace(/\s+/g, ' ') || undefined;
    const resolvedCategoryCode = matchedCat?.code ?? (normalizeCategoryCode(input.categoryCode) || (input.productType === 'SALDO_DIGITAL' ? 'SLD' : 'UMM'));
    const resolvedCategoryName = matchedCat?.name ?? (input.categoryName.trim() || resolvedCategoryCode);

    const linkedDeposit =
      input.productType === 'SALDO_DIGITAL' && input.depositAccountId
        ? depositAccounts.find((d) => d.id === input.depositAccountId)
        : undefined;

    const cleanExpiry = input.productType === 'SALDO_DIGITAL' ? undefined : input.expiryDate?.trim() || undefined;
    const cleanWarranty =
      input.productType === 'SALDO_DIGITAL'
        ? undefined
        : input.warrantyMonths && input.warrantyMonths > 0
        ? Math.floor(input.warrantyMonths)
        : undefined;

    const computedStocks = resolveProductStocks({
      productType: input.productType,
      stockQty: input.stockQty,
      stockGudang: input.stockGudang,
      stockToko: input.stockToko,
    });

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      if (!matchedCat) {
        setProductCategories((prev) => {
          const exists = findCanonicalCategory(prev, resolvedCategoryCode, resolvedCategoryName, input.productType);
          if (exists) return prev;
          return [
            ...prev,
            {
              id: makeId('cat'),
              code: resolvedCategoryCode,
              name: resolvedCategoryName,
              jenisProduk: cleanJenis,
              productType: input.productType,
              lifecycleType: resolveProductLifecycleType(resolvedCategoryCode, resolvedCategoryName, input.productType),
              isActive: true,
            },
          ];
        });
      }
      if (cleanJenis) registerLocalProductKind(cleanJenis, input.productType);

      const created: ProductItem = {
        id: makeId('prd'),
        ...input,
        sku: cleanSku,
        name: cleanName,
        jenisProduk: cleanJenis,
        categoryCode: resolvedCategoryCode,
        categoryName: resolvedCategoryName,
        depositAccountId: input.productType === 'SALDO_DIGITAL' ? linkedDeposit?.id ?? input.depositAccountId ?? null : null,
        depositAccountName:
          input.productType === 'SALDO_DIGITAL'
            ? linkedDeposit?.accountName ?? input.depositAccountName
            : undefined,
        stockGudang: computedStocks.stockGudang,
        stockToko: computedStocks.stockToko,
        stockQty: computedStocks.stockTotal,
        expiryDate: cleanExpiry,
        warrantyMonths: cleanWarranty,
        soldQty: 0,
        soldRevenue: 0,
      };
      setProducts((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_PRODUCT', `Tambah SKU ${created.sku} (${created.name})`);
      return { ok: true, message: `SKU ${created.sku} berhasil ditambahkan.` };
    }

    const storeId = await resolveDefaultStoreId();
    if (!storeId) return { ok: false, message: 'Toko aktif tidak ditemukan.' };
    const [categoryId, uomId, brandId, supplierId] = await Promise.all([
      ensureCategoryId(user.tenantId, resolvedCategoryCode, resolvedCategoryName, input.productType, cleanJenis),
      ensureUnitId(user.tenantId, input.unitName || 'PCS'),
      ensureBrandId(user.tenantId, input.brandName),
      ensureSupplierId(user.tenantId, input.supplierName),
    ]);
    if (!categoryId || !uomId) {
      return { ok: false, message: 'Gagal menyiapkan referensi kategori atau satuan di database.' };
    }

    if (cleanJenis) {
      await supabaseClient
        .from('product_kinds')
        .upsert(
          {
            tenant_id: user.tenantId,
            name: cleanJenis,
            stock_mode: input.productType,
            is_active: true,
            created_by: user.id,
          },
          { onConflict: 'tenant_id,name', ignoreDuplicates: true }
        )
        .then(() => undefined, () => undefined);
    }

    const insertPayload = {
      tenant_id: user.tenantId,
      store_id: storeId,
      sku: cleanSku,
      barcode: input.barcode.trim() || null,
      item_name: cleanName,
      jenis_produk: cleanJenis ?? null,
      product_type: input.productType,
      category_id: categoryId,
      deposit_account_id: input.productType === 'SALDO_DIGITAL' ? input.depositAccountId || null : null,
      brand_id: brandId,
      supplier_id: supplierId,
      uom_id: uomId,
      purchase_price: input.purchasePrice,
      selling_price: input.sellingPrice,
      stock_gudang: computedStocks.stockGudang,
      stock_toko: computedStocks.stockToko,
      stock_qty: computedStocks.stockTotal,
      minimum_stock: input.minimumStock,
      rack_location: input.rackLocation.trim() || null,
      expiry_date: cleanExpiry ?? null,
      warranty_months: cleanWarranty ?? 0,
      is_active: input.isActive,
      updated_by: user.id,
    };

    let { data, error } = await supabaseClient
      .from('products')
      .insert(insertPayload)
      .select('item_id')
      .single();

    if (
      error &&
      (error.message.includes('expiry_date') ||
        error.message.includes('warranty_months') ||
        error.message.includes('stock_gudang') ||
        error.message.includes('stock_toko') ||
        error.message.includes('deposit_account_id') ||
        error.message.includes('jenis_produk'))
    ) {
      const {
        expiry_date: _e,
        warranty_months: _w,
        stock_gudang: _sg,
        stock_toko: _st,
        deposit_account_id: _da,
        jenis_produk: _jp,
        ...legacyPayload
      } = insertPayload;
      ({ data, error } = await supabaseClient
        .from('products')
        .insert(legacyPayload)
        .select('item_id')
        .single());
    }

    if (error || !data) {
      return { ok: false, message: error?.message ?? 'Gagal menyimpan SKU ke database.' };
    }
    await recordSupabaseAudit('Master Data', 'CREATE_PRODUCT', 'products', data.item_id, `Tambah SKU ${cleanSku}`, input);
    await refreshAll();
    return { ok: true, message: `SKU ${cleanSku} berhasil disimpan ke database.` };
  };

  const updateProduct = async (id: string, input: ProductInput): Promise<MutationResult> => {
    if (!user || (!canManageCatalogAndSuppliers(user.role) && !canAccessModule('master'))) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengubah SKU barang.' };
    }
    const cleanSku = input.sku.trim().toUpperCase();
    const cleanName = input.name.trim();
    if (!cleanSku || !cleanName) {
      return { ok: false, message: 'SKU dan nama barang wajib diisi.' };
    }
    if (products.some((p) => p.id !== id && p.sku.toUpperCase() === cleanSku)) {
      return { ok: false, message: `SKU ${cleanSku} sudah dipakai item lain.` };
    }

    const matchedCat = findCanonicalCategory(
      productCategories,
      input.categoryCode,
      input.categoryName,
      input.productType
    );
    const cleanJenis = input.jenisProduk?.trim().replace(/\s+/g, ' ') || undefined;
    const resolvedCategoryCode = matchedCat?.code ?? (normalizeCategoryCode(input.categoryCode) || (input.productType === 'SALDO_DIGITAL' ? 'SLD' : 'UMM'));
    const resolvedCategoryName = matchedCat?.name ?? (input.categoryName.trim() || resolvedCategoryCode);

    const linkedDeposit =
      input.productType === 'SALDO_DIGITAL' && input.depositAccountId
        ? depositAccounts.find((d) => d.id === input.depositAccountId)
        : undefined;

    const cleanExpiry = input.productType === 'SALDO_DIGITAL' ? undefined : input.expiryDate?.trim() || undefined;
    const cleanWarranty =
      input.productType === 'SALDO_DIGITAL'
        ? undefined
        : input.warrantyMonths && input.warrantyMonths > 0
        ? Math.floor(input.warrantyMonths)
        : undefined;

    const computedStocks = resolveProductStocks({
      productType: input.productType,
      stockQty: input.stockQty,
      stockGudang: input.stockGudang,
      stockToko: input.stockToko,
    });

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      if (cleanJenis) registerLocalProductKind(cleanJenis, input.productType);
      setProducts((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                ...input,
                sku: cleanSku,
                name: cleanName,
                jenisProduk: cleanJenis,
                categoryCode: resolvedCategoryCode,
                categoryName: resolvedCategoryName,
                depositAccountId:
                  input.productType === 'SALDO_DIGITAL'
                    ? linkedDeposit?.id ?? input.depositAccountId ?? null
                    : null,
                depositAccountName:
                  input.productType === 'SALDO_DIGITAL'
                    ? linkedDeposit?.accountName ?? input.depositAccountName
                    : undefined,
                stockGudang: computedStocks.stockGudang,
                stockToko: computedStocks.stockToko,
                stockQty: computedStocks.stockTotal,
                expiryDate: cleanExpiry,
                warrantyMonths: cleanWarranty,
              }
            : p
        )
      );
      appendLocalAudit('Master Data', 'UPDATE_PRODUCT', `Edit SKU ${cleanSku} (${cleanName})`);
      return { ok: true, message: `SKU ${cleanSku} berhasil diperbarui.` };
    }

    const [categoryId, uomId, brandId, supplierId] = await Promise.all([
      ensureCategoryId(user.tenantId, resolvedCategoryCode, resolvedCategoryName, input.productType, cleanJenis),
      ensureUnitId(user.tenantId, input.unitName || 'PCS'),
      ensureBrandId(user.tenantId, input.brandName),
      ensureSupplierId(user.tenantId, input.supplierName),
    ]);

    const updatePayload = {
      sku: cleanSku,
      barcode: input.barcode.trim() || null,
      item_name: cleanName,
      jenis_produk: cleanJenis ?? null,
      product_type: input.productType,
      ...(categoryId ? { category_id: categoryId } : {}),
      ...(uomId ? { uom_id: uomId } : {}),
      deposit_account_id: input.productType === 'SALDO_DIGITAL' ? input.depositAccountId || null : null,
      brand_id: brandId,
      supplier_id: supplierId,
      purchase_price: input.purchasePrice,
      selling_price: input.sellingPrice,
      stock_gudang: computedStocks.stockGudang,
      stock_toko: computedStocks.stockToko,
      stock_qty: computedStocks.stockTotal,
      minimum_stock: input.minimumStock,
      rack_location: input.rackLocation.trim() || null,
      expiry_date: cleanExpiry ?? null,
      warranty_months: cleanWarranty ?? 0,
      is_active: input.isActive,
      updated_by: user.id,
      updated_at: new Date().toISOString(),
    };

    let { error } = await supabaseClient
      .from('products')
      .update(updatePayload)
      .eq('item_id', id);

    if (
      error &&
      (error.message.includes('expiry_date') ||
        error.message.includes('warranty_months') ||
        error.message.includes('stock_gudang') ||
        error.message.includes('stock_toko') ||
        error.message.includes('deposit_account_id') ||
        error.message.includes('jenis_produk'))
    ) {
      const {
        expiry_date: _e,
        warranty_months: _w,
        stock_gudang: _sg,
        stock_toko: _st,
        deposit_account_id: _da,
        jenis_produk: _jp,
        ...legacyPayload
      } = updatePayload;
      ({ error } = await supabaseClient
        .from('products')
        .update(legacyPayload)
        .eq('item_id', id));
    }

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_PRODUCT', 'products', id, `Edit SKU ${cleanSku}`, input);
    await refreshAll();
    return { ok: true, message: `SKU ${cleanSku} berhasil diperbarui di database.` };
  };

  const deleteProduct = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageCatalogAndSuppliers(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus barang.' };
    }
    const target = products.find((p) => p.id === id);

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setProducts((prev) => prev.filter((p) => p.id !== id));
      appendLocalAudit('Master Data', 'DELETE_PRODUCT', `Hapus SKU ${target?.sku ?? id}`);
      return { ok: true, message: `SKU ${target?.sku ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('products').delete().eq('item_id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_PRODUCT', 'products', id, `Hapus SKU ${target?.sku ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `SKU ${target?.sku ?? ''} berhasil dihapus dari database.` };
  };

  // --- CRUD AKUN DEPOSIT ---
  const addDepositAccount = async (input: DepositAccountInput): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return { ok: false, message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat mengelola akun deposit.' };
    }
    const cleanCode = makeCode(input.code, 'DEP');
    const cleanProvider = input.provider.trim();
    const cleanAccountName = input.accountName.trim() || '-';
    if (!cleanProvider) {
      return { ok: false, message: 'Nama Saldo / Provider wajib diisi.' };
    }
    if (depositAccounts.some((d) => d.code.toUpperCase() === cleanCode)) {
      return { ok: false, message: `Kode akun deposit ${cleanCode} sudah ada.` };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: DepositAccount = {
        id: makeId('dep'),
        ...input,
        provider: cleanProvider,
        accountName: cleanAccountName,
        code: cleanCode,
      };
      setDepositAccounts((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_DEPOSIT', `Tambah akun deposit ${cleanCode}`);
      return { ok: true, message: `Akun deposit ${cleanCode} berhasil ditambahkan.` };
    }

    const storeId = await resolveDefaultStoreId();
    if (!storeId) return { ok: false, message: 'Toko aktif tidak ditemukan.' };
    const { data, error } = await supabaseClient
      .from('deposit_accounts')
      .insert({
        tenant_id: user.tenantId,
        store_id: storeId,
        code: cleanCode,
        provider_name: cleanProvider,
        account_name: cleanAccountName,
        current_balance: input.balance,
        is_active: input.isActive,
      })
      .select('id')
      .single();

    if (error || !data) return { ok: false, message: error?.message ?? 'Gagal menambah akun deposit.' };
    await recordSupabaseAudit('Master Data', 'CREATE_DEPOSIT', 'deposit_accounts', data.id, `Tambah deposit ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Akun deposit ${cleanCode} berhasil disimpan.` };
  };

  const updateDepositAccount = async (id: string, input: DepositAccountInput): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return { ok: false, message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat mengubah akun deposit.' };
    }
    const cleanCode = makeCode(input.code, 'DEP');
    const cleanProvider = input.provider.trim();
    const cleanAccountName = input.accountName.trim() || '-';
    if (!cleanProvider) {
      return { ok: false, message: 'Nama Saldo / Provider wajib diisi.' };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDepositAccounts((prev) =>
        prev.map((d) =>
          d.id === id
            ? { ...d, ...input, provider: cleanProvider, accountName: cleanAccountName, code: cleanCode }
            : d
        )
      );
      appendLocalAudit('Master Data', 'UPDATE_DEPOSIT', `Edit akun deposit ${cleanCode}`);
      return { ok: true, message: `Akun deposit ${cleanCode} berhasil diperbarui.` };
    }

    const { error } = await supabaseClient
      .from('deposit_accounts')
      .update({
        code: cleanCode,
        provider_name: cleanProvider,
        account_name: cleanAccountName,
        current_balance: input.balance,
        is_active: input.isActive,
      })
      .eq('id', id);

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_DEPOSIT', 'deposit_accounts', id, `Edit deposit ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Akun deposit ${cleanCode} berhasil diperbarui.` };
  };

  const adjustDepositBalance = async (
    depositAccountId: string,
    newBalance: number,
    reason: string
  ): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return {
        ok: false,
        message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat melakukan koreksi saldo deposit.',
      };
    }
    const target = depositAccounts.find((d) => d.id === depositAccountId);
    if (!target) {
      return { ok: false, message: 'Akun deposit tidak ditemukan.' };
    }
    if (!Number.isFinite(newBalance) || newBalance < 0) {
      return { ok: false, message: 'Nominal saldo baru tidak valid atau tidak boleh negatif.' };
    }
    const cleanReason = reason.trim();
    if (cleanReason.length < 3) {
      return {
        ok: false,
        message: 'Alasan koreksi saldo wajib diisi (minimal 3 karakter) untuk log audit.',
      };
    }

    const beforeBalance = roundCurrency(target.balance);
    const afterBalance = roundCurrency(newBalance);
    const delta = roundCurrency(afterBalance - beforeBalance);
    const depLabel = resolveDepositBalanceName(target);
    const deltaSign = delta >= 0 ? '+' : '-';

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDepositAccounts((prev) =>
        prev.map((d) => (d.id === depositAccountId ? { ...d, balance: afterBalance } : d))
      );
      if (Math.abs(delta) >= 0.005) {
        setDepositBalanceAuditDeltas((prev) => [
          {
            depositAccountId,
            entryDate: toJakartaYmd(new Date().toISOString()),
            delta,
          },
          ...prev,
        ]);
      }
      appendLocalAudit(
        'Master Data',
        'ADJUST_DEPOSIT_BALANCE',
        `Koreksi saldo ${depLabel} (${formatRupiah(beforeBalance)} -> ${formatRupiah(
          afterBalance
        )}, ${deltaSign}${formatRupiah(Math.abs(delta))}): ${cleanReason}`
      );
      return {
        ok: true,
        message: `Saldo ${depLabel} berhasil dikoreksi dari ${formatRupiah(
          beforeBalance
        )} menjadi ${formatRupiah(afterBalance)} (${deltaSign}${formatRupiah(
          Math.abs(delta)
        )}).`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_adjust_deposit_balance', {
      p_deposit_account_id: depositAccountId,
      p_new_balance: afterBalance,
      p_reason: cleanReason,
    });

    if (error) {
      const isMissingRpc =
        error.message.includes('emura_adjust_deposit_balance') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: isMissingRpc
          ? 'Fitur Koreksi Saldo beraudit memerlukan SQL Migrasi 0017 di Supabase. Silakan salin & jalankan Migrasi 0017 melalui Pengaturan → SQL Migrasi 0017.'
          : `Gagal menyimpan koreksi saldo deposit: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: `Saldo ${depLabel} berhasil dikoreksi dari ${formatRupiah(
        beforeBalance
      )} menjadi ${formatRupiah(afterBalance)} (${deltaSign}${formatRupiah(
        Math.abs(delta)
      )}) dan tercatat di Log Audit.`,
    };
  };

  const deleteDepositAccount = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return { ok: false, message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat menghapus akun deposit.' };
    }
    const target = depositAccounts.find((d) => d.id === id);

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDepositAccounts((prev) => prev.filter((d) => d.id !== id));
      appendLocalAudit('Master Data', 'DELETE_DEPOSIT', `Hapus akun deposit ${target?.code ?? id}`);
      return { ok: true, message: `Akun deposit ${target?.code ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('deposit_accounts').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_DEPOSIT', 'deposit_accounts', id, `Hapus deposit ${target?.code ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `Akun deposit ${target?.code ?? ''} berhasil dihapus.` };
  };

  // --- CRUD REKENING KAS ---
  const addCashAccount = async (input: CashAccountInput): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return { ok: false, message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat mengelola rekening KAS.' };
    }
    const cleanCode = makeCode(input.code, 'KAS');
    if (!input.name.trim()) {
      return { ok: false, message: 'Nama rekening KAS wajib diisi.' };
    }
    if (cashAccounts.some((c) => c.code.toUpperCase() === cleanCode)) {
      return { ok: false, message: `Kode rekening ${cleanCode} sudah ada.` };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: CashAccount = { id: makeId('kas'), ...input, code: cleanCode };
      setCashAccounts((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_CASH_ACCOUNT', `Tambah rekening KAS ${cleanCode}`);
      return { ok: true, message: `Rekening ${cleanCode} berhasil ditambahkan.` };
    }

    const storeId = await resolveDefaultStoreId();
    if (!storeId) return { ok: false, message: 'Toko aktif tidak ditemukan.' };
    const { data, error } = await supabaseClient
      .from('cash_accounts')
      .insert({
        tenant_id: user.tenantId,
        store_id: storeId,
        code: cleanCode,
        name: input.name.trim(),
        account_type: input.type,
        current_balance: input.balance,
        is_active: input.isActive,
      })
      .select('id')
      .single();

    if (error || !data) return { ok: false, message: error?.message ?? 'Gagal menambah rekening KAS.' };
    await recordSupabaseAudit('Master Data', 'CREATE_CASH_ACCOUNT', 'cash_accounts', data.id, `Tambah kas ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Rekening ${cleanCode} berhasil disimpan.` };
  };

  const updateCashAccount = async (id: string, input: CashAccountInput): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return { ok: false, message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat mengubah rekening KAS.' };
    }
    const cleanCode = makeCode(input.code, 'KAS');

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setCashAccounts((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...input, code: cleanCode } : c))
      );
      appendLocalAudit('Master Data', 'UPDATE_CASH_ACCOUNT', `Edit rekening KAS ${cleanCode}`);
      return { ok: true, message: `Rekening ${cleanCode} berhasil diperbarui.` };
    }

    const { error } = await supabaseClient
      .from('cash_accounts')
      .update({
        code: cleanCode,
        name: input.name.trim(),
        account_type: input.type,
        current_balance: input.balance,
        is_active: input.isActive,
      })
      .eq('id', id);

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_CASH_ACCOUNT', 'cash_accounts', id, `Edit kas ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Rekening ${cleanCode} berhasil diperbarui.` };
  };

  const deleteCashAccount = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageFinanceAccounts(user.role)) {
      return { ok: false, message: 'Hanya MASTER, OWNER, atau KEUANGAN yang dapat menghapus rekening KAS.' };
    }
    const target = cashAccounts.find((c) => c.id === id);

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setCashAccounts((prev) => prev.filter((c) => c.id !== id));
      appendLocalAudit('Master Data', 'DELETE_CASH_ACCOUNT', `Hapus rekening KAS ${target?.code ?? id}`);
      return { ok: true, message: `Rekening ${target?.code ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('cash_accounts').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_CASH_ACCOUNT', 'cash_accounts', id, `Hapus kas ${target?.code ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `Rekening ${target?.code ?? ''} berhasil dihapus.` };
  };

  // --- CRUD SUPPLIER ---
  const addSupplier = async (input: SupplierInput): Promise<MutationResult> => {
    if (!user || !canManageCatalogAndSuppliers(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengelola supplier.' };
    }
    const cleanCode = makeCode(input.code, 'SUP');
    if (!input.name.trim()) {
      return { ok: false, message: 'Nama supplier wajib diisi.' };
    }
    if (suppliers.some((s) => s.code.toUpperCase() === cleanCode)) {
      return { ok: false, message: `Kode supplier ${cleanCode} sudah terdaftar.` };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: SupplierRecord = { id: makeId('sup'), ...input, code: cleanCode };
      setSuppliers((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_SUPPLIER', `Tambah supplier ${cleanCode} (${input.name})`);
      return { ok: true, message: `Supplier ${input.name} berhasil ditambahkan.` };
    }

    const { data, error } = await supabaseClient
      .from('suppliers')
      .insert({
        tenant_id: user.tenantId,
        code: cleanCode,
        name: input.name.trim(),
        phone: input.phone.trim() || null,
        address: input.address.trim() || null,
        payment_term_days: input.paymentTermDays,
        is_active: input.isActive,
        created_by: user.id,
      })
      .select('id')
      .single();

    if (error || !data) return { ok: false, message: error?.message ?? 'Gagal menambah supplier.' };
    await recordSupabaseAudit('Master Data', 'CREATE_SUPPLIER', 'suppliers', data.id, `Tambah supplier ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Supplier ${input.name} berhasil disimpan.` };
  };

  const updateSupplier = async (id: string, input: SupplierInput): Promise<MutationResult> => {
    if (!user || !canManageCatalogAndSuppliers(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengubah supplier.' };
    }
    const cleanCode = makeCode(input.code, 'SUP');

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setSuppliers((prev) =>
        prev.map((s) => (s.id === id ? { ...s, ...input, code: cleanCode } : s))
      );
      appendLocalAudit('Master Data', 'UPDATE_SUPPLIER', `Edit supplier ${cleanCode}`);
      return { ok: true, message: `Supplier ${input.name} berhasil diperbarui.` };
    }

    const { error } = await supabaseClient
      .from('suppliers')
      .update({
        code: cleanCode,
        name: input.name.trim(),
        phone: input.phone.trim() || null,
        address: input.address.trim() || null,
        payment_term_days: input.paymentTermDays,
        is_active: input.isActive,
      })
      .eq('id', id);

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_SUPPLIER', 'suppliers', id, `Edit supplier ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Supplier ${input.name} berhasil diperbarui.` };
  };

  const deleteSupplier = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageCatalogAndSuppliers(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus supplier.' };
    }
    const target = suppliers.find((s) => s.id === id);

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setSuppliers((prev) => prev.filter((s) => s.id !== id));
      appendLocalAudit('Master Data', 'DELETE_SUPPLIER', `Hapus supplier ${target?.name ?? id}`);
      return { ok: true, message: `Supplier ${target?.name ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('suppliers').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_SUPPLIER', 'suppliers', id, `Hapus supplier ${target?.name ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `Supplier ${target?.name ?? ''} berhasil dihapus.` };
  };

  // --- CRUD PELANGGAN (3 LEVEL: BARU, LOYAL, VIP) ---
  const addCustomer = async (input: CustomerInput): Promise<MutationResult> => {
    if (!user || !canManageCustomersAndDiscounts(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengelola pelanggan.' };
    }
    const cleanCode = makeCode(input.code, 'PLG');
    if (!input.name.trim()) {
      return { ok: false, message: 'Nama pelanggan wajib diisi.' };
    }
    if (customers.some((c) => c.code.toUpperCase() === cleanCode)) {
      return { ok: false, message: `Kode pelanggan ${cleanCode} sudah terdaftar.` };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: CustomerRecord = {
        id: makeId('cust'),
        code: cleanCode,
        name: input.name.trim(),
        phone: input.phone.trim() || '-',
        level: input.level,
        customDiscountPercent: Math.max(0, Math.min(100, input.customDiscountPercent)),
        invoiceCount: 0,
        totalBilled: 0,
        totalPaid: 0,
        receivableBalance: 0,
        pointsBalance: 0,
        consentGranted: input.consentGranted,
        isActive: input.isActive,
      };
      setCustomers((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_CUSTOMER', `Tambah pelanggan ${cleanCode} (${input.level})`);
      return { ok: true, message: `Pelanggan ${input.name} (${input.level}) berhasil ditambahkan.` };
    }

    const { data, error } = await supabaseClient
      .from('customers')
      .insert({
        tenant_id: user.tenantId,
        code: cleanCode,
        name: input.name.trim(),
        phone: input.phone.trim() || null,
        customer_level: input.level,
        custom_discount_percent: Math.max(0, Math.min(100, input.customDiscountPercent)),
        consent_granted: input.consentGranted,
        is_active: input.isActive,
      })
      .select('id')
      .single();

    if (error || !data) return { ok: false, message: error?.message ?? 'Gagal menambah pelanggan.' };
    await recordSupabaseAudit('Master Data', 'CREATE_CUSTOMER', 'customers', data.id, `Tambah pelanggan ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Pelanggan ${input.name} berhasil disimpan.` };
  };

  const updateCustomer = async (id: string, input: CustomerInput): Promise<MutationResult> => {
    if (!user || !canManageCustomersAndDiscounts(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengubah pelanggan.' };
    }
    const cleanCode = makeCode(input.code, 'PLG');

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setCustomers((prev) =>
        prev.map((c) =>
          c.id === id
            ? {
                ...c,
                code: cleanCode,
                name: input.name.trim(),
                phone: input.phone.trim() || '-',
                level: input.level,
                customDiscountPercent: Math.max(0, Math.min(100, input.customDiscountPercent)),
                consentGranted: input.consentGranted,
                isActive: input.isActive,
              }
            : c
        )
      );
      appendLocalAudit('Master Data', 'UPDATE_CUSTOMER', `Edit pelanggan ${cleanCode} -> ${input.level}`);
      return { ok: true, message: `Pelanggan ${input.name} berhasil diperbarui.` };
    }

    const { error } = await supabaseClient
      .from('customers')
      .update({
        code: cleanCode,
        name: input.name.trim(),
        phone: input.phone.trim() || null,
        customer_level: input.level,
        custom_discount_percent: Math.max(0, Math.min(100, input.customDiscountPercent)),
        consent_granted: input.consentGranted,
        is_active: input.isActive,
      })
      .eq('id', id);

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_CUSTOMER', 'customers', id, `Edit pelanggan ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Pelanggan ${input.name} berhasil diperbarui.` };
  };

  const deleteCustomer = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageCustomersAndDiscounts(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus pelanggan.' };
    }
    const target = customers.find((c) => c.id === id);
    if (target?.code === 'UMUM') {
      return { ok: false, message: 'Pelanggan sistem UMUM / CASH tidak dapat dihapus.' };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setCustomers((prev) => prev.filter((c) => c.id !== id));
      appendLocalAudit('Master Data', 'DELETE_CUSTOMER', `Hapus pelanggan ${target?.name ?? id}`);
      return { ok: true, message: `Pelanggan ${target?.name ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('customers').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_CUSTOMER', 'customers', id, `Hapus pelanggan ${target?.name ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `Pelanggan ${target?.name ?? ''} berhasil dihapus.` };
  };

  // --- CRUD ATURAN DISKON PELANGGAN ---
  const addDiscountRule = async (input: DiscountRuleInput): Promise<MutationResult> => {
    if (!user || !canManageCustomersAndDiscounts(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengelola aturan diskon.' };
    }
    if (!input.name.trim()) {
      return { ok: false, message: 'Nama aturan diskon wajib diisi.' };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: CustomerDiscountRule = { id: makeId('disc'), ...input, name: input.name.trim() };
      setDiscountRules((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_DISCOUNT_RULE', `Tambah aturan diskon ${input.level}: ${input.name}`);
      return { ok: true, message: `Aturan diskon ${input.name} berhasil ditambahkan.` };
    }

    const { data, error } = await supabaseClient
      .from('customer_discount_rules')
      .insert({
        tenant_id: user.tenantId,
        customer_level: input.level,
        rule_name: input.name.trim(),
        discount_type: input.discountType,
        discount_value: input.discountValue,
        min_spend: input.minSpend,
        max_discount_amount: input.maxDiscountAmount,
        description: input.description.trim(),
        is_active: input.isActive,
      })
      .select('id')
      .single();

    if (error || !data) return { ok: false, message: error?.message ?? 'Gagal menyimpan aturan diskon.' };
    await recordSupabaseAudit('Master Data', 'CREATE_DISCOUNT_RULE', 'customer_discount_rules', data.id, `Tambah diskon ${input.name}`, input);
    await refreshAll();
    return { ok: true, message: `Aturan diskon ${input.name} berhasil disimpan.` };
  };

  const updateDiscountRule = async (id: string, input: DiscountRuleInput): Promise<MutationResult> => {
    if (!user || !canManageCustomersAndDiscounts(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengubah aturan diskon.' };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDiscountRules((prev) =>
        prev.map((r) => (r.id === id ? { ...r, ...input, name: input.name.trim() } : r))
      );
      appendLocalAudit('Master Data', 'UPDATE_DISCOUNT_RULE', `Edit aturan diskon ${input.name}`);
      return { ok: true, message: `Aturan diskon ${input.name} berhasil diperbarui.` };
    }

    const { error } = await supabaseClient
      .from('customer_discount_rules')
      .update({
        customer_level: input.level,
        rule_name: input.name.trim(),
        discount_type: input.discountType,
        discount_value: input.discountValue,
        min_spend: input.minSpend,
        max_discount_amount: input.maxDiscountAmount,
        description: input.description.trim(),
        is_active: input.isActive,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_DISCOUNT_RULE', 'customer_discount_rules', id, `Edit diskon ${input.name}`, input);
    await refreshAll();
    return { ok: true, message: `Aturan diskon ${input.name} berhasil diperbarui.` };
  };

  const deleteDiscountRule = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageCustomersAndDiscounts(user.role)) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus aturan diskon.' };
    }
    const target = discountRules.find((r) => r.id === id);

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDiscountRules((prev) => prev.filter((r) => r.id !== id));
      appendLocalAudit('Master Data', 'DELETE_DISCOUNT_RULE', `Hapus aturan diskon ${target?.name ?? id}`);
      return { ok: true, message: `Aturan diskon ${target?.name ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('customer_discount_rules').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_DISCOUNT_RULE', 'customer_discount_rules', id, `Hapus diskon ${target?.name ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `Aturan diskon ${target?.name ?? ''} berhasil dihapus.` };
  };

  // --- CRUD KODE DISKON PROMO (BARANG TERTENTU / HARI TERTENTU) ---
  const addDiscountCode = async (input: DiscountCodeInput): Promise<MutationResult> => {
    if (
      !user ||
      (!canManageCustomersAndDiscounts(user.role) &&
        !canAccessModule('pelanggan') &&
        !canAccessModule('master'))
    ) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengelola kode diskon promo.' };
    }
    const cleanCode = normalizePromoCode(input.code);
    const cleanName = input.name.trim();
    if (!cleanCode || !cleanName) {
      return { ok: false, message: 'Kode Promo dan Nama Promo wajib diisi.' };
    }
    if (discountCodes.some((d) => normalizePromoCode(d.code) === cleanCode)) {
      return { ok: false, message: `Kode promo "${cleanCode}" sudah terdaftar.` };
    }
    if (input.discountValue <= 0 || !Number.isFinite(input.discountValue)) {
      return { ok: false, message: 'Nilai potongan diskon harus lebih dari 0.' };
    }
    if (input.discountType === 'PERCENT' && input.discountValue > 100) {
      return { ok: false, message: 'Diskon persentase maksimal 100%.' };
    }
    const promoMode: PromoMode = input.promoMode === 'UMUM' ? 'UMUM' : 'BERSYARAT';
    const effTargetScope: PromoTargetScope = promoMode === 'UMUM' ? 'ALL_ITEMS' : input.targetScope;
    const effCustomerScope: PromoCustomerScope =
      promoMode === 'UMUM' ? 'ALL_CUSTOMERS' : input.customerScope ?? 'ALL_CUSTOMERS';
    const effScheduleScope: PromoScheduleScope =
      promoMode === 'UMUM' ? 'ANY_DAY' : input.scheduleScope;
    const effMinSpend = promoMode === 'UMUM' ? 0 : Math.max(0, input.minSpend || 0);
    const effAllowedLevels =
      effCustomerScope === 'SPECIFIC_LEVELS' ? [...(input.allowedCustomerLevels ?? [])] : [];

    if (effTargetScope === 'SPECIFIC_PRODUCTS' && input.targetProductIds.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 barang untuk promo khusus barang tertentu.' };
    }
    if (effCustomerScope === 'SPECIFIC_LEVELS' && effAllowedLevels.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 level pelanggan (Baru/Loyal/VIP).' };
    }
    if (effScheduleScope === 'SPECIFIC_DAYS' && input.allowedDays.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 hari berlaku untuk promo hari tertentu.' };
    }
    if (
      effScheduleScope === 'DATE_RANGE' &&
      input.startDate &&
      input.endDate &&
      input.startDate > input.endDate
    ) {
      return { ok: false, message: 'Tanggal mulai promo tidak boleh lebih akhir dari tanggal selesai.' };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      const created: DiscountCodeRecord = {
        id: makeId('promo'),
        code: cleanCode,
        name: cleanName,
        promoMode,
        discountType: input.discountType,
        discountValue: input.discountValue,
        minSpend: effMinSpend,
        maxDiscountAmount: input.maxDiscountAmount && input.maxDiscountAmount > 0 ? input.maxDiscountAmount : null,
        targetScope: effTargetScope,
        targetProductIds: effTargetScope === 'SPECIFIC_PRODUCTS' ? [...input.targetProductIds] : [],
        customerScope: effCustomerScope,
        allowedCustomerLevels: effAllowedLevels,
        scheduleScope: effScheduleScope,
        allowedDays: effScheduleScope === 'SPECIFIC_DAYS' ? [...input.allowedDays] : [],
        startDate: effScheduleScope === 'DATE_RANGE' ? input.startDate || undefined : undefined,
        endDate: effScheduleScope === 'DATE_RANGE' ? input.endDate || undefined : undefined,
        description: input.description?.trim() || undefined,
        isActive: input.isActive,
      };
      setDiscountCodes((prev) => [created, ...prev]);
      appendLocalAudit('Master Data', 'CREATE_DISCOUNT_CODE', `Tambah kode promo ${cleanCode} (${cleanName})`);
      return { ok: true, message: `Kode promo "${cleanCode}" berhasil ditambahkan.` };
    }

    let { data, error } = await supabaseClient
      .from('discount_codes')
      .insert({
        tenant_id: user.tenantId,
        code: cleanCode,
        name: cleanName,
        promo_mode: promoMode,
        discount_type: input.discountType,
        discount_value: input.discountValue,
        min_spend: effMinSpend,
        max_discount_amount: input.maxDiscountAmount && input.maxDiscountAmount > 0 ? input.maxDiscountAmount : null,
        target_scope: effTargetScope,
        target_product_ids: effTargetScope === 'SPECIFIC_PRODUCTS' ? input.targetProductIds : [],
        customer_scope: effCustomerScope,
        allowed_customer_levels: effAllowedLevels,
        schedule_scope: effScheduleScope,
        allowed_days: effScheduleScope === 'SPECIFIC_DAYS' ? input.allowedDays : [],
        start_date: effScheduleScope === 'DATE_RANGE' ? input.startDate || null : null,
        end_date: effScheduleScope === 'DATE_RANGE' ? input.endDate || null : null,
        description: input.description?.trim() || null,
        is_active: input.isActive,
        created_by: user.id,
      })
      .select('id')
      .single();

    if (
      error &&
      (error.message.includes('promo_mode') ||
        error.message.includes('customer_scope') ||
        error.message.includes('allowed_customer_levels')) &&
      effTargetScope !== 'PHYSICAL_ONLY' &&
      effCustomerScope === 'ALL_CUSTOMERS'
    ) {
      const retry = await supabaseClient
        .from('discount_codes')
        .insert({
          tenant_id: user.tenantId,
          code: cleanCode,
          name: cleanName,
          discount_type: input.discountType,
          discount_value: input.discountValue,
          min_spend: effMinSpend,
          max_discount_amount: input.maxDiscountAmount && input.maxDiscountAmount > 0 ? input.maxDiscountAmount : null,
          target_scope: effTargetScope,
          target_product_ids: effTargetScope === 'SPECIFIC_PRODUCTS' ? input.targetProductIds : [],
          schedule_scope: effScheduleScope,
          allowed_days: effScheduleScope === 'SPECIFIC_DAYS' ? input.allowedDays : [],
          start_date: effScheduleScope === 'DATE_RANGE' ? input.startDate || null : null,
          end_date: effScheduleScope === 'DATE_RANGE' ? input.endDate || null : null,
          description: input.description?.trim() || null,
          is_active: input.isActive,
          created_by: user.id,
        })
        .select('id')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data) {
      return { ok: false, message: error?.message ?? 'Gagal menyimpan kode diskon promo.' };
    }
    await recordSupabaseAudit('Master Data', 'CREATE_DISCOUNT_CODE', 'discount_codes', data.id, `Tambah kode promo ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Kode promo "${cleanCode}" berhasil disimpan ke database.` };
  };

  const updateDiscountCode = async (id: string, input: DiscountCodeInput): Promise<MutationResult> => {
    if (
      !user ||
      (!canManageCustomersAndDiscounts(user.role) &&
        !canAccessModule('pelanggan') &&
        !canAccessModule('master'))
    ) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin mengubah kode diskon promo.' };
    }
    const cleanCode = normalizePromoCode(input.code);
    const cleanName = input.name.trim();
    if (!cleanCode || !cleanName) {
      return { ok: false, message: 'Kode Promo dan Nama Promo wajib diisi.' };
    }
    if (discountCodes.some((d) => d.id !== id && normalizePromoCode(d.code) === cleanCode)) {
      return { ok: false, message: `Kode promo "${cleanCode}" sudah dipakai aturan lain.` };
    }
    if (input.discountValue <= 0 || !Number.isFinite(input.discountValue)) {
      return { ok: false, message: 'Nilai potongan diskon harus lebih dari 0.' };
    }
    if (input.discountType === 'PERCENT' && input.discountValue > 100) {
      return { ok: false, message: 'Diskon persentase maksimal 100%.' };
    }

    const promoMode: PromoMode = input.promoMode === 'UMUM' ? 'UMUM' : 'BERSYARAT';
    const effTargetScope: PromoTargetScope = promoMode === 'UMUM' ? 'ALL_ITEMS' : input.targetScope;
    const effCustomerScope: PromoCustomerScope =
      promoMode === 'UMUM' ? 'ALL_CUSTOMERS' : input.customerScope ?? 'ALL_CUSTOMERS';
    const effScheduleScope: PromoScheduleScope =
      promoMode === 'UMUM' ? 'ANY_DAY' : input.scheduleScope;
    const effMinSpend = promoMode === 'UMUM' ? 0 : Math.max(0, input.minSpend || 0);
    const effAllowedLevels =
      effCustomerScope === 'SPECIFIC_LEVELS' ? [...(input.allowedCustomerLevels ?? [])] : [];

    if (effTargetScope === 'SPECIFIC_PRODUCTS' && input.targetProductIds.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 barang untuk promo khusus barang tertentu.' };
    }
    if (effCustomerScope === 'SPECIFIC_LEVELS' && effAllowedLevels.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 level pelanggan (Baru/Loyal/VIP).' };
    }
    if (effScheduleScope === 'SPECIFIC_DAYS' && input.allowedDays.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 hari berlaku untuk promo hari tertentu.' };
    }
    if (
      effScheduleScope === 'DATE_RANGE' &&
      input.startDate &&
      input.endDate &&
      input.startDate > input.endDate
    ) {
      return { ok: false, message: 'Tanggal mulai promo tidak boleh lebih akhir dari tanggal selesai.' };
    }

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDiscountCodes((prev) =>
        prev.map((d) =>
          d.id === id
            ? {
                ...d,
                code: cleanCode,
                name: cleanName,
                promoMode,
                discountType: input.discountType,
                discountValue: input.discountValue,
                minSpend: effMinSpend,
                maxDiscountAmount: input.maxDiscountAmount && input.maxDiscountAmount > 0 ? input.maxDiscountAmount : null,
                targetScope: effTargetScope,
                targetProductIds: effTargetScope === 'SPECIFIC_PRODUCTS' ? [...input.targetProductIds] : [],
                customerScope: effCustomerScope,
                allowedCustomerLevels: effAllowedLevels,
                scheduleScope: effScheduleScope,
                allowedDays: effScheduleScope === 'SPECIFIC_DAYS' ? [...input.allowedDays] : [],
                startDate: effScheduleScope === 'DATE_RANGE' ? input.startDate || undefined : undefined,
                endDate: effScheduleScope === 'DATE_RANGE' ? input.endDate || undefined : undefined,
                description: input.description?.trim() || undefined,
                isActive: input.isActive,
              }
            : d
        )
      );
      appendLocalAudit('Master Data', 'UPDATE_DISCOUNT_CODE', `Edit kode promo ${cleanCode}`);
      return { ok: true, message: `Kode promo "${cleanCode}" berhasil diperbarui.` };
    }

    let { error } = await supabaseClient
      .from('discount_codes')
      .update({
        code: cleanCode,
        name: cleanName,
        promo_mode: promoMode,
        discount_type: input.discountType,
        discount_value: input.discountValue,
        min_spend: effMinSpend,
        max_discount_amount: input.maxDiscountAmount && input.maxDiscountAmount > 0 ? input.maxDiscountAmount : null,
        target_scope: effTargetScope,
        target_product_ids: effTargetScope === 'SPECIFIC_PRODUCTS' ? input.targetProductIds : [],
        customer_scope: effCustomerScope,
        allowed_customer_levels: effAllowedLevels,
        schedule_scope: effScheduleScope,
        allowed_days: effScheduleScope === 'SPECIFIC_DAYS' ? input.allowedDays : [],
        start_date: effScheduleScope === 'DATE_RANGE' ? input.startDate || null : null,
        end_date: effScheduleScope === 'DATE_RANGE' ? input.endDate || null : null,
        description: input.description?.trim() || null,
        is_active: input.isActive,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (
      error &&
      (error.message.includes('promo_mode') ||
        error.message.includes('customer_scope') ||
        error.message.includes('allowed_customer_levels')) &&
      effTargetScope !== 'PHYSICAL_ONLY' &&
      effCustomerScope === 'ALL_CUSTOMERS'
    ) {
      const retry = await supabaseClient
        .from('discount_codes')
        .update({
          code: cleanCode,
          name: cleanName,
          discount_type: input.discountType,
          discount_value: input.discountValue,
          min_spend: effMinSpend,
          max_discount_amount: input.maxDiscountAmount && input.maxDiscountAmount > 0 ? input.maxDiscountAmount : null,
          target_scope: effTargetScope,
          target_product_ids: effTargetScope === 'SPECIFIC_PRODUCTS' ? input.targetProductIds : [],
          schedule_scope: effScheduleScope,
          allowed_days: effScheduleScope === 'SPECIFIC_DAYS' ? input.allowedDays : [],
          start_date: effScheduleScope === 'DATE_RANGE' ? input.startDate || null : null,
          end_date: effScheduleScope === 'DATE_RANGE' ? input.endDate || null : null,
          description: input.description?.trim() || null,
          is_active: input.isActive,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id);
      error = retry.error;
    }

    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'UPDATE_DISCOUNT_CODE', 'discount_codes', id, `Edit kode promo ${cleanCode}`, input);
    await refreshAll();
    return { ok: true, message: `Kode promo "${cleanCode}" berhasil diperbarui.` };
  };

  const deleteDiscountCode = async (id: string): Promise<MutationResult> => {
    if (
      !user ||
      (!canManageCustomersAndDiscounts(user.role) &&
        !canAccessModule('pelanggan') &&
        !canAccessModule('master'))
    ) {
      return { ok: false, message: 'Peran Anda tidak memiliki izin menghapus kode diskon promo.' };
    }
    const target = discountCodes.find((d) => d.id === id);

    if (isDemoMode || !supabaseClient || !user.tenantId) {
      setDiscountCodes((prev) => prev.filter((d) => d.id !== id));
      appendLocalAudit('Master Data', 'DELETE_DISCOUNT_CODE', `Hapus kode promo ${target?.code ?? id}`);
      return { ok: true, message: `Kode promo ${target?.code ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.from('discount_codes').delete().eq('id', id);
    if (error) return { ok: false, message: error.message };
    await recordSupabaseAudit('Master Data', 'DELETE_DISCOUNT_CODE', 'discount_codes', id, `Hapus kode promo ${target?.code ?? id}`, null);
    await refreshAll();
    return { ok: true, message: `Kode promo ${target?.code ?? ''} berhasil dihapus.` };
  };

  // --- CRUD AKUN PENGGUNA APLIKASI (MASTER ONLY) ---
  const addAppUser = async (input: AppUserInput): Promise<MutationResult> => {
    if (!user || !canManageAppUsers(user.role)) {
      return { ok: false, message: 'Pelanggaran keamanan: hanya akun MASTER yang dapat menambah atau menetapkan level pengguna.' };
    }
    const cleanEmail = input.email.trim().toLowerCase();
    const cleanUsername = input.username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (!cleanEmail || !cleanUsername || !input.fullName.trim()) {
      return { ok: false, message: 'Email, username, dan nama lengkap wajib diisi.' };
    }
    if (appUsers.some((u) => u.email.toLowerCase() === cleanEmail || u.username.toLowerCase() === cleanUsername)) {
      return { ok: false, message: 'Email atau username sudah terdaftar.' };
    }

    if (isDemoMode || !supabaseClient) {
      const created: AppUserRecord = {
        id: makeId('usr'),
        email: cleanEmail,
        username: cleanUsername,
        fullName: input.fullName.trim(),
        role: input.role,
        storeName: user.storeName,
        isActive: input.isActive,
        createdAt: new Date().toISOString(),
      };
      setAppUsers((prev) => [created, ...prev]);
      appendLocalAudit('Pengaturan', 'CREATE_USER', `Tambah akun ${cleanEmail} dengan level ${input.role}`);
      return { ok: true, message: `Akun ${cleanEmail} (${input.role}) berhasil ditambahkan pada sesi pratinjau.` };
    }

    // Mode Live Supabase:
    // Jika password awal diberikan oleh MASTER secara eksplisit (tanpa default password), buat user di Auth via isolated client
    if (input.initialPassword && input.initialPassword.length > 0) {
      if (input.initialPassword.length < 8) {
        return { ok: false, message: 'Kata sandi awal minimal 8 karakter.' };
      }
      const ephemeral = createEphemeralSupabaseClient();
      if (ephemeral) {
        const { error: signUpErr } = await ephemeral.auth.signUp({
          email: cleanEmail,
          password: input.initialPassword,
        });
        if (signUpErr && !signUpErr.message.toLowerCase().includes('already registered')) {
          return { ok: false, message: `Gagal mendaftarkan Auth: ${signUpErr.message}` };
        }
      }
    }

    const { error: rpcErr } = await supabaseClient.rpc('emura_master_upsert_user', {
      p_email: cleanEmail,
      p_full_name: input.fullName.trim(),
      p_username: cleanUsername,
      p_role: input.role,
      p_is_active: input.isActive,
    });

    if (rpcErr) {
      return {
        ok: false,
        message:
          rpcErr.message.includes('auth.users')
            ? rpcErr.message
            : `Gagal menyimpan akun pengguna: ${rpcErr.message}. Pastikan migrasi 0005 sudah dijalankan dan email tersedia di Supabase Auth.`,
      };
    }

    await refreshAll();
    return { ok: true, message: `Akun ${cleanEmail} berhasil dihubungkan dengan level ${input.role}.` };
  };

  const updateAppUser = async (
    id: string,
    input: Omit<AppUserInput, 'initialPassword'>
  ): Promise<MutationResult> => {
    if (!user || !canManageAppUsers(user.role)) {
      return { ok: false, message: 'Pelanggaran keamanan: hanya MASTER yang dapat mengubah level pengguna.' };
    }
    if (id === user.id && input.role !== 'MASTER') {
      return { ok: false, message: 'Akun MASTER yang sedang login tidak dapat menurunkan level dirinya sendiri.' };
    }
    const cleanUsername = input.username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');

    if (isDemoMode || !supabaseClient) {
      setAppUsers((prev) =>
        prev.map((u) =>
          u.id === id
            ? {
                ...u,
                username: cleanUsername || u.username,
                fullName: input.fullName.trim(),
                role: input.role,
                isActive: input.isActive,
              }
            : u
        )
      );
      appendLocalAudit('Pengaturan', 'UPDATE_USER', `Ubah level ${input.email} menjadi ${input.role}`);
      return { ok: true, message: `Akun ${input.fullName} berhasil diperbarui (${input.role}).` };
    }

    const { error } = await supabaseClient.rpc('emura_master_upsert_user', {
      p_email: input.email.trim().toLowerCase(),
      p_full_name: input.fullName.trim(),
      p_username: cleanUsername,
      p_role: input.role,
      p_is_active: input.isActive,
    });

    if (error) return { ok: false, message: error.message };
    await refreshAll();
    return { ok: true, message: `Akun ${input.fullName} berhasil diperbarui (${input.role}).` };
  };

  const deleteAppUser = async (id: string): Promise<MutationResult> => {
    if (!user || !canManageAppUsers(user.role)) {
      return { ok: false, message: 'Pelanggaran keamanan: hanya MASTER yang dapat menghapus akun pengguna.' };
    }
    if (id === user.id) {
      return { ok: false, message: 'Tidak dapat menghapus akun Anda sendiri yang sedang aktif.' };
    }
    const target = appUsers.find((u) => u.id === id);

    if (isDemoMode || !supabaseClient) {
      setAppUsers((prev) => prev.filter((u) => u.id !== id));
      appendLocalAudit('Pengaturan', 'DELETE_USER', `Hapus akun ${target?.email ?? id}`);
      return { ok: true, message: `Akun ${target?.email ?? ''} berhasil dihapus.` };
    }

    const { error } = await supabaseClient.rpc('emura_master_delete_user', {
      p_user_id: id,
    });
    if (error) return { ok: false, message: error.message };
    await refreshAll();
    return { ok: true, message: `Akun ${target?.email ?? ''} berhasil dihapus dari profil sistem.` };
  };

  // --- RESET DATA 2 MODE: TRANSAKSI SAJA vs RESET SEMUA DARI 0 ---
  const resetTransactionsOnly = async (): Promise<MutationResult> => {
    if (!user || !canResetMasterData(user.role)) {
      return {
        ok: false,
        message: 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus data transaksi.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const restored = rollbackAllTransactionsForReset({
        cashAccounts,
        depositAccounts,
        products,
        customers,
        salesTransactions,
        purchases,
        stockTransfers,
        stockAdjustments,
        expenses,
        depositTopups,
        depositTransfers,
        customerPayments,
        rewardRedemptions,
        journalEntries,
      });

      setCashAccounts(restored.cashAccounts);
      setDepositAccounts(restored.depositAccounts);
      setProducts(restored.products);
      setCustomers(restored.customers);
      setSalesTransactions([]);
      setSalesRows([]);
      setPurchases([]);
      setStockTransfers([]);
      setStockAdjustments([]);
      setDailyCashierRecaps([]);
      setDailyDepositChecks([]);
      setDailyStockChecks([]);
      setDailyCashExpenses([]);
      setDepositBalanceAuditDeltas([]);
      setCustomerPayments([]);
      setRewardRedemptions([]);
      setDepositTopups([]);
      setDepositTransfers([]);
      setExpenses([]);
      setJournalEntries([]);
      appendLocalAudit(
        'Pengaturan',
        'RESET_TRANSACTIONS_ONLY',
        'Menghapus seluruh riwayat transaksi serta mengembalikan Saldo KAS Konsolidasi, Saldo Digital, Stok & Poin ke posisi awal'
      );
      return {
        ok: true,
        message:
          'Seluruh data transaksi & jurnal telah dihapus. Total Saldo KAS Konsolidasi, Saldo Digital, Stok & Poin kembali ke saldo awal.',
      };
    }

    const { data: resetData, error } = await supabaseClient.rpc(
      'emura_reset_transactions_only_v2'
    );
    if (error) {
      const isMissingV2 =
        error.message.includes('emura_reset_transactions_only_v2') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: isMissingV2
          ? 'Blokir Keamanan Aktif: Fungsi reset versi lama diblokir agar saldo Digipos/Deposit & KAS tidak terhapus tanpa rollback. Jalankan SQL Migrasi 0019 melalui Pengaturan → SQL Migrasi terlebih dahulu.'
          : `Gagal menghapus data transaksi: ${error.message}`,
      };
    }

    await refreshAll();
    const resObj =
      typeof resetData === 'object' && resetData !== null
        ? (resetData as Record<string, unknown>)
        : {};
    const deletedSalesCount = Number(resObj.deleted_sales ?? 0);
    const depositDelta = Number(resObj.deposit_net_delta ?? 0);
    const cashDelta = Number(resObj.cash_net_delta ?? 0);
    const productsUpdated = Number(resObj.products_updated ?? 0);
    const formatSignedRp = (val: number) =>
      `${val >= 0 ? '+' : '-'}${formatRupiah(Math.abs(val))}`;

    return {
      ok: true,
      message: `HAPUS TRANSAKSI v2 selesai: ${deletedSalesCount} nota POS dihapus, penyesuaian Saldo Digital ${formatSignedRp(
        depositDelta
      )}, Saldo KAS Konsolidasi ${formatSignedRp(cashDelta)}, dan ${productsUpdated} SKU stok dikembalikan ke saldo awal.`,
    };
  };

  // --- HAPUS MASTER DATA & TRANSAKSI KESELURUHAN DARI 0 ---
  const resetAllMasterData = async (): Promise<MutationResult> => {
    if (!user || !canResetMasterData(user.role)) {
      return {
        ok: false,
        message: 'Akses ditolak: hanya MASTER atau OWNER yang dapat menghapus keseluruhan data dari 0.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      setProductKinds([]);
      setProductCategories([]);
      setProducts([]);
      setDepositAccounts([]);
      setCashAccounts([]);
      setSuppliers([]);
      setCustomers([]);
      setDiscountRules([]);
      setDiscountCodes([]);
      setCustomExpenseCategories([]);
      setSalesTransactions([]);
      setSalesRows([]);
      setPurchases([]);
      setStockTransfers([]);
      setStockAdjustments([]);
      setDailyCashierRecaps([]);
      setDailyDepositChecks([]);
      setDailyStockChecks([]);
      setDailyCashExpenses([]);
      setDepositBalanceAuditDeltas([]);
      setCustomerPayments([]);
      setRewardRedemptions([]);
      setJournalEntries([]);
      setExpenses([]);
      setDepositTopups([]);
      setDepositTransfers([]);
      appendLocalAudit(
        'Master Data',
        'RESET_ALL_FROM_ZERO',
        'Menghapus seluruh master data dan seluruh riwayat transaksi untuk memulai dari 0'
      );
      return {
        ok: true,
        message: 'Seluruh Master Data & transaksi telah dihapus dari 0. Anda dapat mulai entri dari awal.',
      };
    }

    const { error } = await supabaseClient.rpc('emura_master_reset_all');
    if (error) {
      return {
        ok: false,
        message: `Gagal mengosongkan keseluruhan data: ${error.message}. Pastikan migrasi 0014 sudah dijalankan di Supabase.`,
      };
    }

    setProductKinds([]);
    setProductCategories([]);
    setProducts([]);
    setDepositAccounts([]);
    setCashAccounts([]);
    setSuppliers([]);
    setCustomers([]);
    setDiscountRules([]);
    setDiscountCodes([]);
    setCustomExpenseCategories([]);
    setSalesTransactions([]);
    setSalesRows([]);
    setPurchases([]);
    setStockTransfers([]);
    setStockAdjustments([]);
    setDailyCashierRecaps([]);
    setDailyDepositChecks([]);
    setDailyStockChecks([]);
    setDailyCashExpenses([]);
    setDepositBalanceAuditDeltas([]);
    setCustomerPayments([]);
    setRewardRedemptions([]);
    setJournalEntries([]);
    setExpenses([]);
    setDepositTopups([]);
    setDepositTransfers([]);
    await refreshAll();
    return {
      ok: true,
      message: 'Seluruh data Master & Transaksi di Supabase telah dihapus bersih dari 0.',
    };
  };

  // --- HAPUS TRANSAKSI PENJUALAN POS (MENU PENJUALAN & KHUSUS ADMIN PER TANGGAL) ---
  const deletePosSalesByIds = async (
    saleIds: string[],
    reason?: string
  ): Promise<MutationResult> => {
    if (!user || !canDeleteSalesFromList(user.role)) {
      return {
        ok: false,
        message:
          'Akses ditolak: penghapusan transaksi Penjualan POS hanya diperbolehkan untuk MASTER, OWNER, atau ADMIN.',
      };
    }
    const cleanIds = Array.from(new Set(saleIds.map((id) => id.trim()).filter(Boolean)));
    if (cleanIds.length === 0) {
      return { ok: false, message: 'Pilih minimal 1 nota transaksi POS yang akan dihapus.' };
    }

    if (isDemoMode || !supabaseClient) {
      const res = rollbackPosSalesBatch({
        saleIdsToDelete: cleanIds,
        salesTransactions,
        salesRows,
        products,
        depositAccounts,
        cashAccounts,
        customers,
        rewardRedemptions,
        journalEntries,
      });
      if (res.deletedCount === 0) {
        return { ok: false, message: 'Transaksi POS yang dipilih tidak ditemukan.' };
      }

      setSalesTransactions(res.salesTransactions);
      setSalesRows(res.salesRows);
      setProducts(res.products);
      setDepositAccounts(res.depositAccounts);
      setCashAccounts(res.cashAccounts);
      setCustomers(res.customers);
      setRewardRedemptions(res.rewardRedemptions);
      setJournalEntries(res.journalEntries);

      appendLocalAudit(
        'Penjualan',
        'DELETE_POS_SALES',
        `${user.role} menghapus ${res.deletedCount} nota POS (Omzet Rp${res.deletedOmzet.toLocaleString(
          'id-ID'
        )})${reason?.trim() ? ` — ${reason.trim()}` : ''}`
      );
      return {
        ok: true,
        message: `Berhasil menghapus ${res.deletedCount} transaksi POS (Rp${res.deletedOmzet.toLocaleString(
          'id-ID'
        )}). Saldo KAS berkurang Rp${res.totalCashReversed.toLocaleString(
          'id-ID'
        )}, Saldo Digital kembali Rp${res.totalDepositRestored.toLocaleString(
          'id-ID'
        )}, Stok Toko kembali ${res.totalStockTokoRestored} unit.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_delete_pos_sales', {
      p_sale_ids: cleanIds,
      p_reason: reason?.trim() || null,
    });
    if (error) {
      const needs0018 =
        user.role !== 'ADMIN' && error.message.toLowerCase().includes('admin');
      return {
        ok: false,
        message: needs0018
          ? `Gagal menghapus transaksi POS sebagai ${user.role}: ${error.message} Jalankan SQL Migrasi 0018 di Pengaturan → SQL Migrasi 0018.`
          : `Gagal menghapus transaksi POS: ${error.message}. Pastikan migrasi 0018 sudah dijalankan.`,
      };
    }
    await refreshAll();
    const deletedCount =
      typeof data === 'object' && data !== null && 'deleted_count' in data
        ? Number((data as Record<string, unknown>).deleted_count ?? cleanIds.length)
        : cleanIds.length;
    const cashRev =
      typeof data === 'object' && data !== null && 'cash_reversed' in data
        ? Number((data as Record<string, unknown>).cash_reversed ?? 0)
        : 0;
    const depRestored =
      typeof data === 'object' && data !== null && 'deposit_restored' in data
        ? Number((data as Record<string, unknown>).deposit_restored ?? 0)
        : 0;
    return {
      ok: true,
      message: `Berhasil menghapus ${deletedCount} transaksi POS dari database. Saldo KAS terkoreksi -Rp${cashRev.toLocaleString(
        'id-ID'
      )} & Saldo Digital kembali +Rp${depRestored.toLocaleString('id-ID')}.`,
    };
  };

  const deletePosSalesByDate = async (
    targetDate: string,
    reason?: string
  ): Promise<MutationResult> => {
    if (!user || !canDeletePosTransactions(user.role)) {
      return {
        ok: false,
        message:
          'Akses ditolak: penghapusan transaksi Kasir POS per tanggal hanya diperbolehkan khusus untuk akun ADMIN.',
      };
    }
    const cleanDate = targetDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return { ok: false, message: 'Format tanggal transaksi tidak valid.' };
    }

    if (isDemoMode || !supabaseClient) {
      const matchingIds = salesTransactions
        .filter((s) => s.paymentStatus !== 'VOID' && resolveSaleTransactionYmd(s) === cleanDate)
        .map((s) => s.id);
      if (matchingIds.length === 0) {
        return {
          ok: false,
          message: `Tidak ada transaksi Kasir POS pada tanggal ${cleanDate}.`,
        };
      }
      return deletePosSalesByIds(
        matchingIds,
        reason?.trim() || `Hapus seluruh transaksi POS tanggal ${cleanDate}`
      );
    }

    const { data, error } = await supabaseClient.rpc('emura_delete_pos_sales_by_date', {
      p_sale_date: cleanDate,
      p_reason: reason?.trim() || null,
    });
    if (error) {
      return {
        ok: false,
        message: `Gagal menghapus transaksi POS tanggal ${cleanDate}: ${error.message}. Pastikan migrasi 0016 sudah dijalankan.`,
      };
    }
    await refreshAll();
    const deletedCount =
      typeof data === 'object' && data !== null && 'deleted_count' in data
        ? Number((data as Record<string, unknown>).deleted_count ?? 0)
        : 0;
    return {
      ok: true,
      message: `Seluruh ${deletedCount} transaksi POS tanggal ${cleanDate} berhasil dihapus dan semua saldo/stok/jurnal telah dikembalikan.`,
    };
  };

  const updatePosSale = async (
    saleId: string,
    input: UpdatePosSaleInput
  ): Promise<MutationResult> => {
    if (!user || !canEditSalesFromList(user.role)) {
      return {
        ok: false,
        message:
          'Akses ditolak: edit transaksi penjualan POS hanya diperbolehkan untuk level MASTER dan OWNER.',
      };
    }

    const outcome = updatePosSaleRecord({
      saleId,
      actorRole: user.role,
      actorName: user.fullName,
      input,
      appUsers,
      salesTransactions,
      salesRows,
      products,
      depositAccounts,
      cashAccounts,
      customers,
      discountRules,
      discountCodes,
      rewardRedemptions,
      journalEntries,
      todayYmd: toJakartaYmd(new Date().toISOString()),
    });

    if (!outcome.ok || !outcome.data) {
      return { ok: false, message: outcome.message };
    }

    const res = outcome.data;

    if (isDemoMode || !supabaseClient) {
      setSalesTransactions(res.salesTransactions);
      setSalesRows(res.salesRows);
      setProducts(res.products);
      setDepositAccounts(res.depositAccounts);
      setCashAccounts(res.cashAccounts);
      setCustomers(res.customers);
      setRewardRedemptions(res.rewardRedemptions);
      setJournalEntries(res.journalEntries);

      appendLocalAudit(
        'Penjualan',
        'EDIT_POS_SALE',
        `${user.role} mengedit lengkap nota ${res.updatedSale.invoiceNumber} (Kasir: ${res.updatedSale.cashierName}, Tanggal: ${res.resolvedSaleDate}, Total: Rp${res.updatedSale.grandTotal.toLocaleString(
          'id-ID'
        )})`
      );

      return {
        ok: true,
        message: outcome.message,
      };
    }

    const rpcPayloadItems = res.resolvedLines.map((l) =>
      l.isDirectDeposit
        ? {
            product_id: null,
            is_direct_deposit: true,
            custom_item_name: l.customItemName ?? l.product.name,
            unit_price: l.customSellingPrice ?? l.product.sellingPrice,
            purchase_price: l.customPurchasePrice ?? l.product.purchasePrice,
            qty: l.qty,
            discount_per_unit: l.discountPerUnit,
            deposit_account_id: l.depositAccountId,
          }
        : {
            product_id: l.product.id,
            is_direct_deposit: false,
            unit_price: l.customSellingPrice ?? l.product.sellingPrice,
            purchase_price: l.customPurchasePrice ?? l.product.purchasePrice,
            qty: l.qty,
            discount_per_unit: l.discountPerUnit,
            deposit_account_id: l.depositAccountId,
          }
    );

    const { error } = await supabaseClient.rpc('emura_update_pos_sale', {
      p_sale_id: saleId,
      p_cashier_id: res.resolvedCashierId,
      p_sale_date: res.resolvedSaleDate,
      p_customer_id: res.resolvedCustomerId,
      p_is_unpaid: res.updatedSale.paymentStatus === 'BELUM_DIBAYAR',
      p_cash_allocated: res.paymentBreakdown.cashAllocated,
      p_qris_allocated: res.paymentBreakdown.qrisAllocated,
      p_transfer_allocated: res.paymentBreakdown.transferAllocated,
      p_qris_account_id: res.resolvedQrisAccountId,
      p_transfer_account_id: res.resolvedTransferAccountId,
      p_change_due: res.paymentBreakdown.changeDue,
      p_discount_total: res.baseDiscount,
      p_promo_code: res.appliedPromoCode,
      p_reward_redemption_id: res.updatedSale.rewardRedemptionId ?? null,
      p_reward_discount: res.voucherDiscount,
      p_items: rpcPayloadItems,
      p_cash_account_id: res.resolvedCashAccountId,
    });

    if (error) {
      return {
        ok: false,
        message: `Gagal memperbarui nota ${res.updatedSale.invoiceNumber} di database: ${error.message}. Pastikan SQL Migrasi 0026 versi terbaru sudah dijalankan.`,
      };
    }

    await refreshAll();

    appendLocalAudit(
      'Penjualan',
      'EDIT_POS_SALE',
      `${user.role} mengedit lengkap nota ${res.updatedSale.invoiceNumber} (Kasir: ${res.updatedSale.cashierName}, Tanggal: ${res.resolvedSaleDate}, Total: Rp${res.updatedSale.grandTotal.toLocaleString(
        'id-ID'
      )})`
    );

    return {
      ok: true,
      message: `Nota ${res.updatedSale.invoiceNumber} berhasil diperbarui dan disinkronkan ke seluruh sistem.`,
    };
  };

  const mapRawSupabaseProduct = useCallback(
    (
      p: Record<string, unknown>,
      soldStatsByProductId?: Map<string, { qty: number; rev: number }>
    ): ProductItem => {
      const { catMap, brandMap, unitMap, supMap, depShortNameMap } = productMetaRef.current;
      const itemId = String(p.item_id ?? '');
      const cat = catMap.get(String(p.category_id ?? ''));
      const stat = soldStatsByProductId?.get(itemId);
      const rawQty = Number(p.stock_qty ?? 0);
      const hasDual = p.stock_gudang !== undefined && p.stock_toko !== undefined;
      const productType = p.product_type === 'SALDO_DIGITAL' ? 'SALDO_DIGITAL' : 'FISIK';
      const stockGudang = productType === 'SALDO_DIGITAL' ? 0 : Number(p.stock_gudang ?? 0);
      const stockToko =
        productType === 'SALDO_DIGITAL'
          ? rawQty
          : hasDual
            ? Number(p.stock_toko ?? 0)
            : rawQty;
      const depId = p.deposit_account_id ? String(p.deposit_account_id) : null;
      return {
        id: itemId,
        sku: String(p.sku ?? ''),
        barcode: p.barcode ? String(p.barcode) : '',
        name: String(p.item_name ?? ''),
        jenisProduk: p.jenis_produk ? String(p.jenis_produk) : cat?.jenisProduk,
        productType,
        categoryCode: cat?.code ?? 'UMM',
        categoryName: cat?.name ?? 'Umum',
        depositAccountId: depId,
        depositAccountName: depId ? depShortNameMap.get(depId) : undefined,
        brandName: p.brand_id ? brandMap.get(String(p.brand_id)) ?? 'GENERIC' : 'GENERIC',
        unitName: unitMap.get(String(p.uom_id ?? '')) ?? 'PCS',
        supplierName: p.supplier_id ? supMap.get(String(p.supplier_id)) ?? '-' : '-',
        purchasePrice: Number(p.purchase_price ?? 0),
        sellingPrice: Number(p.selling_price ?? 0),
        stockQty: productType === 'SALDO_DIGITAL' ? stockToko : hasDual ? stockGudang + stockToko : rawQty,
        stockGudang,
        stockToko,
        minimumStock: Number(p.minimum_stock ?? 0),
        rackLocation: p.rack_location ? String(p.rack_location) : '-',
        expiryDate: p.expiry_date ? String(p.expiry_date) : undefined,
        warrantyMonths: Number(p.warranty_months ?? 0) || undefined,
        soldQty: stat?.qty ?? 0,
        soldRevenue: stat?.rev ?? 0,
        isActive: Boolean(p.is_active),
      };
    },
    []
  );

  const searchPosProducts = useCallback(
    async (params: {
      query: string;
      offset?: number;
      limit?: number;
    }): Promise<PosProductSearchPage> => {
      const cleanQuery = params.query.trim();
      if (!cleanQuery) {
        return { items: [], totalMatched: 0, hasMore: false };
      }

      const offset = Math.max(0, Math.floor(params.offset ?? 0));
      const limit = Math.max(1, Math.min(50, Math.floor(params.limit ?? 15)));

      if (!isSupabaseConfigured || isDemoMode || !supabaseClient) {
        return searchPosProductsPaged(products, cleanQuery, { offset, limit });
      }

      const anchor = pickAnchorSearchToken(cleanQuery);
      const safeAnchor = anchor.replace(/[,()%\\]/g, '').trim();
      if (!safeAnchor) {
        return searchPosProductsPaged(products, cleanQuery, { offset, limit });
      }

      const { catMap, brandMap } = productMetaRef.current;
      const orClauses = [
        `item_name.ilike.%${safeAnchor}%`,
        `sku.ilike.%${safeAnchor}%`,
        `barcode.ilike.%${safeAnchor}%`,
        `jenis_produk.ilike.%${safeAnchor}%`,
      ];

      const matchingCatIds: string[] = [];
      for (const [catId, catMeta] of catMap.entries()) {
        if (
          catMeta.name.toLowerCase().includes(anchor) ||
          catMeta.code.toLowerCase().includes(anchor) ||
          (catMeta.jenisProduk ?? '').toLowerCase().includes(anchor)
        ) {
          matchingCatIds.push(catId);
        }
      }
      if (matchingCatIds.length > 0 && matchingCatIds.length <= 25) {
        orClauses.push(`category_id.in.(${matchingCatIds.join(',')})`);
      }

      const matchingBrandIds: string[] = [];
      for (const [brandId, brandName] of brandMap.entries()) {
        if (brandName.toLowerCase().includes(anchor)) {
          matchingBrandIds.push(brandId);
        }
      }
      if (matchingBrandIds.length > 0 && matchingBrandIds.length <= 25) {
        orClauses.push(`brand_id.in.(${matchingBrandIds.join(',')})`);
      }

      const tokens = normalizePosSearchTokens(cleanQuery);
      const orFilter = orClauses.join(',');
      const SERVER_BATCH = 100;
      const maxScanCandidates = Math.max(300, offset + limit + 150);
      const maxBatches = Math.min(10, Math.ceil(maxScanCandidates / SERVER_BATCH));

      const collected: ProductItem[] = [];
      const seenIds = new Set<string>();
      let serverTotal = 0;
      let serverCursor = 0;
      let exhausted = false;

      for (let batchIdx = 0; batchIdx < maxBatches; batchIdx += 1) {
        const rangeEnd = serverCursor + SERVER_BATCH - 1;
        let queryBuilder = supabaseClient
          .from('products')
          .select('*', batchIdx === 0 ? { count: 'exact' } : undefined)
          .eq('is_active', true)
          .eq('product_type', 'FISIK')
          .or(orFilter)
          .order('item_name', { ascending: true })
          .range(serverCursor, rangeEnd);

        if (user?.tenantId) {
          queryBuilder = queryBuilder.eq('tenant_id', user.tenantId);
        }

        const { data, count, error } = await queryBuilder;
        if (error) {
          return searchPosProductsPaged(products, cleanQuery, { offset, limit });
        }

        if (batchIdx === 0 && typeof count === 'number') {
          serverTotal = count;
        }

        const rows = (data ?? []) as Array<Record<string, unknown>>;
        for (const raw of rows) {
          const item = mapRawSupabaseProduct(raw);
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            collected.push(item);
          }
        }

        serverCursor += rows.length;
        if (rows.length < SERVER_BATCH || (serverTotal > 0 && serverCursor >= serverTotal)) {
          exhausted = true;
          break;
        }

        if (tokens.length === 1 && collected.length >= maxScanCandidates) {
          break;
        }
        if (
          tokens.length > 1 &&
          searchPosProductsPaged(collected, cleanQuery, { offset: 0, limit: offset + limit + 1 })
            .totalMatched >=
            offset + limit + 1 &&
          collected.length >= 200
        ) {
          break;
        }
      }

      const paged = searchPosProductsPaged(collected, cleanQuery, { offset, limit });
      return {
        items: paged.items,
        totalMatched: exhausted ? paged.totalMatched : Math.max(paged.totalMatched, serverTotal),
        hasMore: paged.hasMore || !exhausted,
      };
    },
    [isDemoMode, mapRawSupabaseProduct, products, user?.tenantId]
  );

  const lookupPosProductByExactCode = useCallback(
    async (code: string): Promise<ProductItem | null> => {
      const clean = code.trim();
      if (!clean) return null;

      const localMatch = findExactBarcodeOrSkuMatch(products, clean);
      if (localMatch) return localMatch;

      if (!isSupabaseConfigured || isDemoMode || !supabaseClient) {
        return null;
      }

      const safe = clean.replace(/[,()%\\]/g, '').trim();
      if (!safe) return null;

      let queryBuilder = supabaseClient
        .from('products')
        .select('*')
        .eq('is_active', true)
        .eq('product_type', 'FISIK')
        .or(`barcode.ilike.${safe},sku.ilike.${safe}`)
        .limit(10);

      if (user?.tenantId) {
        queryBuilder = queryBuilder.eq('tenant_id', user.tenantId);
      }

      const { data, error } = await queryBuilder;
      if (error || !data || data.length === 0) {
        return null;
      }

      const mapped = (data as Array<Record<string, unknown>>).map((row) =>
        mapRawSupabaseProduct(row)
      );
      return findExactBarcodeOrSkuMatch(mapped, clean);
    },
    [isDemoMode, mapRawSupabaseProduct, products, user?.tenantId]
  );

  // --- TRANSAKSI PENJUALAN KASIR POS (POTONG STOK TOKO SAJA + JUAL AKUN DEPOSIT + KODE PROMO) ---
  const submitPosSale = async (input: PosSaleInput): Promise<PosSaleResult> => {
    if (!user || !canAccessModule('pos')) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin melakukan transaksi di Kasir POS.',
      };
    }
    if (!input.items || input.items.length === 0) {
      return { ok: false, message: 'Keranjang belanja masih kosong.' };
    }

    const todayJakartaYmd = toJakartaYmd(new Date().toISOString());
    const requestedSaleDate = input.saleDate?.trim() || todayJakartaYmd;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedSaleDate)) {
      return { ok: false, message: 'Format tanggal entry transaksi POS tidak valid.' };
    }
    if (requestedSaleDate > todayJakartaYmd) {
      return { ok: false, message: 'Tanggal entry transaksi POS tidak boleh melebihi hari ini.' };
    }
    if (requestedSaleDate < todayJakartaYmd && !canBackdatePosSale(user.role)) {
      return {
        ok: false,
        message:
          'Akses ditolak: pilihan tanggal entry transaksi sebelumnya hanya tersedia khusus untuk Owner, Admin, atau Master.',
      };
    }
    const isBackdatedSale = requestedSaleDate !== todayJakartaYmd;
    const promoReferenceDate = isBackdatedSale
      ? new Date(`${requestedSaleDate}T12:00:00+07:00`)
      : new Date();

    const targetCashier =
      canAssignCashierInPos(user.role) && input.cashierId
        ? appUsers.find((u) => u.id === input.cashierId) ?? user
        : user;
    const effectiveCashierId = targetCashier.id;
    const effectiveCashierName = targetCashier.fullName;
    const effectiveCashierUsername = targetCashier.username;
    const effectiveCashierRole = targetCashier.role;

    const activeDepositAccounts = depositAccounts.filter((d) => d.isActive !== false);
    const depositModalNeededById = new Map<string, number>();

    const resolvedLines: {
      product: ProductItem;
      qty: number;
      discountPerUnit: number;
      depositAccountId: string | null;
      depositAccountName?: string;
      isDirectDeposit: boolean;
      customItemName?: string;
      customPurchasePrice?: number;
      customSellingPrice?: number;
    }[] = [];

    for (const line of input.items) {
      if (line.qty <= 0 || !Number.isFinite(line.qty)) {
        return { ok: false, message: 'Qty item harus lebih dari 0.' };
      }

      if (line.isDirectDeposit || line.productId === '__DIRECT_DEPOSIT__') {
        const depAcc = line.depositAccountId
          ? activeDepositAccounts.find((d) => d.id === line.depositAccountId)
          : undefined;
        if (!depAcc) {
          return {
            ok: false,
            message: 'Pilih Akun Deposit aktif untuk transaksi penjualan saldo deposit langsung.',
          };
        }
        const modal = roundCurrency(Math.max(0, Number(line.customPurchasePrice ?? 0)));
        const jual = roundCurrency(Math.max(0, Number(line.customSellingPrice ?? 0)));
        if (modal <= 0 && jual <= 0) {
          return {
            ok: false,
            message: 'Harga Modal dan Harga Jual penjualan deposit tidak boleh keduanya Rp0.',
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
        const lineModal = roundCurrency(modal * line.qty);
        depositModalNeededById.set(
          depAcc.id,
          roundCurrency((depositModalNeededById.get(depAcc.id) ?? 0) + lineModal)
        );
        resolvedLines.push({
          product: syntheticProduct,
          qty: line.qty,
          discountPerUnit: Math.max(0, line.discountPerUnit ?? 0),
          depositAccountId: depAcc.id,
          depositAccountName: depDisplayName,
          isDirectDeposit: true,
          customItemName: itemLabel,
          customPurchasePrice: modal,
          customSellingPrice: jual,
        });
        continue;
      }

      const product = products.find((p) => p.id === line.productId && p.isActive);
      if (!product) {
        return { ok: false, message: 'Salah satu item tidak ditemukan atau nonaktif di Master Data.' };
      }
      if (product.productType === 'FISIK') {
        const { stockToko, stockGudang } = resolveProductStocks(product);
        if (stockToko < line.qty) {
          return {
            ok: false,
            message: `Stok Toko ${product.name} tidak mencukupi (Stok Toko ${stockToko}, Gudang ${stockGudang}, diminta ${line.qty}). Mutasikan stok Gudang → Toko terlebih dahulu.`,
          };
        }
        resolvedLines.push({
          product,
          qty: line.qty,
          discountPerUnit: Math.max(0, line.discountPerUnit ?? 0),
          depositAccountId: null,
          isDirectDeposit: false,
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
            message: `Produk Saldo Digital "${product.name}" membutuhkan Akun Deposit aktif. Tambah Akun Deposit di Master Data terlebih dahulu.`,
          };
        }
        const lineModal = roundCurrency(product.purchasePrice * line.qty);
        depositModalNeededById.set(
          depAcc.id,
          roundCurrency((depositModalNeededById.get(depAcc.id) ?? 0) + lineModal)
        );
        resolvedLines.push({
          product,
          qty: line.qty,
          discountPerUnit: Math.max(0, line.discountPerUnit ?? 0),
          depositAccountId: depAcc.id,
          depositAccountName: resolveDepositBalanceName(depAcc),
          isDirectDeposit: false,
        });
      }
    }

    const physicalValidation = validatePhysicalStoreStockAvailability(
      resolvedLines.map((l) => ({
        product: l.product,
        qty: l.qty,
        isDirectDeposit: l.isDirectDeposit,
      })),
      products
    );
    if (!physicalValidation.ok) {
      return { ok: false, message: physicalValidation.message };
    }

    for (const [depId, neededModal] of depositModalNeededById.entries()) {
      const depAcc = activeDepositAccounts.find((d) => d.id === depId);
      if (!depAcc) {
        return { ok: false, message: 'Akun Deposit sumber tidak ditemukan atau nonaktif.' };
      }
      if (depAcc.balance + 0.01 < neededModal) {
        return {
          ok: false,
          message: `Saldo Deposit "${resolveDepositBalanceName(depAcc)}" tidak mencukupi (Saldo Awal Rp${depAcc.balance.toLocaleString(
            'id-ID'
          )}, dibutuhkan Harga Modal Rp${neededModal.toLocaleString('id-ID')}). Silakan beli / top up saldo terlebih dahulu.`,
        };
      }
    }

    const customer = input.customerId ? customers.find((c) => c.id === input.customerId) : undefined;
    if (input.isUnpaidMode && (!customer || customer.code === 'UMUM')) {
      return {
        ok: false,
        message: 'Transaksi Belum Dibayar (Piutang) wajib memilih pelanggan terdaftar selain UMUM.',
      };
    }

    const rewardVoucher = input.rewardRedemptionId
      ? rewardRedemptions.find(
          (r) =>
            r.id === input.rewardRedemptionId &&
            !r.isUsed &&
            r.rewardType === 'DISKON_TAGIHAN' &&
            (!customer || r.customerId === customer.id)
        )
      : undefined;

    if (input.rewardRedemptionId && !rewardVoucher) {
      return {
        ok: false,
        message: 'Voucher poin reward tidak valid, sudah digunakan, atau bukan milik pelanggan dipilih.',
      };
    }

    const rawPromoInput = input.promoCode?.trim() ?? '';
    const promoEval = resolvePromoCodeDiscount({
      codeInput: rawPromoInput,
      promoCodes: discountCodes,
      items: resolvedLines,
      customer,
      referenceDate: promoReferenceDate,
    });
    if (rawPromoInput && !promoEval.valid) {
      return {
        ok: false,
        message: promoEval.reason || `Kode diskon "${rawPromoInput}" tidak dapat digunakan.`,
      };
    }

    const cartSummary = calculateCartSummary(resolvedLines);
    const customerDisc = resolveCustomerDiscount({
      customer,
      rules: discountRules,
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

    const paymentBreakdown = calculateSplitPayment({
      grandTotal: netGrandTotal,
      cashTendered: Math.max(0, input.cashTendered || 0),
      qrisAmount: Math.max(0, input.qrisAmount || 0),
      transferAmount: Math.max(0, input.transferAmount || 0),
      isUnpaidMode: input.isUnpaidMode,
    });

    if (!input.isUnpaidMode && paymentBreakdown.shortfallAmount > 0) {
      return {
        ok: false,
        message: `Nominal pembayaran masih kurang sebesar Rp${paymentBreakdown.shortfallAmount.toLocaleString('id-ID')}.`,
      };
    }

    const baseDiscount = roundCurrency(cartSummary.discountTotal + customerDisc.totalCustomerDiscount);
    const totalDiscount = roundCurrency(baseDiscount + promoDiscount + voucherDiscount);
    const cogsTotal = roundCurrency(
      resolvedLines.reduce((sum, l) => sum + l.product.purchasePrice * l.qty, 0)
    );

    if (input.cashAccountId && paymentBreakdown.cashAllocated > 0) {
      const explicitCash = cashAccounts.find((a) => a.id === input.cashAccountId);
      if (!explicitCash || explicitCash.type !== 'TUNAI' || explicitCash.isActive === false) {
        return {
          ok: false,
          message:
            'Rekening pembayaran Tunai POS hanya diperbolehkan menggunakan rekening aktif bertipe TUNAI (KAS TUNAI).',
        };
      }
    }

    const tunaiAccount =
      paymentBreakdown.cashAllocated > 0 || input.cashAccountId
        ? resolvePosTargetCashAccount(cashAccounts, 'TUNAI', input.cashAccountId)
        : undefined;
    const qrisAccount =
      paymentBreakdown.qrisAllocated > 0 || input.qrisAccountId
        ? resolvePosTargetCashAccount(cashAccounts, 'QRIS', input.qrisAccountId)
        : undefined;
    const transferAccount =
      paymentBreakdown.transferAllocated > 0 || input.transferAccountId
        ? resolvePosTargetCashAccount(cashAccounts, 'TRANSFER', input.transferAccountId)
        : undefined;

    if (paymentBreakdown.cashAllocated > 0 && !tunaiAccount) {
      return {
        ok: false,
        message:
          'Rekening KAS Tunai belum tersedia di Master KAS. Hubungi Owner/Admin untuk menambahkan rekening bertipe TUNAI.',
      };
    }
    if (paymentBreakdown.qrisAllocated > 0 && !qrisAccount) {
      return {
        ok: false,
        message:
          'Tujuan rekening QRIS belum tersedia di Master KAS. Hubungi Owner/Admin untuk menambahkan akun QRIS atau jalankan Migrasi 0016.',
      };
    }
    if (paymentBreakdown.transferAllocated > 0 && !transferAccount) {
      return {
        ok: false,
        message:
          'Rekening tujuan Transfer Bank / E-Wallet belum tersedia di Master KAS. Hubungi Owner/Admin atau jalankan Migrasi 0016.',
      };
    }

    const runningDepBalance = new Map<string, number>(
      activeDepositAccounts.map((d) => [d.id, d.balance])
    );

    const buildSaleLineSnapshots = (prefix: string): SaleLineItemRecord[] =>
      resolvedLines.map((l, idx) => {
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
          id: `${prefix}-${idx + 1}`,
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

    if (isDemoMode || !supabaseClient) {
      const now = new Date();
      const effectiveCreatedAtIso = isBackdatedSale
        ? new Date(`${requestedSaleDate}T12:00:00+07:00`).toISOString()
        : now.toISOString();
      const ymdCompact = requestedSaleDate.replace(/-/g, '');
      const seq = String(salesTransactions.length + 1).padStart(4, '0');
      const invoiceNumber = `INV-${ymdCompact}-${seq}`;
      const saleId = makeId('sale');

      const saleItems = buildSaleLineSnapshots(`${saleId}-item`);

      const txRecord: SalesTransactionRecord = {
        id: saleId,
        invoiceNumber,
        saleDate: requestedSaleDate,
        createdAt: effectiveCreatedAtIso,
        cashierId: effectiveCashierId,
        cashierName: effectiveCashierName,
        cashierUsername: effectiveCashierUsername,
        cashierRole: effectiveCashierRole,
        customerId: customer?.id ?? null,
        customerCode: customer?.code ?? 'UMUM',
        customerName: customer?.name ?? 'UMUM / CASH',
        customerLevel: customer?.level ?? 'BARU',
        paymentStatus: input.isUnpaidMode ? 'BELUM_DIBAYAR' : 'LUNAS',
        subtotal: cartSummary.subtotal,
        discountTotal: totalDiscount,
        grandTotal: netGrandTotal,
        cogsTotal,
        cashAllocated: paymentBreakdown.cashAllocated,
        qrisAllocated: paymentBreakdown.qrisAllocated,
        transferAllocated: paymentBreakdown.transferAllocated,
        receivableAmount: paymentBreakdown.receivableAmount,
        changeDue: paymentBreakdown.changeDue,
        cashAccountId: paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.id ?? null : null,
        cashAccountName: paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.name ?? '' : '',
        qrisAccountId: paymentBreakdown.qrisAllocated > 0 ? qrisAccount?.id ?? null : null,
        qrisAccountName: paymentBreakdown.qrisAllocated > 0 ? qrisAccount?.name ?? '' : '',
        transferAccountId: paymentBreakdown.transferAllocated > 0 ? transferAccount?.id ?? null : null,
        transferAccountName: paymentBreakdown.transferAllocated > 0 ? transferAccount?.name ?? '' : '',
        rewardRedemptionId: rewardVoucher?.id ?? null,
        rewardDiscountAmount: voucherDiscount,
        promoCode: promoEval.promo?.code,
        promoDiscountAmount: promoDiscount > 0 ? promoDiscount : undefined,
        items: saleItems,
      };

      setSalesTransactions((prev) => [txRecord, ...prev]);

      const digitalAmount = saleItems
        .filter((i) => i.productType === 'SALDO_DIGITAL')
        .reduce((s, i) => s + i.lineTotal, 0);
      const physicalAmount = saleItems
        .filter((i) => i.productType === 'FISIK')
        .reduce((s, i) => s + i.lineTotal, 0);

      setSalesRows((prev) => [
        {
          id: saleId,
          createdAt: txRecord.createdAt,
          saleDate: txRecord.saleDate,
          grandTotal: netGrandTotal,
          cogsTotal,
          hasDigitalItem: saleItems.some((i) => i.productType === 'SALDO_DIGITAL'),
          digitalAmount,
          physicalAmount,
          cashierId: effectiveCashierId,
          cashierName: effectiveCashierName,
        },
        ...prev,
      ]);

      setProducts((prev) =>
        prev.map((p) => {
          const matchedSoldLines = saleItems.filter((i) => i.productId === p.id);
          if (matchedSoldLines.length === 0) return p;
          const totalSoldQty = matchedSoldLines.reduce((s, i) => s + i.qty, 0);
          const totalSoldRev = matchedSoldLines.reduce((s, i) => s + i.lineTotal, 0);
          if (p.productType !== 'FISIK') {
            return {
              ...p,
              soldQty: p.soldQty + totalSoldQty,
              soldRevenue: p.soldRevenue + totalSoldRev,
            };
          }
          const stocks = resolveProductStocks(p);
          const nextToko = Math.max(0, stocks.stockToko - totalSoldQty);
          const nextTotal = roundCurrency(stocks.stockGudang + nextToko);
          return {
            ...p,
            stockGudang: stocks.stockGudang,
            stockToko: nextToko,
            stockQty: nextTotal,
            soldQty: p.soldQty + totalSoldQty,
            soldRevenue: p.soldRevenue + totalSoldRev,
          };
        })
      );

      if (depositModalNeededById.size > 0) {
        setDepositAccounts((prev) =>
          prev.map((d) => {
            const modalUsed = depositModalNeededById.get(d.id) ?? 0;
            return modalUsed > 0
              ? { ...d, balance: roundCurrency(Math.max(0, d.balance - modalUsed)) }
              : d;
          })
        );
      }

      if (rewardVoucher) {
        setRewardRedemptions((prev) =>
          prev.map((r) => (r.id === rewardVoucher.id ? { ...r, isUsed: true } : r))
        );
      }

      setCashAccounts((prev) =>
        prev.map((acc) => {
          let delta = 0;
          if (tunaiAccount && acc.id === tunaiAccount.id) {
            delta += paymentBreakdown.cashAllocated;
          } else if (!tunaiAccount && acc.type === 'TUNAI') {
            delta += paymentBreakdown.cashAllocated;
          }
          if (qrisAccount && acc.id === qrisAccount.id) {
            delta += paymentBreakdown.qrisAllocated;
          }
          if (transferAccount && acc.id === transferAccount.id) {
            delta += paymentBreakdown.transferAllocated;
          }
          return delta > 0 ? { ...acc, balance: roundCurrency(acc.balance + delta) } : acc;
        })
      );

      if (customer) {
        const paidNow = roundCurrency(
          paymentBreakdown.cashAllocated +
            paymentBreakdown.qrisAllocated +
            paymentBreakdown.transferAllocated
        );
        setCustomers((prev) =>
          prev.map((c) =>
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
        );
      }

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
        idPrefix: saleId,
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

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate: requestedSaleDate,
          referenceType: 'POS_SALE',
          referenceId: saleId,
          referenceNumber: invoiceNumber,
          description: `Penjualan POS ${invoiceNumber} (${txRecord.paymentStatus})${
            promoEval.promo ? ` [Promo ${promoEval.promo.code}]` : ''
          }`,
          totalDebit: journalBuilt.totalDebit,
          totalCredit: journalBuilt.totalCredit,
          lines: journalBuilt.lines,
          createdBy: user.fullName,
          createdAt: effectiveCreatedAtIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Kasir POS',
        'CREATE_POS_SALE',
        `${invoiceNumber} (${requestedSaleDate}) · ${saleItems.length} item · Rp${netGrandTotal.toLocaleString('id-ID')}`
      );

      return {
        ok: true,
        message: `Transaksi ${invoiceNumber} berhasil disimpan.`,
        transaction: txRecord,
      };
    }

    const hasDirectDeposit = resolvedLines.some((l) => l.isDirectDeposit);
    const rpcPayloadItems = resolvedLines.map((l) =>
      l.isDirectDeposit
        ? {
            product_id: null,
            is_direct_deposit: true,
            custom_item_name: l.customItemName ?? l.product.name,
            unit_price: l.customSellingPrice ?? l.product.sellingPrice,
            purchase_price: l.customPurchasePrice ?? l.product.purchasePrice,
            qty: l.qty,
            discount_per_unit: l.discountPerUnit,
            deposit_account_id: l.depositAccountId,
          }
        : {
            product_id: l.product.id,
            qty: l.qty,
            discount_per_unit: l.discountPerUnit,
            deposit_account_id: l.depositAccountId,
          }
    );

    let { data: rpcData, error: rpcErr } = await supabaseClient.rpc('emura_post_pos_sale', {
      p_customer_id: customer?.id ?? null,
      p_is_unpaid: input.isUnpaidMode,
      p_cash_allocated: paymentBreakdown.cashAllocated,
      p_qris_allocated: paymentBreakdown.qrisAllocated,
      p_transfer_allocated: paymentBreakdown.transferAllocated,
      p_transfer_account_id: transferAccount?.id ?? null,
      p_change_due: paymentBreakdown.changeDue,
      p_discount_total: baseDiscount,
      p_idempotency_key: input.idempotencyKey,
      p_items: rpcPayloadItems,
      p_reward_redemption_id: rewardVoucher?.id ?? null,
      p_reward_discount: voucherDiscount,
      p_promo_code: promoEval.promo?.code ?? null,
      p_sale_date: requestedSaleDate,
      p_qris_account_id: qrisAccount?.id ?? null,
      p_cash_account_id: paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.id ?? null : null,
    });

    if (
      rpcErr &&
      rpcErr.message.includes('p_cash_account_id') &&
      !input.cashAccountId
    ) {
      ({ data: rpcData, error: rpcErr } = await supabaseClient.rpc('emura_post_pos_sale', {
        p_customer_id: customer?.id ?? null,
        p_is_unpaid: input.isUnpaidMode,
        p_cash_allocated: paymentBreakdown.cashAllocated,
        p_qris_allocated: paymentBreakdown.qrisAllocated,
        p_transfer_allocated: paymentBreakdown.transferAllocated,
        p_transfer_account_id: transferAccount?.id ?? null,
        p_change_due: paymentBreakdown.changeDue,
        p_discount_total: baseDiscount,
        p_idempotency_key: input.idempotencyKey,
        p_items: rpcPayloadItems,
        p_reward_redemption_id: rewardVoucher?.id ?? null,
        p_reward_discount: voucherDiscount,
        p_promo_code: promoEval.promo?.code ?? null,
        p_sale_date: requestedSaleDate,
        p_qris_account_id: qrisAccount?.id ?? null,
      }));
    }

    if (
      rpcErr &&
      (rpcErr.message.includes('p_sale_date') || rpcErr.message.includes('p_qris_account_id')) &&
      !isBackdatedSale &&
      !input.qrisAccountId &&
      !input.cashAccountId
    ) {
      ({ data: rpcData, error: rpcErr } = await supabaseClient.rpc('emura_post_pos_sale', {
        p_customer_id: customer?.id ?? null,
        p_is_unpaid: input.isUnpaidMode,
        p_cash_allocated: paymentBreakdown.cashAllocated,
        p_qris_allocated: paymentBreakdown.qrisAllocated,
        p_transfer_allocated: paymentBreakdown.transferAllocated,
        p_transfer_account_id: transferAccount?.id ?? null,
        p_change_due: paymentBreakdown.changeDue,
        p_discount_total: baseDiscount,
        p_idempotency_key: input.idempotencyKey,
        p_items: rpcPayloadItems,
        p_reward_redemption_id: rewardVoucher?.id ?? null,
        p_reward_discount: voucherDiscount,
        p_promo_code: promoEval.promo?.code ?? null,
      }));
    }

    if (
      rpcErr &&
      rpcErr.message.includes('p_promo_code') &&
      !promoEval.promo &&
      !hasDirectDeposit &&
      !input.cashAccountId
    ) {
      ({ data: rpcData, error: rpcErr } = await supabaseClient.rpc('emura_post_pos_sale', {
        p_customer_id: customer?.id ?? null,
        p_is_unpaid: input.isUnpaidMode,
        p_cash_allocated: paymentBreakdown.cashAllocated,
        p_qris_allocated: paymentBreakdown.qrisAllocated,
        p_transfer_allocated: paymentBreakdown.transferAllocated,
        p_transfer_account_id: transferAccount?.id ?? null,
        p_change_due: paymentBreakdown.changeDue,
        p_discount_total: baseDiscount,
        p_idempotency_key: input.idempotencyKey,
        p_items: rpcPayloadItems,
        p_reward_redemption_id: rewardVoucher?.id ?? null,
        p_reward_discount: voucherDiscount,
      }));
    }

    if (rpcErr) {
      return {
        ok: false,
        message: rpcErr.message.includes('p_cash_account_id')
          ? `Gagal menyimpan pilihan rekening KAS Tunai ke database: ${rpcErr.message}. Jalankan SQL Migrasi 0026_pos_cash_account_selection.sql di Pengaturan → SQL Migrasi.`
          : rpcErr.message.includes('not assigned yet')
            ? `Gagal menyimpan transaksi ke database: ${rpcErr.message}. Jalankan SQL Migrasi 0026 di Pengaturan → SQL Migrasi.`
            : `Gagal menyimpan transaksi ke database: ${rpcErr.message}. Pastikan migrasi 0026 sudah dijalankan di Supabase.`,
      };
    }

    const invoiceNumber =
      typeof rpcData === 'object' && rpcData !== null && 'invoice_number' in rpcData
        ? String((rpcData as Record<string, unknown>).invoice_number)
        : `INV-${Date.now()}`;

    if (effectiveCashierId !== user.id && rpcData && typeof rpcData === 'object' && 'sale_id' in rpcData) {
      try {
        await supabaseClient.from('sales').update({
          cashier_name: effectiveCashierName,
          cashier_id: effectiveCashierId,
        }).eq('id', (rpcData as Record<string, unknown>).sale_id);
      } catch (updateErr) {
        console.warn('Gagal sinkronisasi nama kasir ke database Supabase:', updateErr);
      }
    }

    await refreshAll();
    const saleItems = buildSaleLineSnapshots('srv');

    return {
      ok: true,
      message: `Transaksi ${invoiceNumber} berhasil disimpan ke Supabase.`,
      transaction: {
        id:
          typeof rpcData === 'object' && rpcData !== null && 'sale_id' in rpcData
            ? String((rpcData as Record<string, unknown>).sale_id)
            : makeId('sale'),
        invoiceNumber,
        saleDate: requestedSaleDate,
        createdAt: isBackdatedSale
          ? new Date(`${requestedSaleDate}T12:00:00+07:00`).toISOString()
          : new Date().toISOString(),
        cashierId: effectiveCashierId,
        cashierName: effectiveCashierName,
        cashierUsername: effectiveCashierUsername,
        cashierRole: effectiveCashierRole,
        customerId: customer?.id ?? null,
        customerCode: customer?.code ?? 'UMUM',
        customerName: customer?.name ?? 'UMUM / CASH',
        customerLevel: customer?.level ?? 'BARU',
        paymentStatus: input.isUnpaidMode ? 'BELUM_DIBAYAR' : 'LUNAS',
        subtotal: cartSummary.subtotal,
        discountTotal: totalDiscount,
        grandTotal: netGrandTotal,
        cogsTotal,
        cashAllocated: paymentBreakdown.cashAllocated,
        qrisAllocated: paymentBreakdown.qrisAllocated,
        transferAllocated: paymentBreakdown.transferAllocated,
        receivableAmount: paymentBreakdown.receivableAmount,
        changeDue: paymentBreakdown.changeDue,
        cashAccountId: paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.id ?? null : null,
        cashAccountName: paymentBreakdown.cashAllocated > 0 ? tunaiAccount?.name ?? '' : '',
        qrisAccountId: paymentBreakdown.qrisAllocated > 0 ? qrisAccount?.id ?? null : null,
        qrisAccountName: paymentBreakdown.qrisAllocated > 0 ? qrisAccount?.name ?? '' : '',
        transferAccountId: paymentBreakdown.transferAllocated > 0 ? transferAccount?.id ?? null : null,
        transferAccountName: paymentBreakdown.transferAllocated > 0 ? transferAccount?.name ?? '' : '',
        rewardRedemptionId: rewardVoucher?.id ?? null,
        rewardDiscountAmount: voucherDiscount,
        promoCode: promoEval.promo?.code,
        promoDiscountAmount: promoDiscount > 0 ? promoDiscount : undefined,
        items: saleItems,
      },
    };
  };

  // --- PEMBELIAN BARANG (LOKASI GUDANG / TOKO + MASA AKTIF / GARANSI + GL) ---
  const submitPurchase = async (input: PurchaseInput): Promise<PurchaseResult> => {
    if (!user || !canAccessModule('pembelian')) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin mencatat faktur pembelian barang.',
      };
    }

    const targetLocation: StockLocation = input.targetLocation === 'TOKO' ? 'TOKO' : 'GUDANG';
    const supplier = suppliers.find((s) => s.id === input.supplierId && s.isActive);
    if (!supplier) {
      return { ok: false, message: 'Pilih supplier aktif dari Master Data terlebih dahulu.' };
    }
    if (!input.purchaseDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.purchaseDate)) {
      return { ok: false, message: 'Tanggal faktur pembelian wajib diisi.' };
    }
    if (!input.items || input.items.length === 0) {
      return { ok: false, message: 'Tambahkan minimal 1 item barang pada faktur pembelian.' };
    }

    const todayJkt = toJakartaYmd(new Date().toISOString());
    const effectivePurchaseDate = canSelectManualPurchaseDate(user.role)
      ? input.purchaseDate
      : todayJkt;

    const resolvedLines: Array<{
      product: ProductItem;
      qty: number;
      unitCost: number;
      expiryDate?: string;
      warrantyMonths?: number;
      warrantyUntil?: string;
    }> = [];

    for (const raw of input.items) {
      const product = products.find((p) => p.id === raw.productId);
      if (!product) {
        return { ok: false, message: 'Salah satu SKU barang tidak ditemukan di Master Data.' };
      }
      if (product.productType !== 'FISIK') {
        return {
          ok: false,
          message: `${product.name} adalah Saldo Digital; gunakan tab Top Up Saldo Deposit.`,
        };
      }
      const qty = Number(raw.qty) || 0;
      const unitCost = Number(raw.unitCost);
      if (qty <= 0 || !Number.isFinite(qty)) {
        return { ok: false, message: `Qty pembelian ${product.name} harus lebih dari 0.` };
      }
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        return { ok: false, message: `Harga beli ${product.name} tidak valid.` };
      }

      const lifecycleKind = resolveProductLifecycleType(
        product.categoryCode,
        product.categoryName,
        product.productType,
        productCategories
      );
      let expiryDate: string | undefined;
      let warrantyMonths: number | undefined;
      let warrantyUntil: string | undefined;

      const rawWarrantyUntil = (raw.warrantyUntil ?? '').trim();
      if (rawWarrantyUntil && !/^\d{4}-\d{2}-\d{2}$/.test(rawWarrantyUntil)) {
        return {
          ok: false,
          message: `Format tanggal masa garansi untuk ${product.name} tidak valid.`,
        };
      }

      if (lifecycleKind === 'EXPIRY') {
        expiryDate = (raw.expiryDate ?? product.expiryDate ?? '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
          return {
            ok: false,
            message: `Masa aktif (tanggal kedaluwarsa) wajib diisi untuk ${product.name} (${product.categoryName}).`,
          };
        }
        warrantyUntil = rawWarrantyUntil || undefined;
      } else if (lifecycleKind === 'WARRANTY') {
        const months = Math.floor(Number(raw.warrantyMonths ?? product.warrantyMonths ?? 0));
        if (months < 0 || !Number.isFinite(months)) {
          return {
            ok: false,
            message: `Masa garansi (bulan) untuk ${product.name} tidak valid.`,
          };
        }
        warrantyMonths = months;
        warrantyUntil =
          rawWarrantyUntil ||
          (months > 0 ? computeWarrantyUntil(effectivePurchaseDate, months) : undefined);
      } else {
        const rawExp = (raw.expiryDate ?? '').trim();
        expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : undefined;
        warrantyUntil = rawWarrantyUntil || undefined;
      }

      resolvedLines.push({
        product,
        qty,
        unitCost: roundCurrency(unitCost),
        expiryDate,
        warrantyMonths,
        warrantyUntil,
      });
    }

    const summary = calculatePurchaseSummary(resolvedLines, input.otherCost ?? 0);
    if (summary.grandTotal <= 0) {
      return { ok: false, message: 'Total faktur pembelian harus lebih dari Rp0.' };
    }

    const selectedCash =
      input.paymentMethod === 'TUNAI_KAS' && input.cashAccountId
        ? cashAccounts.find((c) => c.id === input.cashAccountId)
        : undefined;

    if (input.paymentMethod === 'TUNAI_KAS') {
      if (!selectedCash) {
        return { ok: false, message: 'Pilih rekening KAS sumber pembayaran pembelian.' };
      }
      if (selectedCash.balance < summary.grandTotal) {
        return {
          ok: false,
          message: `Saldo ${selectedCash.name} (Rp${selectedCash.balance.toLocaleString('id-ID')}) tidak mencukupi untuk pembayaran Rp${summary.grandTotal.toLocaleString('id-ID')}.`,
        };
      }
    }

    if (isDemoMode || !supabaseClient) {
      const now = new Date();
      const compactDate = effectivePurchaseDate.replace(/-/g, '');
      const seq = String(purchases.length + 1).padStart(4, '0');
      const invoiceNumber = `PO-${compactDate}-${seq}`;
      const purchaseId = makeId('pur');

      const itemRecords: PurchaseLineRecord[] = resolvedLines.map((l, idx) => ({
        id: `${purchaseId}-item-${idx + 1}`,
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

      const isPaid = input.paymentMethod === 'TUNAI_KAS';
      const purchaseRecord: PurchaseRecord = {
        id: purchaseId,
        invoiceNumber,
        supplierInvoiceNo: input.supplierInvoiceNo?.trim() || '-',
        purchaseDate: effectivePurchaseDate,
        supplierId: supplier.id,
        supplierName: supplier.name,
        targetLocation,
        paymentMethod: input.paymentMethod,
        cashAccountId: selectedCash?.id ?? null,
        cashAccountName: selectedCash ? selectedCash.name : 'Kredit (Utang Supplier / AP)',
        paymentStatus: isPaid ? 'LUNAS' : 'BELUM_LUNAS',
        subtotal: summary.subtotal,
        otherCost: summary.otherCost,
        grandTotal: summary.grandTotal,
        paidAmount: isPaid ? summary.grandTotal : 0,
        remainingDebt: isPaid ? 0 : summary.grandTotal,
        notes: input.notes?.trim() || '',
        createdBy: user.fullName,
        createdAt: now.toISOString(),
        items: itemRecords,
      };

      setPurchases((prev) => [purchaseRecord, ...prev]);

      setProducts((prev) =>
        prev.map((p) => {
          const matchedLines = itemRecords.filter((il) => il.productId === p.id);
          if (matchedLines.length === 0) return p;
          const addedQty = matchedLines.reduce((s, il) => s + il.qty, 0);
          const latestLine = matchedLines[matchedLines.length - 1];
          const stocks = resolveProductStocks(p);
          const nextGudang =
            targetLocation === 'GUDANG' ? roundCurrency(stocks.stockGudang + addedQty) : stocks.stockGudang;
          const nextToko =
            targetLocation === 'TOKO' ? roundCurrency(stocks.stockToko + addedQty) : stocks.stockToko;
          return {
            ...p,
            stockGudang: nextGudang,
            stockToko: nextToko,
            stockQty: roundCurrency(nextGudang + nextToko),
            purchasePrice: latestLine.unitCost,
            supplierName: p.supplierName === '-' || !p.supplierName ? supplier.name : p.supplierName,
            expiryDate: latestLine.expiryDate ?? p.expiryDate,
            warrantyMonths:
              latestLine.warrantyMonths !== undefined ? latestLine.warrantyMonths : p.warrantyMonths,
          };
        })
      );

      if (isPaid && selectedCash) {
        setCashAccounts((prev) =>
          prev.map((acc) =>
            acc.id === selectedCash.id
              ? { ...acc, balance: roundCurrency(acc.balance - summary.grandTotal) }
              : acc
          )
        );
      }

      const gl = buildPurchaseJournalLines({
        idPrefix: purchaseId,
        subtotal: summary.subtotal,
        otherCost: summary.otherCost,
        grandTotal: summary.grandTotal,
        supplierName: supplier.name,
        paymentMethod: input.paymentMethod,
        cashAccount: selectedCash ?? null,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate: effectivePurchaseDate,
          referenceType: 'PURCHASE',
          referenceId: purchaseId,
          referenceNumber: invoiceNumber,
          description: `Pembelian [${targetLocation}] ${invoiceNumber} dari ${supplier.name} (${purchaseRecord.paymentStatus})`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: now.toISOString(),
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Pembelian',
        'CREATE_PURCHASE',
        `${invoiceNumber} [${targetLocation}] · ${supplier.name} · ${itemRecords.length} SKU · Rp${summary.grandTotal.toLocaleString('id-ID')}`
      );

      return {
        ok: true,
        message: `Faktur pembelian ${invoiceNumber} masuk ke Stok ${targetLocation} & pembukuan GL diperbarui.`,
        purchase: purchaseRecord,
      };
    }

    const { data: rpcData, error: rpcErr } = await supabaseClient.rpc('emura_post_purchase', {
      p_supplier_id: supplier.id,
      p_supplier_invoice_no: input.supplierInvoiceNo?.trim() || null,
      p_purchase_date: effectivePurchaseDate,
      p_payment_method: input.paymentMethod,
      p_cash_account_id: selectedCash?.id ?? null,
      p_other_cost: summary.otherCost,
      p_notes: input.notes?.trim() || null,
      p_items: resolvedLines.map((l) => ({
        product_id: l.product.id,
        qty: l.qty,
        unit_cost: l.unitCost,
        expiry_date: l.expiryDate ?? null,
        warranty_months: l.warrantyMonths ?? 0,
        warranty_until: l.warrantyUntil ?? null,
      })),
      p_target_location: targetLocation,
    });

    if (rpcErr) {
      return {
        ok: false,
        message: `Gagal menyimpan pembelian ke database: ${rpcErr.message}. Pastikan migrasi 0023 sudah dijalankan di Supabase.`,
      };
    }

    const invoiceNumber =
      typeof rpcData === 'object' && rpcData !== null && 'invoice_number' in rpcData
        ? String((rpcData as Record<string, unknown>).invoice_number)
        : `PO-${Date.now()}`;

    await refreshAll();
    return {
      ok: true,
      message: `Faktur pembelian ${invoiceNumber} (masuk ${targetLocation}) berhasil disimpan ke Supabase.`,
    };
  };

  // --- EDIT & HAPUS FAKTUR PEMBELIAN / UTANG SUPPLIER ---
  const updatePurchase = async (
    purchaseId: string,
    input: PurchaseInput
  ): Promise<PurchaseResult> => {
    if (!user || (!canAccessModule('pembelian') && !canAccessModule('akuntansi'))) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin mengedit faktur pembelian/utang.',
      };
    }

    const existingPur = purchases.find((p) => p.id === purchaseId);
    const effectivePurchaseDate = canSelectManualPurchaseDate(user.role)
      ? input.purchaseDate
      : existingPur?.purchaseDate || input.purchaseDate;

    if (isDemoMode || !supabaseClient) {
      const outcome = updatePurchaseRecord({
        purchaseId,
        supplierId: input.supplierId,
        supplierInvoiceNo: input.supplierInvoiceNo,
        purchaseDate: effectivePurchaseDate,
        targetLocation: input.targetLocation,
        paymentMethod: input.paymentMethod,
        cashAccountId: input.cashAccountId,
        otherCost: input.otherCost,
        notes: input.notes,
        items: input.items,
        purchases,
        suppliers,
        products,
        productCategories,
        cashAccounts,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setPurchases(outcome.data.purchases);
      setProducts(outcome.data.products);
      setCashAccounts(outcome.data.cashAccounts);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Pembelian',
        'UPDATE_PURCHASE',
        `Edit faktur ${outcome.data.updatedPurchase.invoiceNumber} (${outcome.data.updatedPurchase.supplierName}) Rp${outcome.data.updatedPurchase.grandTotal.toLocaleString('id-ID')}`
      );
      return {
        ok: true,
        message: outcome.message,
        purchase: outcome.data.updatedPurchase,
      };
    }

    const { error } = await supabaseClient.rpc('emura_update_purchase', {
      p_purchase_id: purchaseId,
      p_supplier_id: input.supplierId,
      p_supplier_invoice_no: input.supplierInvoiceNo?.trim() || null,
      p_purchase_date: effectivePurchaseDate,
      p_payment_method: input.paymentMethod,
      p_cash_account_id: input.paymentMethod === 'TUNAI_KAS' ? input.cashAccountId : null,
      p_other_cost: Math.max(0, Number(input.otherCost) || 0),
      p_notes: input.notes?.trim() || null,
      p_items: input.items.map((l) => {
        const months = Math.max(0, Math.floor(Number(l.warrantyMonths) || 0));
        const explicitUntil = l.warrantyUntil?.trim() || '';
        const computedUntil =
          explicitUntil || (months > 0 ? computeWarrantyUntil(effectivePurchaseDate, months) : '');
        return {
          product_id: l.productId,
          qty: Number(l.qty) || 0,
          unit_cost: Number(l.unitCost) || 0,
          expiry_date: l.expiryDate?.trim() || null,
          warranty_months: months,
          warranty_until: computedUntil || null,
        };
      }),
      p_target_location: input.targetLocation ?? 'GUDANG',
    });

    if (error) {
      const missingRpc =
        error.message.includes('emura_update_purchase') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Edit Faktur Pembelian/Utang membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal memperbarui faktur pembelian: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Faktur pembelian berhasil diperbarui & stok/utang/KAS/GL disinkronkan.',
    };
  };

  const deletePurchase = async (purchaseId: string): Promise<MutationResult> => {
    if (!user || (!canAccessModule('pembelian') && !canAccessModule('akuntansi'))) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin menghapus faktur pembelian/utang.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = deletePurchaseRecord({
        purchaseId,
        purchases,
        products,
        cashAccounts,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setPurchases(outcome.data.purchases);
      setProducts(outcome.data.products);
      setCashAccounts(outcome.data.cashAccounts);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Pembelian',
        'DELETE_PURCHASE',
        `Hapus faktur ${outcome.data.deletedPurchase.invoiceNumber} (${outcome.data.deletedPurchase.supplierName}) Rp${outcome.data.deletedPurchase.grandTotal.toLocaleString('id-ID')}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_delete_purchase', {
      p_purchase_id: purchaseId,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_delete_purchase') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Hapus Faktur Pembelian/Utang membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal menghapus faktur pembelian: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Faktur pembelian & semua integrasi stok/utang/KAS/GL berhasil dihapus.',
    };
  };

  // --- MUTASI STOK GUDANG -> TOKO (TERPISAH + DRAFT / PROSES / EDIT / BATAL) ---
  const saveStockTransferDraft = async (input: StockTransferInput): Promise<MutationResult> => {
    if (!user || !canAccessModule('mutasi') || user.role === 'KASIR' || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin membuat atau mengedit draft Mutasi Stok.',
      };
    }
    const idempotencyKey =
      input.idempotencyKey ||
      `mts-draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (isDemoMode || !supabaseClient) {
      const outcome = saveOrUpdateMutasiDraftLocal({
        transferId: input.transferId,
        transferDate: input.transferDate,
        notes: input.notes,
        items: input.items,
        products,
        transfers: stockTransfers,
        actorName: user.fullName,
        actorUsername: user.username,
        actorRole: user.role,
        idempotencyKey,
      });
      if (!outcome.ok) return outcome;
      setStockTransfers(outcome.transfers);
      appendLocalAudit('Mutasi Stok', 'SAVE_STOCK_TRANSFER_DRAFT', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_save_stock_transfer_draft', {
      p_transfer_id: input.transferId || null,
      p_transfer_date: input.transferDate || toJakartaYmd(new Date().toISOString()),
      p_notes: input.notes?.trim() || null,
      p_items: input.items.map((it) => ({ product_id: it.productId, qty: it.qty })),
      p_idempotency_key: input.transferId ? null : idempotencyKey,
    });
    if (error) {
      return { ok: false, message: `Gagal menyimpan draft mutasi stok: ${error.message}` };
    }
    const trfNo =
      typeof data === 'object' && data !== null && 'transfer_number' in data
        ? String((data as Record<string, unknown>).transfer_number)
        : 'MTS';
    await refreshAll();
    return {
      ok: true,
      message: `Draft mutasi ${trfNo} berhasil disimpan (stok Gudang & Toko belum berubah).`,
    };
  };

  const processStockTransfer = async (input: {
    transferId?: string | null;
    transferDate?: string;
    notes?: string;
    items?: Array<{ productId: string; qty: number }>;
    idempotencyKey?: string;
  }): Promise<MutationResult> => {
    if (!user || !canAccessModule('mutasi') || user.role === 'KASIR' || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin memproses Mutasi Stok Gudang → Toko.',
      };
    }
    const idempotencyKey =
      input.idempotencyKey ||
      (!input.transferId ? `mts-proc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` : undefined);

    if (isDemoMode || !supabaseClient) {
      const outcome = processStockTransferLocal({
        transferId: input.transferId,
        transferDate: input.transferDate,
        notes: input.notes,
        items: input.items,
        products,
        transfers: stockTransfers,
        actorName: user.fullName,
        actorUsername: user.username,
        actorRole: user.role,
        idempotencyKey,
      });
      if (!outcome.ok) return outcome;
      setProducts(outcome.products);
      setStockTransfers(outcome.transfers);
      appendLocalAudit('Mutasi Stok', 'STOCK_TRANSFER', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_process_stock_transfer', {
      p_transfer_id: input.transferId || null,
      p_transfer_date: input.transferDate || null,
      p_notes: input.notes?.trim() || null,
      p_items:
        input.items && input.items.length > 0
          ? input.items.map((it) => ({ product_id: it.productId, qty: it.qty }))
          : null,
      p_idempotency_key: idempotencyKey ?? null,
    });
    if (error) {
      return { ok: false, message: `Gagal memproses mutasi stok Gudang → Toko: ${error.message}` };
    }
    const trfNo =
      typeof data === 'object' && data !== null && 'transfer_number' in data
        ? String((data as Record<string, unknown>).transfer_number)
        : 'MTS';
    await refreshAll();
    return {
      ok: true,
      message: `Mutasi ${trfNo} (Gudang → Toko) berhasil diproses oleh ${user.fullName}.`,
    };
  };

  const submitStockTransfer = async (input: StockTransferInput): Promise<MutationResult> =>
    processStockTransfer(input);

  const updateStockTransfer = async (
    transferId: string,
    input: StockTransferInput
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('mutasi') || user.role === 'KASIR' || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin mengedit dokumen Mutasi Stok.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = updateStockTransferLocal({
        transferId,
        transferDate: input.transferDate,
        notes: input.notes,
        items: input.items,
        products,
        transfers: stockTransfers,
        actorName: user.fullName,
      });
      if (!outcome.ok) return outcome;
      setProducts(outcome.products);
      setStockTransfers(outcome.transfers);
      appendLocalAudit('Mutasi Stok', 'UPDATE_STOCK_TRANSFER', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_update_stock_transfer', {
      p_transfer_id: transferId,
      p_transfer_date: input.transferDate || toJakartaYmd(new Date().toISOString()),
      p_notes: input.notes?.trim() || null,
      p_items: input.items.map((it) => ({ product_id: it.productId, qty: it.qty })),
    });
    if (error) {
      return { ok: false, message: `Gagal memperbarui mutasi stok: ${error.message}` };
    }
    const trfNo =
      typeof data === 'object' && data !== null && 'transfer_number' in data
        ? String((data as Record<string, unknown>).transfer_number)
        : 'MTS';
    await refreshAll();
    return {
      ok: true,
      message: `Dokumen Mutasi ${trfNo} berhasil diperbarui.`,
    };
  };

  const cancelStockTransfer = async (
    transferId: string,
    reason?: string
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('mutasi') || user.role === 'KASIR' || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin membatalkan Mutasi Stok.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = cancelStockTransferLocal({
        transferId,
        reason,
        products,
        transfers: stockTransfers,
        actorName: user.fullName,
      });
      if (!outcome.ok) return outcome;
      setProducts(outcome.products);
      setStockTransfers(outcome.transfers);
      appendLocalAudit('Mutasi Stok', 'CANCEL_STOCK_TRANSFER', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_cancel_stock_transfer', {
      p_transfer_id: transferId,
      p_reason: reason?.trim() || null,
    });
    if (error) {
      return { ok: false, message: `Gagal membatalkan mutasi stok: ${error.message}` };
    }
    const trfNo =
      typeof data === 'object' && data !== null && 'transfer_number' in data
        ? String((data as Record<string, unknown>).transfer_number)
        : 'MTS';
    await refreshAll();
    return {
      ok: true,
      message: `Dokumen Mutasi ${trfNo} berhasil dibatalkan.`,
    };
  };

  // --- STOK OPNAME TERPISAH (GUDANG / TOKO + DRAFT / APPROVAL / STALE-CHECK / BATAL + GL) ---
  const saveStockAdjustmentDraft = async (
    input: StockAdjustmentInput
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('stok_opname') || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin menyimpan draft Stok Opname.',
      };
    }
    const idempotencyKey =
      input.idempotencyKey ||
      `opn-draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (isDemoMode || !supabaseClient) {
      const outcome = saveOrUpdateOpnameDraftLocal({
        adjustmentId: input.adjustmentId,
        adjustmentDate: input.adjustmentDate,
        location: input.location,
        notes: input.notes,
        items: input.items,
        products,
        adjustments: stockAdjustments,
        actorName: user.fullName,
        actorUsername: user.username,
        actorRole: user.role,
        idempotencyKey,
      });
      if (!outcome.ok) return outcome;
      setStockAdjustments(outcome.adjustments);
      appendLocalAudit('Stok Opname', 'SAVE_OPNAME_DRAFT', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_save_stock_adjustment_draft', {
      p_adjustment_id: input.adjustmentId || null,
      p_adjustment_date: input.adjustmentDate || toJakartaYmd(new Date().toISOString()),
      p_location: input.location,
      p_notes: input.notes?.trim() || null,
      p_items: input.items.map((it) => ({
        product_id: it.productId,
        actual_qty: it.actualQty,
        reason: it.reason ?? '',
      })),
      p_idempotency_key: input.adjustmentId ? null : idempotencyKey,
    });
    if (error) {
      return { ok: false, message: `Gagal menyimpan draft Stok Opname: ${error.message}` };
    }
    const adjNo =
      typeof data === 'object' && data !== null && 'adjustment_number' in data
        ? String((data as Record<string, unknown>).adjustment_number)
        : 'OPN';
    await refreshAll();
    return {
      ok: true,
      message: `Draft Stok Opname ${adjNo} (${input.location}) berhasil disimpan.`,
    };
  };

  const submitStockAdjustmentApproval = async (
    adjustmentId: string
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('stok_opname') || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak untuk mengajukan persetujuan Stok Opname.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const target = stockAdjustments.find((a) => a.id === adjustmentId);
      if (!target) return { ok: false, message: 'Dokumen Stok Opname tidak ditemukan.' };
      const st = resolveStockAdjustmentStatus(target);
      if (st !== 'DRAFT' && st !== 'DITOLAK') {
        return {
          ok: false,
          message: `Dokumen Opname ${target.adjustmentNumber} berstatus ${st} dan tidak dapat diajukan.`,
        };
      }
      const checkedCount = target.items.filter(
        (it) => it.actualQty !== null && it.actualQty !== undefined
      ).length;
      if (checkedCount === 0) {
        return {
          ok: false,
          message:
            'Minimal 1 barang harus sudah diisi jumlah stok fisiknya (tidak boleh semua Belum Diperiksa).',
        };
      }
      const nowIso = new Date().toISOString();
      setStockAdjustments((prev) =>
        prev.map((a) =>
          a.id === adjustmentId
            ? {
                ...a,
                status: 'MENUNGGU_PERSETUJUAN',
                submittedAt: nowIso,
                submittedBy: user.fullName,
              }
            : a
        )
      );
      appendLocalAudit(
        'Stok Opname',
        'SUBMIT_OPNAME_APPROVAL',
        `Ajukan persetujuan Opname ${target.adjustmentNumber} oleh ${user.fullName}`
      );
      return {
        ok: true,
        message: `Dokumen Opname ${target.adjustmentNumber} diajukan untuk persetujuan Master/Owner/Admin.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_submit_stock_adjustment_approval', {
      p_adjustment_id: adjustmentId,
    });
    if (error) {
      return { ok: false, message: `Gagal mengajukan persetujuan Stok Opname: ${error.message}` };
    }
    const adjNo =
      typeof data === 'object' && data !== null && 'adjustment_number' in data
        ? String((data as Record<string, unknown>).adjustment_number)
        : 'OPN';
    await refreshAll();
    return {
      ok: true,
      message: `Dokumen Opname ${adjNo} berhasil diajukan untuk persetujuan.`,
    };
  };

  const reviewStockAdjustment = async (
    adjustmentId: string,
    decision: 'DISETUJUI' | 'DITOLAK',
    reason?: string
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('stok_opname') || !canApproveStockOpname(user.role)) {
      return {
        ok: false,
        message: 'Akses ditolak: hanya MASTER, OWNER, atau ADMIN yang berwenang menyetujui/menolak Stok Opname.',
      };
    }
    if (decision === 'DITOLAK' && (!reason || !reason.trim())) {
      return { ok: false, message: 'Alasan penolakan wajib diisi saat menolak dokumen Stok Opname.' };
    }

    if (isDemoMode || !supabaseClient) {
      const target = stockAdjustments.find((a) => a.id === adjustmentId);
      if (!target) return { ok: false, message: 'Dokumen Stok Opname tidak ditemukan.' };
      if (resolveStockAdjustmentStatus(target) !== 'MENUNGGU_PERSETUJUAN') {
        return {
          ok: false,
          message: `Hanya dokumen MENUNGGU_PERSETUJUAN yang dapat direview.`,
        };
      }
      const nowIso = new Date().toISOString();
      setStockAdjustments((prev) =>
        prev.map((a) =>
          a.id === adjustmentId
            ? decision === 'DISETUJUI'
              ? { ...a, status: 'DISETUJUI', approvedAt: nowIso, approvedBy: user.fullName }
              : {
                  ...a,
                  status: 'DITOLAK',
                  rejectedAt: nowIso,
                  rejectedBy: user.fullName,
                  rejectedReason: reason?.trim(),
                }
            : a
        )
      );
      appendLocalAudit(
        'Stok Opname',
        `REVIEW_OPNAME_${decision}`,
        `Opname ${target.adjustmentNumber} -> ${decision} oleh ${user.fullName}`
      );
      return {
        ok: true,
        message: `Dokumen Opname ${target.adjustmentNumber} ${decision === 'DISETUJUI' ? 'disetujui' : 'ditolak'}.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_review_stock_adjustment', {
      p_adjustment_id: adjustmentId,
      p_decision: decision,
      p_reason: reason?.trim() || null,
    });
    if (error) {
      return { ok: false, message: `Gagal mereview Stok Opname: ${error.message}` };
    }
    const adjNo =
      typeof data === 'object' && data !== null && 'adjustment_number' in data
        ? String((data as Record<string, unknown>).adjustment_number)
        : 'OPN';
    await refreshAll();
    return {
      ok: true,
      message: `Dokumen Opname ${adjNo} ditandai ${decision}.`,
    };
  };

  const resyncStockAdjustmentSnapshot = async (
    adjustmentId: string
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('stok_opname') || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak untuk menyinkronkan ulang snapshot Stok Opname.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const target = stockAdjustments.find((a) => a.id === adjustmentId);
      if (!target) return { ok: false, message: 'Dokumen Stok Opname tidak ditemukan.' };
      const st = resolveStockAdjustmentStatus(target);
      if (st === 'DIPROSES' || st === 'DIBATALKAN') {
        return { ok: false, message: `Dokumen berstatus ${st} tidak dapat disinkron ulang.` };
      }
      const prodById = new Map(products.map((p) => [p.id, p]));
      const nowIso = new Date().toISOString();
      let plus = 0;
      let minus = 0;
      let netVal = 0;
      const updatedItems = target.items.map((it) => {
        const prod = prodById.get(it.productId);
        if (!prod) return it;
        const { stockGudang, stockToko } = resolveProductStocks(prod);
        const sysQty = target.location === 'GUDANG' ? stockGudang : stockToko;
        const unitCost = roundCurrency(Math.max(0, Number(prod.purchasePrice) || 0));
        if (it.actualQty === null || it.actualQty === undefined) {
          return {
            ...it,
            systemQty: sysQty,
            diffQty: 0,
            unitCost,
            valueDelta: 0,
            statusCheck: 'BELUM_DIPERIKSA' as const,
            snapshotUpdatedAt: nowIso,
          };
        }
        const diffQty = Math.round((it.actualQty - sysQty) * 1000) / 1000;
        const valueDelta = Math.abs(diffQty) < 0.0005 ? 0 : roundCurrency(diffQty * unitCost);
        if (diffQty > 0.0005) plus = Math.round((plus + diffQty) * 1000) / 1000;
        else if (diffQty < -0.0005) minus = Math.round((minus + Math.abs(diffQty)) * 1000) / 1000;
        netVal = roundCurrency(netVal + valueDelta);
        return {
          ...it,
          systemQty: sysQty,
          diffQty: Math.abs(diffQty) < 0.0005 ? 0 : diffQty,
          unitCost,
          valueDelta,
          statusCheck: resolveOpnameItemStatusCheck(sysQty, it.actualQty),
          snapshotUpdatedAt: nowIso,
        };
      });

      setStockAdjustments((prev) =>
        prev.map((a) =>
          a.id === adjustmentId
            ? {
                ...a,
                stockSnapshotAt: nowIso,
                totalPlusQty: plus,
                totalMinusQty: minus,
                netValueDelta: netVal,
                updatedAt: nowIso,
                updatedBy: user.fullName,
                items: updatedItems,
              }
            : a
        )
      );
      appendLocalAudit(
        'Stok Opname',
        'RESYNC_OPNAME_SNAPSHOT',
        `Sinkron ulang snapshot stok sistem Opname ${target.adjustmentNumber} oleh ${user.fullName}`
      );
      return {
        ok: true,
        message: `Snapshot stok sistem Opname ${target.adjustmentNumber} disinkronkan ke stok terbaru tanpa menghapus hitungan fisik.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_resync_stock_adjustment_snapshot', {
      p_adjustment_id: adjustmentId,
    });
    if (error) {
      return { ok: false, message: `Gagal sinkron ulang snapshot Opname: ${error.message}` };
    }
    const adjNo =
      typeof data === 'object' && data !== null && 'adjustment_number' in data
        ? String((data as Record<string, unknown>).adjustment_number)
        : 'OPN';
    await refreshAll();
    return {
      ok: true,
      message: `Snapshot stok sistem Opname ${adjNo} berhasil disinkronkan ulang.`,
    };
  };

  const processStockAdjustment = async (input: {
    adjustmentId?: string | null;
    adjustmentDate?: string;
    location?: StockLocation;
    notes?: string;
    items?: Array<{
      productId: string;
      actualQty: number | null;
      reason?: string;
      expectedSystemQty?: number;
    }>;
    idempotencyKey?: string;
  }): Promise<MutationResult> => {
    if (!user || !canAccessModule('stok_opname') || !canProcessStockOpname(user.role)) {
      return {
        ok: false,
        message:
          'Akses ditolak: hanya MASTER, OWNER, atau ADMIN yang berwenang memproses penyesuaian stok opname. Simpan draft lalu ajukan persetujuan.',
      };
    }
    const idempotencyKey =
      input.idempotencyKey ||
      (!input.adjustmentId ? `opn-proc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` : undefined);

    if (isDemoMode || !supabaseClient) {
      const outcome = processStockAdjustmentLocal({
        adjustmentId: input.adjustmentId,
        adjustmentDate: input.adjustmentDate,
        location: input.location,
        notes: input.notes,
        items: input.items,
        products,
        adjustments: stockAdjustments,
        journalEntries,
        actorName: user.fullName,
        actorUsername: user.username,
        actorRole: user.role,
        idempotencyKey,
      });
      if (!outcome.ok) return outcome;
      setProducts(outcome.products);
      setStockAdjustments(outcome.adjustments);
      setJournalEntries(outcome.journalEntries);
      appendLocalAudit('Stok Opname', 'STOCK_OPNAME', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_process_stock_adjustment', {
      p_adjustment_id: input.adjustmentId || null,
      p_adjustment_date: input.adjustmentDate || null,
      p_location: input.location || null,
      p_notes: input.notes?.trim() || null,
      p_items:
        input.items && input.items.length > 0
          ? input.items.map((it) => ({
              product_id: it.productId,
              actual_qty: it.actualQty,
              reason: it.reason ?? '',
              expected_system_qty: it.expectedSystemQty,
            }))
          : null,
      p_idempotency_key: idempotencyKey ?? null,
    });
    if (error) {
      return { ok: false, message: `Gagal memproses Stok Opname: ${error.message}` };
    }
    const adjNo =
      typeof data === 'object' && data !== null && 'adjustment_number' in data
        ? String((data as Record<string, unknown>).adjustment_number)
        : 'OPN';
    await refreshAll();
    return {
      ok: true,
      message: `Stok Opname ${adjNo} berhasil diproses ke Stok & Jurnal Akuntansi.`,
    };
  };

  const submitStockAdjustment = async (input: StockAdjustmentInput): Promise<MutationResult> =>
    processStockAdjustment(input);

  const cancelStockAdjustment = async (
    adjustmentId: string,
    reason?: string
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('stok_opname') || user.role === 'KEUANGAN') {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin membatalkan dokumen Stok Opname.',
      };
    }

    const existing = stockAdjustments.find((a) => a.id === adjustmentId);
    if (
      existing &&
      resolveStockAdjustmentStatus(existing) === 'DIPROSES' &&
      !canCancelProcessedStockOpname(user.role)
    ) {
      return {
        ok: false,
        message:
          'Akses ditolak: hanya MASTER, OWNER, atau ADMIN yang dapat membatalkan Stok Opname yang sudah diproses.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = cancelStockAdjustmentLocal({
        adjustmentId,
        reason,
        products,
        adjustments: stockAdjustments,
        journalEntries,
        actorName: user.fullName,
      });
      if (!outcome.ok) return outcome;
      setProducts(outcome.products);
      setStockAdjustments(outcome.adjustments);
      setJournalEntries(outcome.journalEntries);
      appendLocalAudit('Stok Opname', 'CANCEL_STOCK_OPNAME', outcome.message);
      return { ok: true, message: outcome.message };
    }

    const { data, error } = await supabaseClient.rpc('emura_cancel_stock_adjustment', {
      p_adjustment_id: adjustmentId,
      p_reason: reason?.trim() || null,
    });
    if (error) {
      return { ok: false, message: `Gagal membatalkan Stok Opname: ${error.message}` };
    }
    const adjNo =
      typeof data === 'object' && data !== null && 'adjustment_number' in data
        ? String((data as Record<string, unknown>).adjustment_number)
        : 'OPN';
    await refreshAll();
    return {
      ok: true,
      message: `Dokumen Stok Opname ${adjNo} berhasil dibatalkan.`,
    };
  };

  // --- REKAP PENDAPATAN HARIAN (NON-GL — HANYA PERHITUNGAN BALANCE PENDAPATAN) ---
  const submitDailyCashierRecap = async (
    input: DailyCashierRecapInput
  ): Promise<DailyCashierRecapResult> => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin menyimpan Rekap Pendapatan Harian.',
      };
    }

    const recapDate = toJakartaYmd(input.recapDate || new Date().toISOString());
    const evaluation = evaluateDailyCashierVariance({
      point1Total: input.point1Total,
      point2Total: input.point2Total,
      point3Total: input.point3Total,
      drawerCashAmount: input.drawerCashAmount,
    });

    const targetCashierId =
      user.role === 'KASIR' ? user.id : input.cashierId && input.cashierId !== 'ALL' ? input.cashierId : user.id;
    const targetAccount = appUsers.find((u) => u.id === targetCashierId);
    const cashierName = targetAccount?.fullName ?? (targetCashierId === user.id ? user.fullName : 'Kasir');
    const cashierUsername = targetAccount?.username ?? (targetCashierId === user.id ? user.username : 'kasir');
    const cashierRole = targetAccount?.role ?? (targetCashierId === user.id ? user.role : 'KASIR');

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const recapId = makeId('rkp');
      const recapNumber = `RKP-${recapDate.replace(/-/g, '')}-${String(dailyCashierRecaps.length + 1).padStart(3, '0')}`;

      const newRecord: DailyCashierRecapRecord = {
        id: recapId,
        recapNumber,
        recapDate,
        cashierId: targetCashierId,
        cashierName,
        cashierUsername,
        cashierRole,
        point1Total: roundCurrency(input.point1Total),
        point2Total: roundCurrency(input.point2Total),
        point3Total: roundCurrency(input.point3Total),
        systemTargetTotal: evaluation.systemTargetTotal,
        drawerCashAmount: evaluation.drawerCashAmount,
        varianceAmount: evaluation.varianceAmount,
        status: evaluation.status,
        notes: input.notes?.trim() || '',
        point1Details: input.point1Details,
        point2Details: input.point2Details,
        point3Details: input.point3Details,
        createdBy: user.fullName,
        createdAt: nowIso,
      };

      setDailyCashierRecaps((prev) => [newRecord, ...prev]);
      appendLocalAudit(
        'Rekap Harian',
        'SAVE_DAILY_RECAP',
        `Rekap Harian ${recapNumber} (${cashierName}) tanggal ${recapDate}: status ${evaluation.status}, selisih Rp${evaluation.varianceAmount.toLocaleString('id-ID')}`
      );
      return {
        ok: true,
        recap: newRecord,
        message: `Rekap Pendapatan Harian ${recapNumber} (${cashierName}) tersimpan (${evaluation.status === 'KURANG' ? `Kurang Rp ${evaluation.varianceAmount.toLocaleString('id-ID')}` : evaluation.status === 'LEBIH' ? `Lebih Rp ${Math.abs(evaluation.varianceAmount).toLocaleString('id-ID')}` : 'PAS / Balance'}) tanpa mengubah jurnal akuntansi.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_save_daily_cashier_recap', {
      p_recap_date: recapDate,
      p_cashier_id: targetCashierId,
      p_point1_total: roundCurrency(input.point1Total),
      p_point2_total: roundCurrency(input.point2Total),
      p_point3_total: roundCurrency(input.point3Total),
      p_drawer_cash_amount: evaluation.drawerCashAmount,
      p_notes: input.notes?.trim() || '',
      p_point1_details: input.point1Details,
      p_point2_details: input.point2Details,
      p_point3_details: input.point3Details,
    });

    if (error) {
      return {
        ok: false,
        message: `Gagal menyimpan Rekap Harian: ${error.message}. Pastikan SQL Migrasi 0015 sudah dijalankan di Supabase.`,
      };
    }

    const recapNo =
      typeof data === 'object' && data !== null && 'recap_number' in data
        ? String((data as Record<string, unknown>).recap_number)
        : 'RKP';

    await refreshAll();
    return {
      ok: true,
      message: `Rekap Pendapatan Harian ${recapNo} (${cashierName}) berhasil disimpan (${evaluation.status}).`,
    };
  };

  // --- LAPORAN PENDAPATAN HARIAN OPERASIONAL v2 (MIGRASI 0021) ---
  const isLocalShiftClosed = useCallback(
    (recapDate: string, shiftCode: DailyShiftCode, cashierScope?: string): boolean => {
      const targetDate = toJakartaYmd(recapDate);
      return dailyCashierRecaps.some((r) => {
        if (r.recapDate !== targetDate || r.shiftStatus !== 'CLOSED') return false;
        const rShift = r.shiftCode ?? 'ALL';
        if (shiftCode !== 'ALL' && rShift !== shiftCode && rShift !== 'ALL') return false;
        if (cashierScope && cashierScope !== 'ALL' && r.cashierId !== cashierScope) return false;
        return true;
      });
    },
    [dailyCashierRecaps]
  );

  const fetchDailyOperationalMovements = useCallback(
    async (recapDate: string): Promise<DailyOperationalServerMovements | null> => {
      if (!user || isDemoMode || !isSupabaseConfigured || !supabaseClient) {
        return null;
      }
      const targetDate = toJakartaYmd(recapDate);
      const { data, error } = await supabaseClient.rpc(
        'emura_get_daily_operational_movements',
        { p_recap_date: targetDate }
      );
      if (error || !data || typeof data !== 'object') {
        return null;
      }
      const raw = data as Record<string, unknown>;
      const depList = Array.isArray(raw.deposit_accounts) ? raw.deposit_accounts : [];
      const prodList = Array.isArray(raw.physical_products) ? raw.physical_products : [];
      return {
        recapDate: raw.recap_date ? String(raw.recap_date) : targetDate,
        depositAccounts: depList.map((d: any) => ({
          depositAccountId: String(d.deposit_account_id ?? ''),
          inOnDate: Number(d.in_on_date ?? 0),
          inAfterDate: Number(d.in_after_date ?? 0),
          soldOnDateAll: Number(d.sold_on_date_all ?? 0),
          soldAfterDateAll: Number(d.sold_after_date_all ?? 0),
          adjOnDate: Number(d.adj_on_date ?? 0),
          adjAfterDate: Number(d.adj_after_date ?? 0),
        })),
        physicalProducts: prodList.map((p: any) => ({
          productId: String(p.product_id ?? ''),
          purchasedTokoOnDate: Number(p.purchased_toko_on_date ?? 0),
          purchasedTokoAfterDate: Number(p.purchased_toko_after_date ?? 0),
          purchasedGudangOnDate: Number(p.purchased_gudang_on_date ?? 0),
          soldOnDateAll: Number(p.sold_on_date_all ?? 0),
          soldAfterDateAll: Number(p.sold_after_date_all ?? 0),
          transferTokoOnDate: Number(p.transfer_toko_on_date ?? 0),
          transferTokoAfterDate: Number(p.transfer_toko_after_date ?? 0),
          opnameTokoOnDate: Number(p.opname_toko_on_date ?? 0),
          opnameTokoAfterDate: Number(p.opname_toko_after_date ?? 0),
          rewardOnDate: Number(p.reward_on_date ?? 0),
          rewardAfterDate: Number(p.reward_after_date ?? 0),
        })),
      };
    },
    [isDemoMode, user]
  );

  const saveDailyDepositCheck = async (
    input: SaveDailyDepositCheckInput
  ): Promise<MutationResult> => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin menyimpan pemeriksaan saldo digital.',
      };
    }
    if (input.actualBalance !== null && (!Number.isFinite(input.actualBalance) || input.actualBalance < 0)) {
      return { ok: false, message: 'Saldo aktual tidak boleh bernilai negatif.' };
    }
    const recapDate = toJakartaYmd(input.recapDate);
    const shiftCode: DailyShiftCode = input.shiftCode || 'ALL';
    const cashierScope = user.role === 'KASIR' ? user.id : input.cashierScope || 'ALL';
    const dep = depositAccounts.find((d) => d.id === input.depositAccountId);
    const depName = dep ? resolveDepositBalanceName(dep) : 'Akun Saldo';

    if (isDemoMode || !supabaseClient) {
      if (user.role !== 'MASTER' && isLocalShiftClosed(recapDate, shiftCode, cashierScope)) {
        return {
          ok: false,
          message: `Shift ${shiftCode} tanggal ${recapDate} sudah ditutup (CLOSED). Hanya MASTER yang dapat mengubah data.`,
        };
      }
      const closing = roundCurrency(input.systemClosingBalance);
      const actual = input.actualBalance !== null ? roundCurrency(input.actualBalance) : null;
      let variance = 0;
      let status: OperationalCheckStatus = 'BELUM_DIPERIKSA';
      if (actual !== null) {
        const diff = roundCurrency(actual - closing);
        if (Math.abs(diff) < 0.01) {
          variance = 0;
          status = 'SESUAI';
        } else if (diff > 0) {
          variance = diff;
          status = 'KELEBIHAN';
        } else {
          variance = diff;
          status = 'KEKURANGAN';
        }
      }
      const nowIso = new Date().toISOString();
      setDailyDepositChecks((prev) => {
        const existingIdx = prev.findIndex(
          (c) =>
            c.recapDate === recapDate &&
            c.shiftCode === shiftCode &&
            c.cashierScope === cashierScope &&
            c.depositAccountId === input.depositAccountId
        );
        const nextRow: DailyDepositCheckRecord = {
          id: existingIdx >= 0 ? prev[existingIdx].id : makeId('depchk'),
          recapDate,
          shiftCode,
          cashierScope,
          depositAccountId: input.depositAccountId,
          accountName: depName,
          systemOpeningBalance: roundCurrency(input.systemOpeningBalance),
          systemInAmount: roundCurrency(input.systemInAmount),
          systemSoldAmount: roundCurrency(input.systemSoldAmount),
          systemAdjustmentAmount: roundCurrency(input.systemAdjustmentAmount),
          systemClosingBalance: closing,
          actualBalance: actual,
          varianceAmount: variance,
          status,
          notes: input.notes?.trim() || undefined,
          checkedBy: user.id,
          checkedByName: user.fullName,
          updatedAt: nowIso,
        };
        if (existingIdx >= 0) {
          const copy = [...prev];
          copy[existingIdx] = nextRow;
          return copy;
        }
        return [nextRow, ...prev];
      });
      appendLocalAudit(
        'Rekap Harian',
        'CHECK_DAILY_DEPOSIT',
        `Cek saldo ${depName} tgl ${recapDate} [${shiftCode}]: ${status}`
      );
      return {
        ok: true,
        message:
          actual === null
            ? `Saldo Aktual ${depName} dikosongkan (status Belum Diperiksa). Master saldo tidak berubah.`
            : `Saldo Aktual ${depName} tersimpan (${formatRupiah(actual)}, status ${status}).`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_upsert_daily_deposit_check', {
      p_recap_date: recapDate,
      p_shift_code: shiftCode,
      p_cashier_scope: cashierScope,
      p_deposit_account_id: input.depositAccountId,
      p_system_opening_balance: roundCurrency(input.systemOpeningBalance),
      p_system_in_amount: roundCurrency(input.systemInAmount),
      p_system_sold_amount: roundCurrency(input.systemSoldAmount),
      p_system_adjustment_amount: roundCurrency(input.systemAdjustmentAmount),
      p_system_closing_balance: roundCurrency(input.systemClosingBalance),
      p_actual_balance: input.actualBalance !== null ? roundCurrency(input.actualBalance) : null,
      p_notes: input.notes?.trim() || null,
    });
    if (error) {
      return {
        ok: false,
        message: `Gagal menyimpan Saldo Aktual ${depName}: ${error.message}`,
      };
    }
    await refreshAll();
    return {
      ok: true,
      message:
        input.actualBalance === null
          ? `Saldo Aktual ${depName} direset ke Belum Diisi.`
          : `Saldo Aktual ${depName} (${formatRupiah(input.actualBalance)}) berhasil disimpan.`,
    };
  };

  const saveDailyStockCheck = async (
    input: SaveDailyStockCheckInput
  ): Promise<MutationResult> => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin menyimpan pemeriksaan stok fisik.',
      };
    }
    if (input.actualQty !== null && (!Number.isFinite(input.actualQty) || input.actualQty < 0)) {
      return { ok: false, message: 'Stok aktual tidak boleh bernilai negatif.' };
    }
    const recapDate = toJakartaYmd(input.recapDate);
    const shiftCode: DailyShiftCode = input.shiftCode || 'ALL';
    const cashierScope = user.role === 'KASIR' ? user.id : input.cashierScope || 'ALL';
    const prod = products.find((p) => p.id === input.productId);
    const prodName = prod?.name ?? 'Barang Fisik';

    if (isDemoMode || !supabaseClient) {
      if (user.role !== 'MASTER' && isLocalShiftClosed(recapDate, shiftCode, cashierScope)) {
        return {
          ok: false,
          message: `Shift ${shiftCode} tanggal ${recapDate} sudah ditutup (CLOSED). Hanya MASTER yang dapat mengubah data.`,
        };
      }
      const closing = roundQty(input.systemClosingQty);
      const actual = input.actualQty !== null ? roundQty(input.actualQty) : null;
      let variance = 0;
      let status: OperationalCheckStatus = 'BELUM_DIPERIKSA';
      if (actual !== null) {
        const diff = roundQty(actual - closing);
        if (Math.abs(diff) < 0.001) {
          variance = 0;
          status = 'SESUAI';
        } else if (diff > 0) {
          variance = diff;
          status = 'KELEBIHAN';
        } else {
          variance = diff;
          status = 'KEKURANGAN';
        }
      }
      const nowIso = new Date().toISOString();
      setDailyStockChecks((prev) => {
        const existingIdx = prev.findIndex(
          (c) =>
            c.recapDate === recapDate &&
            c.shiftCode === shiftCode &&
            c.cashierScope === cashierScope &&
            c.productId === input.productId
        );
        const nextRow: DailyStockCheckRecord = {
          id: existingIdx >= 0 ? prev[existingIdx].id : makeId('stkchk'),
          recapDate,
          shiftCode,
          cashierScope,
          productId: input.productId,
          sku: prod?.sku ?? '',
          itemName: prodName,
          unitName: (prod?.unitName || 'PCS').toUpperCase(),
          systemOpeningQty: roundQty(input.systemOpeningQty),
          systemPurchasedQty: roundQty(input.systemPurchasedQty),
          systemSoldQty: roundQty(input.systemSoldQty),
          systemAdjustmentQty: roundQty(input.systemAdjustmentQty),
          systemClosingQty: closing,
          actualQty: actual,
          varianceQty: variance,
          status,
          notes: input.notes?.trim() || undefined,
          checkedBy: user.id,
          checkedByName: user.fullName,
          updatedAt: nowIso,
        };
        if (existingIdx >= 0) {
          const copy = [...prev];
          copy[existingIdx] = nextRow;
          return copy;
        }
        return [nextRow, ...prev];
      });
      appendLocalAudit(
        'Rekap Harian',
        'CHECK_DAILY_STOCK',
        `Cek stok ${prodName} tgl ${recapDate} [${shiftCode}]: ${status}`
      );
      return {
        ok: true,
        message:
          actual === null
            ? `Stok Aktual ${prodName} dikosongkan (status Belum Diperiksa). Master stok tidak berubah.`
            : `Stok Aktual ${prodName} tersimpan (${actual} ${prod?.unitName ?? 'PCS'}, status ${status}).`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_upsert_daily_stock_check', {
      p_recap_date: recapDate,
      p_shift_code: shiftCode,
      p_cashier_scope: cashierScope,
      p_product_id: input.productId,
      p_system_opening_qty: roundQty(input.systemOpeningQty),
      p_system_purchased_qty: roundQty(input.systemPurchasedQty),
      p_system_sold_qty: roundQty(input.systemSoldQty),
      p_system_adjustment_qty: roundQty(input.systemAdjustmentQty),
      p_system_closing_qty: roundQty(input.systemClosingQty),
      p_actual_qty: input.actualQty !== null ? roundQty(input.actualQty) : null,
      p_notes: input.notes?.trim() || null,
    });
    if (error) {
      return {
        ok: false,
        message: `Gagal menyimpan Stok Aktual ${prodName}: ${error.message}`,
      };
    }
    await refreshAll();
    return {
      ok: true,
      message:
        input.actualQty === null
          ? `Stok Aktual ${prodName} direset ke Belum Diisi.`
          : `Stok Aktual ${prodName} (${input.actualQty}) berhasil disimpan.`,
    };
  };

  const addDailyCashExpense = async (
    input: AddDailyCashExpenseInput
  ): Promise<MutationResult> => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin menambah biaya pengeluaran harian.',
      };
    }
    const cleanDesc = input.description.trim();
    if (!cleanDesc) {
      return { ok: false, message: 'Keterangan pengeluaran wajib diisi.' };
    }
    const amount = roundCurrency(Number(input.amount || 0));
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: false, message: 'Nominal pengeluaran harus lebih besar dari Rp 0.' };
    }
    const recapDate = toJakartaYmd(input.recapDate);
    const shiftCode: DailyShiftCode = input.shiftCode || 'ALL';
    const paymentMethod = input.paymentMethod ?? 'TUNAI';
    const targetCashierId =
      user.role === 'KASIR'
        ? user.id
        : input.cashierId && input.cashierId !== 'ALL'
          ? input.cashierId
          : user.id;
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `DCE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (isDemoMode || !supabaseClient) {
      if (dailyCashExpenses.some((x) => x.idempotencyKey === idempotencyKey)) {
        return { ok: true, message: 'Biaya pengeluaran sudah tercatat sebelumnya.' };
      }
      if (user.role !== 'MASTER' && isLocalShiftClosed(recapDate, shiftCode, targetCashierId)) {
        return {
          ok: false,
          message: `Shift ${shiftCode} tanggal ${recapDate} sudah ditutup (CLOSED). Hanya MASTER yang dapat menambah biaya.`,
        };
      }

      const targetCashier = appUsers.find((u) => u.id === targetCashierId);
      const cashierName = targetCashier?.fullName ?? user.fullName;
      const nowIso = new Date().toISOString();
      const tunaiCash = cashAccounts.find((c) => c.type === 'TUNAI' && c.isActive !== false)
        ?? cashAccounts.find((c) => c.type === 'TUNAI');

      let linkedExpenseId: string | null = null;
      if (paymentMethod === 'TUNAI' && tunaiCash) {
        if (tunaiCash.balance < amount) {
          return {
            ok: false,
            message: `Saldo ${tunaiCash.name} (${formatRupiah(tunaiCash.balance)}) tidak mencukupi untuk pengeluaran ${formatRupiah(amount)}.`,
          };
        }
        linkedExpenseId = makeId('exp');
        const expenseCode = `BOP-${recapDate.replace(/-/g, '')}-${String(expenses.length + 1).padStart(3, '0')}`;
        setCashAccounts((prev) =>
          prev.map((c) =>
            c.id === tunaiCash.id ? { ...c, balance: roundCurrency(c.balance - amount) } : c
          )
        );
        setExpenses((prev) => [
          {
            id: linkedExpenseId!,
            expenseCode,
            entryType: 'OPERASIONAL',
            description: cleanDesc,
            cashAccountId: tunaiCash.id,
            cashAccountName: tunaiCash.name,
            amount,
            entryDate: recapDate,
            createdBy: user.fullName,
            createdAt: nowIso,
          },
          ...prev,
        ]);
        const jLines = buildExpenseOrCapitalJournalLines({
          idPrefix: 'jr-dce',
          entryType: 'OPERASIONAL',
          description: cleanDesc,
          cashAccount: tunaiCash,
          amount,
        });
        setJournalEntries((prev) => [
          {
            id: makeId('je-dce'),
            entryDate: recapDate,
            referenceType: 'EXPENSE',
            referenceId: linkedExpenseId!,
            referenceNumber: expenseCode,
            description: `Biaya Pengeluaran Laci: ${cleanDesc} (${tunaiCash.name})`,
            totalDebit: jLines.totalDebit,
            totalCredit: jLines.totalCredit,
            lines: jLines.lines,
            createdBy: user.fullName,
            createdAt: nowIso,
          },
          ...prev,
        ]);
      }

      setDailyCashExpenses((prev) => [
        {
          id: makeId('dce'),
          recapDate,
          shiftCode,
          cashierId: targetCashierId,
          cashierName,
          cashAccountId: tunaiCash?.id ?? null,
          description: cleanDesc,
          amount,
          paymentMethod,
          linkedExpenseId,
          idempotencyKey,
          isDeleted: false,
          createdBy: user.id,
          createdByName: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);
      appendLocalAudit(
        'Rekap Harian',
        'ADD_DAILY_CASH_EXPENSE',
        `Tambah biaya pengeluaran ${recapDate} [${shiftCode}]: ${cleanDesc} ${formatRupiah(amount)}`
      );
      return {
        ok: true,
        message: `Biaya pengeluaran "${cleanDesc}" (${formatRupiah(amount)}) berhasil dicatat.`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_add_daily_cash_expense', {
      p_recap_date: recapDate,
      p_shift_code: shiftCode,
      p_cashier_id: targetCashierId,
      p_description: cleanDesc,
      p_amount: amount,
      p_idempotency_key: idempotencyKey,
      p_payment_method: paymentMethod,
    });
    if (error) {
      return {
        ok: false,
        message: `Gagal menambah biaya pengeluaran: ${error.message}`,
      };
    }
    await refreshAll();
    return {
      ok: true,
      message: `Biaya pengeluaran "${cleanDesc}" (${formatRupiah(amount)}) berhasil dicatat ke Laporan & KAS.`,
    };
  };

  const cancelDailyCashExpense = async (
    expenseId: string,
    reason?: string
  ): Promise<MutationResult> => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin membatalkan biaya pengeluaran.',
      };
    }
    const cleanReason = reason?.trim() || 'Dibatalkan dari Laporan Pendapatan Harian';

    if (isDemoMode || !supabaseClient) {
      const target = dailyCashExpenses.find((r) => r.id === expenseId);
      if (!target) {
        return { ok: false, message: 'Data biaya pengeluaran tidak ditemukan.' };
      }
      if (target.isDeleted) {
        return { ok: false, message: 'Biaya pengeluaran ini sudah dibatalkan sebelumnya.' };
      }
      if (
        user.role === 'KASIR' &&
        target.cashierId !== user.id &&
        target.createdBy !== user.id
      ) {
        return {
          ok: false,
          message: 'Kasir hanya dapat membatalkan biaya pengeluaran milik shift dirinya sendiri.',
        };
      }
      if (
        user.role !== 'MASTER' &&
        isLocalShiftClosed(target.recapDate, target.shiftCode, target.cashierId)
      ) {
        return {
          ok: false,
          message: `Shift ${target.shiftCode} tanggal ${target.recapDate} sudah ditutup (CLOSED). Penghapusan biaya memerlukan otorisasi MASTER.`,
        };
      }

      const nowIso = new Date().toISOString();
      setDailyCashExpenses((prev) =>
        prev.map((row) =>
          row.id === expenseId
            ? {
                ...row,
                isDeleted: true,
                deletedAt: nowIso,
                deletedBy: user.id,
                deletedByName: user.fullName,
                deleteReason: cleanReason,
              }
            : row
        )
      );

      if (target.linkedExpenseId) {
        if (target.cashAccountId && target.paymentMethod === 'TUNAI') {
          setCashAccounts((prev) =>
            prev.map((c) =>
              c.id === target.cashAccountId
                ? { ...c, balance: roundCurrency(c.balance + target.amount) }
                : c
            )
          );
        }
        setExpenses((prev) => prev.filter((ex) => ex.id !== target.linkedExpenseId));
        setJournalEntries((prev) =>
          prev.filter(
            (je) =>
              !(je.referenceType === 'EXPENSE' && je.referenceId === target.linkedExpenseId)
          )
        );
      }
      appendLocalAudit(
        'Rekap Harian',
        'CANCEL_DAILY_CASH_EXPENSE',
        `Batalkan biaya "${target.description}" (${formatRupiah(target.amount)}): ${cleanReason}`
      );
      return {
        ok: true,
        message: `Biaya "${target.description}" (${formatRupiah(target.amount)}) dibatalkan dan saldo KAS dikembalikan.`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_cancel_daily_cash_expense', {
      p_expense_id: expenseId,
      p_reason: cleanReason,
    });
    if (error) {
      return {
        ok: false,
        message: `Gagal membatalkan biaya pengeluaran: ${error.message}`,
      };
    }
    await refreshAll();
    return {
      ok: true,
      message: 'Biaya pengeluaran berhasil dibatalkan (soft-delete beraudit) & saldo KAS dipulihkan.',
    };
  };

  const submitDailyOperationalRecap = async (
    input: SubmitDailyOperationalRecapInput
  ): Promise<DailyCashierRecapResult> => {
    if (!user || user.role === 'GUDANG' || !canAccessModule('rekap_harian')) {
      return {
        ok: false,
        message: 'Akses ditolak: Anda tidak memiliki izin menyimpan Laporan Pendapatan Harian.',
      };
    }
    if (
      input.drawerCashAmount === null ||
      input.drawerCashAmount === undefined ||
      !Number.isFinite(input.drawerCashAmount)
    ) {
      return {
        ok: false,
        message: 'Uang Tunai Aktual di Laci wajib diisi (isi 0 jika laci kosong) sebelum menyimpan.',
      };
    }
    if (input.drawerCashAmount < 0) {
      return { ok: false, message: 'Uang Tunai Aktual di Laci tidak boleh bernilai negatif.' };
    }
    if (!Number.isFinite(input.openingDrawerCash) || input.openingDrawerCash < 0) {
      return { ok: false, message: 'Saldo Awal Kas Laci tidak boleh bernilai negatif.' };
    }

    const recapDate = toJakartaYmd(input.recapDate);
    const shiftCode: DailyShiftCode = input.shiftCode || 'ALL';
    const targetCashierId =
      user.role === 'KASIR'
        ? user.id
        : input.cashierId && input.cashierId !== 'ALL'
          ? input.cashierId
          : user.id;
    const targetAccount = appUsers.find((u) => u.id === targetCashierId);
    const cashierName =
      targetAccount?.fullName ?? (targetCashierId === user.id ? user.fullName : 'Kasir');
    const cashierUsername =
      targetAccount?.username ?? (targetCashierId === user.id ? user.username : 'kasir');
    const cashierRole =
      targetAccount?.role ?? (targetCashierId === user.id ? user.role : 'KASIR');

    const opening = roundCurrency(Math.max(0, input.openingDrawerCash));
    const cashSales = roundCurrency(Math.max(0, input.cashSalesTotal));
    const expensesOut = roundCurrency(Math.max(0, input.expensesTotal));
    const otherMutation = roundCurrency(input.otherCashMutation || 0);
    const expected = roundCurrency(opening + cashSales - expensesOut + otherMutation);
    const actualDrawer = roundCurrency(Math.max(0, input.drawerCashAmount));
    const diffExpectedMinusActual = roundCurrency(expected - actualDrawer);
    const status: RecapVarianceStatus =
      diffExpectedMinusActual > 0.009
        ? 'KURANG'
        : diffExpectedMinusActual < -0.009
          ? 'LEBIH'
          : 'PAS';
    const varianceAmount = status === 'PAS' ? 0 : diffExpectedMinusActual;
    const shiftStatus: 'OPEN' | 'CLOSED' = input.closeShift ? 'CLOSED' : 'OPEN';

    if (isDemoMode || !supabaseClient) {
      if (user.role !== 'MASTER' && isLocalShiftClosed(recapDate, shiftCode, targetCashierId)) {
        return {
          ok: false,
          message: `Shift ${shiftCode} pada tanggal ${recapDate} sudah ditutup (CLOSED). Hanya MASTER yang dapat mengubah rekap.`,
        };
      }
      const nowIso = new Date().toISOString();
      const recapId = makeId('rkp');
      const recapNumber = `RKP-${recapDate.replace(/-/g, '')}-${String(dailyCashierRecaps.length + 1).padStart(3, '0')}`;
      const newRecord: DailyCashierRecapRecord = {
        id: recapId,
        recapNumber,
        recapDate,
        shiftCode,
        shiftStatus,
        cashierId: targetCashierId,
        cashierName,
        cashierUsername,
        cashierRole,
        openingDrawerCash: opening,
        cashSalesTotal: cashSales,
        otherCashMutation: otherMutation,
        actualDrawerChecked: true,
        point1Total: roundCurrency(input.point1Total),
        point2Total: roundCurrency(opening + cashSales + otherMutation),
        point3Total: expensesOut,
        systemTargetTotal: expected,
        drawerCashAmount: actualDrawer,
        varianceAmount,
        status,
        notes: input.notes?.trim() || '',
        point1Details: input.point1Details,
        point2Details: input.point2Details,
        point3Details: input.point3Details,
        createdBy: user.fullName,
        createdAt: nowIso,
      };
      setDailyCashierRecaps((prev) => [newRecord, ...prev]);
      appendLocalAudit(
        'Rekap Harian',
        'SAVE_DAILY_RECAP_V2',
        `Rekap Operasional ${recapNumber} (${cashierName} · ${shiftCode}) [${shiftStatus}] status ${status}`
      );
      return {
        ok: true,
        recap: newRecord,
        message: `Laporan Pendapatan Harian ${recapNumber} (${cashierName} · ${shiftCode}) tersimpan (${status}${shiftStatus === 'CLOSED' ? ' · Shift Dikunci' : ''}).`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_save_daily_cashier_recap_v2', {
      p_recap_date: recapDate,
      p_shift_code: shiftCode,
      p_cashier_id: targetCashierId,
      p_opening_drawer_cash: opening,
      p_cash_sales_total: cashSales,
      p_expenses_total: expensesOut,
      p_other_cash_mutation: otherMutation,
      p_drawer_cash_amount: actualDrawer,
      p_actual_drawer_checked: true,
      p_close_shift: Boolean(input.closeShift),
      p_notes: input.notes?.trim() || '',
      p_point1_total: roundCurrency(input.point1Total),
      p_point1_details: input.point1Details,
      p_point2_details: input.point2Details,
      p_point3_details: input.point3Details,
      p_deposit_checks_snapshot: input.depositChecksSnapshot ?? [],
      p_stock_checks_snapshot: input.stockChecksSnapshot ?? [],
    });

    if (error) {
      return {
        ok: false,
        message: `Gagal menyimpan Laporan Pendapatan Harian: ${error.message}. Pastikan SQL Migrasi 0021 sudah dijalankan di Supabase.`,
      };
    }

    const recapNo =
      typeof data === 'object' && data !== null && 'recap_number' in data
        ? String((data as Record<string, unknown>).recap_number)
        : 'RKP';
    await refreshAll();
    return {
      ok: true,
      message: `Laporan Pendapatan Harian ${recapNo} (${cashierName}) berhasil disimpan (${status}${shiftStatus === 'CLOSED' ? ' · Shift Ditutup' : ''}).`,
    };
  };

  // --- PELUNASAN UTANG SUPPLIER (AP) ---
  const payPurchaseDebt = async (purchaseId: string, cashAccountId: string): Promise<MutationResult> => {
    const allowed =
      user &&
      (canManageFinanceAccounts(user.role) || canAccessModule('pembelian') || canAccessModule('akuntansi'));
    if (!allowed || !user) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin melunasi utang supplier.',
      };
    }

    const target = purchases.find((p) => p.id === purchaseId);
    if (!target || target.remainingDebt <= 0) {
      return { ok: false, message: 'Faktur pembelian tidak memiliki sisa utang.' };
    }
    const cashAcc = cashAccounts.find((c) => c.id === cashAccountId);
    if (!cashAcc) {
      return { ok: false, message: 'Rekening KAS pembayaran wajib dipilih.' };
    }
    if (cashAcc.balance < target.remainingDebt) {
      return {
        ok: false,
        message: `Saldo ${cashAcc.name} tidak mencukupi untuk pelunasan Rp${target.remainingDebt.toLocaleString('id-ID')}.`,
      };
    }

    if (isDemoMode || !supabaseClient) {
      const paidNow = target.remainingDebt;
      const nowIso = new Date().toISOString();
      const todayYmd = nowIso.slice(0, 10);

      setPurchases((prev) =>
        prev.map((p) =>
          p.id === purchaseId
            ? {
                ...p,
                paymentStatus: 'LUNAS',
                paidAmount: p.grandTotal,
                remainingDebt: 0,
                cashAccountId: cashAcc.id,
                cashAccountName: cashAcc.name,
              }
            : p
        )
      );

      setCashAccounts((prev) =>
        prev.map((c) =>
          c.id === cashAcc.id ? { ...c, balance: roundCurrency(c.balance - paidNow) } : c
        )
      );

      const gl = buildApPaymentJournalLines({
        idPrefix: `ap-${purchaseId}`,
        amount: paidNow,
        supplierName: target.supplierName,
        cashAccount: cashAcc,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate: todayYmd,
          referenceType: 'AP_PAYMENT',
          referenceId: purchaseId,
          referenceNumber: `AP-${target.invoiceNumber}`,
          description: `Pelunasan Utang ${target.invoiceNumber} (${target.supplierName}) via ${cashAcc.name}`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Pembelian',
        'PAY_SUPPLIER_AP',
        `Pelunasan utang ${target.invoiceNumber} Rp${paidNow.toLocaleString('id-ID')} via ${cashAcc.name}`
      );
      return {
        ok: true,
        message: `Utang ${target.invoiceNumber} berhasil dilunasi dari ${cashAcc.name}.`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_pay_purchase_ap', {
      p_purchase_id: purchaseId,
      p_cash_account_id: cashAcc.id,
    });
    if (error) {
      return { ok: false, message: `Gagal melunasi utang supplier: ${error.message}` };
    }
    await refreshAll();
    return { ok: true, message: `Utang ${target.invoiceNumber} berhasil dilunasi.` };
  };

  const cancelPurchaseApPayment = async (purchaseId: string): Promise<MutationResult> => {
    const allowed =
      user &&
      (canManageFinanceAccounts(user.role) ||
        canAccessModule('pembelian') ||
        canAccessModule('akuntansi'));
    if (!allowed || !user) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin membatalkan pelunasan utang supplier.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = cancelPurchaseApPaymentRecord({
        purchaseId,
        purchases,
        cashAccounts,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setPurchases(outcome.data.purchases);
      setCashAccounts(outcome.data.cashAccounts);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Akuntansi',
        'CANCEL_AP_PAYMENT',
        `Batal lunas utang ${outcome.data.updatedPurchase.invoiceNumber} (${outcome.data.updatedPurchase.supplierName})`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_cancel_purchase_ap_payment', {
      p_purchase_id: purchaseId,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_cancel_purchase_ap_payment') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Batal Pelunasan Utang membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal membatalkan pelunasan utang: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Pelunasan utang supplier dibatalkan; saldo KAS & jurnal AP_PAYMENT telah dipulihkan.',
    };
  };

  const updatePurchaseApPayment = async (
    purchaseId: string,
    cashAccountId: string,
    paymentDate?: string
  ): Promise<MutationResult> => {
    const allowed =
      user &&
      (canManageFinanceAccounts(user.role) ||
        canAccessModule('pembelian') ||
        canAccessModule('akuntansi'));
    if (!allowed || !user) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin mengedit pelunasan utang supplier.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = updatePurchaseApPaymentRecord({
        purchaseId,
        cashAccountId,
        paymentDate,
        purchases,
        cashAccounts,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setPurchases(outcome.data.purchases);
      setCashAccounts(outcome.data.cashAccounts);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Akuntansi',
        'UPDATE_AP_PAYMENT',
        `Edit pelunasan utang ${outcome.data.updatedPurchase.invoiceNumber} via ${outcome.data.updatedPurchase.cashAccountName}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_update_purchase_ap_payment', {
      p_purchase_id: purchaseId,
      p_cash_account_id: cashAccountId,
      p_payment_date: paymentDate || null,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_update_purchase_ap_payment') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Edit Pelunasan Utang membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal memperbarui pelunasan utang: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Pelunasan utang supplier berhasil diperbarui & rekening KAS/GL disesuaikan.',
    };
  };

  // --- TOP UP SALDO DEPOSIT (UAT-06 + TANGGAL MANUAL + EDIT & HAPUS TERINTEGRASI) ---
  const submitDepositTopup = async (input: DepositTopupInput): Promise<MutationResult> => {
    if (
      !user ||
      (!canAccessModule('saldo_digital') &&
        !canAccessModule('pembelian') &&
        !canAccessModule('akuntansi'))
    ) {
      return { ok: false, message: 'Akun Anda tidak memiliki izin melakukan Top Up Deposit.' };
    }

    const depAcc = depositAccounts.find((d) => d.id === input.depositAccountId);
    const cashAcc = cashAccounts.find((c) => c.id === input.cashAccountId);
    const nominal = roundCurrency(Math.max(0, Number(input.nominal) || 0));
    const adminFee = roundCurrency(Math.max(0, Number(input.adminFee) || 0));
    const totalOut = roundCurrency(nominal + adminFee);

    if (!depAcc) return { ok: false, message: 'Pilih akun deposit tujuan terlebih dahulu.' };
    if (!cashAcc) return { ok: false, message: 'Pilih rekening KAS sumber terlebih dahulu.' };
    if (nominal <= 0) return { ok: false, message: 'Nominal pokok deposit harus lebih dari Rp0.' };
    if (cashAcc.balance < totalOut) {
      return {
        ok: false,
        message: `Saldo ${cashAcc.name} tidak mencukupi untuk top up + admin (Rp${totalOut.toLocaleString('id-ID')}).`,
      };
    }

    const todayYmd = toJakartaYmd(new Date().toISOString());
    const requestedYmd =
      input.topupDate && /^\d{4}-\d{2}-\d{2}$/.test(input.topupDate)
        ? input.topupDate
        : todayYmd;
    const effectiveTopupDate = canSelectManualPurchaseDate(user.role)
      ? requestedYmd
      : todayYmd;

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const topupId = makeId('top');
      const topupNumber = `DEP-${effectiveTopupDate.replace(/-/g, '')}-${String(depositTopups.length + 1).padStart(3, '0')}`;

      setDepositAccounts((prev) =>
        prev.map((d) =>
          d.id === depAcc.id ? { ...d, balance: roundCurrency(d.balance + nominal) } : d
        )
      );
      setCashAccounts((prev) =>
        prev.map((c) =>
          c.id === cashAcc.id ? { ...c, balance: roundCurrency(c.balance - totalOut) } : c
        )
      );

      const resolvedDepName = resolveDepositBalanceName(depAcc);
      setDepositTopups((prev) => [
        {
          id: topupId,
          topupNumber,
          topupDate: effectiveTopupDate,
          depositAccountId: depAcc.id,
          depositAccountName: resolvedDepName,
          cashAccountId: cashAcc.id,
          cashAccountName: cashAcc.name,
          nominal,
          adminFee,
          totalKasOut: totalOut,
          notes: input.notes?.trim() || '',
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      if (adminFee > 0) {
        setExpenses((prev) => [
          {
            id: makeId('exp'),
            expenseCode: `ADM-${topupNumber}`,
            entryType: 'ADMIN_BANK',
            description: `Biaya Admin Top Up ${resolvedDepName} (${topupNumber})`,
            cashAccountId: cashAcc.id,
            cashAccountName: cashAcc.name,
            amount: adminFee,
            entryDate: effectiveTopupDate,
            createdBy: user.fullName,
            createdAt: nowIso,
          },
          ...prev,
        ]);
      }

      const gl = buildDepositTopupJournalLines({
        idPrefix: topupId,
        depositLabel: resolvedDepName,
        nominal,
        adminFee,
        cashAccount: cashAcc,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate: effectiveTopupDate,
          referenceType: 'DEPOSIT_TOPUP',
          referenceId: topupId,
          referenceNumber: topupNumber,
          description: `Top Up Deposit ${resolvedDepName} Rp${nominal.toLocaleString('id-ID')} + Admin Rp${adminFee.toLocaleString('id-ID')}`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Saldo Digital',
        'TOPUP_DEPOSIT',
        `${topupNumber} (${effectiveTopupDate}) · ${resolvedDepName} +Rp${nominal.toLocaleString('id-ID')}`
      );
      return {
        ok: true,
        message: `Top up ${resolvedDepName} sebesar Rp${nominal.toLocaleString('id-ID')} berhasil diproses.`,
      };
    }

    const resolvedDepName = resolveDepositBalanceName(depAcc);
    const { error } = await supabaseClient.rpc('emura_post_deposit_topup', {
      p_deposit_account_id: depAcc.id,
      p_cash_account_id: cashAcc.id,
      p_nominal: nominal,
      p_admin_fee: adminFee,
      p_notes: input.notes?.trim() || null,
      p_entry_date: effectiveTopupDate,
    });
    if (error) {
      return {
        ok: false,
        message: `Gagal memproses top up deposit: ${error.message}. Pastikan SQL Migrasi 0023 sudah dijalankan.`,
      };
    }
    await refreshAll();
    return {
      ok: true,
      message: `Top up ${resolvedDepName} sebesar Rp${nominal.toLocaleString('id-ID')} berhasil disimpan.`,
    };
  };

  const updateDepositTopup = async (
    topupId: string,
    input: DepositTopupInput
  ): Promise<MutationResult> => {
    if (
      !user ||
      (!canAccessModule('saldo_digital') &&
        !canAccessModule('pembelian') &&
        !canAccessModule('akuntansi'))
    ) {
      return {
        ok: false,
        message: 'Akun Anda tidak memiliki izin mengedit top up saldo deposit.',
      };
    }

    const existing = depositTopups.find((tp) => tp.id === topupId);
    const fallbackDate =
      existing?.topupDate ||
      (existing ? toJakartaYmd(existing.createdAt) : toJakartaYmd(new Date().toISOString()));
    const requestedDate =
      input.topupDate && /^\d{4}-\d{2}-\d{2}$/.test(input.topupDate)
        ? input.topupDate
        : fallbackDate;
    const effectiveTopupDate = canSelectManualPurchaseDate(user.role)
      ? requestedDate
      : fallbackDate;

    if (isDemoMode || !supabaseClient) {
      const outcome = updateDepositTopupRecord({
        topupId,
        depositAccountId: input.depositAccountId,
        cashAccountId: input.cashAccountId,
        nominal: input.nominal,
        adminFee: input.adminFee,
        topupDate: effectiveTopupDate,
        notes: input.notes,
        depositTopups,
        depositAccounts,
        cashAccounts,
        expenses,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setDepositTopups(outcome.data.depositTopups);
      setDepositAccounts(outcome.data.depositAccounts);
      setCashAccounts(outcome.data.cashAccounts);
      setExpenses(outcome.data.expenses);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Saldo Digital',
        'UPDATE_DEPOSIT_TOPUP',
        `Edit top up ${outcome.data.updatedTopup.topupNumber} (${outcome.data.updatedTopup.depositAccountName}) Rp${outcome.data.updatedTopup.nominal.toLocaleString('id-ID')}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_update_deposit_topup', {
      p_topup_id: topupId,
      p_deposit_account_id: input.depositAccountId,
      p_cash_account_id: input.cashAccountId,
      p_nominal: roundCurrency(Math.max(0, Number(input.nominal) || 0)),
      p_admin_fee: roundCurrency(Math.max(0, Number(input.adminFee) || 0)),
      p_notes: input.notes?.trim() || null,
      p_entry_date: effectiveTopupDate,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_update_deposit_topup') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Edit Top Up Saldo Deposit membutuhkan SQL Migrasi 0023. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
          : `Gagal memperbarui top up saldo deposit: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Riwayat top up saldo deposit berhasil diperbarui & seluruh saldo/biaya/GL disinkronkan.',
    };
  };

  const deleteDepositTopup = async (topupId: string): Promise<MutationResult> => {
    if (
      !user ||
      (!canAccessModule('saldo_digital') &&
        !canAccessModule('pembelian') &&
        !canAccessModule('akuntansi'))
    ) {
      return {
        ok: false,
        message: 'Akun Anda tidak memiliki izin menghapus top up saldo deposit.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = deleteDepositTopupRecord({
        topupId,
        depositTopups,
        depositAccounts,
        cashAccounts,
        expenses,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setDepositTopups(outcome.data.depositTopups);
      setDepositAccounts(outcome.data.depositAccounts);
      setCashAccounts(outcome.data.cashAccounts);
      setExpenses(outcome.data.expenses);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Saldo Digital',
        'DELETE_DEPOSIT_TOPUP',
        `Hapus top up ${outcome.data.deletedTopup.topupNumber} (${outcome.data.deletedTopup.depositAccountName})`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_delete_deposit_topup', {
      p_topup_id: topupId,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_delete_deposit_topup') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Hapus Top Up Saldo Deposit membutuhkan SQL Migrasi 0023. Jalankan SQL Migrasi 0023 di Pengaturan → SQL Migrasi.'
          : `Gagal menghapus top up saldo deposit: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Top up saldo deposit dihapus & seluruh saldo deposit, rekening KAS, biaya admin bank, serta GL dipulihkan.',
    };
  };

  // --- TRANSFER ANTAR SALDO DIGITAL (MISAL SEABANK -> SHOPEEPAY) ---
  const submitDepositTransfer = async (
    input: DepositTransferInput
  ): Promise<MutationResult> => {
    if (!user || (!canAccessModule('pembelian') && !canAccessModule('akuntansi'))) {
      return {
        ok: false,
        message: 'Akun Anda tidak memiliki izin melakukan transfer antar saldo digital.',
      };
    }
    if (input.fromDepositAccountId === input.toDepositAccountId) {
      return {
        ok: false,
        message: 'Akun saldo digital sumber dan tujuan tidak boleh sama.',
      };
    }
    const fromDep = depositAccounts.find((d) => d.id === input.fromDepositAccountId);
    const toDep = depositAccounts.find((d) => d.id === input.toDepositAccountId);
    const amount = roundCurrency(Math.max(0, Number(input.amount) || 0));
    const adminFee = roundCurrency(Math.max(0, Number(input.adminFee) || 0));
    const totalFromOut = roundCurrency(amount + adminFee);

    if (!fromDep || !toDep) {
      return {
        ok: false,
        message: 'Pilih akun saldo digital sumber dan akun tujuan.',
      };
    }
    if (amount <= 0) {
      return { ok: false, message: 'Nominal transfer saldo harus lebih dari Rp0.' };
    }
    if (fromDep.balance < totalFromOut) {
      return {
        ok: false,
        message: `Saldo ${resolveDepositBalanceName(fromDep)} tidak mencukupi (tersedia ${formatRupiah(
          fromDep.balance
        )}, dibutuhkan ${formatRupiah(totalFromOut)}).`,
      };
    }

    const fromLabel = resolveDepositBalanceName(fromDep);
    const toLabel = resolveDepositBalanceName(toDep);
    const transferDate = input.transferDate || toJakartaYmd(new Date().toISOString());

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const trfId = makeId('dtrf');
      const trfNo = `DTRF-${transferDate.replace(/-/g, '')}-${String(
        depositTransfers.length + 1
      ).padStart(3, '0')}`;

      setDepositAccounts((prev) =>
        prev.map((d) => {
          if (d.id === fromDep.id) {
            return { ...d, balance: roundCurrency(d.balance - totalFromOut) };
          }
          if (d.id === toDep.id) {
            return { ...d, balance: roundCurrency(d.balance + amount) };
          }
          return d;
        })
      );

      setDepositTransfers((prev) => [
        {
          id: trfId,
          transferNumber: trfNo,
          transferDate,
          fromDepositAccountId: fromDep.id,
          fromDepositAccountName: fromLabel,
          toDepositAccountId: toDep.id,
          toDepositAccountName: toLabel,
          amount,
          adminFee,
          totalFromOut,
          notes: input.notes?.trim() || '',
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      const gl = buildDepositTransferJournalLines({
        idPrefix: trfId,
        fromDepositLabel: fromLabel,
        toDepositLabel: toLabel,
        amount,
        adminFee,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate: transferDate,
          referenceType: 'DEPOSIT_TRANSFER',
          referenceId: trfId,
          referenceNumber: trfNo,
          description: `Transfer Saldo Digital ${fromLabel} → ${toLabel} ${formatRupiah(amount)}${
            adminFee > 0 ? ` + Admin ${formatRupiah(adminFee)}` : ''
          }${input.notes?.trim() ? ` (${input.notes.trim()})` : ''}`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Deposit Digital',
        'DEPOSIT_TRANSFER',
        `${trfNo} · ${fromLabel} → ${toLabel} ${formatRupiah(amount)}`
      );
      return {
        ok: true,
        message: `Transfer saldo ${formatRupiah(amount)} dari ${fromLabel} ke ${toLabel} berhasil diproses.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_post_deposit_transfer', {
      p_from_deposit_account_id: fromDep.id,
      p_to_deposit_account_id: toDep.id,
      p_amount: amount,
      p_admin_fee: adminFee,
      p_notes: input.notes?.trim() || null,
      p_entry_date: transferDate,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_post_deposit_transfer') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Transfer Antar Saldo Digital membutuhkan SQL Migrasi 0019. Jalankan SQL Migrasi 0019 di Pengaturan → SQL Migrasi terlebih dahulu.'
          : `Gagal memproses transfer saldo digital: ${error.message}`,
      };
    }

    await refreshAll();
    const trfNo =
      typeof data === 'object' && data !== null && 'transfer_number' in data
        ? String((data as Record<string, unknown>).transfer_number)
        : '';
    return {
      ok: true,
      message: `Transfer saldo${trfNo ? ` ${trfNo}` : ''} ${formatRupiah(
        amount
      )} dari ${fromLabel} ke ${toLabel} berhasil disimpan.`,
    };
  };

  const updateDepositTransfer = async (
    transferId: string,
    input: DepositTransferInput
  ): Promise<MutationResult> => {
    if (!user || (!canAccessModule('pembelian') && !canAccessModule('akuntansi'))) {
      return {
        ok: false,
        message: 'Akun Anda tidak memiliki izin mengedit transfer antar saldo digital.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = updateDepositTransferRecord({
        transferId,
        fromDepositAccountId: input.fromDepositAccountId,
        toDepositAccountId: input.toDepositAccountId,
        amount: input.amount,
        adminFee: input.adminFee,
        transferDate: input.transferDate,
        notes: input.notes,
        depositAccounts,
        depositTransfers,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setDepositAccounts(outcome.data.depositAccounts);
      setDepositTransfers(outcome.data.depositTransfers);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Deposit Digital',
        'UPDATE_DEPOSIT_TRANSFER',
        `Edit ${outcome.data.updatedTransfer.transferNumber} (${outcome.data.updatedTransfer.fromDepositAccountName} → ${outcome.data.updatedTransfer.toDepositAccountName})`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_update_deposit_transfer', {
      p_transfer_id: transferId,
      p_from_deposit_account_id: input.fromDepositAccountId,
      p_to_deposit_account_id: input.toDepositAccountId,
      p_amount: roundCurrency(Math.max(0, Number(input.amount) || 0)),
      p_admin_fee: roundCurrency(Math.max(0, Number(input.adminFee) || 0)),
      p_notes: input.notes?.trim() || null,
      p_entry_date: input.transferDate || null,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_update_deposit_transfer') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Edit Transfer Antar Saldo Digital membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal memperbarui transfer saldo digital: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Transfer antar saldo digital berhasil diperbarui & saldo/GL disinkronkan.',
    };
  };

  const deleteDepositTransfer = async (transferId: string): Promise<MutationResult> => {
    if (!user || (!canAccessModule('pembelian') && !canAccessModule('akuntansi'))) {
      return {
        ok: false,
        message: 'Akun Anda tidak memiliki izin menghapus transfer antar saldo digital.',
      };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = deleteDepositTransferRecord({
        transferId,
        depositAccounts,
        depositTransfers,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setDepositAccounts(outcome.data.depositAccounts);
      setDepositTransfers(outcome.data.depositTransfers);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Deposit Digital',
        'DELETE_DEPOSIT_TRANSFER',
        `Hapus transfer saldo digital ${outcome.data.deletedTransfer.transferNumber}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_delete_deposit_transfer', {
      p_transfer_id: transferId,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_delete_deposit_transfer') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Hapus Transfer Antar Saldo Digital membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal menghapus transfer saldo digital: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Transfer antar saldo digital dihapus & seluruh saldo deposit/GL dipulihkan.',
    };
  };

  // --- MUTASI INTERNAL KAS ---
  const submitInternalTransfer = async (input: InternalTransferInput): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return { ok: false, message: 'Akun Anda tidak memiliki izin melakukan mutasi kas.' };
    }
    if (input.fromCashAccountId === input.toCashAccountId) {
      return { ok: false, message: 'Rekening sumber dan rekening tujuan tidak boleh sama.' };
    }
    const fromAcc = cashAccounts.find((c) => c.id === input.fromCashAccountId);
    const toAcc = cashAccounts.find((c) => c.id === input.toCashAccountId);
    const amount = roundCurrency(Math.max(0, Number(input.amount) || 0));

    if (!fromAcc || !toAcc) {
      return { ok: false, message: 'Pilih rekening sumber dan rekening tujuan.' };
    }
    if (amount <= 0) {
      return { ok: false, message: 'Nominal mutasi harus lebih dari Rp0.' };
    }
    if (fromAcc.balance < amount) {
      return {
        ok: false,
        message: `Saldo ${fromAcc.name} tidak mencukupi untuk mutasi Rp${amount.toLocaleString('id-ID')}.`,
      };
    }

    const entryDate =
      input.entryDate && /^\d{4}-\d{2}-\d{2}$/.test(input.entryDate)
        ? input.entryDate
        : toJakartaYmd(new Date().toISOString());

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const refId = makeId('trf');
      const refNo = `TRF-${entryDate.replace(/-/g, '')}-${String(journalEntries.length + 1).padStart(3, '0')}`;

      setCashAccounts((prev) =>
        prev.map((c) => {
          if (c.id === fromAcc.id) return { ...c, balance: roundCurrency(c.balance - amount) };
          if (c.id === toAcc.id) return { ...c, balance: roundCurrency(c.balance + amount) };
          return c;
        })
      );

      const gl = buildInternalTransferJournalLines({
        idPrefix: refId,
        amount,
        fromCashAccount: fromAcc,
        toCashAccount: toAcc,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate,
          referenceType: 'INTERNAL_TRANSFER',
          referenceId: refId,
          referenceNumber: refNo,
          description: `Mutasi Internal: ${fromAcc.name} → ${toAcc.name}${input.notes ? ` (${input.notes.trim()})` : ''}`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Akuntansi',
        'INTERNAL_TRANSFER',
        `Mutasi ${fromAcc.name} → ${toAcc.name} sebesar Rp${amount.toLocaleString('id-ID')}`
      );
      return {
        ok: true,
        message: `Mutasi Rp${amount.toLocaleString('id-ID')} dari ${fromAcc.name} ke ${toAcc.name} berhasil dicatat.`,
      };
    }

    const transferPayload: Record<string, unknown> = {
      p_from_cash_account_id: fromAcc.id,
      p_to_cash_account_id: toAcc.id,
      p_amount: amount,
      p_notes: input.notes?.trim() || null,
    };
    if ((Number(schemaVersion ?? '0') || 0) >= 20) {
      transferPayload.p_entry_date = entryDate;
    }

    const { error } = await supabaseClient.rpc('emura_post_internal_transfer', transferPayload);
    if (error) {
      return { ok: false, message: `Gagal mencatat mutasi kas: ${error.message}` };
    }
    await refreshAll();
    return {
      ok: true,
      message: `Mutasi Rp${amount.toLocaleString('id-ID')} dari ${fromAcc.name} ke ${toAcc.name} berhasil disimpan.`,
    };
  };

  const updateInternalTransfer = async (
    journalId: string,
    input: InternalTransferInput
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return { ok: false, message: 'Akun Anda tidak memiliki izin mengedit mutasi kas.' };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = updateInternalCashTransfer({
        journalId,
        fromCashAccountId: input.fromCashAccountId,
        toCashAccountId: input.toCashAccountId,
        amount: input.amount,
        entryDate: input.entryDate,
        notes: input.notes,
        cashAccounts,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setCashAccounts(outcome.data.cashAccounts);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Akuntansi',
        'UPDATE_INTERNAL_TRANSFER',
        `Edit ${outcome.data.updatedJournal.referenceNumber}: ${outcome.data.updatedJournal.description}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_update_internal_transfer', {
      p_journal_id: journalId,
      p_from_cash_account_id: input.fromCashAccountId,
      p_to_cash_account_id: input.toCashAccountId,
      p_amount: roundCurrency(Math.max(0, Number(input.amount) || 0)),
      p_notes: input.notes?.trim() || null,
      p_entry_date: input.entryDate || null,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_update_internal_transfer') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Edit Mutasi Internal KAS membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal memperbarui mutasi internal KAS: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Mutasi internal KAS berhasil diperbarui & saldo rekening/GL disinkronkan.',
    };
  };

  const deleteInternalTransfer = async (journalId: string): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return { ok: false, message: 'Akun Anda tidak memiliki izin menghapus mutasi kas.' };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = deleteInternalCashTransfer({
        journalId,
        cashAccounts,
        journalEntries,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setCashAccounts(outcome.data.cashAccounts);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Akuntansi',
        'DELETE_INTERNAL_TRANSFER',
        `Hapus mutasi internal ${outcome.data.deletedJournal.referenceNumber}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_delete_internal_transfer', {
      p_journal_id: journalId,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_delete_internal_transfer') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Hapus Mutasi Internal KAS membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal menghapus mutasi internal KAS: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Mutasi internal KAS dihapus & saldo rekening/GL dipulihkan.',
    };
  };

  // --- KATEGORI BIAYA CUSTOM & CATAT BIAYA OPERASIONAL / PRIVE / MODAL ---
  const addCustomExpenseCategory = async (
    input: CustomExpenseCategoryInput
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return {
        ok: false,
        message: 'Akses ditolak: akun Anda tidak memiliki izin menambah kategori biaya.',
      };
    }
    const cleanCode = makeCode(input.code, 'BY').slice(0, 24);
    const cleanName = input.name.trim();
    const cleanAcc = input.accountCode.trim() || '6109';
    if (!cleanName) {
      return { ok: false, message: 'Nama kategori biaya custom wajib diisi.' };
    }

    if (isDemoMode || !supabaseClient) {
      const existing = customExpenseCategories.find((c) => c.code === cleanCode);
      if (existing) {
        setCustomExpenseCategories((prev) =>
          prev.map((c) =>
            c.id === existing.id ? { ...c, name: cleanName, accountCode: cleanAcc, isActive: true } : c
          )
        );
      } else {
        setCustomExpenseCategories((prev) => [
          ...prev,
          {
            id: makeId('cexp'),
            code: cleanCode,
            name: cleanName,
            accountCode: cleanAcc,
            isActive: true,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      appendLocalAudit('Akuntansi', 'CREATE_CUSTOM_EXPENSE_CATEGORY', `${cleanCode} · ${cleanName}`);
      return { ok: true, message: `Kategori biaya "${cleanName}" (${cleanAcc}) berhasil disimpan.` };
    }

    const { error } = await supabaseClient.rpc('emura_upsert_custom_expense_category', {
      p_code: cleanCode,
      p_name: cleanName,
      p_account_code: cleanAcc,
    });
    if (error) {
      return { ok: false, message: `Gagal menyimpan kategori biaya custom: ${error.message}` };
    }
    await refreshAll();
    return { ok: true, message: `Kategori biaya "${cleanName}" berhasil disimpan ke Supabase.` };
  };

  const submitExpense = async (input: ExpenseInput): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return { ok: false, message: 'Hanya akun dengan akses Akuntansi yang dapat mencatat biaya/modal.' };
    }
    const cashAcc = cashAccounts.find((c) => c.id === input.cashAccountId);
    const amount = roundCurrency(Math.max(0, Number(input.amount) || 0));
    const desc = input.description.trim();
    const customCat =
      input.entryType === 'CUSTOM' && input.customCategoryId
        ? customExpenseCategories.find((c) => c.id === input.customCategoryId)
        : undefined;

    if (!cashAcc) return { ok: false, message: 'Pilih rekening KAS terkait.' };
    if (!desc) return { ok: false, message: 'Keterangan transaksi wajib diisi.' };
    if (input.entryType === 'CUSTOM' && !customCat) {
      return { ok: false, message: 'Pilih kategori biaya custom terlebih dahulu.' };
    }
    if (amount <= 0) return { ok: false, message: 'Nominal transaksi harus lebih dari Rp0.' };
    if (input.entryType !== 'MODAL' && cashAcc.balance < amount) {
      return {
        ok: false,
        message: `Saldo ${cashAcc.name} tidak mencukupi untuk pengeluaran Rp${amount.toLocaleString('id-ID')}.`,
      };
    }

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const entryDate = input.entryDate || nowIso.slice(0, 10);
      const expId = makeId('exp');
      const codePrefix =
        input.entryType === 'MODAL'
          ? 'MDL'
          : input.entryType === 'PRIVE'
          ? 'PRV'
          : input.entryType === 'CUSTOM'
          ? 'BYC'
          : 'BOP';
      const expCode = `${codePrefix}-${entryDate.replace(/-/g, '')}-${String(expenses.length + 1).padStart(3, '0')}`;

      setCashAccounts((prev) =>
        prev.map((c) =>
          c.id === cashAcc.id
            ? {
                ...c,
                balance: roundCurrency(
                  input.entryType === 'MODAL' ? c.balance + amount : c.balance - amount
                ),
              }
            : c
        )
      );

      setExpenses((prev) => [
        {
          id: expId,
          expenseCode: expCode,
          entryType: input.entryType,
          customCategoryId: customCat?.id ?? null,
          customCategoryName: customCat?.name,
          accountCode: customCat?.accountCode,
          description: desc,
          cashAccountId: cashAcc.id,
          cashAccountName: cashAcc.name,
          amount,
          entryDate,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      const gl = buildExpenseOrCapitalJournalLines({
        idPrefix: expId,
        entryType: input.entryType,
        description: desc,
        amount,
        cashAccount: cashAcc,
        customAccountCode: customCat?.accountCode,
        customCategoryName: customCat?.name,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate,
          referenceType: input.entryType === 'MODAL' || input.entryType === 'PRIVE' ? 'CAPITAL' : 'EXPENSE',
          referenceId: expId,
          referenceNumber: expCode,
          description: `${customCat ? customCat.name : input.entryType}: ${desc} (${cashAcc.name})`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit('Akuntansi', `RECORD_${input.entryType}`, `${expCode} · ${desc} · Rp${amount.toLocaleString('id-ID')}`);
      return {
        ok: true,
        message: `Catatan ${expCode} (${desc}) berhasil disimpan dan dijurnal ke GL.`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_post_expense', {
      p_entry_type: input.entryType,
      p_description: desc,
      p_cash_account_id: cashAcc.id,
      p_amount: amount,
      p_entry_date: input.entryDate,
      p_custom_category_id: customCat?.id ?? null,
    });
    if (error) {
      const needs0019 =
        error.message.includes('v_cat') ||
        error.message.includes('is not assigned yet') ||
        error.message.includes('emura_post_expense');
      return {
        ok: false,
        message: needs0019
          ? `Gagal mencatat transaksi kas (${error.message}). Jalankan SQL Migrasi 0019 di Pengaturan → SQL Migrasi untuk memperbaiki fungsi pencatatan Setoran Modal & Biaya.`
          : `Gagal mencatat transaksi kas: ${error.message}`,
      };
    }
    await refreshAll();
    return { ok: true, message: `Catatan ${desc} berhasil disimpan ke Supabase dan dijurnal ke GL.` };
  };

  const updateExpense = async (expenseId: string, input: ExpenseInput): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return { ok: false, message: 'Hanya akun dengan akses Akuntansi yang dapat mengedit biaya/modal.' };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = updateExpenseRecord({
        expenseId,
        entryType: input.entryType,
        customCategoryId: input.customCategoryId,
        description: input.description,
        cashAccountId: input.cashAccountId,
        amount: input.amount,
        entryDate: input.entryDate,
        expenses,
        cashAccounts,
        customExpenseCategories,
        journalEntries,
        depositTopups,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setCashAccounts(outcome.data.cashAccounts);
      setExpenses(outcome.data.expenses);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Akuntansi',
        `UPDATE_${input.entryType}`,
        `Edit ${outcome.data.updatedExpense.expenseCode} · ${outcome.data.updatedExpense.description} Rp${outcome.data.updatedExpense.amount.toLocaleString('id-ID')}`
      );
      return { ok: true, message: outcome.message };
    }

    const customCat =
      input.entryType === 'CUSTOM' && input.customCategoryId
        ? customExpenseCategories.find((c) => c.id === input.customCategoryId)
        : undefined;

    const { error } = await supabaseClient.rpc('emura_update_expense', {
      p_expense_id: expenseId,
      p_entry_type: input.entryType,
      p_description: input.description.trim(),
      p_cash_account_id: input.cashAccountId,
      p_amount: roundCurrency(Math.max(0, Number(input.amount) || 0)),
      p_entry_date: input.entryDate,
      p_custom_category_id: customCat?.id ?? null,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_update_expense') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Edit Biaya & Modal membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal memperbarui biaya/modal: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Catatan biaya/modal berhasil diperbarui & saldo KAS/GL/Laba-Rugi/Neraca disesuaikan.',
    };
  };

  const deleteExpense = async (expenseId: string): Promise<MutationResult> => {
    if (!user || !canAccessModule('akuntansi')) {
      return { ok: false, message: 'Hanya akun dengan akses Akuntansi yang dapat menghapus biaya/modal.' };
    }

    if (isDemoMode || !supabaseClient) {
      const outcome = deleteExpenseRecord({
        expenseId,
        expenses,
        cashAccounts,
        journalEntries,
        depositTopups,
      });
      if (!outcome.ok || !outcome.data) {
        return { ok: false, message: outcome.message };
      }

      setCashAccounts(outcome.data.cashAccounts);
      setExpenses(outcome.data.expenses);
      setJournalEntries(outcome.data.journalEntries);
      appendLocalAudit(
        'Akuntansi',
        'DELETE_EXPENSE',
        `Hapus ${outcome.data.deletedExpense.expenseCode} (${outcome.data.deletedExpense.entryType}) Rp${outcome.data.deletedExpense.amount.toLocaleString('id-ID')}`
      );
      return { ok: true, message: outcome.message };
    }

    const { error } = await supabaseClient.rpc('emura_delete_expense', {
      p_expense_id: expenseId,
    });
    if (error) {
      const missingRpc =
        error.message.includes('emura_delete_expense') ||
        error.message.includes('PGRST202') ||
        error.message.includes('Could not find the function');
      return {
        ok: false,
        message: missingRpc
          ? 'Fitur Hapus Biaya & Modal membutuhkan SQL Migrasi 0020. Jalankan SQL Migrasi 0020 di Pengaturan → SQL Migrasi.'
          : `Gagal menghapus catatan biaya/modal: ${error.message}`,
      };
    }

    await refreshAll();
    return {
      ok: true,
      message: 'Catatan biaya/modal dihapus & seluruh integrasi KAS/GL/Laba-Rugi/Neraca dipulihkan.',
    };
  };

  // --- TERIMA PEMBAYARAN PIUTANG PELANGGAN (AR) ---
  const submitCustomerPayment = async (input: CustomerPaymentInput): Promise<MutationResult> => {
    if (!user || (!canAccessModule('pelanggan') && !canAccessModule('akuntansi'))) {
      return { ok: false, message: 'Akses ditolak untuk menerima pembayaran piutang pelanggan.' };
    }
    const customer = customers.find((c) => c.id === input.customerId);
    const cashAcc = cashAccounts.find((c) => c.id === input.cashAccountId);
    const amount = roundCurrency(Math.max(0, Number(input.amount) || 0));

    if (!customer) return { ok: false, message: 'Pilih pelanggan terlebih dahulu.' };
    if (!cashAcc) return { ok: false, message: 'Pilih rekening KAS penerima dana.' };
    if (amount <= 0) return { ok: false, message: 'Nominal pembayaran harus lebih dari Rp0.' };
    if (amount > customer.receivableBalance) {
      return {
        ok: false,
        message: `Nominal melebihi sisa piutang ${customer.name} (Rp${customer.receivableBalance.toLocaleString('id-ID')}).`,
      };
    }

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const payDate = input.paymentDate || nowIso.slice(0, 10);
      const payId = makeId('arp');
      const payNo = `AR-${payDate.replace(/-/g, '')}-${String(customerPayments.length + 1).padStart(3, '0')}`;
      const pointsEarned = Math.floor(amount / 10_000);

      setCashAccounts((prev) =>
        prev.map((c) =>
          c.id === cashAcc.id ? { ...c, balance: roundCurrency(c.balance + amount) } : c
        )
      );
      setCustomers((prev) =>
        prev.map((c) =>
          c.id === customer.id
            ? {
                ...c,
                totalPaid: roundCurrency(c.totalPaid + amount),
                receivableBalance: roundCurrency(Math.max(0, c.receivableBalance - amount)),
                pointsBalance: c.pointsBalance + pointsEarned,
              }
            : c
        )
      );

      setCustomerPayments((prev) => [
        {
          id: payId,
          paymentNumber: payNo,
          paymentDate: payDate,
          customerId: customer.id,
          customerName: customer.name,
          cashAccountId: cashAcc.id,
          cashAccountName: cashAcc.name,
          amount,
          pointsEarned,
          notes: input.notes?.trim() || '',
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      const gl = buildCustomerPaymentJournalLines({
        idPrefix: payId,
        amount,
        customerName: customer.name,
        cashAccount: cashAcc,
      });

      setJournalEntries((prev) => [
        {
          id: makeId('je'),
          entryDate: payDate,
          referenceType: 'AR_PAYMENT',
          referenceId: payId,
          referenceNumber: payNo,
          description: `Terima Piutang ${customer.name} via ${cashAcc.name}`,
          totalDebit: gl.totalDebit,
          totalCredit: gl.totalCredit,
          lines: gl.lines,
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Pelanggan',
        'RECEIVE_AR_PAYMENT',
        `${payNo} · ${customer.name} · Rp${amount.toLocaleString('id-ID')} (+${pointsEarned} poin)`
      );
      return {
        ok: true,
        message: `Pembayaran piutang ${payNo} dari ${customer.name} berhasil dicatat (+${pointsEarned} poin).`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_post_customer_payment', {
      p_customer_id: customer.id,
      p_cash_account_id: cashAcc.id,
      p_amount: amount,
      p_payment_date: input.paymentDate || new Date().toISOString().slice(0, 10),
      p_notes: input.notes?.trim() || null,
    });
    if (error) {
      return { ok: false, message: `Gagal mencatat pelunasan piutang: ${error.message}` };
    }
    const payNo =
      typeof data === 'object' && data !== null && 'payment_number' in data
        ? String((data as Record<string, unknown>).payment_number)
        : 'AR';
    await refreshAll();
    return { ok: true, message: `Pembayaran piutang ${payNo} berhasil disimpan ke Supabase.` };
  };

  // --- TUKAR POIN REWARD PELANGGAN (DISKON BELANJA & HADIAH BARANG) ---
  const redeemCustomerReward = async (input: RewardRedemptionInput): Promise<MutationResult> => {
    if (!user || !canAccessModule('pelanggan')) {
      return { ok: false, message: 'Akses ditolak untuk menukar poin reward pelanggan.' };
    }
    const customer = customers.find((c) => c.id === input.customerId);
    if (!customer) return { ok: false, message: 'Pilih pelanggan terlebih dahulu.' };
    const pts = Math.floor(Number(input.pointsUsed) || 0);
    if (pts <= 0) return { ok: false, message: 'Jumlah poin ditukar harus lebih dari 0.' };
    if (customer.pointsBalance < pts) {
      return {
        ok: false,
        message: `Saldo poin ${customer.name} tidak mencukupi (tersedia ${customer.pointsBalance}, diminta ${pts}).`,
      };
    }

    let prizeProduct: ProductItem | undefined;
    const prizeQty = Math.floor(Number(input.qty) || 0);
    let discountAmount = roundCurrency(Math.max(0, Number(input.discountAmount) || 0));

    if (input.rewardType === 'HADIAH_BARANG') {
      prizeProduct = input.productId
        ? products.find((p) => p.id === input.productId && p.productType === 'FISIK')
        : undefined;
      if (!prizeProduct || prizeQty <= 0) {
        return { ok: false, message: 'Pilih barang hadiah fisik dan qty > 0.' };
      }
      const stocks = resolveProductStocks(prizeProduct);
      if (stocks.stockToko < prizeQty) {
        return {
          ok: false,
          message: `Hadiah barang hanya boleh diambil dari Stok Toko. Stok Toko ${prizeProduct.name} tersisa ${stocks.stockToko}${
            stocks.stockGudang > 0
              ? ` (Gudang: ${stocks.stockGudang} — lakukan Mutasi Gudang → Toko terlebih dahulu).`
              : '.'
          }`,
        };
      }
      discountAmount = roundCurrency(prizeProduct.purchasePrice * prizeQty);
    } else if (discountAmount <= 0) {
      return { ok: false, message: 'Nominal voucher potongan belanja harus lebih dari Rp0.' };
    }

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      const todayYmd = nowIso.slice(0, 10);
      const redId = makeId('rwd');
      const redNo = `RWD-${todayYmd.replace(/-/g, '')}-${String(rewardRedemptions.length + 1).padStart(3, '0')}`;
      const voucherCode =
        input.rewardType === 'DISKON_TAGIHAN'
          ? `VCR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
          : undefined;

      setCustomers((prev) =>
        prev.map((c) =>
          c.id === customer.id ? { ...c, pointsBalance: Math.max(0, c.pointsBalance - pts) } : c
        )
      );

      if (input.rewardType === 'HADIAH_BARANG' && prizeProduct) {
        setProducts((prev) =>
          prev.map((p) => {
            if (p.id !== prizeProduct!.id) return p;
            const stocks = resolveProductStocks(p);
            const nextToko = Math.max(0, stocks.stockToko - prizeQty);
            return {
              ...p,
              stockToko: nextToko,
              stockQty: roundCurrency(stocks.stockGudang + nextToko),
            };
          })
        );

        if (discountAmount > 0) {
          const gl = buildRewardRedemptionJournalLines({
            idPrefix: redId,
            rewardType: 'HADIAH_BARANG',
            customerName: customer.name,
            amount: discountAmount,
            itemName: prizeProduct.name,
          });
          setJournalEntries((prev) => [
            {
              id: makeId('je'),
              entryDate: todayYmd,
              referenceType: 'REWARD_REDEMPTION',
              referenceId: redId,
              referenceNumber: redNo,
              description: `Tukar Poin Hadiah ${prizeProduct!.name} (${customer.name})`,
              totalDebit: gl.totalDebit,
              totalCredit: gl.totalCredit,
              lines: gl.lines,
              createdBy: user.fullName,
              createdAt: nowIso,
            },
            ...prev,
          ]);
        }
      }

      setRewardRedemptions((prev) => [
        {
          id: redId,
          redemptionNumber: redNo,
          redemptionDate: todayYmd,
          customerId: customer.id,
          customerName: customer.name,
          rewardType: input.rewardType,
          pointsUsed: pts,
          discountAmount,
          voucherCode,
          productId: prizeProduct?.id ?? null,
          productSku: prizeProduct?.sku,
          productName: prizeProduct?.name,
          qty: input.rewardType === 'HADIAH_BARANG' ? prizeQty : 0,
          isUsed: input.rewardType === 'HADIAH_BARANG',
          notes: input.notes?.trim() || '',
          createdBy: user.fullName,
          createdAt: nowIso,
        },
        ...prev,
      ]);

      appendLocalAudit(
        'Pelanggan',
        'REDEEM_REWARD',
        `${redNo} · ${customer.name} · ${pts} poin (${input.rewardType})`
      );
      return {
        ok: true,
        message:
          input.rewardType === 'DISKON_TAGIHAN'
            ? `Voucher ${voucherCode} senilai Rp${discountAmount.toLocaleString('id-ID')} siap dipakai di Kasir POS.`
            : `Hadiah ${prizeProduct?.name} (${prizeQty}x) berhasil diserahkan dan memotong Stok Toko.`,
      };
    }

    const { data, error } = await supabaseClient.rpc('emura_redeem_customer_reward', {
      p_customer_id: customer.id,
      p_reward_type: input.rewardType,
      p_points_used: pts,
      p_discount_amount: discountAmount,
      p_product_id: prizeProduct?.id ?? null,
      p_qty: prizeQty,
      p_notes: input.notes?.trim() || null,
    });
    if (error) {
      return { ok: false, message: `Gagal menukar poin reward: ${error.message}` };
    }
    const vcr =
      typeof data === 'object' && data !== null && 'voucher_code' in data
        ? (data as Record<string, unknown>).voucher_code
        : null;
    await refreshAll();
    return {
      ok: true,
      message: vcr
        ? `Voucher diskon ${String(vcr)} berhasil diterbitkan untuk transaksi POS.`
        : 'Penukaran poin hadiah barang berhasil disimpan.',
    };
  };

  // --- IMPOR DATA MASSAL (.XLSX / .CSV) ---
  const importMasterBatch = async (
    result: ParsedImportResult,
    options?: { updateExisting?: boolean }
  ): Promise<MutationResult> => {
    if (!user || !canAccessModule('master')) {
      return { ok: false, message: 'Akses ditolak untuk impor master data.' };
    }
    if (result.records.length === 0) {
      return { ok: false, message: 'Tidak ada baris valid untuk diimpor.' };
    }

    const updateExisting = Boolean(options?.updateExisting);
    const useDemo = isDemoMode || !supabaseClient || !user.tenantId;
    let imported = 0;
    let updated = 0;
    let skipped = 0;
    let firstError: string | null = null;

    const recordError = (msg: string) => {
      if (!firstError) firstError = msg;
      skipped += 1;
    };

    if (result.entity === 'barang') {
      const existingBySku = new Map(products.map((p) => [p.sku.toUpperCase(), p]));
      const createdList: ProductItem[] = [];
      const updatedMap = new Map<string, ProductItem>();
      const newCategories: ProductCategoryRecord[] = [];
      const categoryIdCache = new Map<string, string | null>();
      const unitIdCache = new Map<string, string | null>();
      const brandIdCache = new Map<string, string | null>();
      const supplierIdCache = new Map<string, string | null>();
      const storeId = useDemo ? null : await resolveDefaultStoreId();

      if (!useDemo && !storeId) {
        return { ok: false, message: 'Toko aktif tidak ditemukan untuk menyimpan impor barang.' };
      }

      for (const rec of result.records) {
        const sku = rec.sku.trim().toUpperCase();
        const existing = existingBySku.get(sku);
        if (existing && !updateExisting) {
          skipped += 1;
          continue;
        }

        const allCats = [...productCategories, ...newCategories];
        const matchedCat = findCanonicalCategory(
          allCats,
          rec.categoryCode,
          rec.categoryName,
          rec.productType
        );
        const catCode =
          matchedCat?.code ??
          (normalizeCategoryCode(rec.categoryCode) ||
            (rec.productType === 'SALDO_DIGITAL' ? 'SLD' : 'UMM'));
        const catName = matchedCat?.name ?? (rec.categoryName.trim() || catCode);
        const recJenis = rec.jenisProduk?.trim() || undefined;

        if (!matchedCat && useDemo) {
          newCategories.push({
            id: makeId('cat'),
            code: catCode,
            name: catName,
            jenisProduk: recJenis,
            productType: rec.productType,
            lifecycleType: resolveProductLifecycleType(catCode, catName, rec.productType),
            isActive: true,
          });
        }
        if (recJenis && useDemo) {
          registerLocalProductKind(recJenis, rec.productType);
        }

        const matchedDeposit =
          rec.productType === 'SALDO_DIGITAL'
            ? (rec.depositAccountName
                ? depositAccounts.find(
                    (d) =>
                      d.code.toUpperCase() === rec.depositAccountName?.trim().toUpperCase() ||
                      d.accountName.toLowerCase() === rec.depositAccountName?.trim().toLowerCase() ||
                      d.provider.toLowerCase() === rec.depositAccountName?.trim().toLowerCase()
                  )
                : undefined) ?? depositAccounts.find((d) => d.isActive !== false)
            : undefined;

        const computedStocks = resolveProductStocks({
          productType: rec.productType,
          stockQty: rec.stockQty,
          stockGudang: rec.stockGudang,
          stockToko: rec.stockToko,
        });

        if (useDemo) {
          if (existing) {
            const nextProd: ProductItem = {
              ...existing,
              ...rec,
              id: existing.id,
              sku,
              jenisProduk: recJenis,
              categoryCode: catCode,
              categoryName: catName,
              depositAccountId:
                rec.productType === 'SALDO_DIGITAL'
                  ? matchedDeposit?.id ?? existing.depositAccountId ?? null
                  : null,
              depositAccountName:
                rec.productType === 'SALDO_DIGITAL'
                  ? matchedDeposit?.accountName ?? existing.depositAccountName
                  : undefined,
              stockGudang: computedStocks.stockGudang,
              stockToko: computedStocks.stockToko,
              stockQty: computedStocks.stockTotal,
            };
            existingBySku.set(sku, nextProd);
            updatedMap.set(existing.id, nextProd);
            updated += 1;
          } else {
            const nextProd: ProductItem = {
              id: makeId('prd'),
              ...rec,
              sku,
              jenisProduk: recJenis,
              categoryCode: catCode,
              categoryName: catName,
              depositAccountId: matchedDeposit?.id ?? null,
              depositAccountName: matchedDeposit?.accountName,
              stockGudang: computedStocks.stockGudang,
              stockToko: computedStocks.stockToko,
              stockQty: computedStocks.stockTotal,
              soldQty: 0,
              soldRevenue: 0,
            };
            existingBySku.set(sku, nextProd);
            createdList.push(nextProd);
            imported += 1;
          }
          continue;
        }

        // Supabase fast cached path (tanpa refreshAll per baris)
        const tenantId = user.tenantId!;
        const catKey = `${catCode}::${catName}`;
        let categoryId = categoryIdCache.get(catKey);
        if (categoryId === undefined) {
          categoryId = await ensureCategoryId(tenantId, catCode, catName, rec.productType, recJenis);
          categoryIdCache.set(catKey, categoryId);
        }

        const unitKey = (rec.unitName || 'PCS').trim().toUpperCase();
        let uomId = unitIdCache.get(unitKey);
        if (uomId === undefined) {
          uomId = await ensureUnitId(tenantId, rec.unitName || 'PCS');
          unitIdCache.set(unitKey, uomId);
        }

        const brandKey = (rec.brandName || '').trim().toUpperCase();
        let brandId: string | null = null;
        if (brandKey && brandKey !== '-') {
          const cached = brandIdCache.get(brandKey);
          if (cached !== undefined) {
            brandId = cached;
          } else {
            brandId = await ensureBrandId(tenantId, rec.brandName);
            brandIdCache.set(brandKey, brandId);
          }
        }

        const supKey = (rec.supplierName || '').trim().toUpperCase();
        let supplierId: string | null = null;
        if (supKey && supKey !== '-') {
          const cached = supplierIdCache.get(supKey);
          if (cached !== undefined) {
            supplierId = cached;
          } else {
            supplierId = await ensureSupplierId(tenantId, rec.supplierName);
            supplierIdCache.set(supKey, supplierId);
          }
        }

        if (!categoryId || !uomId) {
          recordError(`SKU ${sku}: referensi kategori/satuan tidak tersedia.`);
          continue;
        }

        if (recJenis) {
          await supabaseClient!
            .from('product_kinds')
            .upsert(
              {
                tenant_id: tenantId,
                name: recJenis,
                stock_mode: rec.productType,
                is_active: true,
                created_by: user.id,
              },
              { onConflict: 'tenant_id,name', ignoreDuplicates: true }
            )
            .then(() => undefined, () => undefined);
        }

        const cleanExpiry = rec.productType === 'SALDO_DIGITAL' ? null : rec.expiryDate || null;
        const cleanWarranty =
          rec.productType === 'SALDO_DIGITAL' ? 0 : rec.warrantyMonths ?? 0;

        if (existing) {
          const updatePayload = {
            barcode: rec.barcode.trim() || null,
            item_name: rec.name.trim(),
            jenis_produk: recJenis ?? null,
            product_type: rec.productType,
            category_id: categoryId,
            deposit_account_id:
              rec.productType === 'SALDO_DIGITAL' ? matchedDeposit?.id ?? existing.depositAccountId ?? null : null,
            brand_id: brandId,
            supplier_id: supplierId,
            uom_id: uomId,
            purchase_price: rec.purchasePrice,
            selling_price: rec.sellingPrice,
            stock_gudang: computedStocks.stockGudang,
            stock_toko: computedStocks.stockToko,
            stock_qty: computedStocks.stockTotal,
            minimum_stock: rec.minimumStock,
            rack_location: rec.rackLocation.trim() || null,
            expiry_date: cleanExpiry,
            warranty_months: cleanWarranty,
            is_active: rec.isActive,
            updated_by: user.id,
            updated_at: new Date().toISOString(),
          };
          let { error } = await supabaseClient!
            .from('products')
            .update(updatePayload)
            .eq('item_id', existing.id);

          if (
            error &&
            (error.message.includes('expiry_date') ||
              error.message.includes('warranty_months') ||
              error.message.includes('stock_gudang') ||
              error.message.includes('stock_toko') ||
              error.message.includes('deposit_account_id') ||
              error.message.includes('jenis_produk'))
          ) {
            const {
              expiry_date: _e,
              warranty_months: _w,
              stock_gudang: _sg,
              stock_toko: _st,
              deposit_account_id: _da,
              jenis_produk: _jp,
              ...legacyUpdate
            } = updatePayload;
            ({ error } = await supabaseClient!
              .from('products')
              .update(legacyUpdate)
              .eq('item_id', existing.id));
          }
          if (error) recordError(`SKU ${sku}: ${error.message}`);
          else updated += 1;
        } else {
          const insertPayload = {
            tenant_id: tenantId,
            store_id: storeId!,
            sku,
            barcode: rec.barcode.trim() || null,
            item_name: rec.name.trim(),
            jenis_produk: recJenis ?? null,
            product_type: rec.productType,
            category_id: categoryId,
            deposit_account_id:
              rec.productType === 'SALDO_DIGITAL' ? matchedDeposit?.id ?? null : null,
            brand_id: brandId,
            supplier_id: supplierId,
            uom_id: uomId,
            purchase_price: rec.purchasePrice,
            selling_price: rec.sellingPrice,
            stock_gudang: computedStocks.stockGudang,
            stock_toko: computedStocks.stockToko,
            stock_qty: computedStocks.stockTotal,
            minimum_stock: rec.minimumStock,
            rack_location: rec.rackLocation.trim() || null,
            expiry_date: cleanExpiry,
            warranty_months: cleanWarranty,
            is_active: rec.isActive,
            updated_by: user.id,
          };

          let { data, error } = await supabaseClient!
            .from('products')
            .insert(insertPayload)
            .select('item_id')
            .single();

          if (
            error &&
            (error.message.includes('expiry_date') ||
              error.message.includes('warranty_months') ||
              error.message.includes('stock_gudang') ||
              error.message.includes('stock_toko') ||
              error.message.includes('deposit_account_id') ||
              error.message.includes('jenis_produk'))
          ) {
            const {
              expiry_date: _e,
              warranty_months: _w,
              stock_gudang: _sg,
              stock_toko: _st,
              deposit_account_id: _da,
              jenis_produk: _jp,
              ...legacyInsert
            } = insertPayload;
            ({ data, error } = await supabaseClient!
              .from('products')
              .insert(legacyInsert)
              .select('item_id')
              .single());
          }
          if (error || !data) recordError(`SKU ${sku}: ${error?.message ?? 'gagal simpan'}`);
          else {
            existingBySku.set(sku, {
              ...rec,
              id: data.item_id,
              sku,
              stockGudang: computedStocks.stockGudang,
              stockToko: computedStocks.stockToko,
              stockQty: computedStocks.stockTotal,
              soldQty: 0,
              soldRevenue: 0,
            });
            imported += 1;
          }
        }
      }

      if (newCategories.length > 0) {
        setProductCategories((prev) => [...prev, ...newCategories]);
      }
      if (createdList.length > 0 || updatedMap.size > 0) {
        setProducts((prev) => [
          ...createdList,
          ...prev.map((p) => updatedMap.get(p.id) ?? p),
        ]);
      }
    } else if (result.entity === 'deposit') {
      const existingByCode = new Map(depositAccounts.map((d) => [d.code.toUpperCase(), d]));
      const createdList: DepositAccount[] = [];
      const updatedMap = new Map<string, DepositAccount>();

      for (const rec of result.records) {
        const code = rec.code.trim().toUpperCase();
        const existing = existingByCode.get(code);
        if (existing && !updateExisting) {
          skipped += 1;
          continue;
        }
        if (useDemo) {
          if (existing) {
            const nextDep: DepositAccount = { ...existing, ...rec, id: existing.id, code };
            existingByCode.set(code, nextDep);
            updatedMap.set(existing.id, nextDep);
            updated += 1;
          } else {
            const nextDep: DepositAccount = { id: makeId('dep'), ...rec, code };
            existingByCode.set(code, nextDep);
            createdList.push(nextDep);
            imported += 1;
          }
          continue;
        }

        if (existing) {
          const { error } = await supabaseClient!
            .from('deposit_accounts')
            .update({
              provider_name: rec.provider.trim() || rec.accountName.trim(),
              account_name: rec.accountName.trim(),
              current_balance: rec.balance,
              is_active: rec.isActive ?? true,
            })
            .eq('id', existing.id);
          if (error) recordError(`${code}: ${error.message}`);
          else updated += 1;
        } else {
          const { data, error } = await supabaseClient!
            .from('deposit_accounts')
            .insert({
              tenant_id: user.tenantId,
              code,
              provider_name: rec.provider.trim() || rec.accountName.trim(),
              account_name: rec.accountName.trim(),
              current_balance: rec.balance,
              is_active: rec.isActive ?? true,
            })
            .select('id')
            .single();
          if (error || !data) recordError(`${code}: ${error?.message ?? 'gagal simpan'}`);
          else {
            existingByCode.set(code, { id: data.id, ...rec, code });
            imported += 1;
          }
        }
      }
      if (createdList.length > 0 || updatedMap.size > 0) {
        setDepositAccounts((prev) => [
          ...createdList,
          ...prev.map((d) => updatedMap.get(d.id) ?? d),
        ]);
      }
    } else if (result.entity === 'kas') {
      const existingByCode = new Map(cashAccounts.map((c) => [c.code.toUpperCase(), c]));
      const createdList: CashAccount[] = [];
      const updatedMap = new Map<string, CashAccount>();

      for (const rec of result.records) {
        const code = rec.code.trim().toUpperCase();
        const existing = existingByCode.get(code);
        if (existing && !updateExisting) {
          skipped += 1;
          continue;
        }
        if (useDemo) {
          if (existing) {
            const nextKas: CashAccount = { ...existing, ...rec, id: existing.id, code };
            existingByCode.set(code, nextKas);
            updatedMap.set(existing.id, nextKas);
            updated += 1;
          } else {
            const nextKas: CashAccount = { id: makeId('kas'), ...rec, code };
            existingByCode.set(code, nextKas);
            createdList.push(nextKas);
            imported += 1;
          }
          continue;
        }

        if (existing) {
          const { error } = await supabaseClient!
            .from('cash_accounts')
            .update({
              name: rec.name.trim(),
              account_type: rec.type,
              current_balance: rec.balance,
              is_active: rec.isActive ?? true,
            })
            .eq('id', existing.id);
          if (error) recordError(`${code}: ${error.message}`);
          else updated += 1;
        } else {
          const { data, error } = await supabaseClient!
            .from('cash_accounts')
            .insert({
              tenant_id: user.tenantId,
              code,
              name: rec.name.trim(),
              account_type: rec.type,
              current_balance: rec.balance,
              is_active: rec.isActive ?? true,
            })
            .select('id')
            .single();
          if (error || !data) recordError(`${code}: ${error?.message ?? 'gagal simpan'}`);
          else {
            existingByCode.set(code, { id: data.id, ...rec, code });
            imported += 1;
          }
        }
      }
      if (createdList.length > 0 || updatedMap.size > 0) {
        setCashAccounts((prev) => [
          ...createdList,
          ...prev.map((c) => updatedMap.get(c.id) ?? c),
        ]);
      }
    } else if (result.entity === 'supplier') {
      const existingByCode = new Map(suppliers.map((s) => [s.code.toUpperCase(), s]));
      const createdList: SupplierRecord[] = [];
      const updatedMap = new Map<string, SupplierRecord>();

      for (const rec of result.records) {
        const code = rec.code.trim().toUpperCase();
        const existing = existingByCode.get(code);
        if (existing && !updateExisting) {
          skipped += 1;
          continue;
        }
        if (useDemo) {
          if (existing) {
            const nextSup: SupplierRecord = { ...existing, ...rec, id: existing.id, code };
            existingByCode.set(code, nextSup);
            updatedMap.set(existing.id, nextSup);
            updated += 1;
          } else {
            const nextSup: SupplierRecord = { id: makeId('sup'), ...rec, code };
            existingByCode.set(code, nextSup);
            createdList.push(nextSup);
            imported += 1;
          }
          continue;
        }

        if (existing) {
          const { error } = await supabaseClient!
            .from('suppliers')
            .update({
              name: rec.name.trim(),
              phone: rec.phone.trim() || null,
              address: rec.address.trim() || null,
              payment_term_days: Math.max(0, Math.floor(rec.paymentTermDays)),
              is_active: rec.isActive ?? true,
            })
            .eq('id', existing.id);
          if (error) recordError(`${code}: ${error.message}`);
          else updated += 1;
        } else {
          const { data, error } = await supabaseClient!
            .from('suppliers')
            .insert({
              tenant_id: user.tenantId,
              code,
              name: rec.name.trim(),
              phone: rec.phone.trim() || null,
              address: rec.address.trim() || null,
              payment_term_days: Math.max(0, Math.floor(rec.paymentTermDays)),
              is_active: rec.isActive ?? true,
            })
            .select('id')
            .single();
          if (error || !data) recordError(`${code}: ${error?.message ?? 'gagal simpan'}`);
          else {
            existingByCode.set(code, { id: data.id, ...rec, code });
            imported += 1;
          }
        }
      }
      if (createdList.length > 0 || updatedMap.size > 0) {
        setSuppliers((prev) => [
          ...createdList,
          ...prev.map((s) => updatedMap.get(s.id) ?? s),
        ]);
      }
    } else if (result.entity === 'pelanggan') {
      const existingByCode = new Map(customers.map((c) => [c.code.toUpperCase(), c]));
      const createdList: CustomerRecord[] = [];
      const updatedMap = new Map<string, CustomerRecord>();

      for (const rec of result.records) {
        const code = rec.code.trim().toUpperCase();
        const existing = existingByCode.get(code);
        if (existing && !updateExisting) {
          skipped += 1;
          continue;
        }
        if (useDemo) {
          if (existing) {
            const nextCust: CustomerRecord = {
              ...existing,
              ...rec,
              id: existing.id,
              code,
            };
            existingByCode.set(code, nextCust);
            updatedMap.set(existing.id, nextCust);
            updated += 1;
          } else {
            const nextCust: CustomerRecord = {
              id: makeId('cust'),
              ...rec,
              code,
              invoiceCount: 0,
              totalBilled: 0,
              totalPaid: 0,
            };
            existingByCode.set(code, nextCust);
            createdList.push(nextCust);
            imported += 1;
          }
          continue;
        }

        if (existing) {
          const { error } = await supabaseClient!
            .from('customers')
            .update({
              name: rec.name.trim(),
              phone: rec.phone.trim() || null,
              customer_level: rec.level,
              custom_discount_percent: Math.min(50, Math.max(0, rec.customDiscountPercent)),
              receivable_balance: Math.max(0, rec.receivableBalance),
              points_balance: Math.max(0, Math.floor(rec.pointsBalance)),
              consent_granted: rec.consentGranted,
              is_active: rec.isActive ?? true,
            })
            .eq('id', existing.id);
          if (error) recordError(`${code}: ${error.message}`);
          else updated += 1;
        } else {
          const { data, error } = await supabaseClient!
            .from('customers')
            .insert({
              tenant_id: user.tenantId,
              code,
              name: rec.name.trim(),
              phone: rec.phone.trim() || null,
              customer_level: rec.level,
              custom_discount_percent: Math.min(50, Math.max(0, rec.customDiscountPercent)),
              receivable_balance: Math.max(0, rec.receivableBalance),
              points_balance: Math.max(0, Math.floor(rec.pointsBalance)),
              consent_granted: rec.consentGranted,
              is_active: rec.isActive ?? true,
            })
            .select('id')
            .single();
          if (error || !data) recordError(`${code}: ${error?.message ?? 'gagal simpan'}`);
          else {
            existingByCode.set(code, {
              id: data.id,
              ...rec,
              code,
              invoiceCount: 0,
              totalBilled: 0,
              totalPaid: 0,
            });
            imported += 1;
          }
        }
      }
      if (createdList.length > 0 || updatedMap.size > 0) {
        setCustomers((prev) => [
          ...createdList,
          ...prev.map((c) => updatedMap.get(c.id) ?? c),
        ]);
      }
    }

    if (useDemo) {
      appendLocalAudit(
        'Master Data',
        'BULK_IMPORT',
        `Impor ${result.entity}: ${imported} baru, ${updated} diperbarui, ${skipped} dilewati`
      );
    } else if (imported > 0 || updated > 0) {
      await recordSupabaseAudit(
        'Master Data',
        'BULK_IMPORT',
        result.entity,
        user.tenantId!,
        `Impor massal ${result.entity}: ${imported} baru, ${updated} diperbarui`,
        { imported, updated, skipped }
      );
      await refreshAll();
    }

    const totalSaved = imported + updated;
    const summaryParts: string[] = [];
    if (imported > 0) summaryParts.push(`${imported} data baru ditambahkan`);
    if (updated > 0) summaryParts.push(`${updated} data diperbarui`);
    if (skipped > 0) {
      summaryParts.push(
        `${skipped} ${updateExisting ? 'baris gagal/dilewati' : 'duplikat/baris dilewati'}`
      );
    }

    return {
      ok: totalSaved > 0,
      message:
        totalSaved > 0
          ? `Impor ${result.entity} ke EMURA APP selesai: ${summaryParts.join(', ')}.${firstError ? ` Catatan: ${firstError}` : ''}`
          : `Tidak ada data ${result.entity} yang masuk${firstError ? ` (${firstError})` : ' (semua Kode/SKU sudah terdaftar; centang opsi "Perbarui data jika Kode / SKU sudah terdaftar" bila ingin memperbarui).'}.`,
    };
  };

  // --- CEKLIST HAK AKSES PER AKUN ---
  const saveUserPermissionOverride = async (
    userId: string,
    moduleAccess: Partial<Record<ModuleId, boolean>>,
    sensitiveFinanceAllowed: boolean | null,
    resetToDefault = false
  ): Promise<MutationResult> => {
    if (!user || !canResetMasterData(user.role)) {
      return { ok: false, message: 'Hanya MASTER atau OWNER yang dapat mengatur ceklist hak akses.' };
    }
    const target = appUsers.find((u) => u.id === userId);
    if (!target) return { ok: false, message: 'Akun pengguna tidak ditemukan.' };
    if (!resetToDefault && target.role === 'MASTER' && moduleAccess.pengaturan === false) {
      return { ok: false, message: 'Akun MASTER tidak boleh menutup akses Pengaturan.' };
    }

    if (isDemoMode || !supabaseClient) {
      const nowIso = new Date().toISOString();
      if (resetToDefault) {
        setPermissionOverrides((prev) => prev.filter((o) => o.userId !== userId));
      } else {
        setPermissionOverrides((prev) => {
          const filtered = prev.filter((o) => o.userId !== userId);
          return [
            ...filtered,
            {
              userId,
              moduleAccess,
              sensitiveFinanceAllowed,
              updatedAt: nowIso,
              updatedBy: user.fullName,
            },
          ];
        });
      }
      appendLocalAudit(
        'Pengaturan',
        'UPDATE_USER_ACL',
        resetToDefault
          ? `Reset hak akses ${target.fullName} ke default peran ${target.role}`
          : `Perbarui ceklist hak akses untuk ${target.fullName}`
      );
      return {
        ok: true,
        message: resetToDefault
          ? `Hak akses ${target.fullName} dikembalikan ke default peran ${target.role}.`
          : `Ceklist hak akses ${target.fullName} berhasil disimpan.`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_save_user_permission_override', {
      p_user_id: userId,
      p_module_access: moduleAccess,
      p_sensitive_finance_allowed: sensitiveFinanceAllowed,
      p_reset_to_default: resetToDefault,
    });
    if (error) {
      return { ok: false, message: `Gagal menyimpan hak akses: ${error.message}` };
    }
    await refreshAll();
    return {
      ok: true,
      message: resetToDefault
        ? `Hak akses ${target.fullName} dikembalikan ke default peran ${target.role}.`
        : `Ceklist hak akses ${target.fullName} berhasil disimpan ke Supabase.`,
    };
  };

  // --- BACKUP & RESTORE JSON LOKAL (HEMAT STORAGE SUPABASE) ---
  const exportFullBackup = useCallback((): EmuraBackupPayload => {
    return buildBackupPayload({
      exportedBy: user?.fullName ?? 'Sistem',
      tenantName: user?.tenantName ?? 'EMURA Ritel',
      data: {
        productKinds,
        productCategories,
        products,
        cashAccounts,
        depositAccounts,
        suppliers,
        customers,
        discountRules,
        discountCodes,
        customExpenseCategories,
        salesTransactions,
        purchases,
        stockTransfers,
        stockAdjustments,
        dailyCashierRecaps,
        dailyDepositChecks,
        dailyStockChecks,
        dailyCashExpenses,
        expenses,
        depositTopups,
        depositTransfers,
        customerPayments,
        rewardRedemptions,
        journalEntries,
        permissionOverrides,
      },
    });
  }, [
    user,
    productKinds,
    productCategories,
    products,
    cashAccounts,
    depositAccounts,
    suppliers,
    customers,
    discountRules,
    discountCodes,
    customExpenseCategories,
    salesTransactions,
    purchases,
    stockTransfers,
    stockAdjustments,
    dailyCashierRecaps,
    dailyDepositChecks,
    dailyStockChecks,
    dailyCashExpenses,
    expenses,
    depositTopups,
    depositTransfers,
    customerPayments,
    rewardRedemptions,
    journalEntries,
    permissionOverrides,
  ]);

  const restoreFullBackupJson = async (payload: EmuraBackupPayload): Promise<MutationResult> => {
    if (!user || !canResetMasterData(user.role)) {
      return { ok: false, message: 'Hanya MASTER atau OWNER yang dapat memulihkan backup data.' };
    }
    if (payload.format !== 'emura-backup-v2') {
      return { ok: false, message: 'Format snapshot backup tidak sesuai (wajib emura-backup-v2).' };
    }

    if (isDemoMode || !supabaseClient) {
      const d = payload.data;
      setProductKinds(Array.isArray(d.productKinds) ? d.productKinds : []);
      if (Array.isArray(d.productCategories)) {
        setProductCategories(d.productCategories);
      } else {
        const derivedCats: ProductCategoryRecord[] = [];
        for (const p of d.products) {
          if (!findCanonicalCategory(derivedCats, p.categoryCode, p.categoryName, p.productType)) {
            derivedCats.push({
              id: makeId('cat'),
              code: normalizeCategoryCode(p.categoryCode) || 'UMM',
              name: p.categoryName || 'Umum',
              jenisProduk: p.jenisProduk,
              productType: p.productType,
              lifecycleType: resolveProductLifecycleType(p.categoryCode, p.categoryName, p.productType),
              isActive: true,
            });
          }
        }
        setProductCategories(derivedCats);
      }
      setProducts(d.products);
      setCashAccounts(d.cashAccounts);
      setDepositAccounts(d.depositAccounts);
      setSuppliers(d.suppliers);
      setCustomers(d.customers);
      setDiscountRules(d.discountRules);
      setDiscountCodes(Array.isArray(d.discountCodes) ? d.discountCodes : []);
      setCustomExpenseCategories(d.customExpenseCategories);
      setSalesTransactions(d.salesTransactions);
      setSalesRows(
        d.salesTransactions.map((tx) => ({
          id: tx.id,
          createdAt: tx.createdAt,
          grandTotal: tx.grandTotal,
          cogsTotal: tx.cogsTotal,
          hasDigitalItem: tx.items.some((i) => i.productType === 'SALDO_DIGITAL'),
          digitalAmount: tx.items
            .filter((i) => i.productType === 'SALDO_DIGITAL')
            .reduce((s, i) => s + i.lineTotal, 0),
          physicalAmount: tx.items
            .filter((i) => i.productType === 'FISIK')
            .reduce((s, i) => s + i.lineTotal, 0),
          cashierId: tx.cashierId,
          cashierName: tx.cashierName,
        }))
      );
      setPurchases(d.purchases);
      setStockTransfers(d.stockTransfers);
      setStockAdjustments(Array.isArray(d.stockAdjustments) ? d.stockAdjustments : []);
      setDailyCashierRecaps(Array.isArray(d.dailyCashierRecaps) ? d.dailyCashierRecaps : []);
      setDailyDepositChecks(Array.isArray(d.dailyDepositChecks) ? d.dailyDepositChecks : []);
      setDailyStockChecks(Array.isArray(d.dailyStockChecks) ? d.dailyStockChecks : []);
      setDailyCashExpenses(Array.isArray(d.dailyCashExpenses) ? d.dailyCashExpenses : []);
      setExpenses(d.expenses);
      setDepositTopups(d.depositTopups);
      setDepositTransfers(Array.isArray(d.depositTransfers) ? d.depositTransfers : []);
      setCustomerPayments(d.customerPayments);
      setRewardRedemptions(d.rewardRedemptions);
      setJournalEntries(d.journalEntries);
      setPermissionOverrides(d.permissionOverrides);
      appendLocalAudit(
        'Pengaturan',
        'RESTORE_JSON_BACKUP',
        `Restore snapshot ${payload.exportedAt.slice(0, 10)} (${d.products.length} SKU, ${d.customers.length} pelanggan)`
      );
      return {
        ok: true,
        message: `Backup ${payload.exportedAt.slice(0, 10)} berhasil dipulihkan (${d.products.length} SKU, ${d.salesTransactions.length} nota).`,
      };
    }

    const { error } = await supabaseClient.rpc('emura_restore_full_backup', {
      p_snapshot: payload,
    });
    if (error) {
      return { ok: false, message: `Gagal restore backup ke Supabase: ${error.message}` };
    }
    await refreshAll();
    return { ok: true, message: 'Data snapshot JSON berhasil dipulihkan ke Supabase.' };
  };

  const value = useMemo<EmuraDataContextValue>(
    () => ({
      productKinds,
      productCategories,
      products,
      depositAccounts,
      cashAccounts,
      suppliers,
      customers,
      discountRules,
      discountCodes,
      appUsers,
      auditLogs,
      salesRows,
      salesTransactions,
      purchases,
      stockTransfers,
      stockAdjustments,
      dailyCashierRecaps,
      dailyDepositChecks,
      dailyStockChecks,
      dailyCashExpenses,
      depositBalanceAuditDeltas,
      customExpenseCategories,
      customerPayments,
      rewardRedemptions,
      permissionOverrides,
      currentUserOverride,
      journalEntries,
      expenses,
      depositTopups,
      depositTransfers,
      isLoading,
      syncNotice,
      schemaVersion,
      executedMigrationIds,
      isResetV2Ready,
      refreshAll,
      canAccessModule,
      canViewSensitiveFinance,
      getUserEffectivePermissions,
      addProductKind,
      deleteProductKind,
      addProductCategory,
      updateProductCategory,
      deleteProductCategory,
      addProduct,
      updateProduct,
      deleteProduct,
      addDepositAccount,
      updateDepositAccount,
      adjustDepositBalance,
      deleteDepositAccount,
      addCashAccount,
      updateCashAccount,
      deleteCashAccount,
      addSupplier,
      updateSupplier,
      deleteSupplier,
      addCustomer,
      updateCustomer,
      deleteCustomer,
      addDiscountRule,
      updateDiscountRule,
      deleteDiscountRule,
      addDiscountCode,
      updateDiscountCode,
      deleteDiscountCode,
      addAppUser,
      updateAppUser,
      deleteAppUser,
      resetTransactionsOnly,
      resetAllMasterData,
      searchPosProducts,
      lookupPosProductByExactCode,
      submitPosSale,
      deletePosSalesByIds,
      deletePosSalesByDate,
      updatePosSale,
      submitPurchase,
      updatePurchase,
      deletePurchase,
      submitStockTransfer,
      saveStockTransferDraft,
      processStockTransfer,
      updateStockTransfer,
      cancelStockTransfer,
      submitStockAdjustment,
      saveStockAdjustmentDraft,
      submitStockAdjustmentApproval,
      reviewStockAdjustment,
      resyncStockAdjustmentSnapshot,
      processStockAdjustment,
      cancelStockAdjustment,
      submitDailyCashierRecap,
      fetchDailyOperationalMovements,
      saveDailyDepositCheck,
      saveDailyStockCheck,
      addDailyCashExpense,
      cancelDailyCashExpense,
      submitDailyOperationalRecap,
      payPurchaseDebt,
      cancelPurchaseApPayment,
      updatePurchaseApPayment,
      submitDepositTopup,
      updateDepositTopup,
      deleteDepositTopup,
      submitDepositTransfer,
      updateDepositTransfer,
      deleteDepositTransfer,
      submitInternalTransfer,
      updateInternalTransfer,
      deleteInternalTransfer,
      addCustomExpenseCategory,
      submitExpense,
      updateExpense,
      deleteExpense,
      submitCustomerPayment,
      redeemCustomerReward,
      importMasterBatch,
      saveUserPermissionOverride,
      exportFullBackup,
      restoreFullBackupJson,
    }),
    [
      productKinds,
      productCategories,
      products,
      depositAccounts,
      cashAccounts,
      suppliers,
      customers,
      discountRules,
      discountCodes,
      appUsers,
      auditLogs,
      salesRows,
      salesTransactions,
      purchases,
      stockTransfers,
      stockAdjustments,
      dailyCashierRecaps,
      dailyDepositChecks,
      dailyStockChecks,
      dailyCashExpenses,
      depositBalanceAuditDeltas,
      customExpenseCategories,
      customerPayments,
      rewardRedemptions,
      permissionOverrides,
      currentUserOverride,
      journalEntries,
      expenses,
      depositTopups,
      depositTransfers,
      isLoading,
      syncNotice,
      schemaVersion,
      executedMigrationIds,
      isResetV2Ready,
      refreshAll,
      canAccessModule,
      canViewSensitiveFinance,
      getUserEffectivePermissions,
      searchPosProducts,
      lookupPosProductByExactCode,
      fetchDailyOperationalMovements,
      exportFullBackup,
    ]
  );

  return <EmuraDataContext.Provider value={value}>{children}</EmuraDataContext.Provider>;
}

export function useEmuraData() {
  const ctx = useContext(EmuraDataContext);
  if (!ctx) {
    throw new Error('useEmuraData harus digunakan di dalam EmuraDataProvider');
  }
  return ctx;
}

