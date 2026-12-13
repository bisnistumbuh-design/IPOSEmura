import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  FileText,
  Pencil,
  Plus,
  PlusCircle,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type {
  CashAccount,
  DepositTransferRecord,
  ExpenseCategoryType,
  ExpenseRecord,
  JournalEntryRecord,
  JournalRefType,
  PurchasePaymentMethod,
  PurchaseRecord,
  StockLocation,
} from '../types/emura';
import { formatJakartaDateTime, formatNumberId, formatRupiah } from '../utils/formatters';
import {
  buildDepositTransferJournalLines,
  buildExpenseOrCapitalJournalLines,
  formatDepositDropdownLabel,
  resolveDepositBalanceName,
  resolveProductLifecycleType,
} from '../utils/purchaseAndAccounting';
import { canPerformAction } from '../utils/rbac';
import { isSyntheticTopupExpense } from '../utils/transactionReversal';

type AkuntansiTab = 'jurnal' | 'mutasi' | 'biaya' | 'utang';

interface PurchaseEditLineDraft {
  rowKey: string;
  productId: string;
  qty: string;
  unitCost: string;
  expiryDate: string;
  warrantyMonths: string;
  warrantyUntil: string;
}

function getTodayLocalYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function extractInternalTransferMeta(
  je: JournalEntryRecord,
  cashAccounts: CashAccount[]
): {
  fromAcc?: CashAccount;
  toAcc?: CashAccount;
  fromName: string;
  toName: string;
  amount: number;
  notes: string;
} {
  const toLine = je.lines.find((l) => l.debit > 0);
  const fromLine = je.lines.find((l) => l.credit > 0);
  const fromName = fromLine?.accountName ?? '-';
  const toName = toLine?.accountName ?? '-';
  const matchCash = (name: string) =>
    cashAccounts.find((c) => c.name === name) ??
    cashAccounts.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
  const fromAcc = fromLine ? matchCash(fromLine.accountName) : undefined;
  const toAcc = toLine ? matchCash(toLine.accountName) : undefined;
  const amount = Math.max(0, Number(toLine?.debit ?? fromLine?.credit ?? je.totalDebit ?? 0));

  let notes = '';
  const desc = je.description ?? '';
  const arrowMatch = desc.match(/(?:→|->)\s*([^\n]+)$/);
  if (arrowMatch) {
    let tail = arrowMatch[1].trim();
    if (toName && toName !== '-' && tail.toLowerCase().startsWith(toName.toLowerCase())) {
      tail = tail.slice(toName.length).trim();
    }
    if (tail.startsWith('(') && tail.endsWith(')') && tail.length >= 2) {
      notes = tail.slice(1, -1).trim();
    }
  }

  return { fromAcc, toAcc, fromName, toName, amount, notes };
}

const REF_TYPE_LABELS: Record<JournalRefType, string> = {
  POS_SALE: 'Penjualan POS',
  PURCHASE: 'Pembelian Barang',
  AP_PAYMENT: 'Pelunasan Utang AP',
  AR_PAYMENT: 'Terima Piutang AR',
  REWARD_REDEMPTION: 'Tukar Poin Reward',
  DEPOSIT_TOPUP: 'Top Up Deposit',
  DEPOSIT_TRANSFER: 'Antar Saldo Digital',
  INTERNAL_TRANSFER: 'Mutasi KAS',
  EXPENSE: 'Biaya Operasional',
  CAPITAL: 'Modal / Prive',
  STOCK_OPNAME: 'Stok Opname',
};

const EXPENSE_TYPE_LABELS: Record<ExpenseCategoryType, string> = {
  OPERASIONAL: 'Beban Operasional Usaha',
  ADMIN_BANK: 'Beban Admin Bank',
  PRIVE: 'Prive Pemilik (Penarikan)',
  MODAL: 'Setoran Modal / Saldo Awal (+)',
  CUSTOM: 'Biaya Custom',
};

export function AkuntansiPage() {
  const { user } = useAuth();
  const {
    cashAccounts,
    depositAccounts,
    depositTopups,
    depositTransfers,
    suppliers,
    products,
    productCategories,
    purchases,
    journalEntries,
    expenses,
    customExpenseCategories,
    currentUserOverride,
    canAccessModule,
    submitInternalTransfer,
    updateInternalTransfer,
    deleteInternalTransfer,
    submitDepositTransfer,
    updateDepositTransfer,
    deleteDepositTransfer,
    addCustomExpenseCategory,
    submitExpense,
    updateExpense,
    deleteExpense,
    payPurchaseDebt,
    cancelPurchaseApPayment,
    updatePurchaseApPayment,
    updatePurchase,
    deletePurchase,
  } = useEmuraData();

  const [tab, setTab] = useState<AkuntansiTab>('jurnal');
  const [mutasiScope, setMutasiScope] = useState<'kas' | 'deposit'>('kas');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Mutasi Internal KAS state
  const [fromCashId, setFromCashId] = useState('');
  const [toCashId, setToCashId] = useState('');
  const [transferAmount, setTransferAmount] = useState('500000');
  const [transferDate, setTransferDate] = useState(() => getTodayLocalYmd());
  const [transferNotes, setTransferNotes] = useState('');
  const [editingInternalId, setEditingInternalId] = useState<string | null>(null);
  const [confirmDeleteInternalId, setConfirmDeleteInternalId] = useState<string | null>(null);

  // Transfer Antar Saldo Digital state
  const [fromDepId, setFromDepId] = useState('');
  const [toDepId, setToDepId] = useState('');
  const [depTransferAmount, setDepTransferAmount] = useState('100000');
  const [depTransferAdminFee, setDepTransferAdminFee] = useState('0');
  const [depTransferDate, setDepTransferDate] = useState(() => getTodayLocalYmd());
  const [depTransferNotes, setDepTransferNotes] = useState('');
  const [editingDepTransferId, setEditingDepTransferId] = useState<string | null>(null);
  const [confirmDeleteDepTransferId, setConfirmDeleteDepTransferId] = useState<string | null>(null);

  // Biaya & Modal state (termasuk Biaya Custom)
  const [entryType, setEntryType] = useState<ExpenseCategoryType>('OPERASIONAL');
  const [customCategoryId, setCustomCategoryId] = useState('');
  const [showNewCustomCat, setShowNewCustomCat] = useState(false);
  const [newCatCode, setNewCatCode] = useState('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatAccountCode, setNewCatAccountCode] = useState('6106');
  const [expCashId, setExpCashId] = useState('');
  const [expAmount, setExpAmount] = useState('150000');
  const [expDate, setExpDate] = useState(() => getTodayLocalYmd());
  const [expDesc, setExpDesc] = useState('');
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<string | null>(null);

  // Utang AP settlement, edit payment, edit/delete purchase state
  const [payingPurchaseId, setPayingPurchaseId] = useState<string | null>(null);
  const [apCashId, setApCashId] = useState('');
  const [editingApPaymentId, setEditingApPaymentId] = useState<string | null>(null);
  const [editApCashId, setEditApCashId] = useState('');
  const [editApDate, setEditApDate] = useState(() => getTodayLocalYmd());
  const [confirmCancelApId, setConfirmCancelApId] = useState<string | null>(null);
  const [confirmDeletePurchaseId, setConfirmDeletePurchaseId] = useState<string | null>(null);

  const [editingPurchaseId, setEditingPurchaseId] = useState<string | null>(null);
  const [editPurSupplierId, setEditPurSupplierId] = useState('');
  const [editPurSupInv, setEditPurSupInv] = useState('');
  const [editPurDate, setEditPurDate] = useState(() => getTodayLocalYmd());
  const [editPurLocation, setEditPurLocation] = useState<StockLocation>('GUDANG');
  const [editPurMethod, setEditPurMethod] = useState<PurchasePaymentMethod>('KREDIT');
  const [editPurCashId, setEditPurCashId] = useState('');
  const [editPurOtherCost, setEditPurOtherCost] = useState('0');
  const [editPurNotes, setEditPurNotes] = useState('');
  const [editPurLines, setEditPurLines] = useState<PurchaseEditLineDraft[]>([]);

  // Filter Jurnal GL
  const [journalFilter, setJournalFilter] = useState<'ALL' | JournalRefType>('ALL');

  useEffect(() => {
    if (cashAccounts.length > 0) {
      if (!fromCashId) setFromCashId(cashAccounts[0].id);
      if (!toCashId) {
        setToCashId(cashAccounts[1]?.id ?? cashAccounts[0].id);
      }
      if (!expCashId) setExpCashId(cashAccounts[0].id);
      if (!apCashId) setApCashId(cashAccounts[0].id);
    }
  }, [cashAccounts, fromCashId, toCashId, expCashId, apCashId]);

  useEffect(() => {
    if (depositAccounts.length > 0) {
      if (!fromDepId || !depositAccounts.some((d) => d.id === fromDepId)) {
        setFromDepId(depositAccounts[0].id);
      }
      if (!toDepId || !depositAccounts.some((d) => d.id === toDepId)) {
        setToDepId(depositAccounts[1]?.id ?? depositAccounts[0].id);
      }
    }
  }, [depositAccounts, fromDepId, toDepId]);

  useEffect(() => {
    if (!customCategoryId && customExpenseCategories.length > 0) {
      setCustomCategoryId(customExpenseCategories[0].id);
    }
  }, [customExpenseCategories, customCategoryId]);

  const totalDepositConsolidated = useMemo(
    () => depositAccounts.reduce((sum, acc) => sum + acc.balance, 0),
    [depositAccounts]
  );

  const selectedExpCash = useMemo(
    () => cashAccounts.find((c) => c.id === expCashId) ?? null,
    [cashAccounts, expCashId]
  );
  const selectedCustomCat = useMemo(
    () => customExpenseCategories.find((c) => c.id === customCategoryId) ?? null,
    [customExpenseCategories, customCategoryId]
  );
  const expAmountNum = Math.max(0, Number(expAmount) || 0);
  const expenseJournalPreview = useMemo(() => {
    if (!selectedExpCash || expAmountNum <= 0) return null;
    if (entryType === 'CUSTOM' && !selectedCustomCat) return null;
    return buildExpenseOrCapitalJournalLines({
      idPrefix: 'exp-preview',
      entryType,
      description: expDesc.trim() || (entryType === 'MODAL' ? 'Modal Pemilik' : 'Transaksi Kas'),
      amount: expAmountNum,
      cashAccount: selectedExpCash,
      customAccountCode: selectedCustomCat?.accountCode,
      customCategoryName: selectedCustomCat?.name,
    });
  }, [selectedExpCash, expAmountNum, entryType, selectedCustomCat, expDesc]);

  const selectedFromDep = useMemo(
    () => depositAccounts.find((d) => d.id === fromDepId) ?? null,
    [depositAccounts, fromDepId]
  );
  const selectedToDep = useMemo(
    () => depositAccounts.find((d) => d.id === toDepId) ?? null,
    [depositAccounts, toDepId]
  );
  const depTransferAmtNum = Math.max(0, Number(depTransferAmount) || 0);
  const depTransferAdminNum = Math.max(0, Number(depTransferAdminFee) || 0);
  const depTransferTotalOut = depTransferAmtNum + depTransferAdminNum;
  const depTransferJournalPreview = useMemo(() => {
    if (!selectedFromDep || !selectedToDep || depTransferAmtNum <= 0) return null;
    return buildDepositTransferJournalLines({
      idPrefix: 'ak-dtrf-preview',
      fromDepositLabel: resolveDepositBalanceName(selectedFromDep),
      toDepositLabel: resolveDepositBalanceName(selectedToDep),
      amount: depTransferAmtNum,
      adminFee: depTransferAdminNum,
    });
  }, [selectedFromDep, selectedToDep, depTransferAmtNum, depTransferAdminNum]);

  const totalCashConsolidated = useMemo(
    () => cashAccounts.reduce((sum, acc) => sum + acc.balance, 0),
    [cashAccounts]
  );

  const totalOutstandingAp = useMemo(
    () => purchases.reduce((sum, p) => sum + p.remainingDebt, 0),
    [purchases]
  );

  const expenseTotals = useMemo(() => {
    let ops = 0;
    let custom = 0;
    let adminBank = 0;
    let prive = 0;
    let modal = 0;
    for (const ex of expenses) {
      if (ex.entryType === 'OPERASIONAL') ops += ex.amount;
      else if (ex.entryType === 'CUSTOM') custom += ex.amount;
      else if (ex.entryType === 'ADMIN_BANK') adminBank += ex.amount;
      else if (ex.entryType === 'PRIVE') prive += ex.amount;
      else if (ex.entryType === 'MODAL') modal += ex.amount;
    }
    return { ops, custom, adminBank, prive, modal };
  }, [expenses]);

  const filteredJournals = useMemo(() => {
    if (journalFilter === 'ALL') return journalEntries;
    return journalEntries.filter((je) => je.referenceType === journalFilter);
  }, [journalEntries, journalFilter]);

  const internalTransferJournals = useMemo(
    () => journalEntries.filter((je) => je.referenceType === 'INTERNAL_TRANSFER'),
    [journalEntries]
  );

  const physicalProducts = useMemo(
    () => products.filter((p) => p.productType === 'FISIK'),
    [products]
  );

  const editingInternalJournal = useMemo(
    () =>
      editingInternalId
        ? internalTransferJournals.find((j) => j.id === editingInternalId) ?? null
        : null,
    [editingInternalId, internalTransferJournals]
  );

  const editingDepTransferRecord = useMemo(
    () =>
      editingDepTransferId
        ? depositTransfers.find((t) => t.id === editingDepTransferId) ?? null
        : null,
    [editingDepTransferId, depositTransfers]
  );

  const editingExpenseRecord = useMemo(
    () => (editingExpenseId ? expenses.find((ex) => ex.id === editingExpenseId) ?? null : null),
    [editingExpenseId, expenses]
  );

  const editingPurchaseRecord = useMemo(
    () => (editingPurchaseId ? purchases.find((p) => p.id === editingPurchaseId) ?? null : null),
    [editingPurchaseId, purchases]
  );

  if (!user || !canAccessModule('akuntansi')) {
    return (
      <AccessDeniedView
        moduleName="Akuntansi, Mutasi KAS & Pembukuan"
        currentRole={user?.role ?? 'KASIR'}
        allowedRolesHint="MASTER, OWNER, KEUANGAN"
      />
    );
  }

  const canCreateAccounting =
    currentUserOverride?.moduleAccess?.akuntansi === true ||
    canPerformAction(user.role, 'akuntansi', 'CREATE');

  const resetInternalForm = () => {
    setEditingInternalId(null);
    setTransferAmount('500000');
    setTransferDate(getTodayLocalYmd());
    setTransferNotes('');
  };

  const handleStartEditInternal = (je: JournalEntryRecord) => {
    const meta = extractInternalTransferMeta(je, cashAccounts);
    setFeedback(null);
    setConfirmDeleteInternalId(null);
    setEditingInternalId(je.id);
    if (meta.fromAcc) setFromCashId(meta.fromAcc.id);
    if (meta.toAcc) setToCashId(meta.toAcc.id);
    setTransferAmount(String(meta.amount || 0));
    setTransferDate(je.entryDate || getTodayLocalYmd());
    setTransferNotes(meta.notes);
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const payload = {
      fromCashAccountId: fromCashId,
      toCashAccountId: toCashId,
      amount: Number(transferAmount) || 0,
      entryDate: transferDate,
      notes: transferNotes,
    };
    const res = editingInternalId
      ? await updateInternalTransfer(editingInternalId, payload)
      : await submitInternalTransfer(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      resetInternalForm();
    }
  };

  const handleDeleteInternal = async (journalId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deleteInternalTransfer(journalId);
    setSubmitting(false);
    setConfirmDeleteInternalId(null);
    if (editingInternalId === journalId && res.ok) {
      resetInternalForm();
    }
    setFeedback({ ok: res.ok, text: res.message });
  };

  const resetDepTransferForm = () => {
    setEditingDepTransferId(null);
    setDepTransferAmount('100000');
    setDepTransferAdminFee('0');
    setDepTransferDate(getTodayLocalYmd());
    setDepTransferNotes('');
  };

  const handleStartEditDepTransfer = (trf: DepositTransferRecord) => {
    setFeedback(null);
    setConfirmDeleteDepTransferId(null);
    setEditingDepTransferId(trf.id);
    setFromDepId(trf.fromDepositAccountId);
    setToDepId(trf.toDepositAccountId);
    setDepTransferAmount(String(trf.amount));
    setDepTransferAdminFee(String(trf.adminFee));
    setDepTransferDate(trf.transferDate || getTodayLocalYmd());
    setDepTransferNotes(trf.notes || '');
  };

  const handleDepositTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const payload = {
      fromDepositAccountId: fromDepId,
      toDepositAccountId: toDepId,
      amount: Number(depTransferAmount) || 0,
      adminFee: Number(depTransferAdminFee) || 0,
      transferDate: depTransferDate,
      notes: depTransferNotes,
    };
    const res = editingDepTransferId
      ? await updateDepositTransfer(editingDepTransferId, payload)
      : await submitDepositTransfer(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      resetDepTransferForm();
    }
  };

  const handleDeleteDepTransfer = async (transferId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deleteDepositTransfer(transferId);
    setSubmitting(false);
    setConfirmDeleteDepTransferId(null);
    if (editingDepTransferId === transferId && res.ok) {
      resetDepTransferForm();
    }
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleCreateCustomCat = async () => {
    setFeedback(null);
    setSubmitting(true);
    const res = await addCustomExpenseCategory({
      code: newCatCode,
      name: newCatName,
      accountCode: newCatAccountCode,
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setNewCatCode('');
      setNewCatName('');
      setShowNewCustomCat(false);
    }
  };

  const resetExpenseForm = () => {
    setEditingExpenseId(null);
    setExpDesc('');
    setExpAmount('150000');
    setExpDate(getTodayLocalYmd());
  };

  const handleStartEditExpense = (ex: ExpenseRecord) => {
    setFeedback(null);
    setConfirmDeleteExpenseId(null);
    setEditingExpenseId(ex.id);
    setEntryType(ex.entryType);
    if (ex.customCategoryId) {
      setCustomCategoryId(ex.customCategoryId);
    }
    setExpCashId(ex.cashAccountId);
    setExpAmount(String(ex.amount));
    setExpDate(ex.entryDate || getTodayLocalYmd());
    setExpDesc(ex.description);
  };

  const handleExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    const payload = {
      entryType,
      customCategoryId: entryType === 'CUSTOM' ? customCategoryId : null,
      description: expDesc,
      cashAccountId: expCashId,
      amount: Number(expAmount) || 0,
      entryDate: expDate,
    };
    const res = editingExpenseId
      ? await updateExpense(editingExpenseId, payload)
      : await submitExpense(payload);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      resetExpenseForm();
    }
  };

  const handleDeleteExpense = async (expenseId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deleteExpense(expenseId);
    setSubmitting(false);
    setConfirmDeleteExpenseId(null);
    if (editingExpenseId === expenseId && res.ok) {
      resetExpenseForm();
    }
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handlePayAp = async (purchaseId: string) => {
    if (!apCashId) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await payPurchaseDebt(purchaseId, apCashId);
    setSubmitting(false);
    setPayingPurchaseId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleStartEditApPayment = (pur: PurchaseRecord) => {
    const apJournal = journalEntries.find(
      (j) => j.referenceType === 'AP_PAYMENT' && j.referenceId === pur.id
    );
    setFeedback(null);
    setConfirmCancelApId(null);
    setConfirmDeletePurchaseId(null);
    setEditingPurchaseId(null);
    setEditingApPaymentId(pur.id);
    setEditApCashId(pur.cashAccountId ?? cashAccounts[0]?.id ?? '');
    setEditApDate(apJournal?.entryDate ?? pur.purchaseDate ?? getTodayLocalYmd());
  };

  const handleSaveEditApPayment = async (purchaseId: string) => {
    if (!editApCashId) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await updatePurchaseApPayment(purchaseId, editApCashId, editApDate);
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setEditingApPaymentId(null);
    }
  };

  const handleCancelApPayment = async (purchaseId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await cancelPurchaseApPayment(purchaseId);
    setSubmitting(false);
    setConfirmCancelApId(null);
    setFeedback({ ok: res.ok, text: res.message });
  };

  const handleStartEditPurchase = (pur: PurchaseRecord) => {
    setFeedback(null);
    setPayingPurchaseId(null);
    setEditingApPaymentId(null);
    setConfirmCancelApId(null);
    setConfirmDeletePurchaseId(null);
    setEditingPurchaseId(pur.id);
    setEditPurSupplierId(pur.supplierId || suppliers[0]?.id || '');
    setEditPurSupInv(pur.supplierInvoiceNo === '-' ? '' : pur.supplierInvoiceNo || '');
    setEditPurDate(pur.purchaseDate || getTodayLocalYmd());
    setEditPurLocation(pur.targetLocation === 'TOKO' ? 'TOKO' : 'GUDANG');
    setEditPurMethod(pur.paymentMethod === 'TUNAI_KAS' ? 'TUNAI_KAS' : 'KREDIT');
    setEditPurCashId(pur.cashAccountId ?? cashAccounts[0]?.id ?? '');
    setEditPurOtherCost(String(pur.otherCost ?? 0));
    setEditPurNotes(pur.notes ?? '');
    setEditPurLines(
      pur.items.map((item, idx) => ({
        rowKey: `pur-edit-${pur.id}-${idx}-${Date.now()}`,
        productId: item.productId,
        qty: String(item.qty),
        unitCost: String(item.unitCost),
        expiryDate: item.expiryDate ?? '',
        warrantyMonths: String(item.warrantyMonths ?? 0),
        warrantyUntil: item.warrantyUntil ?? '',
      }))
    );
  };

  const handleAddEditPurchaseLine = () => {
    const used = new Set(editPurLines.map((l) => l.productId));
    const candidate = physicalProducts.find((p) => !used.has(p.id)) ?? physicalProducts[0];
    if (!candidate) return;
    setEditPurLines((prev) => [
      ...prev,
      {
        rowKey: `pur-edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        productId: candidate.id,
        qty: '1',
        unitCost: String(candidate.purchasePrice || 0),
        expiryDate: candidate.expiryDate ?? '',
        warrantyMonths: String(candidate.warrantyMonths ?? 0),
        warrantyUntil: '',
      },
    ]);
  };

  const handleSaveEditPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPurchaseId) return;
    setFeedback(null);
    setSubmitting(true);
    const res = await updatePurchase(editingPurchaseId, {
      supplierId: editPurSupplierId,
      supplierInvoiceNo: editPurSupInv,
      purchaseDate: editPurDate,
      targetLocation: editPurLocation,
      paymentMethod: editPurMethod,
      cashAccountId: editPurMethod === 'TUNAI_KAS' ? editPurCashId : null,
      otherCost: Number(editPurOtherCost) || 0,
      notes: editPurNotes,
      items: editPurLines.map((row) => ({
        productId: row.productId,
        qty: Number(row.qty) || 0,
        unitCost: Number(row.unitCost) || 0,
        expiryDate: row.expiryDate.trim() || undefined,
        warrantyMonths: Math.max(0, Math.floor(Number(row.warrantyMonths) || 0)),
        warrantyUntil: row.warrantyUntil.trim() || undefined,
      })),
    });
    setSubmitting(false);
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setEditingPurchaseId(null);
    }
  };

  const handleDeletePurchase = async (purchaseId: string) => {
    setFeedback(null);
    setSubmitting(true);
    const res = await deletePurchase(purchaseId);
    setSubmitting(false);
    setConfirmDeletePurchaseId(null);
    if (editingPurchaseId === purchaseId && res.ok) {
      setEditingPurchaseId(null);
    }
    setFeedback({ ok: res.ok, text: res.message });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Akuntansi, Biaya Custom &amp; Pembukuan GL
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Jurnal double-entry otomatis dari POS Kasir, Pembelian, Terima Piutang, Tukar Poin, Top Up Deposit, Utang Supplier, Mutasi KAS, dan Biaya Custom.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
          {[
            { id: 'jurnal', label: `Jurnal GL (${journalEntries.length})` },
            { id: 'mutasi', label: 'Mutasi Internal' },
            { id: 'biaya', label: `Biaya & Modal (${expenses.length})` },
            { id: 'utang', label: `Utang Supplier (${purchases.filter((p) => p.remainingDebt > 0).length})` },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as AkuntansiTab)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                tab === item.id ? 'bg-[#0B5B43] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Ringkasan Saldo Konsolidasi */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Saldo KAS Konsolidasi</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#0B5B43] tabular-nums">
            {formatRupiah(totalCashConsolidated)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {formatNumberId(cashAccounts.length)} rekening KAS aktif
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Utang Supplier (AP)</span>
          <div className="mt-2 font-mono text-xl font-bold text-[#F99B17] tabular-nums">
            {formatRupiah(totalOutstandingAp)}
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            {purchases.filter((p) => p.remainingDebt > 0).length} faktur pembelian kredit berjalan
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <span className="text-xs font-semibold text-slate-500">Total Jurnal GL Tercatat</span>
          <div className="mt-2 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatNumberId(journalEntries.length)} Jurnal
          </div>
          <span className="mt-1 block text-[11px] text-slate-500">
            Beban Operasional, Custom &amp; Bank:{' '}
            {formatRupiah(expenseTotals.ops + expenseTotals.custom + expenseTotals.adminBank)}
          </span>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* TAB 1: JURNAL DOUBLE-ENTRY GL */}
      {tab === 'jurnal' && (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Buku Besar / Jurnal Double-Entry GL
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Setiap transaksi otomatis membentuk jurnal seimbang (Debit = Kredit).
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0 text-xs">
              <label htmlFor="gl-filter" className="font-semibold text-slate-600">
                Sumber:
              </label>
              <select
                id="gl-filter"
                value={journalFilter}
                onChange={(e) => setJournalFilter(e.target.value as 'ALL' | JournalRefType)}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
              >
                <option value="ALL">Semua Transaksi ({journalEntries.length})</option>
                <option value="PURCHASE">Pembelian Barang</option>
                <option value="POS_SALE">Penjualan POS</option>
                <option value="AP_PAYMENT">Pelunasan Utang Supplier</option>
                <option value="AR_PAYMENT">Terima Piutang Pelanggan</option>
                <option value="REWARD_REDEMPTION">Tukar Poin Reward</option>
                <option value="DEPOSIT_TOPUP">Top Up Deposit</option>
                <option value="DEPOSIT_TRANSFER">Transfer Antar Saldo Digital</option>
                <option value="INTERNAL_TRANSFER">Mutasi Internal KAS</option>
                <option value="EXPENSE">Biaya Operasional &amp; Custom</option>
                <option value="CAPITAL">Modal / Prive</option>
                <option value="STOCK_OPNAME">Penyesuaian Stok (Stok Opname)</option>
              </select>
            </div>
          </div>

          {filteredJournals.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              <FileText className="mx-auto mb-2 h-6 w-6 text-slate-400" aria-hidden="true" />
              Belum ada jurnal pembukuan tercatat.
            </div>
          ) : (
            <div className="space-y-4">
              {filteredJournals.map((je) => {
                const balanced = Math.abs(je.totalDebit - je.totalCredit) < 0.01;
                return (
                  <article
                    key={je.id}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-5 py-3 text-xs">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-[#0B5B43] px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                            {REF_TYPE_LABELS[je.referenceType] ?? je.referenceType}
                          </span>
                          <span className="font-mono font-bold text-slate-900">
                            {je.referenceNumber}
                          </span>
                          <span className="text-slate-500">· {je.entryDate}</span>
                        </div>
                        <p className="font-medium text-slate-800">{je.description}</p>
                      </div>

                      <div className="text-right">
                        <span
                          className={`inline-block rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            balanced
                              ? 'bg-emerald-100 text-[#0B5B43]'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {balanced ? 'Seimbang (D = K)' : 'Selisih!'}
                        </span>
                        <div className="mt-1 text-[11px] text-slate-400">
                          {je.createdBy} · {formatJakartaDateTime(je.createdAt)}
                        </div>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-5 py-2 font-semibold">Kode &amp; Nama Akun GL</th>
                            <th className="px-5 py-2 font-semibold text-right">Debit</th>
                            <th className="px-5 py-2 font-semibold text-right">Kredit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {je.lines.map((line) => (
                            <tr key={line.id}>
                              <td className="px-5 py-2 font-medium text-slate-800">
                                <span className="font-mono text-slate-500">{line.accountCode}</span> ·{' '}
                                {line.accountName}
                              </td>
                              <td className="px-5 py-2 text-right font-mono tabular-nums text-slate-900">
                                {line.debit > 0 ? formatRupiah(line.debit) : '-'}
                              </td>
                              <td className="px-5 py-2 text-right font-mono tabular-nums text-slate-900">
                                {line.credit > 0 ? formatRupiah(line.credit) : '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot className="border-t border-slate-200 bg-slate-50/60 font-bold">
                          <tr>
                            <td className="px-5 py-2 text-slate-700">Total</td>
                            <td className="px-5 py-2 text-right font-mono text-[#0B5B43] tabular-nums">
                              {formatRupiah(je.totalDebit)}
                            </td>
                            <td className="px-5 py-2 text-right font-mono text-[#0B5B43] tabular-nums">
                              {formatRupiah(je.totalCredit)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: MUTASI INTERNAL KAS & TRANSFER ANTAR SALDO DIGITAL */}
      {tab === 'mutasi' && (
        <div className="space-y-6">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMutasiScope('kas');
                setFeedback(null);
              }}
              className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
                mutasiScope === 'kas'
                  ? 'bg-white text-[#0B5B43] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Mutasi Antar Rekening KAS ({cashAccounts.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setMutasiScope('deposit');
                setFeedback(null);
              }}
              className={`rounded-md px-3.5 py-2 text-xs font-semibold whitespace-nowrap ${
                mutasiScope === 'deposit'
                  ? 'bg-white text-[#0B5B43] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Transfer Antar Saldo Digital ({depositTransfers.length})
            </button>
          </div>

          {mutasiScope === 'kas' ? (
            <>
              <form
                onSubmit={handleTransferSubmit}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Mutasi Internal Antar Rekening KAS
                    </h2>
                    <p className="mt-1 text-xs text-slate-600">
                      Pemindahan saldo antar rekening KAS menjaga total saldo konsolidasi ({formatRupiah(totalCashConsolidated)}) tetap konstan dan tidak memengaruhi omzet atau laba.
                    </p>
                  </div>
                  {editingInternalJournal && (
                    <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-950">
                      <span>
                        Sedang Mengedit <strong>{editingInternalJournal.referenceNumber}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={resetInternalForm}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                        <span>Batal Edit</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
                  <div>
                    <label htmlFor="mutasi-src" className="block font-semibold text-slate-700">
                      Rekening Sumber
                    </label>
                    <select
                      id="mutasi-src"
                      value={fromCashId}
                      onChange={(e) => setFromCashId(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                    >
                      {cashAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({formatRupiah(acc.balance)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="mutasi-dst" className="block font-semibold text-slate-700">
                      Rekening Tujuan
                    </label>
                    <select
                      id="mutasi-dst"
                      value={toCashId}
                      onChange={(e) => setToCashId(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                    >
                      {cashAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name} ({formatRupiah(acc.balance)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="mutasi-amt" className="block font-semibold text-slate-700">
                      Nominal Mutasi (Rp)
                    </label>
                    <input
                      id="mutasi-amt"
                      type="number"
                      min={1}
                      value={transferAmount}
                      onChange={(e) => setTransferAmount(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div>
                    <label htmlFor="mutasi-date" className="block font-semibold text-slate-700">
                      Tanggal Mutasi
                    </label>
                    <input
                      id="mutasi-date"
                      type="date"
                      value={transferDate}
                      onChange={(e) => setTransferDate(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                    />
                  </div>

                  <div>
                    <label htmlFor="mutasi-notes" className="block font-semibold text-slate-700">
                      Catatan Mutasi
                    </label>
                    <input
                      id="mutasi-notes"
                      type="text"
                      value={transferNotes}
                      onChange={(e) => setTransferNotes(e.target.value)}
                      placeholder="Misal: Setor tunai laci ke Bank"
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                  {editingInternalId && (
                    <button
                      type="button"
                      onClick={resetInternalForm}
                      className="inline-flex h-10 items-center rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      Batal Edit
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={submitting || !canCreateAccounting || cashAccounts.length < 2}
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {submitting
                        ? 'Memproses Mutasi...'
                        : editingInternalId
                        ? 'Simpan Perubahan Mutasi KAS'
                        : 'Eksekusi Mutasi Saldo'}
                    </span>
                  </button>
                </div>
              </form>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {cashAccounts.map((acc) => (
                  <div key={acc.id} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-slate-500">{acc.code}</span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                        {acc.type}
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">{acc.name}</div>
                    <div className="mt-2 font-mono text-lg font-bold text-[#0B5B43] tabular-nums">
                      {formatRupiah(acc.balance)}
                    </div>
                  </div>
                ))}
              </div>

              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 p-4">
                  <h3 className="text-sm font-bold text-slate-900">
                    Riwayat Mutasi Internal Antar Rekening KAS ({internalTransferJournals.length})
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Edit atau hapus mutasi jika terjadi salah pilih rekening atau nominal; saldo rekening KAS, Buku Kas &amp; Jurnal GL otomatis diperbarui.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Referensi &amp; Tanggal</th>
                        <th className="px-4 py-3 font-semibold">Dari Rekening</th>
                        <th className="px-4 py-3 font-semibold">Ke Rekening</th>
                        <th className="px-4 py-3 font-semibold text-right">Nominal</th>
                        <th className="px-4 py-3 font-semibold">Catatan</th>
                        <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {internalTransferJournals.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                            Belum ada riwayat mutasi internal antar rekening KAS.
                          </td>
                        </tr>
                      ) : (
                        internalTransferJournals.map((je) => {
                          const meta = extractInternalTransferMeta(je, cashAccounts);
                          return (
                            <tr
                              key={je.id}
                              className={editingInternalId === je.id ? 'bg-amber-50/60' : undefined}
                            >
                              <td className="px-4 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                                {je.referenceNumber}
                                <div className="text-[11px] text-slate-400">{je.entryDate}</div>
                              </td>
                              <td className="px-4 py-2.5 text-slate-700">{meta.fromName}</td>
                              <td className="px-4 py-2.5 font-medium text-[#0B5B43]">
                                {meta.toName}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                                {formatRupiah(meta.amount)}
                              </td>
                              <td className="px-4 py-2.5 text-slate-600">{meta.notes || '-'}</td>
                              <td className="px-4 py-2.5 text-right whitespace-nowrap">
                                {canCreateAccounting ? (
                                  confirmDeleteInternalId === je.id ? (
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={submitting}
                                        onClick={() => handleDeleteInternal(je.id)}
                                        className="rounded bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-50 whitespace-nowrap"
                                      >
                                        Ya, Hapus
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteInternalId(null)}
                                        className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                                      >
                                        Batal
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleStartEditInternal(je)}
                                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                      >
                                        <Pencil className="h-3 w-3" aria-hidden="true" />
                                        <span>Edit</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteInternalId(je.id)}
                                        className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                                      >
                                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                                        <span>Hapus</span>
                                      </button>
                                    </div>
                                  )
                                ) : (
                                  <span className="text-[11px] text-slate-400">-</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : (
            <>
              <form
                onSubmit={handleDepositTransferSubmit}
                className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Transfer Antar Saldo Digital (Misal Seabank (25) → Shopeepay)
                    </h2>
                    <p className="mt-1 text-xs text-slate-600">
                      Total Saldo Digital aktif saat ini: <span className="font-mono font-semibold text-[#0B5B43]">{formatRupiah(totalDepositConsolidated)}</span>. Pemindahan antar saldo digital menjaga total saldo digital tetap akurat dan mencatat biaya admin (jika ada) ke Beban Admin (6105) / Laba Rugi.
                    </p>
                  </div>
                  {editingDepTransferRecord && (
                    <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-950">
                      <span>
                        Sedang Mengedit <strong>{editingDepTransferRecord.transferNumber}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={resetDepTransferForm}
                        className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                        <span>Batal Edit</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                  <div>
                    <label htmlFor="ak-dtrf-src" className="block font-semibold text-slate-700">
                      Akun Saldo Digital Sumber
                    </label>
                    <select
                      id="ak-dtrf-src"
                      value={fromDepId}
                      onChange={(e) => setFromDepId(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                    >
                      {depositAccounts.map((dep) => (
                        <option key={dep.id} value={dep.id}>
                          {formatDepositDropdownLabel(dep, depositAccounts)} ({formatRupiah(dep.balance)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="ak-dtrf-dst" className="block font-semibold text-slate-700">
                      Akun Saldo Digital Tujuan
                    </label>
                    <select
                      id="ak-dtrf-dst"
                      value={toDepId}
                      onChange={(e) => setToDepId(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                    >
                      {depositAccounts.map((dep) => (
                        <option key={dep.id} value={dep.id}>
                          {formatDepositDropdownLabel(dep, depositAccounts)} ({formatRupiah(dep.balance)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="ak-dtrf-amt" className="block font-semibold text-slate-700">
                      Nominal Transfer Masuk Tujuan (Rp)
                    </label>
                    <input
                      id="ak-dtrf-amt"
                      type="number"
                      min={1}
                      value={depTransferAmount}
                      onChange={(e) => setDepTransferAmount(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div>
                    <label htmlFor="ak-dtrf-admin" className="block font-semibold text-slate-700">
                      Biaya Admin Transfer (Opsional, Rp)
                    </label>
                    <input
                      id="ak-dtrf-admin"
                      type="number"
                      min={0}
                      value={depTransferAdminFee}
                      onChange={(e) => setDepTransferAdminFee(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                    />
                  </div>

                  <div>
                    <label htmlFor="ak-dtrf-date" className="block font-semibold text-slate-700">
                      Tanggal Transfer
                    </label>
                    <input
                      id="ak-dtrf-date"
                      type="date"
                      value={depTransferDate}
                      onChange={(e) => setDepTransferDate(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                    />
                  </div>

                  <div>
                    <label htmlFor="ak-dtrf-notes" className="block font-semibold text-slate-700">
                      Catatan Transfer
                    </label>
                    <input
                      id="ak-dtrf-notes"
                      type="text"
                      value={depTransferNotes}
                      onChange={(e) => setDepTransferNotes(e.target.value)}
                      placeholder="Misal: Isi saldo Shopeepay dari Seabank (25)"
                      className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                    />
                  </div>
                </div>

                {depTransferJournalPreview && selectedFromDep && selectedToDep && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        Pratinjau Dampak Saldo &amp; Jurnal GL:
                      </span>
                      <span className="font-mono text-slate-700 tabular-nums">
                        {resolveDepositBalanceName(selectedFromDep)}:{' '}
                        <strong className="text-rose-700">
                          {formatRupiah(selectedFromDep.balance - depTransferTotalOut)}
                        </strong>{' '}
                        · {resolveDepositBalanceName(selectedToDep)}:{' '}
                        <strong className="text-[#0B5B43]">
                          {formatRupiah(selectedToDep.balance + depTransferAmtNum)}
                        </strong>
                      </span>
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-[11px]">
                      {depTransferJournalPreview.lines.map((jl) => (
                        <div
                          key={jl.id}
                          className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5"
                        >
                          <span className="text-slate-700 truncate">
                            {jl.accountCode} · {jl.accountName}
                          </span>
                          <span
                            className={`font-mono font-semibold tabular-nums whitespace-nowrap ${
                              jl.debit > 0 ? 'text-[#0B5B43]' : 'text-[#F99B17]'
                            }`}
                          >
                            {jl.debit > 0
                              ? `D ${formatRupiah(jl.debit)}`
                              : `K ${formatRupiah(jl.credit)}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                  {editingDepTransferId && (
                    <button
                      type="button"
                      onClick={resetDepTransferForm}
                      className="inline-flex h-10 items-center rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      Batal Edit
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={
                      submitting ||
                      !canCreateAccounting ||
                      depositAccounts.length < 2 ||
                      fromDepId === toDepId ||
                      depTransferAmtNum <= 0
                    }
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {submitting
                        ? 'Memproses Transfer...'
                        : editingDepTransferId
                        ? 'Simpan Perubahan Transfer'
                        : 'Eksekusi Transfer Antar Saldo Digital'}
                    </span>
                  </button>
                </div>
              </form>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {depositAccounts.map((dep) => (
                  <div key={dep.id} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-semibold text-slate-500">{dep.code}</span>
                      <span className="text-[11px] font-semibold text-slate-600">
                        {dep.provider}
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">
                      {resolveDepositBalanceName(dep)}
                    </div>
                    <div className="mt-2 font-mono text-lg font-bold text-[#0B5B43] tabular-nums">
                      {formatRupiah(dep.balance)}
                    </div>
                  </div>
                ))}
              </div>

              <section className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 p-4">
                  <h3 className="text-sm font-bold text-slate-900">
                    Riwayat Transfer Antar Saldo Digital ({depositTransfers.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Referensi &amp; Tanggal</th>
                        <th className="px-4 py-3 font-semibold">Dari Saldo</th>
                        <th className="px-4 py-3 font-semibold">Ke Saldo</th>
                        <th className="px-4 py-3 font-semibold text-right">Masuk Tujuan</th>
                        <th className="px-4 py-3 font-semibold text-right">Biaya Admin</th>
                        <th className="px-4 py-3 font-semibold text-right">Keluar Sumber</th>
                        <th className="px-4 py-3 font-semibold">Catatan</th>
                        <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {depositTransfers.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                            Belum ada catatan transfer antar saldo digital.
                          </td>
                        </tr>
                      ) : (
                        depositTransfers.map((trf) => (
                          <tr
                            key={trf.id}
                            className={editingDepTransferId === trf.id ? 'bg-amber-50/60' : undefined}
                          >
                            <td className="px-4 py-2.5 font-mono text-slate-800 whitespace-nowrap">
                              {trf.transferNumber}
                              <div className="text-[11px] text-slate-400">{trf.transferDate}</div>
                            </td>
                            <td className="px-4 py-2.5 text-slate-700">{trf.fromDepositAccountName}</td>
                            <td className="px-4 py-2.5 font-medium text-[#0B5B43]">
                              {trf.toDepositAccountName}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0B5B43] tabular-nums whitespace-nowrap">
                              +{formatRupiah(trf.amount)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-amber-700 tabular-nums whitespace-nowrap">
                              {formatRupiah(trf.adminFee)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                              -{formatRupiah(trf.totalFromOut)}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600">{trf.notes || '-'}</td>
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              {canCreateAccounting ? (
                                confirmDeleteDepTransferId === trf.id ? (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() => handleDeleteDepTransfer(trf.id)}
                                      className="rounded bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-50 whitespace-nowrap"
                                    >
                                      Ya, Hapus
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteDepTransferId(null)}
                                      className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                                    >
                                      Batal
                                    </button>
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditDepTransfer(trf)}
                                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteDepTransferId(trf.id)}
                                      className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                                    >
                                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                                      <span>Hapus</span>
                                    </button>
                                  </div>
                                )
                              ) : (
                                <span className="text-[11px] text-slate-400">-</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* TAB 3: BIAYA USAHA (TERMASUK CUSTOM) & MODAL / PRIVE */}
      {tab === 'biaya' && (
        <div className="space-y-6">
          <form
            onSubmit={handleExpenseSubmit}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Catat Biaya Operasional, Biaya Custom &amp; Modal/Prive
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Pilih Kategori Biaya Custom (misal Listrik/Sewa/Transport/Kemasan) atau buat kategori custom baru agar langsung tercatat ke akun GL masing-masing.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {editingExpenseRecord && (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-950">
                    <span>
                      Mengedit <strong>{editingExpenseRecord.expenseCode}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={resetExpenseForm}
                      className="inline-flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                      <span>Batal Edit</span>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setShowNewCustomCat((prev) => !prev)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#0B5B43] px-3 text-xs font-semibold text-[#0B5B43] hover:bg-emerald-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{showNewCustomCat ? 'Tutup Form Kategori' : 'Tambah Kategori Biaya Custom'}</span>
                </button>
              </div>
            </div>

            {showNewCustomCat && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3 text-xs">
                <div className="font-bold text-[#0B5B43]">Buat Kategori Biaya Custom Baru</div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label htmlFor="new-cat-code" className="block font-semibold text-slate-700">
                      Kode *
                    </label>
                    <input
                      id="new-cat-code"
                      type="text"
                      value={newCatCode}
                      onChange={(e) => setNewCatCode(e.target.value)}
                      placeholder="LISTRIK"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono uppercase"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="new-cat-name" className="block font-semibold text-slate-700">
                      Nama Kategori Biaya *
                    </label>
                    <input
                      id="new-cat-name"
                      type="text"
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      placeholder="Listrik, Internet & Token Toko"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5"
                    />
                  </div>
                  <div>
                    <label htmlFor="new-cat-gl" className="block font-semibold text-slate-700">
                      Kode Akun GL
                    </label>
                    <input
                      id="new-cat-gl"
                      type="text"
                      value={newCatAccountCode}
                      onChange={(e) => setNewCatAccountCode(e.target.value)}
                      placeholder="6106"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submitting || !newCatCode.trim() || !newCatName.trim()}
                    onClick={handleCreateCustomCat}
                    className="h-9 rounded-lg bg-[#0B5B43] px-4 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50"
                  >
                    Simpan Kategori Custom
                  </button>
                </div>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
              <div>
                <label htmlFor="exp-type" className="block font-semibold text-slate-700">
                  Jenis Transaksi
                </label>
                <select
                  id="exp-type"
                  value={entryType}
                  onChange={(e) => setEntryType(e.target.value as ExpenseCategoryType)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold"
                >
                  <option value="OPERASIONAL">Beban Operasional</option>
                  <option value="CUSTOM">Biaya Custom (Kategori Fleksibel)</option>
                  <option value="ADMIN_BANK">Beban Admin Bank</option>
                  <option value="PRIVE">Prive Pemilik (-)</option>
                  <option value="MODAL">Setoran Modal / Saldo Awal (Pemilik / Investor) (+)</option>
                </select>
              </div>

              {entryType === 'CUSTOM' && (
                <div>
                  <label htmlFor="exp-custom-cat" className="block font-semibold text-[#0B5B43]">
                    Pilih Kategori Custom *
                  </label>
                  <select
                    id="exp-custom-cat"
                    value={customCategoryId}
                    onChange={(e) => setCustomCategoryId(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 px-2.5 text-xs font-semibold"
                  >
                    {customExpenseCategories.length === 0 ? (
                      <option value="">-- Tambah kategori custom dulu --</option>
                    ) : (
                      customExpenseCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.accountCode} · {cat.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="exp-kas" className="block font-semibold text-slate-700">
                  Rekening KAS
                </label>
                <select
                  id="exp-kas"
                  value={expCashId}
                  onChange={(e) => setExpCashId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium"
                >
                  {cashAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatRupiah(acc.balance)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="exp-amt" className="block font-semibold text-slate-700">
                  Nominal (Rp)
                </label>
                <input
                  id="exp-amt"
                  type="number"
                  min={1}
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="exp-date" className="block font-semibold text-slate-700">
                  Tanggal
                </label>
                <input
                  id="exp-date"
                  type="date"
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                />
              </div>

              <div className={entryType === 'CUSTOM' ? 'sm:col-span-2 lg:col-span-5' : ''}>
                <label htmlFor="exp-desc" className="block font-semibold text-slate-700">
                  Keterangan *
                </label>
                <input
                  id="exp-desc"
                  type="text"
                  required
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  placeholder="Listrik / Internet / Gaji / Sewa Kios"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                />
              </div>
            </div>

            {expenseJournalPreview && selectedExpCash && (
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">
                    Pratinjau Dampak Saldo &amp; Jurnal GL:
                  </span>
                  <span className="font-mono text-slate-700 tabular-nums">
                    {selectedExpCash.name}: {formatRupiah(selectedExpCash.balance)} →{' '}
                    <strong
                      className={entryType === 'MODAL' ? 'text-[#0B5B43]' : 'text-rose-700'}
                    >
                      {formatRupiah(
                        entryType === 'MODAL'
                          ? selectedExpCash.balance + expAmountNum
                          : selectedExpCash.balance - expAmountNum
                      )}
                    </strong>
                  </span>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2 text-[11px]">
                  {expenseJournalPreview.lines.map((jl) => (
                    <div
                      key={jl.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5"
                    >
                      <span className="text-slate-700 truncate">
                        {jl.accountCode} · {jl.accountName}
                      </span>
                      <span
                        className={`font-mono font-semibold tabular-nums whitespace-nowrap ${
                          jl.debit > 0 ? 'text-[#0B5B43]' : 'text-[#F99B17]'
                        }`}
                      >
                        {jl.debit > 0
                          ? `D ${formatRupiah(jl.debit)}`
                          : `K ${formatRupiah(jl.credit)}`}
                      </span>
                    </div>
                  ))}
                </div>
                {entryType === 'MODAL' && (
                  <p className="text-[11px] text-slate-600">
                    Setoran Modal / Saldo Awal otomatis menambah saldo Rekening KAS, tercatat pada Buku Kas, Jurnal GL (3101), dan rincian Modal Disetor di Neraca tanpa memengaruhi Laba/Rugi maupun Pengeluaran Harian Kasir.
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              {editingExpenseId && (
                <button
                  type="button"
                  onClick={resetExpenseForm}
                  className="inline-flex h-10 items-center rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Batal Edit
                </button>
              )}
              <button
                type="submit"
                disabled={submitting || !canCreateAccounting || cashAccounts.length === 0}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <PlusCircle className="h-4 w-4" aria-hidden="true" />
                <span>
                  {submitting
                    ? 'Menyimpan...'
                    : editingExpenseId
                    ? 'Simpan Perubahan Biaya / Modal'
                    : 'Catat Biaya / Modal ke GL'}
                </span>
              </button>
            </div>
          </form>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Beban Operasional</span>
              <div className="mt-2 font-mono text-lg font-bold text-rose-700 tabular-nums">
                {formatRupiah(expenseTotals.ops)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Biaya Custom</span>
              <div className="mt-2 font-mono text-lg font-bold text-rose-700 tabular-nums">
                {formatRupiah(expenseTotals.custom)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Beban Admin Bank</span>
              <div className="mt-2 font-mono text-lg font-bold text-amber-700 tabular-nums">
                {formatRupiah(expenseTotals.adminBank)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Prive Pemilik</span>
              <div className="mt-2 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatRupiah(expenseTotals.prive)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <span className="text-xs text-slate-500">Setoran Modal Masuk</span>
              <div className="mt-2 font-mono text-lg font-bold text-[#0B5B43] tabular-nums">
                {formatRupiah(expenseTotals.modal)}
              </div>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-4">
              <h3 className="text-sm font-bold text-slate-900">
                Riwayat Biaya, Biaya Custom, Prive &amp; Modal ({expenses.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Tanggal &amp; Kode</th>
                    <th className="px-4 py-3 font-semibold">Kategori &amp; Akun GL</th>
                    <th className="px-4 py-3 font-semibold">Keterangan</th>
                    <th className="px-4 py-3 font-semibold">Rekening KAS</th>
                    <th className="px-4 py-3 font-semibold text-right">Nominal</th>
                    <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Belum ada catatan biaya operasional atau setoran modal.
                      </td>
                    </tr>
                  ) : (
                    expenses.map((ex) => {
                      const isSynthetic = isSyntheticTopupExpense(ex, depositTopups);
                      return (
                        <tr
                          key={ex.id}
                          className={editingExpenseId === ex.id ? 'bg-amber-50/60' : undefined}
                        >
                          <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                            {ex.expenseCode}
                            <div className="text-[11px] text-slate-400">{ex.entryDate}</div>
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-800">
                              {ex.customCategoryName || EXPENSE_TYPE_LABELS[ex.entryType]}
                            </span>
                            {ex.accountCode && (
                              <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                                GL {ex.accountCode}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{ex.description}</td>
                          <td className="px-4 py-2.5 text-slate-600">{ex.cashAccountName}</td>
                          <td
                            className={`px-4 py-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                              ex.entryType === 'MODAL' ? 'text-[#0B5B43]' : 'text-rose-700'
                            }`}
                          >
                            {ex.entryType === 'MODAL' ? '+' : '-'}
                            {formatRupiah(ex.amount)}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            {isSynthetic ? (
                              <span className="text-[11px] text-slate-400">Otomatis Top Up</span>
                            ) : canCreateAccounting ? (
                              confirmDeleteExpenseId === ex.id ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={() => handleDeleteExpense(ex.id)}
                                    className="rounded bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-50 whitespace-nowrap"
                                  >
                                    Ya, Hapus
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteExpenseId(null)}
                                    className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditExpense(ex)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                  >
                                    <Pencil className="h-3 w-3" aria-hidden="true" />
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteExpenseId(ex.id)}
                                    className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                                  >
                                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    <span>Hapus</span>
                                  </button>
                                </div>
                              )
                            ) : (
                              <span className="text-[11px] text-slate-400">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: UTANG SUPPLIER (AP) */}
      {tab === 'utang' && (
        <div className="space-y-6">
          {editingPurchaseRecord && (
            <form
              onSubmit={handleSaveEditPurchase}
              className="rounded-xl border border-amber-300 bg-white p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Edit Faktur Utang / Pembelian {editingPurchaseRecord.invoiceNumber}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Menyimpan perubahan faktur otomatis memperbarui stok Gudang/Toko, sisa utang AP, saldo KAS &amp; Jurnal GL.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingPurchaseId(null)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Batal Edit Faktur</span>
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
                <div>
                  <label htmlFor="ak-pur-sup" className="block font-semibold text-slate-700">
                    Supplier *
                  </label>
                  <select
                    id="ak-pur-sup"
                    value={editPurSupplierId}
                    onChange={(e) => setEditPurSupplierId(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium"
                  >
                    {suppliers.map((sup) => (
                      <option key={sup.id} value={sup.id}>
                        {sup.code} — {sup.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="ak-pur-inv" className="block font-semibold text-slate-700">
                    No. Faktur Supplier
                  </label>
                  <input
                    id="ak-pur-inv"
                    type="text"
                    value={editPurSupInv}
                    onChange={(e) => setEditPurSupInv(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="ak-pur-date" className="block font-semibold text-slate-700">
                    Tanggal Faktur *
                  </label>
                  <input
                    id="ak-pur-date"
                    type="date"
                    required
                    value={editPurDate}
                    onChange={(e) => setEditPurDate(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono text-xs"
                  />
                </div>

                <div>
                  <label htmlFor="ak-pur-loc" className="block font-semibold text-slate-700">
                    Lokasi Stok *
                  </label>
                  <select
                    id="ak-pur-loc"
                    value={editPurLocation}
                    onChange={(e) => setEditPurLocation(e.target.value as StockLocation)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
                  >
                    <option value="GUDANG">GUDANG</option>
                    <option value="TOKO">TOKO</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="ak-pur-method" className="block font-semibold text-slate-700">
                    Metode Pembayaran *
                  </label>
                  <select
                    id="ak-pur-method"
                    value={editPurMethod}
                    onChange={(e) => setEditPurMethod(e.target.value as PurchasePaymentMethod)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
                  >
                    <option value="KREDIT">Kredit (Utang Supplier / AP)</option>
                    <option value="TUNAI_KAS">Bayar Langsung via KAS</option>
                  </select>
                </div>
              </div>

              {editPurMethod === 'TUNAI_KAS' && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 text-xs">
                  <label htmlFor="ak-pur-kas" className="block font-semibold text-[#0B5B43]">
                    Rekening KAS Pembayaran *
                  </label>
                  <select
                    id="ak-pur-kas"
                    value={editPurCashId}
                    onChange={(e) => setEditPurCashId(e.target.value)}
                    className="mt-1.5 h-9 w-full max-w-md rounded-lg border border-emerald-200 bg-white px-3 text-xs"
                  >
                    {cashAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatRupiah(acc.balance)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">Rincian Item Pembelian</span>
                  <button
                    type="button"
                    onClick={handleAddEditPurchaseLine}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#0B5B43] px-2.5 text-[11px] font-semibold text-[#0B5B43] hover:bg-emerald-50"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    <span>Tambah Item</span>
                  </button>
                </div>

                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-3 py-2 font-semibold">SKU Barang Fisik</th>
                        <th className="w-24 px-3 py-2 font-semibold text-right">Qty</th>
                        <th className="w-36 px-3 py-2 font-semibold text-right">Harga Beli (Rp)</th>
                        <th className="min-w-[180px] px-3 py-2 font-semibold">Masa Aktif / Garansi</th>
                        <th className="w-32 px-3 py-2 font-semibold text-right">Subtotal</th>
                        <th className="w-16 px-3 py-2 text-center font-semibold">Hapus</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {editPurLines.map((row) => {
                        const prod = physicalProducts.find((p) => p.id === row.productId);
                        const life = prod
                          ? resolveProductLifecycleType(
                              prod.categoryCode,
                              prod.categoryName,
                              prod.productType,
                              productCategories
                            )
                          : 'NONE';
                        const lineSub =
                          (Math.max(0, Number(row.qty) || 0) * Math.max(0, Number(row.unitCost) || 0));
                        return (
                          <tr key={row.rowKey}>
                            <td className="px-3 py-2">
                              <select
                                value={row.productId}
                                onChange={(e) => {
                                  const nextProd = physicalProducts.find(
                                    (p) => p.id === e.target.value
                                  );
                                  setEditPurLines((prev) =>
                                    prev.map((r) =>
                                      r.rowKey === row.rowKey
                                        ? {
                                            ...r,
                                            productId: e.target.value,
                                            unitCost: String(nextProd?.purchasePrice ?? r.unitCost),
                                            expiryDate: nextProd?.expiryDate ?? '',
                                            warrantyMonths: String(nextProd?.warrantyMonths ?? 0),
                                          }
                                        : r
                                    )
                                  );
                                }}
                                className="h-9 w-full rounded border border-slate-200 bg-white px-2 text-xs"
                              >
                                {physicalProducts.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.sku} — {p.name}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                min={1}
                                value={row.qty}
                                onChange={(e) =>
                                  setEditPurLines((prev) =>
                                    prev.map((r) =>
                                      r.rowKey === row.rowKey ? { ...r, qty: e.target.value } : r
                                    )
                                  )
                                }
                                className="h-9 w-full rounded border border-slate-200 px-2 text-right font-mono tabular-nums"
                              />
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                min={0}
                                value={row.unitCost}
                                onChange={(e) =>
                                  setEditPurLines((prev) =>
                                    prev.map((r) =>
                                      r.rowKey === row.rowKey
                                        ? { ...r, unitCost: e.target.value }
                                        : r
                                    )
                                  )
                                }
                                className="h-9 w-full rounded border border-slate-200 px-2 text-right font-mono tabular-nums"
                              />
                            </td>
                            <td className="px-3 py-2">
                              {life === 'EXPIRY' ? (
                                <input
                                  type="date"
                                  value={row.expiryDate}
                                  onChange={(e) =>
                                    setEditPurLines((prev) =>
                                      prev.map((r) =>
                                        r.rowKey === row.rowKey
                                          ? { ...r, expiryDate: e.target.value }
                                          : r
                                      )
                                    )
                                  }
                                  className="h-9 w-full rounded border border-slate-200 px-2 font-mono text-xs"
                                />
                              ) : life === 'WARRANTY' ? (
                                <input
                                  type="number"
                                  min={0}
                                  value={row.warrantyMonths}
                                  onChange={(e) =>
                                    setEditPurLines((prev) =>
                                      prev.map((r) =>
                                        r.rowKey === row.rowKey
                                          ? { ...r, warrantyMonths: e.target.value }
                                          : r
                                      )
                                    )
                                  }
                                  placeholder="Garansi (bln)"
                                  className="h-9 w-full rounded border border-slate-200 px-2 font-mono text-xs"
                                />
                              ) : (
                                <span className="text-[11px] text-slate-400">-</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                              {formatRupiah(lineSub)}
                            </td>
                            <td className="px-3 py-2 text-center">
                              <button
                                type="button"
                                disabled={editPurLines.length <= 1}
                                onClick={() =>
                                  setEditPurLines((prev) =>
                                    prev.length > 1
                                      ? prev.filter((r) => r.rowKey !== row.rowKey)
                                      : prev
                                  )
                                }
                                className="rounded p-1 text-rose-600 hover:bg-rose-50 disabled:opacity-30"
                                aria-label="Hapus baris"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 text-xs">
                <div>
                  <label htmlFor="ak-pur-other" className="block font-semibold text-slate-700">
                    Ongkir / Biaya Lain (Rp)
                  </label>
                  <input
                    id="ak-pur-other"
                    type="number"
                    min={0}
                    value={editPurOtherCost}
                    onChange={(e) => setEditPurOtherCost(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="ak-pur-notes" className="block font-semibold text-slate-700">
                    Catatan Faktur
                  </label>
                  <input
                    id="ak-pur-notes"
                    type="text"
                    value={editPurNotes}
                    onChange={(e) => setEditPurNotes(e.target.value)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 px-3 text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  onClick={() => setEditingPurchaseId(null)}
                  className="inline-flex h-10 items-center rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting || editPurLines.length === 0}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0B5B43] px-5 text-xs font-bold text-white hover:bg-[#084432] disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>{submitting ? 'Menyimpan...' : 'Simpan Perubahan Faktur'}</span>
                </button>
              </div>
            </form>
          )}

          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-5">
              <h2 className="text-base font-bold text-slate-900">
                Daftar Utang Supplier (Account Payable)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Kelola pelunasan utang supplier serta edit atau hapus faktur/pelunasan jika terjadi kesalahan pencatatan; seluruh stok, saldo KAS &amp; Jurnal GL diperbarui otomatis.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">No. Faktur Pembelian</th>
                    <th className="px-4 py-3 font-semibold">Supplier</th>
                    <th className="px-4 py-3 font-semibold text-right">Total Faktur</th>
                    <th className="px-4 py-3 font-semibold text-right">Sisa Utang</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Pelunasan &amp; Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {purchases.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        Belum ada faktur pembelian supplier.
                      </td>
                    </tr>
                  ) : (
                    purchases.map((pur) => (
                      <tr
                        key={pur.id}
                        className={editingPurchaseId === pur.id ? 'bg-amber-50/60' : undefined}
                      >
                        <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {pur.invoiceNumber}
                          <div className="text-[11px] font-normal text-slate-400">
                            {pur.purchaseDate} · {pur.targetLocation ?? 'GUDANG'}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900">{pur.supplierName}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatRupiah(pur.grandTotal)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-rose-700 tabular-nums whitespace-nowrap">
                          {formatRupiah(pur.remainingDebt)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-block rounded px-2 py-0.5 text-[11px] font-bold ${
                              pur.paymentStatus === 'LUNAS'
                                ? 'bg-emerald-100 text-[#0B5B43]'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {pur.paymentStatus === 'LUNAS' ? 'LUNAS' : 'BELUM LUNAS'}
                          </span>
                          {pur.paymentStatus === 'LUNAS' && (
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {pur.cashAccountName}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex flex-col items-end gap-1.5">
                            {pur.remainingDebt > 0 ? (
                              payingPurchaseId === pur.id ? (
                                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  <select
                                    aria-label={`Rekening KAS untuk ${pur.invoiceNumber}`}
                                    value={apCashId}
                                    onChange={(e) => setApCashId(e.target.value)}
                                    className="h-8 rounded border border-slate-200 bg-white px-2 text-[11px]"
                                  >
                                    {cashAccounts.map((acc) => (
                                      <option key={acc.id} value={acc.id}>
                                        {acc.name} ({formatRupiah(acc.balance)})
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => handlePayAp(pur.id)}
                                    disabled={submitting}
                                    className="inline-flex h-8 items-center gap-1 rounded bg-[#0B5B43] px-2.5 text-[11px] font-semibold text-white"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Bayar</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPayingPurchaseId(null)}
                                    className="h-8 rounded border border-slate-200 px-2 text-[11px] font-semibold text-slate-600"
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setPayingPurchaseId(pur.id)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-[#F99B17] px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-[#e18910] whitespace-nowrap"
                                  >
                                    <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Lunasi Utang</span>
                                  </button>
                                  {canCreateAccounting && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleStartEditPurchase(pur)}
                                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                      >
                                        <Pencil className="h-3 w-3" aria-hidden="true" />
                                        <span>Edit Faktur</span>
                                      </button>
                                      {confirmDeletePurchaseId === pur.id ? (
                                        <div className="inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={submitting}
                                            onClick={() => handleDeletePurchase(pur.id)}
                                            className="rounded bg-rose-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-800 whitespace-nowrap"
                                          >
                                            Ya, Hapus
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeletePurchaseId(null)}
                                            className="rounded border border-slate-200 px-2 py-1.5 text-[11px] font-semibold text-slate-600"
                                          >
                                            Batal
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeletePurchaseId(pur.id)}
                                          className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                                        >
                                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                                          <span>Hapus</span>
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              )
                            ) : editingApPaymentId === pur.id ? (
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                <select
                                  aria-label={`Ubah rekening pelunasan ${pur.invoiceNumber}`}
                                  value={editApCashId}
                                  onChange={(e) => setEditApCashId(e.target.value)}
                                  className="h-8 rounded border border-slate-200 bg-white px-2 text-[11px]"
                                >
                                  {cashAccounts.map((acc) => (
                                    <option key={acc.id} value={acc.id}>
                                      {acc.name} ({formatRupiah(acc.balance)})
                                    </option>
                                  ))}
                                </select>
                                <input
                                  type="date"
                                  aria-label={`Tanggal pelunasan ${pur.invoiceNumber}`}
                                  value={editApDate}
                                  onChange={(e) => setEditApDate(e.target.value)}
                                  className="h-8 rounded border border-slate-200 px-2 font-mono text-[11px]"
                                />
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => handleSaveEditApPayment(pur.id)}
                                  className="rounded bg-[#0B5B43] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#084432] whitespace-nowrap"
                                >
                                  Simpan
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingApPaymentId(null)}
                                  className="rounded border border-slate-200 px-2 py-1.5 text-[11px] font-semibold text-slate-600"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                {canCreateAccounting && pur.paymentMethod === 'KREDIT' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditApPayment(pur)}
                                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" />
                                      <span>Edit Bayar</span>
                                    </button>
                                    {confirmCancelApId === pur.id ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={submitting}
                                          onClick={() => handleCancelApPayment(pur.id)}
                                          className="rounded bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800 whitespace-nowrap"
                                        >
                                          Ya, Batal Lunas
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmCancelApId(null)}
                                          className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600"
                                        >
                                          Batal
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmCancelApId(pur.id)}
                                        className="rounded border border-amber-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-50 whitespace-nowrap"
                                      >
                                        Batal Lunas
                                      </button>
                                    )}
                                  </>
                                )}
                                {canCreateAccounting && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditPurchase(pur)}
                                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                    >
                                      <Pencil className="h-3 w-3" aria-hidden="true" />
                                      <span>Edit Faktur</span>
                                    </button>
                                    {confirmDeletePurchaseId === pur.id ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={submitting}
                                          onClick={() => handleDeletePurchase(pur.id)}
                                          className="rounded bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800 whitespace-nowrap"
                                        >
                                          Ya, Hapus
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeletePurchaseId(null)}
                                          className="rounded border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600"
                                        >
                                          Batal
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeletePurchaseId(pur.id)}
                                        className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
                                      >
                                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                                        <span>Hapus</span>
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
