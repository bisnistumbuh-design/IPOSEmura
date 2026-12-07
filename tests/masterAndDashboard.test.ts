import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDashboardKpiForRange,
  getDefaultDashboardSelection,
  resolveDashboardDateRange,
} from '../src/utils/dashboardPeriod';
import { resolveCustomerDiscount } from '../src/utils/posCalculator';
import {
  canManageAppUsers,
  canManageCatalogAndSuppliers,
  canManageFinanceAccounts,
  canViewProfitLossReport,
  hasModuleAccess,
} from '../src/utils/rbac';
import { DEMO_CUSTOMERS, DEMO_DISCOUNT_RULES, DEMO_PRODUCTS } from '../src/data/demoData';

test('Dashboard Period: Harian, Mingguan, Bulanan, Tahunan, dan Rentang Kustom dihitung akurat', () => {
  const base = getDefaultDashboardSelection('2026-12-04');

  const daily = resolveDashboardDateRange({ ...base, period: 'harian', dailyDate: '2026-12-04' });
  assert.equal(daily.isValid, true);
  assert.equal(daily.startDate, '2026-12-04');
  assert.equal(daily.endDate, '2026-12-04');
  assert.equal(daily.daysCount, 1);

  const weekly = resolveDashboardDateRange({ ...base, period: 'mingguan', weeklyDate: '2026-12-04' });
  assert.equal(weekly.isValid, true);
  assert.equal(weekly.startDate, '2026-11-30');
  assert.equal(weekly.endDate, '2026-12-06');
  assert.equal(weekly.daysCount, 7);

  const monthly = resolveDashboardDateRange({ ...base, period: 'bulanan', monthlyValue: '2026-02' });
  assert.equal(monthly.isValid, true);
  assert.equal(monthly.startDate, '2026-02-01');
  assert.equal(monthly.endDate, '2026-02-28');
  assert.equal(monthly.daysCount, 28);

  const yearly = resolveDashboardDateRange({ ...base, period: 'tahunan', yearlyValue: '2024' });
  assert.equal(yearly.isValid, true);
  assert.equal(yearly.daysCount, 366);

  const invalidRange = resolveDashboardDateRange({
    ...base,
    period: 'rentang',
    rangeStart: '2026-12-10',
    rangeEnd: '2026-12-04',
  });
  assert.equal(invalidRange.isValid, false);

  const validRange = resolveDashboardDateRange({
    ...base,
    period: 'rentang',
    rangeStart: '2026-12-01',
    rangeEnd: '2026-12-05',
  });
  assert.equal(validRange.isValid, true);
  assert.equal(validRange.daysCount, 5);

  const kpi = computeDashboardKpiForRange({ range: validRange, products: DEMO_PRODUCTS });
  assert.ok(kpi.omzet > 0);
  assert.equal(kpi.labaKotor, kpi.omzet - kpi.hpp);
});

test('Diskon Pelanggan 3 Level (BARU, LOYAL, VIP) dan diskon khusus pelanggan terhitung tepat', () => {
  const umum = DEMO_CUSTOMERS[0];
  const vipCustom = DEMO_CUSTOMERS[2]; // Siti Rahmawati (LOYAL -> 5% max 35.000)
  const vipReseller = DEMO_CUSTOMERS[3]; // Toko Sinar Celluler (VIP -> 8% + 2% custom)

  const resUmum = resolveCustomerDiscount({
    customer: umum,
    rules: DEMO_DISCOUNT_RULES,
    subtotalAfterItemDiscount: 200_000,
  });
  assert.equal(resUmum.totalCustomerDiscount, 0);

  const resLoyal = resolveCustomerDiscount({
    customer: vipCustom,
    rules: DEMO_DISCOUNT_RULES,
    subtotalAfterItemDiscount: 200_000,
  });
  assert.equal(resLoyal.tierDiscountAmount, 10_000);
  assert.equal(resLoyal.totalCustomerDiscount, 10_000);

  const resVipWithCustom = resolveCustomerDiscount({
    customer: vipReseller,
    rules: DEMO_DISCOUNT_RULES,
    subtotalAfterItemDiscount: 100_000,
  });
  assert.equal(resVipWithCustom.tierDiscountAmount, 8_000);
  assert.equal(resVipWithCustom.customDiscountAmount, 1_840); // 2% dari 92.000
  assert.equal(resVipWithCustom.totalCustomerDiscount, 9_840);
});

test('RBAC GUDANG & Manajemen User: GUDANG kelola barang/supplier, MASTER eksklusif kelola akun pengguna', () => {
  assert.equal(hasModuleAccess('GUDANG', 'dashboard'), true);
  assert.equal(hasModuleAccess('GUDANG', 'master'), true);
  assert.equal(hasModuleAccess('GUDANG', 'pembelian'), true);
  assert.equal(hasModuleAccess('GUDANG', 'pos'), false);
  assert.equal(hasModuleAccess('GUDANG', 'akuntansi'), false);
  assert.equal(canViewProfitLossReport('GUDANG'), false);
  assert.equal(canManageCatalogAndSuppliers('GUDANG'), true);
  assert.equal(canManageFinanceAccounts('GUDANG'), false);
  assert.equal(canManageAppUsers('GUDANG'), false);
  assert.equal(canManageAppUsers('ADMIN'), false);
  assert.equal(canManageAppUsers('MASTER'), true);
});
