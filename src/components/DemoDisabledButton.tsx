import { Lock } from 'lucide-react';

interface DemoDisabledButtonProps {
  label: string;
  reason?: string;
  variant?: 'primary' | 'secondary' | 'danger';
  className?: string;
}

export function DemoDisabledButton({
  label,
  reason = 'Nonaktif di Mode Demo Tahap 1',
  variant = 'primary',
  className = '',
}: DemoDisabledButtonProps) {
  const baseStyles =
    variant === 'danger'
      ? 'border border-rose-200 bg-rose-50 text-rose-400'
      : variant === 'secondary'
      ? 'border border-slate-200 bg-slate-100 text-slate-500'
      : 'border border-slate-200 bg-slate-200 text-slate-500';

  return (
    <button
      type="button"
      disabled
      aria-disabled="true"
      title={reason}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0 cursor-not-allowed opacity-85 ${baseStyles} ${className}`}
    >
      <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
