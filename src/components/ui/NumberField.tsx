import { useId, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';

/**
 * Money and price input: a figure on one underline (no box), prefix ($) and suffix (USDC, ×) in --text-3, the line
 * turns accent while typing and --down when invalid. `size="lg"` is the big amount of a money sheet or ticket (display
 * face, ~30px); `md` is a price or a limit inside a form.
 *
 *   <NumberField size="lg" prefix="$" value={text} onValueChange={setText} decimals={2} label="Amount in USDC" />
 *   <NumberField label="Limit price" suffix="USDC" value={px} onValueChange={setPx} hint="Mark 64,210" action={…Max…} />
 *
 * Values are text (what the person typed). With `decimals` the text is cleaned as it is typed (cleanNumberInput);
 * without it the caller cleans (onValueChange gets the raw text).
 */
export type NumberFieldProps = Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'size' | 'prefix' | 'type'> & {
  value: string;
  onValueChange: (text: string) => void;
  /** Visible label above the field (also its accessible name). */
  label?: ReactNode;
  /** Accessible name when there's no visible label. */
  ariaLabel?: string;
  prefix?: ReactNode;
  suffix?: ReactNode;
  size?: 'md' | 'lg';
  /** Clean as typed: digits and one dot, at most this many decimals. */
  decimals?: number;
  /** One quiet line under the field (balance, mark price). */
  hint?: ReactNode;
  /** A quiet action at the right of the hint line (Max, Use mark). */
  action?: ReactNode;
  /** Error text: shown under the field in --down, sets aria-invalid. */
  error?: ReactNode;
  invalid?: boolean;
  /** Class on the outer wrapper. */
  className?: string;
};

/** Keeps digits and the first dot ("," counts as "."), drops leading zeros before digits, caps the decimals. */
export function cleanNumberInput(text: string, decimals = 18): string {
  const normalized = text.replace(/,/g, '.').replace(/[^0-9.]/g, '');
  const dot = normalized.indexOf('.');
  let whole = dot === -1 ? normalized : normalized.slice(0, dot);
  const fraction = dot === -1 ? null : normalized.slice(dot + 1).replace(/\./g, '').slice(0, Math.max(0, decimals));
  whole = whole.replace(/^0+(?=\d)/, '');
  if (fraction === null) return whole;
  if (decimals <= 0) return whole;
  return `${whole || '0'}.${fraction}`;
}

export function NumberField({
  value, onValueChange, label, ariaLabel, prefix, suffix, size = 'md', decimals, hint, action, error, invalid, className, id, disabled, inputMode = 'decimal', placeholder = '0', ...rest
}: NumberFieldProps) {
  const auto = useId();
  const inputId = id ?? `${auto}-input`;
  const hintId = hint != null || error != null ? `${inputId}-hint` : undefined;
  const bad = Boolean(invalid || (error != null && error !== false && error !== ''));
  return (
    <div className={cx('ui-numfield', `ui-numfield-${size}`, bad && 'is-invalid', disabled && 'is-disabled', className)}>
      {label != null && <label className="ui-numfield-label" htmlFor={inputId}>{label}</label>}
      <div className="ui-numfield-box">
        {prefix != null && <span className="ui-numfield-affix is-prefix" aria-hidden="true">{prefix}</span>}
        <input
          id={inputId}
          className="ui-numfield-input"
          type="text"
          inputMode={inputMode}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          aria-label={label == null ? ariaLabel : undefined}
          aria-invalid={bad || undefined}
          aria-describedby={hintId}
          onChange={(event) => onValueChange(decimals == null ? event.target.value : cleanNumberInput(event.target.value, decimals))}
          {...rest}
        />
        {suffix != null && <span className="ui-numfield-affix is-suffix">{suffix}</span>}
      </div>
      {(hint != null || action != null || bad) && (
        <div className="ui-numfield-foot" id={hintId}>
          {error != null && error !== false && error !== '' ? <span className="ui-numfield-error" role="alert">{error}</span> : <span className="ui-numfield-hint">{hint}</span>}
          {action != null && <span className="ui-numfield-action">{action}</span>}
        </div>
      )}
    </div>
  );
}
