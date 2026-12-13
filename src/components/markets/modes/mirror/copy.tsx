import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ModeShellTab } from '../../ModeShell';
import { toast } from '../../../ToastProvider';
import { playSound } from '../../../../lib/sound';
import { copySkipLine } from '../../../../lib/markets/copy-rules';
import { CircleAlert, CircleCheck, Copy, Info } from 'lucide-react';
import { Button, List, Row } from '../../../ui';
import { Pagination, usePaged } from '../../../ui/Pagination';
import { GoButton, TicketNote, signedUsd } from '../../ModeTicket';
import { Chip, RuleSentence } from '../../../automate/parts';
import { errorText, socialFetch } from '../social-api';
import { GlassEmpty } from '../../../automate/identity';
import '../../../../styles/automate.css';
import '../../../../styles/markets-mirror.css';
import { CopyEditSheet } from '../../../social/CopyEditSheet';

/**
 * Mirror copy (P3): copy the selected vault's trades at your own size, run by the worker with the Auto trading key.
 * The deposit ticket stays as is (joining a vault); this tab is the other way to follow a vault.
 */
const API = '/api/markets/mirror/copy';
type Follow = { id: string; vault: string; vaultName: string; budgetUsd: number; lossLimitPct: number; status: 'active' | 'stopping' | 'stopped'; realizedUsd: number; note: string | null; createdAt: number };
type Ev = { at: number; coin: string; usd: number; ok: boolean; note: string };
type View = { follows: Follow[]; events: Ev[]; autoKey: { available: boolean; active: boolean }; worker: { ok: boolean } };
const NO_EVENTS: Ev[] = [];
const STATUS = { active: 'Copying', stopping: 'Closing', stopped: 'Stopped' } as const;
const pickerOptions = (vaults: ReadonlyArray<{ address: string; name: string }>, picked: string) => {
  const top = vaults.slice(0, PICKER_MAX);
  const extra = top.some((row) => row.address === picked) ? [] : vaults.filter((row) => row.address === picked);
  return [...extra, ...top].map((row) => ({ id: row.address, label: row.name || `${row.address.slice(0, 6)}…${row.address.slice(-4)}` }));
};

/** Vaults offered in the copy sentence's picker (the top of the ranked list, plus the one picked). */
const PICKER_MAX = 30;

export function useCopyTab(input: {
  address: string | null; vault: string | null; vaultName: string | null; listed: boolean;
  /** The ranked vault list: the sentence picks the vault itself (owner, 7 Dec 2026), as it picks budget and loss. */
  vaults?: ReadonlyArray<{ address: string; name: string }>;
  onPickVault?: (vault: string) => void;
}): ModeShellTab | null {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['mirror-copy', input.address], enabled: Boolean(input.address), refetchInterval: 30_000, queryFn: () => socialFetch<View>(API) });
  const [budgetUsd, setBudget] = useState(250);
  const [lossLimitPct, setLoss] = useState(20);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const events = usePaged(query.data?.events ?? NO_EVENTS);
  if (!input.address) return null;
  const view = query.data;
  const running = view?.follows.find((f) => f.status !== 'stopped') ?? null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['mirror-copy'] });
  const start = async () => {
    if (busy || !input.vault) return;
    setBusy(true);
    try { await socialFetch(API, { method: 'POST', body: { action: 'start', vault: input.vault, budgetUsd, lossLimitPct } }); playSound('success'); toast('Copying started', 'success'); void refresh(); }
    catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  const edit = async (id: string, budget: number, loss: number) => {
    if (busy) return;
    setBusy(true);
    try { await socialFetch(API, { method: 'POST', body: { action: 'edit', id, budgetUsd: budget, lossLimitPct: loss } }); playSound('success'); toast('Copy saved', 'success'); setEditing(false); void refresh(); }
    catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  const stop = async (id: string) => {
    try { await socialFetch(API, { method: 'POST', body: { action: 'stop', id } }); toast('Closing your copy', 'success'); void refresh(); } catch (error) { toast(errorText(error), 'error'); }
  };

  const content = !view ? null : (
    <div className="mc-copy">
      {running ? (<>
        <List label="Your copy">
          <Row
            icon={Copy}
            label={running.vaultName}
            sub={<>{STATUS[running.status]} · <span className="num">${running.budgetUsd}</span> · stops at <span className="num">−{running.lossLimitPct}%</span>{running.note ? ` · ${running.note}` : ''}{!view.worker.ok ? ' · paused, we’re on it' : ''}</>}
            value={running.realizedUsd ? signedUsd(running.realizedUsd) : undefined}
            tone={running.realizedUsd > 0 ? 'up' : running.realizedUsd < 0 ? 'down' : 'default'}
            trailing={running.status === 'active' ? (
              <span className="mc-copy-actions">
                <Button variant="quiet" size="sm" aria-haspopup="dialog" onClick={() => setEditing(true)}>Edit</Button>
                <Button variant="danger" size="sm" onClick={() => { void stop(running.id); }}>Stop and close</Button>
              </span>
            ) : undefined}
          />
        </List>
        {editing && running.status === 'active' && (
          <CopyEditSheet name={running.vaultName} budgets={[100, 250, 500, 1000]} limits={[10, 20, 30]} budgetUsd={running.budgetUsd} lossLimitPct={running.lossLimitPct}
            busy={busy} onSave={(budget, loss) => { void edit(running.id, budget, loss); }} onClose={() => setEditing(false)} />
        )}
      </>) : !input.listed ? (
        input.vaults?.length && input.onPickVault ? (
          <div className="mc-start">
            <RuleSentence label="Copy">
              Copy{' '}
              <Chip label="Vault" value="" shown="a vault" onChange={input.onPickVault} disabled={busy} options={pickerOptions(input.vaults, '')} />
            </RuleSentence>
          </div>
        ) : <TicketNote icon={Info}>Pick a listed vault above to copy its trades.</TicketNote>
      ) : (
        <div className="mc-start">
          <RuleSentence label="Copy">
            Copy{' '}
            {input.vaults?.length && input.onPickVault && input.vault
              ? <Chip label="Vault" value={input.vault} onChange={input.onPickVault} disabled={busy} options={pickerOptions(input.vaults, input.vault)} />
              : <b className="au-sentence-word">{input.vaultName ?? 'this vault'}</b>}{' '}
            with{' '}
            <Chip label="Budget" value={budgetUsd} onChange={setBudget} disabled={busy} options={[100, 250, 500, 1000].map((n) => ({ id: n, label: `$${n}` }))} />, stop at a loss of{' '}
            <Chip label="Stop at a loss of" value={lossLimitPct} onChange={setLoss} disabled={busy} options={[10, 20, 30].map((n) => ({ id: n, label: `${n}%` }))} />
          </RuleSentence>
          {view.autoKey.active
            ? <GoButton loading={busy} onClick={() => { void start(); }}>Copy trades</GoButton>
            : <TicketNote tone="warn" icon={Info}>{view.autoKey.available ? 'Turn on Auto trading in Automate first. It places the copied trades.' : 'Auto trading isn’t available yet.'}</TicketNote>}
          <TicketNote>Your trades follow theirs at your size, up to 5× your budget. {copySkipLine(budgetUsd)}</TicketNote>
        </div>
      )}
      {view.events.length > 0 && (
        <>
        <List label="Copy activity">
          {events.items.map((e, i) => (
            <Row
              key={`${e.at}-${i}`}
              icon={e.ok ? CircleCheck : CircleAlert}
              tone={e.ok ? 'default' : 'muted'}
              label={e.coin || 'Copy'}
              sub={<><span className={e.ok ? 'is-up' : 'is-down'}>{e.note}</span> · {new Date(e.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</>}
              value={e.usd ? `$${e.usd.toFixed(2)}` : undefined}
            />
          ))}
        </List>
        <Pagination {...events.control} label="Copy activity pages" />
        </>
      )}
    </div>
  );
  return { id: 'copy', label: 'Copy trades', ...(running ? { count: 1 } : {}), content, empty: <GlassEmpty product="mirror" title="Loading…" /> };
}
