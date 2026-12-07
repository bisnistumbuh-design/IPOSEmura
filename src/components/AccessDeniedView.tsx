import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { EmuraRole } from '../types/emura';

interface AccessDeniedViewProps {
  moduleName: string;
  currentRole: EmuraRole;
  allowedRolesHint: string;
}

export function AccessDeniedView({
  moduleName,
  currentRole,
  allowedRolesHint,
}: AccessDeniedViewProps) {
  return (
    <section
      aria-labelledby="access-denied-title"
      className="mx-auto max-w-xl rounded-xl border border-rose-200 bg-white p-8 text-center"
    >
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
        <ShieldAlert className="h-6 w-6" aria-hidden="true" />
      </div>
      <h2 id="access-denied-title" className="text-xl font-bold text-slate-900">
        Akses Modul Ditolak
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">
        Peran <span className="font-semibold text-slate-900">{currentRole}</span> tidak memiliki izin
        untuk membuka modul <span className="font-semibold text-slate-900">{moduleName}</span>.
      </p>
      <p className="mt-2 text-xs text-slate-500">
        Izin tersedia untuk: {allowedRolesHint}. Pada produksi, akses ini juga diblokir oleh Row Level Security (RLS) PostgreSQL.
      </p>
      <div className="mt-6 flex justify-center">
        <Link
          to="/dashboard"
          className="inline-flex items-center rounded-lg bg-[#0B5B43] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#084432]"
        >
          Kembali ke Dashboard
        </Link>
      </div>
    </section>
  );
}
