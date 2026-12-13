import { useId, type ReactNode } from 'react';
import { Check, CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { fmtUsd } from '../../../../lib/markets/hub-ui';
import type { PlanResult } from '../../../../lib/markets/engine/types';
import { resultSummary } from '../../../../lib/markets/modes/rivals';
import { playSound } from '../../../../lib/sound';
import { Button, Icon, NumberField, Segmented } from '../../../ui';

/**
 * Ticket controls shared by the engine modes (Trade · In steps, Baskets · A vs B and Build your own, Automate, Earn,
 * Social), built on the UI kit: rows split by hairlines, choices as Segmented (accent + a sliding underline, no pills),
 * the big amount as NumberField lg, one solid accent Button per ticket. The exported API is unchanged.
 */

/** Share of the free money the Max pick uses (the rest covers fees). */
export const MAX_SHARE = 0.99;

export type Option<T extends string | number> = { id: T; label: ReactNode; name?: string };

/** One labelled row of choices. `name` = what a screen reader hears when the label is a symbol. */
export function Choice<T extends string | number>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: ReadonlyArray<Option<T>>; onChange: (value: T) => void; disabled?: boolean;
}) {
  const id = useId();
  const byKey = new Map(options.map((option) => [String(option.id), option.id] as const));
  return (
    <div className="mx-row">
      <span className="mx-row-label" id={id}>{label}</span>
      <Segmented
        label={label}
        size="sm"
        disabled={disabled}
        value={String(value)}
        onValueChange={(key) => { const next = byKey.get(key); if (next !== undefined && next !== value) { onChange(next); playSound('tick'); } }}
        options={options.map((option) => ({ value: String(option.id), label: option.label, ariaLabel: option.name }))}
      />
    </div>
  );
}

/** The big amount: "$ 50" (NumberField lg) with quick picks under it. */
export function AmountField({ label, value, onChange, quick, max }: {
  label: string; value: string; onChange: (value: string) => void; quick: readonly number[]; max?: number | null;
}) {
  // Max keeps 1% back for fees, so a Max order is never refused for the last cents.
  const maxPick = max != null && max > 0 ? Math.floor(max * MAX_SHARE * 100) / 100 : 0;
  const clean = (text: string) => text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 10);
  const picks = [...quick.map((pick) => ({ value: String(pick), label: `$${pick}` })), ...(maxPick > 0 ? [{ value: String(maxPick), label: 'Max' }] : [])];
  const current = picks.find((pick) => value !== '' && Number(value) === Number(pick.value))?.value ?? '';
  return (
    <div className="mx-amount">
      <NumberField size="lg" label={label} prefix="$" value={value} onValueChange={(text) => onChange(clean(text))} />
      <Segmented label={`${label}: quick picks`} size="sm" className="mx-quick" value={current}
        onValueChange={(next) => { onChange(next); playSound('tick'); }}
        options={picks.map((pick) => ({ value: pick.value, label: <span className="num">{pick.label}</span> }))} />
    </div>
  );
}

/** A small optional dollar field (goal, floor). */
export function SmallMoney({ label, value, onChange, tone, invalid }: { label: string; value: string; onChange: (value: string) => void; tone?: 'up' | 'down'; invalid?: boolean }) {
  return (
    <NumberField className={`mx-small${tone ? ` is-${tone}` : ''}`} label={label} prefix="$" placeholder="–" value={value} invalid={invalid}
      onValueChange={(text) => onChange(text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 9))} />
  );
}

/** Key figures: label over a value, side by side, hairline between. */
export function Figures({ items }: { items: ReadonlyArray<{ label: string; value: ReactNode; tone?: 'up' | 'down' | 'none' }> }) {
  return (
    <dl className="mx-figures">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd className={`num${item.tone ? ` is-${item.tone}` : ''}`}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The ticket's one solid button. */
export function MainButton({ children, onClick, disabled, busy }: { children: ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean }) {
  return (
    <Button variant="primary" size="lg" block className="mx-main" onClick={onClick} disabled={disabled} loading={busy}>
      {children}
    </Button>
  );
}

/** A one-line reason the button is off (below the minimum, a bad floor…). */
export function Hint({ children }: { children: ReactNode }) {
  return <p className="mx-hint" role="status"><Icon icon={Info} size="sm" /><span>{children}</span></p>;
}

/** The coin's trade (or its waiting orders) points the other way: the engine's own line ("You're Up on BTC. Pick Up, or
 *  close it first."). Phase 1 shares: the only thing that stops a product on a coin another product already holds. */
export function WrongSide({ message }: { message: string }) {
  return (
    <p className="mx-wrong" role="status">
      <Icon icon={TriangleAlert} size="sm" tone="warn" />
      <span>{message}</span>
    </p>
  );
}

/**
 * What happened after a submit, close or cancel: one short line (rivals.ts resultSummary: an unbalanced pair, then the
 * engine's first warning, then a whole failure's reason, else the parts). `empty`: the line when nothing was sent or
 * cancelled.
 */
export function ResultLine({ result, error, empty = 'Nothing placed' }: { result: PlanResult | null; error: string | null; empty?: string }) {
  if (error) return <p className="mx-result is-down" role="alert"><Icon icon={CircleAlert} size="sm" /><span>{error}</span></p>;
  if (!result) return null;
  const line = resultSummary(result, empty);
  return (
    <p className={`mx-result is-${line.tone}`} role={line.alert ? 'alert' : 'status'}>
      <Icon icon={line.tone === 'up' ? Check : CircleAlert} size="sm" />
      <span className={line.alert ? undefined : 'num'}>{line.text}</span>
    </p>
  );
}

export const usd = fmtUsd;
/** Parses a typed dollar amount; NaN when empty. */
export const parseUsd = (text: string) => (text.trim() === '' ? Number.NaN : Number(text));
