import { Sheet } from '../ui';
import OnairMode from '../markets/modes/onair';
import '../../styles/markets.css';
import '../../styles/share.css';

/**
 * Social v2 "Go live" (On air merged into the creator page, plan step 5): the stream overlay's settings in a Sheet,
 * opened from your own /p/<name> (and by old /social?tab=onair links). On air's own parts, side by side: the preview
 * (Night and Day, as OBS draws it) and its ticket (delay, amounts, look, corner, size, Copy overlay URL).
 *
 * Owner, 8 Dec 2026 ("the right side panel can be better positioned and text"): the sheet's own title already says
 * Go live, so the parts' own headings ("Your overlay", "Go live" as a sentence) are left out here; the previews carry one
 * caption, and the settings sit in their own card, level with the previews' top, under "Overlay settings".
 */
export default function GoLiveSheet({ open, onOpenChange, onNavigate }: { open: boolean; onOpenChange: (open: boolean) => void; onNavigate?: (href: string) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="wide" align="start" title="Go live" description="Your trades on stream. Viewers trade along at their size."
      bodyClassName="gl-body">
      {open && (
        <OnairMode onNavigate={onNavigate} frame={(parts) => (
          <div className="mk gl-frame">
            <div className="gl-stage">
              <p className="gl-caption">Preview · as OBS shows it, in both looks</p>
              {parts.status?.kind === 'loading' ? null : parts.stage}
            </div>
            <aside className="gl-ticket" aria-label="Overlay settings">
              <div className="gl-ticket-head">
                <h3>Overlay settings</h3>
                <p>Changes show in the preview at once.</p>
              </div>
              {parts.ticket}
              {parts.risk && <p className="gl-risk">{parts.risk}</p>}
            </aside>
          </div>
        )} />
      )}
    </Sheet>
  );
}
