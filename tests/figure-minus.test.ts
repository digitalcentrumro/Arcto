import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { Figure, type FigureProps } from '../src/components/ui/Figure';

const shown = (props: FigureProps) => renderToString(createElement(Figure, props))
  .replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '');

describe('Figure shows the true minus sign', () => {
  it('draws U+2212 for a negative amount, before the currency', () => {
    const out = shown({ value: -3.1, format: { style: 'currency', currency: 'USD', minimumFractionDigits: 2, signDisplay: 'exceptZero' } });
    expect(out).toContain('−');
    expect(out).not.toMatch(/-\$/);
  });
  it('keeps the plus for positives and no sign for a value that shows as zero', () => {
    expect(shown({ value: 2, format: { style: 'percent', signDisplay: 'exceptZero' } })).toContain('+');
    expect(shown({ value: -0.001, format: { style: 'currency', currency: 'USD', maximumFractionDigits: 2 } })).not.toContain('−');
  });
});
