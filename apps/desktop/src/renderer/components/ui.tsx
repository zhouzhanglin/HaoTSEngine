import { Loader2, X } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { useEffect } from 'react';

type Variant = 'primary' | 'ghost' | 'danger' | 'subtle';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-accent-gradient text-ink-950 shadow-[0_12px_34px_-14px_rgba(99,102,241,0.9)] hover:brightness-110 active:brightness-95',
  ghost: 'border border-white/[0.08] bg-white/[0.03] text-[#C7D2DE] hover:border-white/20 hover:bg-white/[0.07]',
  danger: 'border border-danger/40 bg-danger/10 text-[#FCA5A5] hover:bg-danger/20',
  subtle: 'text-[#9AA7B4] hover:bg-white/[0.06] hover:text-[#E6EDF3]',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = 'ghost',
  loading = false,
  icon,
  className = '',
  children,
  disabled,
  ...rest
}: ButtonProps): JSX.Element {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={`btn ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 size={14} className="animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function Input({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>): JSX.Element {
  return <input className={`field ${className}`} {...rest} />;
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-[#9AA7B4]">{label}</span>
      {children}
      {hint ? <span className="text-[11px] leading-relaxed text-[#5C6B7A]">{hint}</span> : null}
    </label>
  );
}

export function Badge({
  children,
  tone = 'text-[#9AA7B4] border-white/10 bg-white/[0.04]',
  className = '',
}: {
  children: ReactNode;
  tone?: string;
  className?: string;
}): JSX.Element {
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${tone} ${className}`}>
      {children}
    </span>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }): JSX.Element {
  return <div className={`panel p-5 ${className}`}>{children}</div>;
}

export function Spinner({ label }: { label?: string }): JSX.Element {
  return (
    <div className="flex items-center gap-2 text-[12px] text-[#9AA7B4]">
      <Loader2 size={14} className="animate-spin text-accent-cyan" />
      {label ? <span>{label}</span> : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-white/[0.08] bg-ink-900/40 px-8 py-14 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-accent-gradient text-ink-950">
        {icon}
      </div>
      <div className="space-y-1">
        <div className="text-[15px] font-medium text-[#E6EDF3]">{title}</div>
        <div className="max-w-md text-[12px] leading-relaxed text-[#5C6B7A]">{description}</div>
      </div>
      {action}
    </div>
  );
}

export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  width = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}): JSX.Element | null {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-ink-950/70 backdrop-blur-sm"
      />
      <div className={`panel relative w-full ${width} animate-fade-up border-white/[0.1] bg-ink-900/95`}>
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
          <div className="space-y-1">
            <div className="text-[15px] font-medium text-[#E6EDF3]">{title}</div>
            {description ? <div className="text-[12px] text-[#5C6B7A]">{description}</div> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#5C6B7A] transition-colors hover:bg-white/[0.06] hover:text-[#E6EDF3]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="space-y-4 px-5 py-4">{children}</div>
        {footer ? <div className="flex justify-end gap-2 border-t border-white/[0.06] px-5 py-3.5">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}): JSX.Element {
  return (
    <div className="inline-flex rounded-xl border border-white/[0.08] bg-ink-950/60 p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`rounded-lg px-3 py-1.5 text-[12px] transition-colors ${
            value === option.value
              ? 'bg-white/[0.08] text-[#E6EDF3]'
              : 'text-[#5C6B7A] hover:text-[#9AA7B4]'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-6 py-3">
      <div className="space-y-1">
        <div className="text-[13px] text-[#E6EDF3]">{label}</div>
        {hint ? <div className="text-[11px] text-[#5C6B7A]">{hint}</div> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-accent-gradient' : 'bg-white/[0.12]'
        }`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-ink-950 transition-transform ${
            checked ? 'translate-x-[18px]' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  );
}

export function SectionTitle({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className="flex items-end justify-between gap-4">
      <div className="space-y-1">
        <h2 className="text-[16px] font-medium text-[#E6EDF3]">{title}</h2>
        {subtitle ? <p className="text-[12px] text-[#5C6B7A]">{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}
