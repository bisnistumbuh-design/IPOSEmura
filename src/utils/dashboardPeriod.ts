import type { PeriodFilter, ProductItem, SalesSummaryRecord } from '../types/emura';

export interface DashboardDateSelection {
  period: PeriodFilter;
  dailyDate: string;
  weeklyDate: string;
  monthlyValue: string;
  yearlyValue: string;
  rangeStart: string;
  rangeEnd: string;
}

export interface ResolvedDateRange {
  period: PeriodFilter;
  startDate: string;
  endDate: string;
  daysCount: number;
  displayLabel: string;
  isValid: boolean;
  validationError?: string;
}

export interface ComputedDashboardKpi {
  label: string;
  omzet: number;
  hpp: number;
  labaKotor: number;
  jumlahNota: number;
  saldoDigitalOmzet: number;
  barangFisikOmzet: number;
  source: 'live_db' | 'preview_scaled';
}

const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseYmd(ymd: string): Date | null {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

function toYmd(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function formatShortDateId(ymd: string): string {
  const dt = parseYmd(ymd);
  if (!dt) return ymd;
  return `${pad2(dt.getUTCDate())} ${MONTH_NAMES_ID[dt.getUTCMonth()].slice(0, 3)} ${dt.getUTCFullYear()}`;
}

export function getDefaultDashboardSelection(anchorYmd = '2026-12-04'): DashboardDateSelection {
  const dt = parseYmd(anchorYmd) ?? new Date(Date.UTC(2026, 11, 4));
  const y = dt.getUTCFullYear();
  const m = pad2(dt.getUTCMonth() + 1);
  const startMonth = `${y}-${m}-01`;
  return {
    period: 'bulanan',
    dailyDate: toYmd(dt),
    weeklyDate: toYmd(dt),
    monthlyValue: `${y}-${m}`,
    yearlyValue: String(y),
    rangeStart: startMonth,
    rangeEnd: toYmd(dt),
  };
}

export function resolveDashboardDateRange(selection: DashboardDateSelection): ResolvedDateRange {
  if (selection.period === 'harian') {
    const dt = parseYmd(selection.dailyDate);
    if (!dt) {
      return {
        period: 'harian',
        startDate: selection.dailyDate,
        endDate: selection.dailyDate,
        daysCount: 1,
        displayLabel: 'Tanggal tidak valid',
        isValid: false,
        validationError: 'Pilih tanggal harian yang valid.',
      };
    }
    const ymd = toYmd(dt);
    return {
      period: 'harian',
      startDate: ymd,
      endDate: ymd,
      daysCount: 1,
      displayLabel: `Harian · ${formatShortDateId(ymd)}`,
      isValid: true,
    };
  }

  if (selection.period === 'mingguan') {
    const dt = parseYmd(selection.weeklyDate);
    if (!dt) {
      return {
        period: 'mingguan',
        startDate: selection.weeklyDate,
        endDate: selection.weeklyDate,
        daysCount: 7,
        displayLabel: 'Tanggal minggu tidak valid',
        isValid: false,
        validationError: 'Pilih tanggal acuan minggu yang valid.',
      };
    }
    const utcDay = dt.getUTCDay(); // 0=Minggu .. 6=Sabtu
    const mondayOffset = utcDay === 0 ? -6 : 1 - utcDay;
    const monday = new Date(dt.getTime() + mondayOffset * 86_400_000);
    const sunday = new Date(monday.getTime() + 6 * 86_400_000);
    const startDate = toYmd(monday);
    const endDate = toYmd(sunday);
    return {
      period: 'mingguan',
      startDate,
      endDate,
      daysCount: 7,
      displayLabel: `Mingguan · ${formatShortDateId(startDate)} – ${formatShortDateId(endDate)}`,
      isValid: true,
    };
  }

  if (selection.period === 'bulanan') {
    const m = selection.monthlyValue.match(/^(\d{4})-(\d{2})$/);
    if (!m) {
      return {
        period: 'bulanan',
        startDate: '',
        endDate: '',
        daysCount: 30,
        displayLabel: 'Bulan tidak valid',
        isValid: false,
        validationError: 'Pilih bulan dan tahun yang valid.',
      };
    }
    const year = Number(m[1]);
    const monthIndex = Number(m[2]) - 1;
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const startDate = `${year}-${pad2(monthIndex + 1)}-01`;
    const endDate = `${year}-${pad2(monthIndex + 1)}-${pad2(lastDay)}`;
    return {
      period: 'bulanan',
      startDate,
      endDate,
      daysCount: lastDay,
      displayLabel: `Bulanan · ${MONTH_NAMES_ID[monthIndex]} ${year} (${formatShortDateId(startDate)} – ${formatShortDateId(endDate)})`,
      isValid: true,
    };
  }

  if (selection.period === 'tahunan') {
    const year = Number(selection.yearlyValue);
    if (!Number.isInteger(year) || year < 2020 || year > 2100) {
      return {
        period: 'tahunan',
        startDate: '',
        endDate: '',
        daysCount: 365,
        displayLabel: 'Tahun tidak valid',
        isValid: false,
        validationError: 'Pilih tahun antara 2020–2100.',
      };
    }
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const daysCount = isLeap ? 366 : 365;
    return {
      period: 'tahunan',
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      daysCount,
      displayLabel: `Tahunan · Tahun ${year} (01 Jan – 31 Des ${year})`,
      isValid: true,
    };
  }

  const startDt = parseYmd(selection.rangeStart);
  const endDt = parseYmd(selection.rangeEnd);
  if (!startDt || !endDt) {
    return {
      period: 'rentang',
      startDate: selection.rangeStart,
      endDate: selection.rangeEnd,
      daysCount: 0,
      displayLabel: 'Rentang tanggal belum lengkap',
      isValid: false,
      validationError: 'Lengkapi tanggal mulai dan tanggal akhir.',
    };
  }
  if (startDt.getTime() > endDt.getTime()) {
    return {
      period: 'rentang',
      startDate: selection.rangeStart,
      endDate: selection.rangeEnd,
      daysCount: 0,
      displayLabel: 'Rentang tanggal tidak valid',
      isValid: false,
      validationError: 'Tanggal mulai tidak boleh lebih besar dari tanggal akhir.',
    };
  }
  const daysCount = Math.floor((endDt.getTime() - startDt.getTime()) / 86_400_000) + 1;
  return {
    period: 'rentang',
    startDate: toYmd(startDt),
    endDate: toYmd(endDt),
    daysCount,
    displayLabel: `Rentang · ${formatShortDateId(toYmd(startDt))} – ${formatShortDateId(toYmd(endDt))} (${daysCount} hari)`,
    isValid: true,
  };
}

function deterministicFactorFromDates(startDate: string, endDate: string): number {
  let hash = 0;
  const seed = `${startDate}:${endDate}`;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 997;
  }
  return 0.88 + (hash % 25) / 100; // variasi deterministik 0.88x .. 1.12x antar tanggal berbeda
}

export function computeDashboardKpiForRange(params: {
  range: ResolvedDateRange;
  products: ProductItem[];
  salesRows?: SalesSummaryRecord[];
  useLiveSalesOnly?: boolean;
}): ComputedDashboardKpi {
  const { range, products, salesRows = [], useLiveSalesOnly = false } = params;

  if (!range.isValid) {
    return {
      label: range.displayLabel,
      omzet: 0,
      hpp: 0,
      labaKotor: 0,
      jumlahNota: 0,
      saldoDigitalOmzet: 0,
      barangFisikOmzet: 0,
      source: useLiveSalesOnly ? 'live_db' : 'preview_scaled',
    };
  }

  if (useLiveSalesOnly || salesRows.length > 0) {
    const filtered = salesRows.filter((row) => {
      const ymd =
        row.saleDate && /^\d{4}-\d{2}-\d{2}$/.test(row.saleDate)
          ? row.saleDate
          : row.createdAt.slice(0, 10);
      return ymd >= range.startDate && ymd <= range.endDate;
    });
    const omzet = filtered.reduce((sum, s) => sum + s.grandTotal, 0);
    const hpp = filtered.reduce((sum, s) => sum + s.cogsTotal, 0);
    const labaKotor = Math.max(0, omzet - hpp);
    const saldoDigitalOmzet = filtered.reduce((sum, s) => {
      if (typeof s.digitalAmount === 'number') return sum + s.digitalAmount;
      return sum + (s.hasDigitalItem ? s.grandTotal : 0);
    }, 0);
    const barangFisikOmzet = filtered.reduce((sum, s) => {
      if (typeof s.physicalAmount === 'number') return sum + s.physicalAmount;
      return sum + (s.hasDigitalItem ? 0 : s.grandTotal);
    }, 0);

    return {
      label: range.displayLabel,
      omzet,
      hpp,
      labaKotor,
      jumlahNota: filtered.length,
      saldoDigitalOmzet,
      barangFisikOmzet: Math.max(0, barangFisikOmzet),
      source: 'live_db',
    };
  }

  if (products.length === 0) {
    return {
      label: range.displayLabel,
      omzet: 0,
      hpp: 0,
      labaKotor: 0,
      jumlahNota: 0,
      saldoDigitalOmzet: 0,
      barangFisikOmzet: 0,
      source: 'preview_scaled',
    };
  }

  const totalCatalogOmzet = products.reduce((s, p) => s + p.soldRevenue, 0);
  const totalCatalogHpp = products.reduce((s, p) => s + p.purchasePrice * p.soldQty, 0);
  if (totalCatalogOmzet === 0) {
    return {
      label: range.displayLabel,
      omzet: 0,
      hpp: 0,
      labaKotor: 0,
      jumlahNota: 0,
      saldoDigitalOmzet: 0,
      barangFisikOmzet: 0,
      source: 'preview_scaled',
    };
  }

  const digitalCatalogOmzet = products
    .filter((p) => p.productType === 'SALDO_DIGITAL')
    .reduce((s, p) => s + p.soldRevenue, 0);
  const digitalRatio = totalCatalogOmzet > 0 ? digitalCatalogOmzet / totalCatalogOmzet : 0.6;
  const hppRatio = totalCatalogOmzet > 0 ? totalCatalogHpp / totalCatalogOmzet : 0.82;

  const dailyBaseline = Math.max(8_500_000, Math.round(totalCatalogOmzet * 0.32));
  const varianceFactor = deterministicFactorFromDates(range.startDate, range.endDate);
  const omzet = Math.round(dailyBaseline * range.daysCount * varianceFactor);
  const hpp = Math.round(omzet * hppRatio);
  const labaKotor = Math.max(0, omzet - hpp);
  const saldoDigitalOmzet = Math.round(omzet * digitalRatio);
  const barangFisikOmzet = Math.max(0, omzet - saldoDigitalOmzet);
  const jumlahNota = Math.max(1, Math.round(omzet / 176_500));

  return {
    label: range.displayLabel,
    omzet,
    hpp,
    labaKotor,
    jumlahNota,
    saldoDigitalOmzet,
    barangFisikOmzet,
    source: 'preview_scaled',
  };
}

