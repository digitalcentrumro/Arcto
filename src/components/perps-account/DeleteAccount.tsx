import { useCallback, useEffect, useId, useState } from 'react';
import { toast } from '../ToastProvider';
import { Button } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { Skeleton } from '../ui/Skeleton';
import { usePerpsAccount } from './account-context';
import { stepUpHeaders, type StepUpProof } from '../../lib/step-up';
import '../../styles/support.css';

/**
 * Account › Danger zone › Delete account (docs/ASSISTANT-PLAN.md, Phase 4). Shows what is still in the account, asks for
 * the backup confirmation, the word DELETE and the step-up (two-step code, then the account's wallet signs the server's
 * one-time nonce); the deletion then runs by itself after the
 * waiting days once every Space is empty (server/account-deletion.ts). An open request can be cancelled here.
 */
type Check = { clear: boolean; reasons: string[]; totalUsd: number; checkedAt: string };
type Request = { status: 'scheduled' | 'held' | 'deleting'; requestedAt: string; scheduledFor: string; lastCheck: Check | null; ticketRef: string | null };
type State = { request: Request | null; check: Check; days: number };
const API = '/api/perps-account/deletion';
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export default function DeleteAccount({ onClose, onBackup }: { onClose: () => void; onBackup: () => void }) {
  const account = usePerpsAccount();
  const id = useId();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backup, setBackup] = useState(false);
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetch(API, { credentials: 'same-origin' }).then(async (response) => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Couldn’t check your account.');
      setState(body as State);
    }).catch((failure) => setError(failure instanceof Error ? failure.message : 'Couldn’t check your account.'));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function send(action: 'request' | 'cancel') {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      let proof: StepUpProof | null = null;
      if (action === 'request') {
        proof = await account.stepUp('deletion.request', 'Delete your Arcto account');
        if (!proof) { toast('Not confirmed', 'info'); return; }
      }
      const response = await fetch(API, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', ...stepUpHeaders(proof) },
        body: JSON.stringify(action === 'request' ? { action, confirm: word.trim(), backupConfirmed: backup } : { action }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Couldn’t do that. Try again.');
      toast(action === 'request' ? 'Deletion scheduled. You can cancel it until then.' : 'Deletion cancelled. Your account stays.', 'success');
      setWord('');
      setBackup(false);
      load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t do that. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const request = state?.request;
  const check = request?.lastCheck && request.status === 'held' ? request.lastCheck : state?.check;
  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={request ? 'Account deletion' : 'Delete account'} align="start" size="lg"
      description={request ? undefined : `Your account is deleted ${state?.days ?? 14} days after you ask, once every Space is empty. You can cancel until then.`}
      footer={state && (request
        ? <><Button variant="quiet" onClick={onClose} disabled={busy}>Close</Button>{request.status !== 'deleting' && <Button variant="primary" loading={busy} onClick={() => void send('cancel')}>Cancel deletion</Button>}</>
        : <><Button variant="quiet" onClick={onClose} disabled={busy}>Keep my account</Button>
          <Button variant="danger" loading={busy} disabled={!backup || word.trim() !== 'DELETE'} onClick={() => void send('request')}>Request deletion</Button></>)}>
      {!state && !error && <div className="sp-loading"><Skeleton height={80} /><Skeleton height={120} /></div>}
      {state && (
        <div className="sp-form">
          {request ? (
            <>
              <p className="del-status">
                {request.status === 'deleting' ? 'Your account is being deleted now.'
                  : request.status === 'held' ? <>Your account was due on <strong>{day(request.scheduledFor)}</strong>, but it can’t be deleted while something is left. We check again every day and delete it once it’s empty.</>
                    : <>Your account will be deleted on <strong>{day(request.scheduledFor)}</strong>, if every Space is empty then.</>}
              </p>
              {request.ticketRef && <p className="sp-hint">We keep you posted on ticket <strong>{request.ticketRef}</strong> in Account › Support.</p>}
            </>
          ) : (
            <ul className="del-list">
              <li>You’re signed out on every device, and your account, username, Spaces list, settings, alerts and Auto trading are removed. Support tickets are kept 12 months, then removed.</li>
              <li><strong>Money is never moved.</strong> Anything left at your wallet addresses stays on Hyperliquid, and after deletion only the key you backed up can use it.</li>
              <li>Your trades on Hyperliquid are public records and stay on Hyperliquid.</li>
            </ul>
          )}
          {check && (
            <div className={`del-check ${check.clear ? 'is-clear' : 'is-left'}`}>
              <strong>{check.clear ? 'Every Space is empty.' : 'Still in your account:'}</strong>
              {!check.clear && <ul>{check.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
              {!check.clear && !request && <p className="sp-hint">You can still ask now: on the day, the deletion waits until these are withdrawn or closed. Withdraw from Account › Money.</p>}
            </div>
          )}
          {!request && (
            <>
              <label className="del-confirm">
                <input className="ui-check" type="checkbox" checked={backup} onChange={(event) => setBackup(event.target.checked)} disabled={busy} />
                <span>I backed up the key of every Space I may still need, or I don’t need them. <button type="button" className="del-link" onClick={onBackup}>Back up a key</button></span>
              </label>
              <label className="sp-field" htmlFor={`${id}-word`}>
                <small>Type DELETE to confirm</small>
                <input id={`${id}-word`} value={word} autoComplete="off" spellCheck={false} disabled={busy} onChange={(event) => setWord(event.target.value)} placeholder="DELETE" />
              </label>
              <p className="sp-hint">You’ll confirm with your two-factor code.</p>
            </>
          )}
        </div>
      )}
      {error && <p className="sp-error" role="alert">{error}</p>}
    </Sheet>
  );
}
