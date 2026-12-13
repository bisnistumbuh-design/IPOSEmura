import React, { useState } from 'react';
import {
  ArrowRightLeft,
  BarChart3,
  BookOpen,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Menu,
  PackagePlus,
  ReceiptText,
  Settings,
  ShoppingCart,
  UserMinus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useEmuraData } from '../context/EmuraDataContext';
import type { EmuraRole, ModuleId } from '../types/emura';
import { canViewCashierShortageReport, ROLE_SUMMARIES } from '../utils/rbac';

interface NavItem {
  id: string;
  moduleId: ModuleId;
  path: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  requireNotGudang?: boolean;
  requireCashierShortageAccess?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', moduleId: 'dashboard', path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'pos', moduleId: 'pos', path: '/pos', label: 'Kasir POS', icon: ShoppingCart },
  { id: 'penjualan', moduleId: 'penjualan', path: '/penjualan', label: 'Penjualan', icon: ReceiptText },
  { id: 'pembelian', moduleId: 'pembelian', path: '/pembelian', label: 'Pembelian', icon: PackagePlus },
  { id: 'mutasi', moduleId: 'mutasi', path: '/mutasi', label: 'Mutasi Stok', icon: ArrowRightLeft },
  { id: 'stok_opname', moduleId: 'stok_opname', path: '/stok-opname', label: 'Stok Opname', icon: ClipboardList },
  { id: 'saldo_digital', moduleId: 'saldo_digital', path: '/saldo-digital', label: 'Saldo Digital', icon: Wallet },
  { id: 'master', moduleId: 'master', path: '/master', label: 'Master Data', icon: Boxes },
  { id: 'akuntansi', moduleId: 'akuntansi', path: '/akuntansi', label: 'Akuntansi & Kas', icon: BookOpen },
  { id: 'laporan', moduleId: 'laporan', path: '/laporan', label: 'Laporan', icon: BarChart3 },
  {
    id: 'rekap_harian',
    moduleId: 'rekap_harian',
    path: '/rekap-harian',
    label: 'Rekap Harian',
    icon: ClipboardCheck,
    requireNotGudang: true,
  },
  {
    id: 'kekurangan_kasir',
    moduleId: 'kekurangan_kasir',
    path: '/kekurangan-kasir',
    label: 'Kekurangan Kasir',
    icon: UserMinus,
    requireCashierShortageAccess: true,
  },
  { id: 'pelanggan', moduleId: 'pelanggan', path: '/pelanggan', label: 'Pelanggan & Poin', icon: Users },
  { id: 'pengaturan', moduleId: 'pengaturan', path: '/pengaturan', label: 'Pengaturan & Audit', icon: Settings },
];

const ALL_ROLES: EmuraRole[] = ['MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG'];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, isDemoMode, switchDemoRole, logout } = useAuth();
  const { canAccessModule } = useEmuraData();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  if (!user) return null;

  const activeNav = NAV_ITEMS.find((item) => location.pathname.startsWith(item.path));
  const currentTitle = activeNav?.label ?? 'EMURA APP';
  const visibleNavItems = NAV_ITEMS.filter(
    (item) =>
      canAccessModule(item.moduleId) &&
      (!item.requireNotGudang || user.role !== 'GUDANG') &&
      (!item.requireCashierShortageAccess || canViewCashierShortageReport(user.role))
  );

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      {/* Sidebar Desktop */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-[#0B5B43] text-white lg:flex">
        <div className="flex h-16 items-center justify-between border-b border-white/15 px-5">
          <span className="text-lg font-bold tracking-tight whitespace-nowrap">EMURA APP</span>
          <span className="text-xs font-semibold text-[#F99B17] whitespace-nowrap">
            {isDemoMode ? 'MODE DEMO' : 'LIVE'}
          </span>
        </div>

        <nav aria-label="Navigasi Utama" className="flex-1 space-y-1 px-3 py-4">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.id}
                to={item.path}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#F99B17] text-slate-950 font-semibold'
                      : 'text-emerald-50/90 hover:bg-white/10 hover:text-white'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-white/15 p-4 text-xs">
          <div className="font-semibold text-white">{user.fullName}</div>
          <div className="mt-0.5 text-emerald-100/80">
            {ROLE_SUMMARIES[user.role].label} · {user.storeName}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/10"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Keluar Sesi</span>
          </button>
        </div>
      </aside>

      {/* Mobile Header + Drawer */}
      <div className="flex flex-1 flex-col min-w-0">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 lg:h-16 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Buka menu navigasi"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen(true)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
                <span className="hidden font-semibold text-[#0B5B43] sm:inline">EMURA APP</span>
                <span className="hidden sm:inline" aria-hidden="true">/</span>
                <span className="font-semibold text-slate-800 sm:font-normal sm:text-slate-500 truncate">{currentTitle}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {isDemoMode && (
              <div className="flex items-center gap-2">
                <label htmlFor="role-preview-select" className="hidden text-xs font-medium text-slate-500 sm:inline">
                  Peran Demo:
                </label>
                <select
                  id="role-preview-select"
                  aria-label="Pratinjau peran pengguna"
                  value={user.role}
                  onChange={(e) => switchDemoRole(e.target.value as EmuraRole)}
                  className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-800 focus:border-[#0B5B43] focus:outline-none"
                >
                  {ALL_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 lg:hidden"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Keluar</span>
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Menu Navigasi">
            <div
              className="fixed inset-0 bg-slate-900/50"
              onClick={() => setMobileMenuOpen(false)}
            />
            <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-[#0B5B43] text-white">
              <div className="flex h-14 items-center justify-between border-b border-white/15 px-4">
                <span className="text-base font-bold">EMURA APP</span>
                <button
                  type="button"
                  aria-label="Tutup menu navigasi"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-white hover:bg-white/10"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
              <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
                {visibleNavItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.id}
                      to={item.path}
                      onClick={() => setMobileMenuOpen(false)}
                      className={({ isActive }) =>
                        `flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium ${
                          isActive
                            ? 'bg-[#F99B17] text-slate-950 font-semibold'
                            : 'text-emerald-50 hover:bg-white/10'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{item.label}</span>
                    </NavLink>
                  );
                })}
              </nav>
              <div className="border-t border-white/15 p-4 text-xs">
                <div className="font-semibold">{user.fullName}</div>
                <div className="mt-0.5 text-emerald-100/80">
                  {user.role} · {user.storeName}
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* Banner Mode Demo Transparan & Aman */}
        {isDemoMode && (
          <div className="border-b border-amber-200 bg-amber-50/90 px-4 py-2.5 text-xs text-amber-950 lg:px-8">
            <span className="font-bold">MODE DEMO</span>
            <span className="mx-2 text-amber-600" aria-hidden="true">·</span>
            <span>
              Database Supabase belum aktif. Anda meninjau antarmuka &amp; hak akses peran{' '}
              <strong className="font-semibold">{user.role}</strong>; simulasi Master Data, transaksi Kasir POS, dan ekspor laporan aktif di sesi lokal browser ini.
            </span>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-8">
          <div className="mx-auto max-w-7xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
