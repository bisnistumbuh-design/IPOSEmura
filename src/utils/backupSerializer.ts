import type { EmuraBackupPayload } from '../types/emura';

export function computeBackupChecksum(data: EmuraBackupPayload['data']): string {
  const json = JSON.stringify(data);
  let hash = 2166136261;
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildBackupPayload(params: {
  exportedBy: string;
  tenantName: string;
  data: EmuraBackupPayload['data'];
}): EmuraBackupPayload {
  return {
    format: 'emura-backup-v2',
    exportedAt: new Date().toISOString(),
    exportedBy: params.exportedBy,
    tenantName: params.tenantName,
    counts: {
      products: params.data.products.length,
      cashAccounts: params.data.cashAccounts.length,
      depositAccounts: params.data.depositAccounts.length,
      suppliers: params.data.suppliers.length,
      customers: params.data.customers.length,
      salesTransactions: params.data.salesTransactions.length,
      purchases: params.data.purchases.length,
    },
    checksum: computeBackupChecksum(params.data),
    data: params.data,
  };
}

export function downloadBackupJsonFile(payload: EmuraBackupPayload): string {
  const filename = `emura-backup-${payload.exportedAt.slice(0, 10)}.json`;
  const jsonText = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

const ARRAY_KEYS: Array<keyof EmuraBackupPayload['data']> = [
  'products',
  'cashAccounts',
  'depositAccounts',
  'suppliers',
  'customers',
  'discountRules',
  'customExpenseCategories',
  'salesTransactions',
  'purchases',
  'stockTransfers',
  'expenses',
  'depositTopups',
  'customerPayments',
  'rewardRedemptions',
  'journalEntries',
  'permissionOverrides',
];

function stripDangerousKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripDangerousKeys);
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      clean[k] = stripDangerousKeys(v);
    }
    return clean;
  }
  return value;
}

export function parseAndValidateBackupJson(
  rawText: string
): { ok: true; payload: EmuraBackupPayload } | { ok: false; message: string } {
  try {
    const parsedRaw = JSON.parse(rawText);
    const parsed = stripDangerousKeys(parsedRaw) as Partial<EmuraBackupPayload>;

    if (!parsed || typeof parsed !== 'object' || parsed.format !== 'emura-backup-v2') {
      return {
        ok: false,
        message: 'Format file backup tidak dikenali (harus berformat emura-backup-v2).',
      };
    }

    if (!parsed.data || typeof parsed.data !== 'object') {
      return { ok: false, message: 'Struktur data di dalam file backup kosong atau rusak.' };
    }

    for (const key of ARRAY_KEYS) {
      if (!Array.isArray(parsed.data[key])) {
        return {
          ok: false,
          message: `Bagian "${key}" pada file backup tidak valid atau bukan array.`,
        };
      }
    }

    if (
      parsed.data.productCategories !== undefined &&
      !Array.isArray(parsed.data.productCategories)
    ) {
      return {
        ok: false,
        message: 'Bagian "productCategories" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.productKinds !== undefined &&
      !Array.isArray(parsed.data.productKinds)
    ) {
      return {
        ok: false,
        message: 'Bagian "productKinds" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.discountCodes !== undefined &&
      !Array.isArray(parsed.data.discountCodes)
    ) {
      return {
        ok: false,
        message: 'Bagian "discountCodes" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.stockAdjustments !== undefined &&
      !Array.isArray(parsed.data.stockAdjustments)
    ) {
      return {
        ok: false,
        message: 'Bagian "stockAdjustments" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.dailyCashierRecaps !== undefined &&
      !Array.isArray(parsed.data.dailyCashierRecaps)
    ) {
      return {
        ok: false,
        message: 'Bagian "dailyCashierRecaps" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.depositTransfers !== undefined &&
      !Array.isArray(parsed.data.depositTransfers)
    ) {
      return {
        ok: false,
        message: 'Bagian "depositTransfers" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.dailyDepositChecks !== undefined &&
      !Array.isArray(parsed.data.dailyDepositChecks)
    ) {
      return {
        ok: false,
        message: 'Bagian "dailyDepositChecks" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.dailyStockChecks !== undefined &&
      !Array.isArray(parsed.data.dailyStockChecks)
    ) {
      return {
        ok: false,
        message: 'Bagian "dailyStockChecks" pada file backup tidak valid.',
      };
    }

    if (
      parsed.data.dailyCashExpenses !== undefined &&
      !Array.isArray(parsed.data.dailyCashExpenses)
    ) {
      return {
        ok: false,
        message: 'Bagian "dailyCashExpenses" pada file backup tidak valid.',
      };
    }

    const expectedChecksum = computeBackupChecksum(parsed.data as EmuraBackupPayload['data']);
    if (parsed.checksum && parsed.checksum !== expectedChecksum) {
      return {
        ok: false,
        message:
          'Checksum integritas file backup tidak cocok. File mungkin telah dimodifikasi atau terpotong.',
      };
    }

    return {
      ok: true,
      payload: parsed as EmuraBackupPayload,
    };
  } catch {
    return {
      ok: false,
      message: 'File bukan JSON yang valid dan tidak dapat dibaca.',
    };
  }
}
