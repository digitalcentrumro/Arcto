import { useEffect, useId, useRef } from 'react';
import { Check, CircleAlert, LoaderCircle } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { USERNAME_MAX } from '../../lib/usernames';
import { PERPS_ACCOUNT_API } from './account-context';
import { normalizeUsername, statusFromCheck, usernameHint, type UsernameStatus } from './account-ui';
import '../../styles/perps-account.css';

/**
 * F13 (docs/perps-accounts-design-2026-12-05.md §4.2): the username field used by sign-up and the Security page.
 * Live availability from the server (`GET /api/perps-account/username?check=`); the client only gives quick hints for
 * the obvious rules. The server is the authority on every rule (reserved names, cooldown, held names).
 */

type Props = {
  value: string;
  onChange: (value: string) => void;
  /** The account's current name (no check needed when unchanged). */
  current?: string | null;
  status: UsernameStatus;
  onStatus: (status: UsernameStatus) => void;
  label?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Enter pressed in the field. */
  onSubmit?: () => void;
};

export default function UsernameField({ value, onChange, current = null, status, onStatus, label = 'Username', autoFocus, disabled, onSubmit }: Props) {
  const id = useId();
  const statusId = `${id}-status`;
  const onStatusRef = useRef(onStatus);
  useEffect(() => { onStatusRef.current = onStatus; }, [onStatus]);

  // Live availability: quick local hint first, then the server after a short pause.
  useEffect(() => {
    const name = normalizeUsername(value);
    if (!name) { onStatusRef.current({ state: 'idle' }); return; }
    if (current && name === normalizeUsername(current)) { onStatusRef.current({ state: 'same' }); return; }
    const hint = usernameHint(name);
    if (hint) { onStatusRef.current({ state: 'invalid', message: hint }); return; }
    onStatusRef.current({ state: 'checking' });
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`${PERPS_ACCOUNT_API.username}?check=${encodeURIComponent(name)}`, {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        });
        const body = await response.json().catch(() => ({}));
        if (!controller.signal.aborted) onStatusRef.current(statusFromCheck(response.status, body));
      } catch {
        if (!controller.signal.aborted) onStatusRef.current(statusFromCheck(0, null));
      }
    }, 350);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [value, current]);

  const bad = status.state === 'taken' || status.state === 'invalid';
  return (
    <div className={`pacct-name${bad ? ' is-bad' : ''}${status.state === 'available' ? ' is-good' : ''}`}>
      <label className="pacct-name-label" htmlFor={id}>{label}</label>
      <div className="pacct-name-field">
        <span className="pacct-name-at" aria-hidden="true">@</span>
        <input
          id={id}
          type="text"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={USERNAME_MAX}
          value={value}
          disabled={disabled}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={autoFocus}
          data-autofocus={autoFocus ? '' : undefined}
          aria-invalid={bad || undefined}
          aria-describedby={statusId}
          onChange={(event) => onChange(event.target.value.replace(/\s+/g, '').replace(/^@+/, '').toLowerCase())}
          onKeyDown={(event) => { if (event.key === 'Enter' && onSubmit) { event.preventDefault(); onSubmit(); } }}
        />
      </div>
      <p id={statusId} className={`pacct-name-status is-${status.state}`} aria-live="polite">
        <StatusLine status={status} />
      </p>
    </div>
  );
}

function StatusLine({ status }: { status: UsernameStatus }) {
  switch (status.state) {
    case 'checking':
      return <><Icon icon={LoaderCircle} size="xs" className="ui-spin" />Checking</>;
    case 'available':
      return <><Icon icon={Check} size="sm" />Available</>;
    case 'same':
      return <>Current name</>;
    case 'taken':
    case 'invalid':
    case 'error':
      return <><Icon icon={CircleAlert} size="sm" />{status.message}</>;
    default:
      return <>3–{USERNAME_MAX} letters, numbers or _</>;
  }
}
