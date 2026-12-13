import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { modeById } from '../../../../lib/markets/registry';
import { TOTAL_LABELS, dayText, fmtMoney, fmtNumber, ratesLine, type Statement } from './format';

const pad = (n: number) => String(n).padStart(2, '0');
const utcStamp = (ms: number) => { const d = new Date(ms); return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`; };

/**
 * The printable statement ("Save as PDF" = the browser's print to PDF). Mounted straight under <body> while History's
 * Tax tab is open; hidden on screen; when printing, the page's print CSS (styles/history.css) shows only this.
 */
export default function StatementDoc({ statement }: { statement: Statement }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = document.createElement('div');
    el.className = 'tx-print-root';
    document.body.appendChild(el);
    document.documentElement.classList.add('tx-printing');
    setHost(el);
    return () => { document.documentElement.classList.remove('tx-printing'); el.remove(); };
  }, []);
  if (!host) return null;
  const s = statement;
  const cur = s.currency?.code ?? null;
  const rates = ratesLine(s);
  return createPortal(
    <article className="tx-doc">
      <header>
        <p className="tx-doc-brand">{s.brand}</p>
        <h1>Statement {s.year}{s.network === 'testnet' ? ' (testnet)' : ''}</h1>
        <p>Account {s.address}</p>
        <p>Generated {utcStamp(s.generatedAt)}. Times in UTC. Perps only.</p>
        {s.coverage.lines.map((line) => <p key={line}>{line}</p>)}
        {rates && <p>{rates} ({s.currency?.url})</p>}
        {s.currency && s.currency.missing > 0 && <p>{s.currency.missing} lines without a rate are not in the {s.currency.code} totals.</p>}
        {s.fxUnavailable && <p>Currency rates were unavailable: USD only.</p>}
      </header>

      <table className="tx-doc-totals">
        <thead><tr><th>Total</th><th>USD</th>{cur && s.totalsFx && <th>{cur}</th>}</tr></thead>
        <tbody>
          {TOTAL_LABELS.map(([key, label]) => (
            <tr key={key}><td>{label}</td><td>{fmtMoney(s.totalsUsd[key], 'USD')}</td>{cur && s.totalsFx && <td>{fmtMoney(s.totalsFx[key], cur)}</td>}</tr>
          ))}
        </tbody>
      </table>
      {s.otherFees.length > 0 && <p>Fees in other tokens (not in USD totals): {s.otherFees.map((f) => `${fmtNumber(f.amount)} ${f.token}`).join(', ')}.</p>}

      <table className="tx-doc-lines">
        <thead>
          <tr>
            <th>Date</th><th>Time</th><th>Line</th><th>Coin</th><th>Size</th><th>Price</th><th>USD</th><th>Fee USD</th>
            {cur && <><th>{cur}</th><th>Fee {cur}</th><th>Rate</th><th>Rate date</th></>}
            <th>Product</th>
          </tr>
        </thead>
        <tbody>
          {s.lines.map((line, index) => (
            <tr key={`${line.time}-${index}`}>
              <td>{line.day}</td>
              <td>{new Date(line.time).toISOString().slice(11, 16)}</td>
              <td>{line.detail}</td>
              <td>{line.coin ?? ''}</td>
              <td>{fmtNumber(line.size)}</td>
              <td>{fmtNumber(line.price)}</td>
              <td>{line.amountUsd === null ? '–' : fmtNumber(line.amountUsd, 2)}</td>
              <td>{line.feeOther ? `${fmtNumber(line.feeOther.amount)} ${line.feeOther.token}` : fmtNumber(line.feeUsd, 4)}</td>
              {cur && <>
                <td>{line.fx && line.fx.amount !== null ? fmtNumber(line.fx.amount, 2) : '–'}</td>
                <td>{line.fx ? fmtNumber(line.fx.fee, 4) : '–'}</td>
                <td>{line.fx ? fmtNumber(line.fx.rate, 6) : '–'}</td>
                <td>{line.fx ? line.fx.date : '–'}</td>
              </>}
              <td>{line.mode ? modeById(line.mode)?.name ?? '' : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!s.lines.length && <p>No lines in {s.year}.</p>}
      <footer><p>{s.notice}</p>{s.currency?.lastDate && <p>Last rate used: {dayText(s.currency.lastDate)}.</p>}</footer>
    </article>,
    host,
  );
}
