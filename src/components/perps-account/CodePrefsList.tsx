import { useState } from 'react';
import { toast } from '../ToastProvider';
import { usePerpsAccount } from './account-context';
import { List, Row } from '../ui/List';
import { Switch } from '../ui/Switch';
import { Skeleton } from '../ui/Skeleton';
import { Kicker } from '../ui/Kicker';
import { ALWAYS_CODE, OPTIONAL_CODE_ACTIONS, type CodeAction } from '../../lib/code-prefs';

/**
 * Security → "Ask for the code when" (lib/code-prefs.ts, owner 7 Dec 2026): one switch per optional action. Turning one
 * on saves at once; turning one off asks for the code and a signature first (step-up 'security.relax'). The actions that
 * always ask are listed under it, without switches.
 */
export default function CodePrefsList() {
  const account = usePerpsAccount();
  const [busy, setBusy] = useState<CodeAction | null>(null);
  const prefs = account.codePrefs;
  if (!account.mfaOn) return null;

  const flip = async (id: CodeAction, on: boolean) => {
    if (!prefs || busy) return;
    setBusy(id);
    const result = await account.saveCodePrefs({ ...prefs, [id]: on });
    setBusy(null);
    if (result.ok) toast(on ? 'Code turned on' : 'Code turned off', 'success');
    else if (result.error !== 'Cancelled.') toast(result.error, 'error');
  };

  return (
    <>
      <div className="acct-subhead"><Kicker as="h4">Ask for the code when you</Kicker></div>
      <List label="Ask for the two-factor code when you">
        {!prefs && <Skeleton lines={2} label="Loading code settings" />}
        {prefs && OPTIONAL_CODE_ACTIONS.map((action) => (
          <Row key={action.id} label={action.label} sub={action.hint ?? undefined}
            trailing={<Switch ariaLabel={`Ask for the code to ${action.label.toLowerCase()}`} checked={prefs[action.id]} disabled={busy !== null}
              onCheckedChange={(on) => { void flip(action.id, on); }} />} />
        ))}
      </List>
      <p className="acct-muted">Always asks: {ALWAYS_CODE.join(' · ')}.</p>
    </>
  );
}
