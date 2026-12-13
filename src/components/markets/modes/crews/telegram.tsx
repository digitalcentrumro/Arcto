import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, Send, Unlink } from 'lucide-react';
import { toast } from '../../../ToastProvider';
import { TicketNote } from '../../ModeTicket';
import { Button, GlassIcon, List, Row } from '../../../ui';
import { PaperPlaneTilt } from '@phosphor-icons/react';
import { playSound } from '../../../../lib/sound';
import { errorText, socialFetch } from '../social-api';
import '../../../../styles/share.css';

/**
 * Social v2: a crew's Telegram group (/api/social/crew-telegram). Linked: the group's name and since when; the crew's
 * calls are posted there and members tail from Telegram. Not linked: the starter gets a one-time code and three steps
 * (add the bot to the group, send /link CODE); other members see who can do it. Pure helpers are tested.
 */
export const CREW_TELEGRAM_API = '/api/social/crew-telegram';
export const DEFAULT_BOT = 'arctomarketbot';

export type CrewTelegramStatus = { available: boolean; owner: boolean; linked: { title: string; since: number } | null; bot: string | null };
export type CrewTelegramCode = { code: string; command: string; addToGroup: string | null; expiresAt: number };

/** "@arctomarketbot" (the server's bot name when known). */
export const botHandle = (bot: string | null | undefined) => `@${(bot || DEFAULT_BOT).replace(/^@/, '')}`;

/** The steps the starter follows, in plain words. */
export function linkSteps(bot: string | null | undefined, command: string): string[] {
  return [`Add ${botHandle(bot)} to your Telegram group`, `Send ${command} in the group`, 'Done: crew trades show up there'];
}

export default function CrewTelegram({ crewId, starter }: { crewId: string; starter: string }) {
  const queryClient = useQueryClient();
  const key = ['crew-telegram', crewId];
  const status = useQuery({ queryKey: key, retry: false, queryFn: () => socialFetch<CrewTelegramStatus>(`${CREW_TELEGRAM_API}?crew=${encodeURIComponent(crewId)}`) });
  const [code, setCode] = useState<CrewTelegramCode | null>(null);
  const [busy, setBusy] = useState<'code' | 'unlink' | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const getCode = async () => {
    if (busy) return;
    setBusy('code');
    try { setCode(await socialFetch<CrewTelegramCode>(CREW_TELEGRAM_API, { method: 'POST', body: { action: 'code', crew: crewId } })); playSound('tap'); }
    catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };
  const unlink = async () => {
    if (busy) return;
    setBusy('unlink');
    try {
      await socialFetch(CREW_TELEGRAM_API, { method: 'POST', body: { action: 'unlink', crew: crewId } });
      toast('Telegram group unlinked', 'success');
      setCode(null);
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); setConfirm(false); }
  };
  const copyCommand = async () => {
    if (!code) return;
    try { await navigator.clipboard.writeText(code.command); setCopied(true); window.setTimeout(() => setCopied(false), 1_600); } catch { toast('Couldn’t copy', 'error'); }
  };

  const data = status.data;
  if (status.isPending) return <TicketNote>Loading</TicketNote>;
  if (!data) return <TicketNote tone="down">{errorText(status.error)}</TicketNote>;
  if (!data.available) return <TicketNote>Telegram isn’t set up yet.</TicketNote>;

  if (data.linked) {
    return (
      <List label="Telegram group" className="so-tg">
        <Row leading={<GlassIcon icon={PaperPlaneTilt} size="sm" variant="soft" hue="var(--aurora-3)" />} label={data.linked.title} sub={`Linked ${new Date(data.linked.since).toLocaleDateString()} · crew trades are posted there`} tone="accent"
          trailing={data.owner ? (confirm
            ? <Button variant="danger" size="sm" icon={Unlink} loading={busy === 'unlink'} onClick={() => { void unlink(); }}>Sure?</Button>
            : <Button variant="quiet" size="sm" onClick={() => setConfirm(true)}>Unlink</Button>) : undefined} />
      </List>
    );
  }

  if (!data.owner) {
    return <TicketNote icon={Send}>Not linked yet. {starter} can link your crew’s Telegram group here.</TicketNote>;
  }

  return (
    <div className="so-tg">
      <p className="so-tg-lead">Post crew trades to your Telegram group. Members tail them from there.</p>
      {code ? (
        <>
          <ol className="sh-steps">{linkSteps(data.bot, code.command).map((step) => <li key={step}>{step}</li>)}</ol>
          <div className="so-tg-code">
            <span className="sh-code" aria-label="Command to send">{code.command}</span>
            <Button variant="secondary" size="sm" icon={copied ? Check : Copy} onClick={() => { void copyCommand(); }}>{copied ? 'Copied' : 'Copy'}</Button>
            {code.addToGroup && (
              <a className="ui-button ui-button-quiet ui-button-sm" href={code.addToGroup} target="_blank" rel="noopener noreferrer">
                <span className="ui-button-label">Open Telegram</span>
                <ExternalLink className="ui-icon ui-button-end" size={14} aria-hidden="true" />
              </a>
            )}
          </div>
          <p className="so-tg-fine">Only group admins can add bots. The code works once, for {Math.max(1, Math.round((code.expiresAt - Date.now()) / 60_000))} min.</p>
        </>
      ) : (
        <Button variant="secondary" icon={Send} loading={busy === 'code'} onClick={() => { void getCode(); }}>Link Telegram group</Button>
      )}
    </div>
  );
}
