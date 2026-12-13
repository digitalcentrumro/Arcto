import { useEffect, useId, useRef, useState } from 'react';
import { RESTRICTED_LINE } from '../../lib/perps-attest';
import { toast } from '../ToastProvider';
import { PERPS_ACCOUNT_API, usePerpsAccount } from './account-context';
import { Button } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { normalizeUsername, usernameReady, usernameSaveError, type UsernameStatus } from './account-ui';
import UsernameField from './UsernameField';
import { saveMyProfile } from '../identity/profile-store';
import '../../styles/perps-account.css';

/**
 * F13 sign-up (docs/perps-accounts-design-2026-12-05.md §4.6): ONE screen after the first Privy sign-in. A suggested
 * username the user may keep or change (live availability), the location confirmation, the optional public profile,
 * Continue. The account and its wallet already exist (session exchange); this screen only fills them in.
 * Mount `SignUpGate` (below): it opens itself when needed and its "Not now" signs out (`onClose={account.logout}`).
 */

export type SignUpProps = {
  /** Show it (the perps app opens it when signed in without a username). */
  open: boolean;
  /**
   * Location confirmation hook-in: the perps app records it (`/api/geo` attest with the SESSION address, plus the local
   * attest key). Resolve false (or throw) to stop. Without it the location line isn't shown.
   */
  onConfirmLocation?: () => Promise<boolean | void>;
  /** Location already confirmed for this account and the current restricted list: no checkbox. */
  locationConfirmed?: boolean;
  /** Everything saved. */
  onDone?: () => void;
  /** "Not now": signs out or closes; without it the screen has no way out but Continue. */
  onClose?: () => void;
};

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

export default function SignUp({ open, onConfirmLocation, locationConfirmed = false, onDone, onClose }: SignUpProps) {
  const account = usePerpsAccount();
  const [name, setName] = useState('');
  const [status, setStatus] = useState<UsernameStatus>({ state: 'idle' });
  const [location, setLocation] = useState(false);
  /** Owner, 8 Dec 2026: the public profile stays off by default (Privacy page); sign-up offers it as one tap, unticked. */
  const [makePublic, setMakePublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The name this screen already saved (a later step failed): a retry doesn't POST it again. */
  const [savedName, setSavedName] = useState<string | null>(null);
  const inFlight = useRef(false);
  const formKey = useId();
  const locationId = useId();
  const publicId = useId();

  const askLocation = Boolean(onConfirmLocation) && !locationConfirmed;
  // Only at the first sign-up (no username yet).
  const askPublic = !account.username;

  // Each time it opens: a clean form.
  useEffect(() => {
    if (!open) return;
    setName('');
    setLocation(false);
    setMakePublic(false);
    setError(null);
    setBusy(false);
  }, [open]);

  // Fill an empty field with the chosen name, else the server's suggestion (it may arrive late); never over typing.
  useEffect(() => {
    if (!open) return;
    setName((current) => current || account.username || account.suggestedUsername || '');
  }, [open, account.username, account.suggestedUsername]);

  // Another account: forget the name saved for the last one.
  useEffect(() => { setSavedName(null); }, [account.address]);

  const currentName = savedName ?? account.username;

  const ready = usernameReady(status) && (!askLocation || location) && !busy;

  async function submit() {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const wanted = normalizeUsername(name);
      if (wanted !== normalizeUsername(currentName ?? '')) {
        const saved = await postJson(PERPS_ACCOUNT_API.username, { username: wanted });
        if (!saved.ok) {
          const next = usernameSaveError(saved.status, saved.data);
          setStatus(next);
          if (next.state === 'error') setError(next.message);
          return;
        }
        setSavedName(wanted);
      }
      if (askLocation && onConfirmLocation) {
        const confirmed = await onConfirmLocation().catch(() => false);
        if (confirmed === false) { setError('Location not saved. Try again'); return; }
      }
      // Never blocks the sign-up: a profile that couldn't be made public is one switch away on the Account page.
      if (askPublic && makePublic && await saveMyProfile({ public: true })) {
        toast('Your profile stays private for now. Turn it on in Account → Profile.', 'info');
      }
      await account.refresh();
      toast('Account ready', 'success');
      onDone?.();
    } catch {
      setError('Couldn’t save. Try again');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const formId = `${formKey}-form`;
  return (
    <Sheet
      open={open}
      // Only "Not now" (signs out) or Continue leave this screen: no ✕, no Escape, no click beside it.
      onOpenChange={() => undefined}
      dismissible={false}
      title="Set up your account"
      description={account.signInLabel ?? undefined}
      size="sm"
      className="pacct-signup"
      footer={(
        <div className="pacct-foot-stack">
          <Button type="submit" form={formId} variant="primary" size="lg" block disabled={!ready} loading={busy}>
            {busy ? 'Saving' : 'Continue'}
          </Button>
          {error && <p className="pacct-foot is-error" role="alert">{error}</p>}
          {onClose && <Button variant="quiet" size="sm" className="pacct-notnow" disabled={busy} onClick={onClose}>Not now</Button>}
        </div>
      )}
    >
      <form id={formId} className="pacct-form" noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <UsernameField
          value={name}
          onChange={(value) => { setName(value); setError(null); }}
          current={currentName}
          status={status}
          onStatus={setStatus}
          disabled={busy}
          autoFocus
          onSubmit={() => void submit()}
        />
        {(askLocation || askPublic) && (
          <div className="pacct-checks">
            {askLocation && (
              <label className="ui-checkrow" htmlFor={locationId}>
                <input id={locationId} className="ui-check" type="checkbox" checked={location} disabled={busy} onChange={(event) => setLocation(event.target.checked)} />
                <span>{RESTRICTED_LINE}</span>
              </label>
            )}
            {askPublic && (
              <label className="ui-checkrow" htmlFor={publicId}>
                <input id={publicId} className="ui-check" type="checkbox" checked={makePublic} disabled={busy} onChange={(event) => setMakePublic(event.target.checked)} />
                <span>
                  Make my profile public: friends see my username and results on closed trades, never my address or amounts.
                  Optional, change it anytime.
                </span>
              </label>
            )}
          </div>
        )}
      </form>
    </Sheet>
  );
}

/**
 * The sign-up screen as the perps app mounts it: open while signed in without a username (unless `open` says
 * otherwise), and "Not now" signs out (an account can't trade before this is done).
 */
export function SignUpGate({ open, ...props }: Omit<SignUpProps, 'onClose' | 'open'> & { open?: boolean }) {
  const account = usePerpsAccount();
  const needed = account.ready && account.signedIn && !account.username;
  return <SignUp {...props} open={open ?? needed} onClose={() => void account.logout()} />;
}
