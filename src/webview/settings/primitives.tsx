import React, { type ReactNode } from 'react';

/** A rounded card of rows, divided by hairlines (after T3 Code's SettingsGroup, MIT). */
export function SettingsGroup({ title, aside, children }: { title?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="ap-set-section">
      {title ? (
        <div className="ap-set-section-head">
          <h3 className="ap-set-section-title">{title}</h3>
          {aside}
        </div>
      ) : null}
      <div className="ap-set-group">{children}</div>
    </section>
  );
}

/** Title and description on the left, control on the right (after T3 Code's SettingsRow). */
export function SettingsRow({
  title,
  description,
  control,
  htmlFor,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className="ap-set-row">
      <div className="ap-set-row-text">
        {htmlFor ? (
          <label className="ap-set-row-title" htmlFor={htmlFor}>
            {title}
          </label>
        ) : (
          <div className="ap-set-row-title">{title}</div>
        )}
        {description ? <div className="ap-set-row-desc">{description}</div> : null}
      </div>
      {control ? <div className="ap-set-row-control">{control}</div> : null}
    </div>
  );
}

export function Switch({
  id,
  checked,
  onChange,
  label,
  disabled,
}: {
  id?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      id={id}
      type="button"
      disabled={disabled}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`ap-switch ${checked ? 'ap-switch-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="ap-switch-thumb" />
    </button>
  );
}

export function Select<T extends string>({
  id,
  value,
  options,
  onChange,
}: {
  id?: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (next: T) => void;
}) {
  return (
    <select id={id} className="ap-set-select" value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Button({
  children,
  variant = 'default',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'ghost' | 'danger' | 'primary' }) {
  return (
    <button type="button" {...props} className={`ap-set-btn ap-set-btn-${variant} ${props.className ?? ''}`}>
      {children}
    </button>
  );
}
