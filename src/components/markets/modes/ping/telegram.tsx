import { useEffect, useState } from 'react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import { errorText, socialFetch } from '../social-api';
import { Send } from 'lucide-react';
import { TicketRow } from '../../ModeTicket';
import { Button } from '../../../ui';

/** Telegram (F8): link this account to a chat (from the bot's /start link: /ping?tg=CODE) with one signed message. */
const API = '/api/markets/telegram';
const codeFromUrl = () => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('tg'));

export function TelegramRow({ signedIn }: { signedIn: boolean }) {
  const perps = usePerpsAccount();
  const [state, setState] = useState<{ available: boolean; linked: boolean } | null>(null);
  const [code, setCode] = useState<string | null>(codeFromUrl);
  const [busy, setBusy] = useState(false);
  /** The chat the code links and the message to sign, shown before signing ("Link @name?"). */
  const [pending, setPending] = useState<{ chat: string; message: string } | null>(null);
  useEffect(() => {
    if (!signedIn) { setState(null); return; }
    socialFetch<{ available: boolean; linked: boolean }>(API).then(setState).catch(() => setState(null));
  }, [signedIn]);
  if (!signedIn || !state?.available) return null;

  const clearCode = () => {
    setCode(null); setPending(null);
    const url = new URL(window.location.href); url.searchParams.delete('tg'); window.history.replaceState(null, '', url);
  };
  const check = async () => {
    if (busy || !code) return;
    setBusy(true);
    try { setPending(await socialFetch<{ chat: string; message: string }>(API, { method: 'POST', body: { action: 'message', code } })); }
    catch (error) { toast(errorText(error), 'error'); clearCode(); } finally { setBusy(false); }
  };
  const link = async () => {
    if (busy || !code || !pending || !perps.address) return;
    setBusy(true);
    try {
      const wallet = await perps.walletClient();
      const signature = await wallet.signMessage({ account: perps.address as `0x${string}`, message: pending.message });
      await socialFetch(API, { method: 'POST', body: { action: 'link', code, signature } });
      setState({ available: true, linked: true }); clearCode(); toast('Telegram linked', 'success');
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  const unlink = async () => {
    setBusy(true);
    try { await socialFetch(API, { method: 'POST', body: { action: 'unlink' } }); setState({ available: true, linked: false }); toast('Telegram unlinked', 'success'); }
    catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); }
  };
  return (
    <TicketRow label="Telegram">
      {code && pending ? <>
          <span className="au-dim">Link {pending.chat}?</span>
          <Button variant="quiet" size="sm" loading={busy} onClick={() => { void link(); }}>Link</Button>
          <Button variant="quiet" size="sm" disabled={busy} onClick={clearCode}>Not mine</Button>
        </>
        : code ? <Button variant="quiet" size="sm" icon={Send} loading={busy} onClick={() => { void check(); }}>Link a chat</Button>
        : state.linked ? <Button variant="danger" size="sm" loading={busy} onClick={() => { void unlink(); }}>Unlink</Button>
          : <span className="au-dim">Send /start to Arcto’s bot</span>}
    </TicketRow>
  );
}
