import { useMemo, useState } from 'react';
import GlassEmpty from '../positions/GlassEmpty';
import { Check, ChevronDown, CircleCheck, Download, ExternalLink, Printer, TriangleAlert } from 'lucide-react';
import { FileArrowDown, Receipt } from '@phosphor-icons/react';
import { playSound } from '../../lib/sound';
import StatementDoc from '../markets/modes/taxpack/StatementDoc';
import {
  csvHref, fmtMoney, isFunding, isMove, isTrade, moveFigures, ratesLine, resultFigures,
  type Figure, type StatementLine,
} from '../markets/modes/taxpack/format';
import { Button, Card, Figure as RollingFigure, GlassIcon, Icon, List, Menu, MenuRadioGroup, MenuRadioItem, Pagination, Row, Segmented, buttonClass, cx, usePaged } from '../ui';
import type { StatementResponse } from './use-history';

type Section = 'orders' | 'funding' | 'moves';

/**
 * Tax: the year's statement (the Tax pack, same reads and files): which period is complete, the totals in USD (and in
 * one chosen currency at each line's ECB day rate), the lines by kind, and the card with the year's files: CSV (the one
 * solid button) and Save as PDF (the browser's print; StatementDoc is the printed page). "Not tax advice."
 */
export default function TaxTab({ year, statement, loading, currency, onCurrency }: {
  year: number;
  statement: StatementResponse | null;
  loading: boolean;
  currency: string;
  onCurrency: (code: string) => void;
}) {
  const [section, setSection] = useState<Section>('orders');
  const s = statement;
  const code = s?.currency?.code ?? null;
  const lines = useMemo(() => ({
    orders: s?.lines.filter(isTrade) ?? [],
    funding: s?.lines.filter(isFunding) ?? [],
    moves: s?.lines.filter(isMove) ?? [],
  }), [s]);

  if (!s) return <Card padding="none"><GlassEmpty icon={Receipt} hue="history" title="No statement yet" /></Card>;

  const complete = s.coverage.status === 'complete';
  const rates = ratesLine(s);
  const currencies = s.currencies ?? ['EUR'];
  const busy = loading;
  const shown = lines[section];

  const utc = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const period = s.coverage.from != null && s.coverage.through != null ? `${utc(s.coverage.from)} – ${utc(s.coverage.through)}` : '–';

  return (
    <div className={cx('hs-stack', busy && 'is-loading')} aria-busy={busy || undefined}>
      <div className="hs-split">
        <Card padding="none" className="hs-statement" data-hue="history" aria-labelledby="hs-st-title">
          <header className="hs-st-head">
            <span className="hs-st-brand">
              <GlassIcon icon={Receipt} hue="history" size="md" />
              <span>{s.brand} · Statement</span>
            </span>
            <span className={cx('hs-files-state', complete ? 'is-ok' : 'is-warn')}><Icon icon={complete ? CircleCheck : TriangleAlert} size="xs" />{complete ? 'Complete' : 'Partial'}</span>
          </header>
          <div className="hs-st-title" data-year={year}>
            <h2 id="hs-st-title"><span className="hs-label">Tax year</span><b className="num">{year}</b></h2>
            <dl className="hs-st-meta">
              <div><dt>Period</dt><dd className="num">{period}</dd></div>
              <div><dt>Currency</dt><dd>USD{code ? ` · ${code}` : ''}</dd></div>
              <div><dt>Built</dt><dd className="num">{utc(s.generatedAt)}</dd></div>
              <div><dt>Network</dt><dd>{s.network === 'testnet' ? 'Testnet' : 'Mainnet'} · perps</dd></div>
            </dl>
          </div>
          <div className={cx('hs-cover', complete ? 'is-ok' : 'is-warn')} role="status">
            <Icon icon={complete ? CircleCheck : TriangleAlert} size="sm" tone={complete ? 'up' : 'warn'} className="hs-cover-icon" />
            <div>{s.coverage.lines.map((line) => <p key={line}>{line}</p>)}</div>
          </div>
          <Ledger id="hs-result" title="Result" items={resultFigures(s.totalsUsd)} fx={code && s.totalsFx ? resultFigures(s.totalsFx) : null} code={code} total="Net" />
          <Ledger id="hs-money" title="Money in and out" items={moveFigures(s.totalsUsd)} fx={code && s.totalsFx ? moveFigures(s.totalsFx) : null} code={code} />
          <footer className="hs-st-foot">
            {rates && <span>{rates}. <a href={s.currency!.url} target="_blank" rel="noopener noreferrer">Source <Icon icon={ExternalLink} size="xs" /></a></span>}
            {s.fxUnavailable && <span>{currency} rates unavailable right now: USD only.</span>}
            {s.currency && s.currency.missing > 0 && <span className="num">{s.currency.missing} lines without a rate</span>}
            {s.otherFees.length > 0 && <span>Fees in {s.otherFees.map((f) => f.token).join(', ')} are not in USD totals.</span>}
            <span className="hs-advice">{s.notice}</span>
          </footer>
        </Card>

        <aside className="hs-split-side" aria-label="Statement files">
          <Card className="hs-files" data-hue="history" header={<span className="hs-files-head"><GlassIcon icon={FileArrowDown} hue="history" size="md" /><h2 className="hs-card-title">Your files</h2></span>}>
            <p className="hs-files-line">The whole year, every line, ready for your accountant.</p>
            <dl className="hs-counts">
              <div><dt>Orders</dt><dd className="num">{s.counts.orders.toLocaleString('en-US')}</dd></div>
              <div><dt>Funding</dt><dd className="num">{s.counts.funding.toLocaleString('en-US')}</dd></div>
              <div><dt>Moves</dt><dd className="num">{s.counts.moves.toLocaleString('en-US')}</dd></div>
            </dl>
            <ul className="hs-inside" aria-label="In the files">
              {['Every closing trade with its realized result', 'Fees and funding, line by line', 'Deposits and withdrawals', code ? `Each line in ${code} at its day's ECB rate` : 'Amounts in USD'].map((item) => (
                <li key={item}><Icon icon={Check} size="sm" />{item}</li>
              ))}
            </ul>
            <div className="hs-field is-row">
              <span className="hs-field-label">Also in</span>
              <Menu label="Currency" trigger={<Button variant="secondary" size="sm" iconEnd={ChevronDown}>{currency === 'USD' ? 'USD only' : currency}</Button>}>
                <MenuRadioGroup value={currency} onValueChange={(next) => { onCurrency(next); playSound('tick'); }} label="Currency">
                  <MenuRadioItem value="USD">USD only</MenuRadioItem>
                  {currencies.map((c) => <MenuRadioItem key={c} value={c}>{c}</MenuRadioItem>)}
                </MenuRadioGroup>
              </Menu>
            </div>
            <a className={buttonClass({ variant: 'primary', size: 'lg', block: true }, busy ? 'is-off' : undefined)} href={csvHref(year, currency)} download
              aria-disabled={busy || undefined} onClick={(event) => { if (busy) { event.preventDefault(); return; } playSound('tap'); }}>
              <Icon icon={Download} size="lg" />
              <span className="ui-button-label">Download CSV</span>
            </a>
            <Button variant="secondary" size="lg" block icon={Printer} disabled={busy} onClick={() => { playSound('tap'); window.print(); }}>Save as PDF</Button>
          </Card>
        </aside>
      </div>

      <Card padding="none" className="hs-linescard" aria-label="Statement lines"
        header={(
          <>
            <h2 className="hs-card-title">Lines</h2>
            <Segmented label="Lines" size="sm" value={section} onValueChange={(next) => { setSection(next); playSound('tick'); }} options={[
              { value: 'orders', label: <>Orders <span className="hs-seg-count num">{lines.orders.length}</span></> },
              { value: 'funding', label: <>Funding <span className="hs-seg-count num">{lines.funding.length}</span></> },
              { value: 'moves', label: <>Moves <span className="hs-seg-count num">{lines.moves.length}</span></> },
            ]} />
          </>
        )}>
        {shown.length
          ? <Lines lines={shown} code={code} section={section} />
          : <GlassEmpty size="sm" icon={Receipt} hue="history" title={section === 'orders' ? `No orders in ${year}` : section === 'funding' ? `No funding in ${year}` : `No deposits or withdrawals in ${year}`} />}
      </Card>
      <StatementDoc statement={s} />
    </div>
  );
}

/** One section of the statement as a ledger: label, dotted leader, the USD figure (and the chosen currency's); the total
 *  row (`total`) closes the section with a rule above and a double rule under. */
function Ledger({ id, title, items, fx, code, total }: { id: string; title: string; items: Figure[]; fx: Figure[] | null; code: string | null; total?: string }) {
  return (
    <section className="hs-ledger" aria-labelledby={id}>
      <h3 id={id} className="hs-ledger-title">{title}{code && <span className="hs-ledger-cols"><span>USD</span><span>{code}</span></span>}</h3>
      <dl>
        {items.map((item) => {
          const other = fx?.find((entry) => entry.label === item.label);
          return (
            <div key={item.label} className={cx('hs-ledger-row', item.label === total && 'is-total')}>
              <dt>{item.label}</dt>
              <dd className={cx('num', item.tone && item.tone !== 'none' ? `hs-tone-${item.tone}` : undefined)}>
                {item.label === total
                  ? <RollingFigure value={Number(item.value.toFixed(2))} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' }} className="is-display" />
                  : fmtMoney(item.value, 'USD', { signed: item.signed })}
              </dd>
              {code && <dd className="num hs-ledger-fx">{other ? fmtMoney(other.value, code, { signed: item.signed }) : '–'}</dd>}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function Lines({ lines, code, section }: { lines: StatementLine[]; code: string | null; section: Section }) {
  const newest = useMemo(() => [...lines].reverse(), [lines]);
  const paged = usePaged(newest, { resetKey: section });
  const first = paged.page * paged.control.pageSize;
  return (
    <>
      <List label="Lines" className="hs-lines">
        {paged.items.map((line, index) => {
          const tone = line.amountUsd === null ? 'default' : line.amountUsd > 0.005 ? 'up' : line.amountUsd < -0.005 ? 'down' : 'default';
          const meta = [
            line.feeUsd ? `Fee ${fmtMoney(line.feeUsd, 'USD', { digits: Math.abs(line.feeUsd) < 0.01 ? 4 : 2 })}` : null,
            code && line.fx && line.fx.amount !== null ? fmtMoney(line.fx.amount, code, { signed: true }) : null,
          ].filter(Boolean).join(' · ');
          return (
            <Row key={`${line.time}-${first + index}`} tone={tone}
              leading={<span className="hs-line-date num">{line.day}</span>}
              label={<>{line.coin ? `${line.coin.replace(/^[a-z0-9]+:/i, '')} ` : ''}<span className="hs-line-detail">{line.detail}</span></>}
              value={line.amountUsd === null ? '–' : fmtMoney(line.amountUsd, 'USD', { signed: true })}
              valueSub={meta ? <span className="num">{meta}</span> : undefined} />
          );
        })}
      </List>
      <Pagination {...paged.control} label="Statement lines pages" />
      {paged.pages > 1 && <p className="hs-more num">{lines.length} lines · all in the CSV</p>}
    </>
  );
}
