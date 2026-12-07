import React, { useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import type { EmuraRole } from '../types/emura';
import { ROLE_SUMMARIES } from '../utils/rbac';

const ROLES_ORDER: EmuraRole[] = ['MASTER', 'OWNER', 'ADMIN', 'KEUANGAN', 'KASIR', 'GUDANG'];

export function LoginPage() {
  const { isDemoMode, loginDemoRole, loginWithSupabase, requestPasswordReset } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'login' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'error' | 'info'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);

    if (mode === 'login') {
      const res = await loginWithSupabase(email, password);
      setSubmitting(false);
      if (res.ok) {
        navigate('/dashboard');
      } else {
        setFeedback({ type: 'error', text: res.message });
      }
      return;
    }

    const res = await requestPasswordReset(email);
    setSubmitting(false);
    setFeedback({ type: res.ok ? 'info' : 'error', text: res.message });
  };

  const handleEnterDemo = (role: EmuraRole) => {
    loginDemoRole(role);
    navigate('/dashboard');
  };

  return (
    <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-12">
      {/* Panel Merek Hijau Tua */}
      <section className="flex flex-col justify-between bg-[#0B5B43] px-6 py-10 text-white lg:col-span-5 lg:px-12 lg:py-14">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-[#F99B17]">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>EMURA APP · TAHAP 1 FONDASI</span>
          </div>
          <h1 className="mt-4 max-w-md text-3xl font-bold tracking-tight text-balance lg:text-4xl">
            Platform Operasional Ritel &amp; Keuangan Terpadu
          </h1>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-emerald-100/90">
            Menyatukan kasir POS multi-produk, pembelian barang dan saldo deposit digital,
            rekening KAS, piutang pelanggan, akuntansi double-entry, serta pelaporan kasir harian.
          </p>
        </div>

        <div className="mt-10 border-t border-white/15 pt-6 text-xs leading-relaxed text-emerald-100/80">
          <p className="font-semibold text-white">Kebijakan Akses &amp; Keamanan</p>
          <p className="mt-1.5">
            Domain aplikasi dapat dibuka dari perangkat mana saja, namun seluruh data bisnis
            terkunci di balik autentikasi Supabase Auth dan kebijakan Row Level Security (RLS)
            per tenant, toko, dan peran pengguna.
          </p>
        </div>
      </section>

      {/* Panel Masuk & Pratinjau Mode Demo */}
      <main className="flex items-center justify-center px-4 py-10 lg:col-span-7 lg:px-12">
        <div className="w-full max-w-lg space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
            <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  {mode === 'login' ? 'Masuk ke EMURA APP' : 'Atur Ulang Kata Sandi'}
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  {isDemoMode
                    ? 'Mode Demo aktif (Supabase belum terhubung ke environment ini)'
                    : 'Gunakan email resmi akun pegawai yang terdaftar'}
                </p>
              </div>
              <KeyRound className="h-5 w-5 text-[#0B5B43]" aria-hidden="true" />
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-xs font-semibold text-slate-700">
                  Email Akun
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="nama@emura.id"
                  className="mt-1.5 h-11 w-full rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                />
              </div>

              {mode === 'login' && (
                <div>
                  <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700">
                    Kata Sandi
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan kata sandi"
                    className="mt-1.5 h-11 w-full rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 focus:border-[#0B5B43] focus:outline-none"
                  />
                </div>
              )}

              {feedback && (
                <div
                  role="alert"
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    feedback.type === 'error'
                      ? 'border-amber-200 bg-amber-50 text-amber-900'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-11 items-center justify-center rounded-lg bg-[#F99B17] px-6 text-sm font-bold text-slate-950 transition-colors hover:bg-[#D9820B] disabled:opacity-60"
                >
                  {submitting
                    ? 'Memproses...'
                    : mode === 'login'
                    ? 'Masuk dengan Supabase Auth'
                    : 'Kirim Tautan Reset'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode(mode === 'login' ? 'reset' : 'login');
                    setFeedback(null);
                  }}
                  className="text-xs font-semibold text-[#0B5B43] hover:underline"
                >
                  {mode === 'login' ? 'Lupa Kata Sandi?' : 'Kembali ke Halaman Masuk'}
                </button>
              </div>
            </form>
          </div>

          {/* Pemilih Pratinjau Mode Demo */}
          {isDemoMode && (
            <section
              aria-labelledby="demo-preview-heading"
              className="rounded-xl border border-slate-200 bg-white p-6"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 id="demo-preview-heading" className="text-sm font-bold text-slate-900">
                  Pratinjau Mode Demo (Baca Saja)
                </h3>
                <span className="text-xs font-medium text-slate-500">6 Peran RBAC</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                Pilih peran di bawah untuk meninjau navigasi, pembatasan laporan, dan tata letak
                Tahap 1. Seluruh operasi penyimpanan transaksi tetap nonaktif.
              </p>

              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {ROLES_ORDER.map((role) => {
                  const meta = ROLE_SUMMARIES[role];
                  return (
                    <button
                      key={role}
                      type="button"
                      onClick={() => handleEnterDemo(role)}
                      className="flex flex-col items-start rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-left transition-colors hover:border-[#0B5B43] hover:bg-emerald-50/40"
                    >
                      <span className="text-xs font-bold text-[#0B5B43]">
                        Masuk sebagai {meta.role}
                      </span>
                      <span className="mt-0.5 text-[11px] text-slate-600 line-clamp-1">
                        {meta.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
