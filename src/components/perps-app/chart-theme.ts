import { useEffect, useState } from 'react';

/**
 * The live charts (liveline, canvas) can't read CSS variables, so this hook reads the v3 tokens once per theme and
 * hands them over as plain colours. It follows the header's theme toggle (html[data-theme]) without a reload.
 */
export type ChartTheme = { mode: 'light' | 'dark'; up: string; down: string; accent: string; text3: string };

const FALLBACK: ChartTheme = { mode: 'dark', up: '#4cc38a', down: '#ff7a6b', accent: '#2f6bff', text3: '#a39a8b' };

function readTheme(): ChartTheme {
  if (typeof document === 'undefined') return FALLBACK;
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    mode: root.dataset.theme === 'light' ? 'light' : 'dark',
    up: token('--up', FALLBACK.up),
    down: token('--down', FALLBACK.down),
    accent: token('--chart-line', FALLBACK.accent),
    text3: token('--text-3', FALLBACK.text3),
  };
}

export function useChartTheme(): ChartTheme {
  const [theme, setTheme] = useState<ChartTheme>(readTheme);
  useEffect(() => {
    const root = document.documentElement;
    // The stylesheet may land after the first render: read again once it has.
    const update = () => setTheme((prev) => {
      const next = readTheme();
      return (Object.keys(next) as Array<keyof ChartTheme>).every((key) => next[key] === prev[key]) ? prev : next;
    });
    const frame = requestAnimationFrame(update);
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, []);
  return theme;
}

/**
 * A theme hue as a chart colour. By night as is; by day the same hue, deeper (lightness capped at 38%, saturation kept,
 * at most 85%), so an amber reads as a rich amber on white rather than a muddy brown (QA round: each theme on its own).
 */
export function hueInk(hex: string, mode: 'light' | 'dark') {
  if (mode === 'dark') return hex;
  const clean = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#2f6bff';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const L = Math.min(l, 0.38), S = Math.min(s, 0.85);
  const c = (1 - Math.abs(2 * L - 1)) * S, x = c * (1 - Math.abs((h % 2 + 2) % 2 - 1)), m = L - c / 2;
  const hh = ((h % 6) + 6) % 6;
  const [rr, gg, bb] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return `#${[rr, gg, bb].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}
