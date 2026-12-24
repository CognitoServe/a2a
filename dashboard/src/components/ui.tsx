/** Small building blocks shared by every page (D-072). Their looks live in index.css. */

import type { ReactNode } from 'react';

const ICON = {
  overview: <path d="M2.75 3.75h4.5v4h-4.5zM8.75 3.75h4.5v2.5h-4.5zM8.75 8.25h4.5v4h-4.5zM2.75 9.75h4.5v2.5h-4.5z" />,
  live: <path d="M1.75 8.25h2.5l2-4.5 3.25 8.5 2-4h2.75" />,
  team: <path d="M6 7.5a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5ZM1.75 13c.35-2.1 2-3.25 4.25-3.25S9.9 10.9 10.25 13M10.5 3.25a2.1 2.1 0 0 1 0 4M12 9.95c1.25.45 2 1.5 2.25 3.05" />,
  history: <path d="M2.75 4.25h10.5M2.75 8h10.5M2.75 11.75h6.5" />,
  personal: <path d="M4.25 7.25h7.5a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM5.25 7V5a2.75 2.75 0 0 1 5.5 0v2" />,
  devices: <path d="M3.25 3.25h9.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1ZM6 13.25h4M8 10.75v2.5" />,
  settings: <path d="M2.75 5h5M11.75 5h1.5M2.75 11h1.5M8.25 11h5M9.75 6.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5ZM6.25 12.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z" />,
  close: <path d="m4 4 8 8m0-8-8 8" />,
  external: <path d="M6.5 3.75H4a1 1 0 0 0-1 1V12a1 1 0 0 0 1 1h7.25a1 1 0 0 0 1-1V9.5M9.25 3h3.75v3.75M12.75 3.25 7.5 8.5" />,
  search: <path d="M7 11.25a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5ZM10.25 10.25l3 3" />,
} as const;
export type IconName = keyof typeof ICON;

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={`size-4 shrink-0 ${className}`}>
      {ICON[name]}
    </svg>
  );
}

/** A filter: its label and its value in one control. */
export function SelectField({ label, value, options, all, onChange }: { label: string; value: string | undefined; options: readonly (readonly [value: string, text: string])[]; /** The choice that does not filter. */ all: string; onChange: (value: string | undefined) => void }) {
  return (
    <label className="control-group">
      {label}
      <select className={`select-inline max-w-48 ${value === undefined ? 'text-body' : 'font-medium'}`} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
        <option value="">{all}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Headed content on the page itself. When empty it is one line, so what there is stands out. */
export function Section({ title, count, hint, empty, children }: { title: string; count?: number; hint?: string; /** Shown beside the heading instead of `children`. */ empty?: string | undefined; children?: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h2 className={`text-title font-semibold ${empty === undefined ? 'text-ink' : 'text-muted'}`}>{title}</h2>
        {count !== undefined && count > 0 && <span className="text-base text-muted tabular-nums">{count}</span>}
        {empty !== undefined ? <p className="text-base text-faint">{empty}</p> : hint !== undefined && <span className="ml-auto text-meta text-faint">{hint}</span>}
      </div>
      {empty === undefined && <div className="mt-3">{children}</div>}
    </section>
  );
}

/** A titled panel, for settings and explanations. */
export function Panel({ title, label, children }: { title: string; label?: string; children: ReactNode }) {
  return (
    <section aria-label={label ?? title} className="panel space-y-4 p-5">
      <h2 className="text-title font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

/** A tinted note: something to know or to do before going on. */
export const CAUTION = 'rounded-control border border-approval/25 bg-approval/7 px-3.5 py-2.5 text-base text-body';
