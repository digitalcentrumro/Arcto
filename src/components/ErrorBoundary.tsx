import { Component, type ErrorInfo, type ReactNode } from 'react';
import { captureError } from '../lib/analytics';

type Props = {
  /** Where it sits, for error reports ("app", "page"). */
  area: string;
  /** When this changes (for example the page), a caught error is cleared and the children render again. */
  resetKey?: string;
  children: ReactNode;
};

/**
 * Catches a rendering error so one broken piece can't blank the whole app. Shows a calm message with Reload, and
 * reports the error (after analytics consent, like every other error report). A page that failed to load after a new
 * release (an old file no longer on the server) is the most common case, and Reload fixes it.
 * Owner, 29 Nov: it recovers by itself. After 2.5 s it renders the page again once; if that fails too (or a file of an
 * old release is missing), it reloads the page once. At most one automatic reload a minute, so it can never loop; after
 * that the message and its Reload button stay.
 */
const AUTO_RELOAD_KEY = 'arcto:auto-reload-at';
const RETRY_MS = 2_500;
const staleFile = (error: Error) => /dynamically imported module|Loading chunk|Importing a module script failed|error loading dynamically/i.test(error.message);
function reloadedRecently() {
  try { return Date.now() - Number(window.sessionStorage.getItem(AUTO_RELOAD_KEY) || 0) < 60_000; } catch { return true; }
}

export default class ErrorBoundary extends Component<Props, { error: Error | null; retrying: boolean }> {
  state = { error: null as Error | null, retrying: false };
  private retried = false;
  private timer = 0;

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    captureError(error, { source: 'error-boundary', area: this.props.area, componentStack: info.componentStack?.slice(0, 2000) });
    window.clearTimeout(this.timer);
    if (!this.retried && !staleFile(error)) {
      this.retried = true;
      this.setState({ retrying: true });
      this.timer = window.setTimeout(() => this.setState({ error: null, retrying: false }), RETRY_MS);
      return;
    }
    if (reloadedRecently()) { this.setState({ retrying: false }); return; }
    this.setState({ retrying: true });
    this.timer = window.setTimeout(() => {
      try { window.sessionStorage.setItem(AUTO_RELOAD_KEY, String(Date.now())); } catch { /* reload anyway */ }
      window.location.reload();
    }, RETRY_MS);
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) { window.clearTimeout(this.timer); this.retried = false; this.setState({ error: null, retrying: false }); }
  }

  componentWillUnmount() {
    window.clearTimeout(this.timer);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page-error" role="alert">
        <strong>Something went wrong on this page.</strong>
        <p>{this.state.retrying ? 'Trying again…' : 'Reload to continue.'}</p>
        <button type="button" className="primary-button" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
