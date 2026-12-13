import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Dialog from '@radix-ui/react-dialog';
import { Inbox, Plus, Wallet } from 'lucide-react';
import {
  Button, buttonClass, Card, cleanNumberInput, cx, deltaParts, Empty, Icon, IconButton, Kicker, List, MENU_CLASS, nextSegment,
  NumberField, PageHeader, Row, Segmented, Sheet, SheetFrame, sheetClass, Skeleton, Slider, snapToStep, Stat, Switch, Tabs,
  TabPanel, ToastCard, ToastStack,
} from '../src/components/ui';
import { motionProps, variantsFor } from '../src/lib/motion';
import AppSheet from '../src/components/AppSheet';
import PerpsAttestDialog from '../src/components/PerpsAttestDialog';

/**
 * UI kit (v2 step 1): the prop logic and the server-rendered markup of every piece (no DOM in this test run, so Radix
 * portals render nothing here; their insides are checked through SheetFrame inside a Dialog root).
 */
const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
const noop = () => undefined;

describe('helpers', () => {
  it('cx joins truthy class names only', () => {
    expect(cx('a', false, null, undefined, 0, '', 'b')).toBe('a b');
  });

  it('cleanNumberInput keeps one dot, caps decimals, trims leading zeros', () => {
    expect(cleanNumberInput('12.345', 2)).toBe('12.34');
    expect(cleanNumberInput('1,5', 2)).toBe('1.5');
    expect(cleanNumberInput('$1 000.5.6', 6)).toBe('1000.56');
    expect(cleanNumberInput('007', 2)).toBe('7');
    expect(cleanNumberInput('.5', 2)).toBe('0.5');
    expect(cleanNumberInput('3.', 2)).toBe('3.');
    expect(cleanNumberInput('3.9', 0)).toBe('3');
    expect(cleanNumberInput('abc', 2)).toBe('');
  });

  it('snapToStep clamps and snaps without float dust', () => {
    expect(snapToStep(7.3, 1, 20, 1)).toBe(7);
    expect(snapToStep(0.30000000000000004, 0, 1, 0.1)).toBe(0.3);
    expect(snapToStep(99, 1, 20, 1)).toBe(20);
    expect(snapToStep(-5, 1, 20, 1)).toBe(1);
    expect(snapToStep(Number.NaN, 2, 20, 1)).toBe(2);
    expect(snapToStep(2.26, 0, 5, 0.25)).toBe(2.25);
  });

  it('nextSegment ignores the empty value Radix sends when the chosen item is clicked again', () => {
    const options = [{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short', disabled: true }];
    expect(nextSegment('', options)).toBeNull();
    expect(nextSegment('long', options)).toBe('long');
    expect(nextSegment('short', options)).toBeNull();
    expect(nextSegment('other', options)).toBeNull();
  });

  it('deltaParts: sign, tone and a real minus sign; rounding to zero is flat', () => {
    expect(deltaParts(2.4)).toEqual({ tone: 'up', text: '+2.40%' });
    expect(deltaParts(-0.5)).toEqual({ tone: 'down', text: '−0.50%' });
    expect(deltaParts(0.001)).toEqual({ tone: 'flat', text: '0.00%' });
    expect(deltaParts(Number.POSITIVE_INFINITY)).toEqual({ tone: 'flat', text: '–' });
  });

  it('motion presets collapse to a short fade with reduced motion', () => {
    const full = variantsFor('window', false) as Record<string, Record<string, unknown>>;
    const reduced = variantsFor('window', true) as Record<string, Record<string, unknown>>;
    expect(full.hidden).toMatchObject({ opacity: 0, y: 8, scale: 0.98 });
    expect(reduced.hidden).not.toHaveProperty('y');
    expect(reduced.hidden).not.toHaveProperty('scale');
    expect(motionProps('rise', false)).toMatchObject({ initial: 'hidden', animate: 'shown', exit: 'hidden' });
  });

  it('class builders', () => {
    expect(buttonClass({ variant: 'primary', size: 'lg', block: true })).toBe('ui-button ui-button-primary ui-button-lg is-block');
    expect(sheetClass('wide', 'start', 'x')).toBe('ui-sheet ui-sheet-wide is-start x');
    expect(MENU_CLASS.item).toBe('ui-menu-item');
  });
});

describe('markup', () => {
  it('Button: type=button, loading blocks clicks and announces busy', () => {
    const idle = html(h(Button, { variant: 'primary' }, 'Deposit'));
    expect(idle).toContain('type="button"');
    expect(idle).toContain('ui-button-primary');
    const busy = html(h(Button, { variant: 'primary', loading: true }, 'Deposit'));
    expect(busy).toContain('disabled=""');
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain('ui-spin');
    expect(busy).toContain('Deposit');
  });

  it('Icon is hidden from screen readers unless it has a label; IconButton always has a name', () => {
    expect(html(h(Icon, { icon: Plus }))).toContain('aria-hidden="true"');
    const labelled = html(h(Icon, { icon: Plus, label: 'Add' }));
    expect(labelled).toContain('aria-label="Add"');
    expect(labelled).not.toContain('aria-hidden');
    expect(html(h(IconButton, { icon: Plus, label: 'Add money' }))).toContain('aria-label="Add money"');
  });

  it('Card: header, body and footer; Kicker and PageHeader', () => {
    const card = html(h(Card, { kicker: 'Space', title: 'Main', footer: 'foot' }, 'body'));
    expect(card).toMatch(/<section class="ui-card ui-card-pad-md">/);
    expect(card).toContain('ui-kicker');
    expect(card).toContain('<h3 class="ui-card-title">Main</h3>');
    expect(card).toContain('ui-card-foot');
    expect(html(h(Kicker, { tone: 'accent' }, 'Markets'))).toContain('ui-kicker is-accent');
    const head = html(h(PageHeader, { kicker: 'Trade', title: 'Up or down.', lead: 'One line.' }));
    expect(head).toContain('<h1 class="ui-pagehead-title">Up or down.</h1>');
    expect(head).toContain('ui-pagehead-lead');
  });

  it('Stat, Empty, Skeleton', () => {
    const stat = html(h(Stat, { label: 'Balance', value: '$10.00', delta: -1.234 }));
    expect(stat).toContain('ui-stat-delta is-down');
    expect(stat).toContain('−1.23%');
    expect(html(h(Stat, { label: 'Result', value: '$1', delta: '+$1', tone: 'up' }))).toContain('is-up');
    const empty = html(h(Empty, { icon: Inbox, title: 'No trades yet', action: h(Button, null, 'Open') }));
    expect(empty).toContain('role="status"');
    expect(empty).toContain('No trades yet');
    expect(html(h(Skeleton, { lines: 3 })).match(/ui-skeleton is-text/g)).toHaveLength(3);
  });

  it('List / Row: static, button and link rows', () => {
    const list = html(h(List, { label: 'Spaces' },
      h(Row, { key: 'a', label: 'Main', value: '$1', icon: Wallet }),
      h(Row, { key: 'b', label: 'Second', onClick: noop, selected: true }),
      h(Row, { key: 'c', label: 'Docs', href: '/docs', chevron: true }),
    ));
    expect(list).toContain('aria-label="Spaces"');
    expect(list).toContain('ui-row-item is-static');
    expect(list).toMatch(/<button type="button" class="ui-row is-selected is-action" aria-pressed="true">/);
    expect(list).toContain('href="/docs"');
  });

  it('Tabs: active tab selected with the underline; only its panel renders', () => {
    const out = html(h(Tabs, { label: 'How to deposit', value: 'wallet', onValueChange: noop, items: [{ value: 'wallet', label: 'From a wallet' }, { value: 'address', label: 'Send to address' }] },
      h(TabPanel, { value: 'wallet', children: 'WALLET-PANE' }),
      h(TabPanel, { value: 'address', children: 'ADDRESS-PANE' }),
    ));
    expect(out).toContain('role="tablist"');
    expect(out).toContain('aria-label="How to deposit"');
    expect(out.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(out.match(/ui-tab-line/g)).toHaveLength(1);
    expect(out).toContain('WALLET-PANE');
    expect(out).not.toContain('ADDRESS-PANE');
  });

  it('Segmented: one item on, coloured by tone; Switch and Slider', () => {
    const seg = html(h(Segmented, { label: 'Side', value: 'short', onValueChange: noop, options: [{ value: 'long', label: 'Long', tone: 'up' }, { value: 'short', label: 'Short', tone: 'down' }] }));
    expect(seg).toContain('aria-label="Side"');
    expect(seg).toMatch(/data-state="on"[^>]*class="ui-segment is-down"|class="ui-segment is-down"[^>]*data-state="on"/);
    expect(seg.match(/ui-segment-line/g)).toHaveLength(1);
    const sw = html(h(Switch, { checked: true, onCheckedChange: noop, label: 'Lifeline', description: 'Adds margin' }));
    expect(sw).toContain('role="switch"');
    expect(sw).toContain('aria-checked="true"');
    expect(sw).toMatch(/<label for="[^"]+-switch" class="ui-switch-text">/);
    expect(html(h(Switch, { checked: false, onCheckedChange: noop, ariaLabel: 'Sound' }))).toContain('aria-label="Sound"');
    const slider = html(h(Slider, { label: 'Leverage', value: 5, onValueChange: noop, min: 1, max: 20, marks: [1, 10, 20], format: (v: number) => `${v}×` }));
    expect(slider).toContain('ui-slider-root');
    expect(slider).toContain('5×');
    expect(slider).toContain('ui-slider-mark');
  });

  it('NumberField: prefix, label wiring, invalid state with the error line', () => {
    const field = html(h(NumberField, { id: 'amt', size: 'lg', prefix: '$', value: '12', onValueChange: noop, ariaLabel: 'Amount in USDC', error: 'More than your balance' }));
    expect(field).toContain('ui-numfield ui-numfield-lg is-invalid');
    expect(field).toContain('aria-invalid="true"');
    expect(field).toContain('aria-label="Amount in USDC"');
    expect(field).toContain('aria-describedby="amt-hint"');
    expect(field).toContain('role="alert"');
    const labelled = html(h(NumberField, { id: 'px', label: 'Limit price', value: '', onValueChange: noop, hint: 'Mark 64,210' }));
    expect(labelled).toContain('<label class="ui-numfield-label" for="px">Limit price</label>');
    expect(labelled).not.toContain('aria-invalid');
  });

  it('Sheet: frame has title, description, close and footer; closed or server-side renders nothing', () => {
    const frame = html(h(Dialog.Root, { open: true }, h(SheetFrame, { title: 'Deposit', description: 'Arrives as USDC', footer: h(Button, { variant: 'primary' }, 'Go') }, 'BODY')));
    expect(frame).toContain('class="ui-sheet-title"');
    expect(frame).toContain('Deposit');
    expect(frame).toContain('Arrives as USDC');
    expect(frame).toContain('aria-label="Close"');
    expect(frame).toContain('ui-sheet-foot');
    expect(frame).toContain('BODY');
    const locked = html(h(Dialog.Root, { open: true }, h(SheetFrame, { title: 'Step', dismissible: false })));
    expect(locked).not.toContain('aria-label="Close"');
    expect(html(h(Sheet, { open: false, onOpenChange: noop, title: 'x' }))).toBe('');
    expect(html(h(AppSheet, { title: 'x', onClose: noop, children: 'y' }))).toBe('');
    expect(html(h(PerpsAttestDialog, { open: false, onCancel: noop, onConfirm: noop }))).toBe('');
  });

  it('Toast: errors are alerts, others status; the stack is a manual popover with a live region', () => {
    const error = html(h(ToastCard, { item: { id: 1, message: 'Couldn’t move', kind: 'error' }, durationMs: 6000, onDismiss: noop }));
    expect(error).toContain('role="alert"');
    expect(error).toContain('ui-toast is-error');
    expect(error).toContain('--toast-ms:6000ms');
    expect(error).toContain('aria-label="Dismiss notification"');
    expect(html(h(ToastCard, { item: { id: 2, message: 'Copied', kind: 'success' }, durationMs: 6000, onDismiss: noop }))).toContain('role="status"');
    const stack = html(h(ToastStack, { items: [{ id: 1, message: 'A', kind: 'info' }, { id: 2, message: 'B', kind: 'info' }], durationMs: 6000, onDismiss: noop }));
    expect(stack).toContain('popover="manual"');
    expect(stack).toContain('aria-live="polite"');
    // Newest first.
    expect(stack.indexOf('>B<')).toBeLessThan(stack.indexOf('>A<'));
  });
});

describe('GlassIcon keeps its size in any row (owner, 9 Dec 2026: the Set up trading icon became a long bar)', () => {
  it('no row rule can stretch it, and the Positions notice stretches only its words', async () => {
    const { readFileSync } = await import('node:fs');
    const css = (path: string) => readFileSync(new URL(`../src/styles/${path}`, import.meta.url), 'utf8');
    expect(css('ui.css')).toContain('span.ui-gicon.ui-gicon { flex: none; }');
    expect(css('positions-center.css')).not.toContain('.pos-note > span { flex: 1; }');
    expect(css('positions-center.css')).toContain('.pos-note-text { flex: 1; min-width: 0; }');
    const page = readFileSync(new URL('../src/components/positions/PositionsCenter.tsx', import.meta.url), 'utf8');
    expect(page).toContain('<span className="pos-note-text">Set up trading to manage positions here.</span>');
  });
});
