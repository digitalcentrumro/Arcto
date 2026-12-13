import { BRAND } from '../../lib/brand';
import { MARK, WORDMARK_ARCT, WORDMARK_BOX, WORDMARK_DOT, WORDMARK_FULL_BOX, WORDMARK_MARKETS, WORDMARK_O, WORDMARK_VIEWBOX } from './logo-paths';

/*
 * Arcto logo, v4 (owner, 7 Dec 2026: "Concept B"). Styles in src/styles/brand.css, themed by html[data-theme].
 *  - LogoMark: an "A" drawn as a summit, white on an Electric Blue tile (the same in both themes).
 *  - Wordmark: "arcto" outlined from Inter Display 700 (never live text), in the theme's ink.
 *  - Logo: mark + "arcto.markets" (owner, 9 Dec 2026: ".markets" in continuation of "arcto", lower case, everywhere), the
 *    mark 1.5em tall and centred on the letters; another product's label ("Docs") after it.
 * Geometry: logo-paths.ts.
 */

const cx = (...names: Array<string | undefined | false>) => names.filter(Boolean).join(' ');

/** The "arcto" wordmark. `size` is the type size in px (the letters' em). */
export function Wordmark({ size = 21, className, label = BRAND.name }: { size?: number; className?: string; label?: string }) {
  const height = (WORDMARK_BOX.height / 100) * size;
  const width = (height * WORDMARK_BOX.width) / WORDMARK_BOX.height;
  return (
    <svg viewBox={WORDMARK_VIEWBOX} width={Number(width.toFixed(2))} height={Number(height.toFixed(2))} className={cx('arcto-wordmark', className)}
      role={label ? 'img' : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : true} focusable="false">
      <path d={WORDMARK_ARCT} className="arcto-ink" />
      <path d={WORDMARK_O} className="arcto-ink" />
    </svg>
  );
}

/** The app icon: the summit on an Electric Blue tile. Decorative (aria-hidden). */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" className={cx('arcto-logomark', className)} aria-hidden="true" focusable="false">
      <rect width="100" height="100" rx={MARK.rx} className="arcto-tile" />
      <g className="arcto-peak" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={MARK.peak} strokeWidth={MARK.peakWidth} pathLength={1} />
        <path d={MARK.snow} strokeWidth={MARK.snowWidth} opacity={MARK.snowOpacity} />
      </g>
    </svg>
  );
}

/** ".markets" (the dot in Electric Blue), drawn to sit flush after the "arcto" wordmark of the same `size`. */
export function MarketsWord({ size = 21, className }: { size?: number; className?: string }) {
  const x = WORDMARK_BOX.x + WORDMARK_BOX.width;
  const width = WORDMARK_FULL_BOX.x + WORDMARK_FULL_BOX.width - x;
  const height = (WORDMARK_BOX.height / 100) * size;
  return (
    <svg viewBox={`${x} ${WORDMARK_BOX.y} ${width} ${WORDMARK_BOX.height}`} width={Number(((height * width) / WORDMARK_BOX.height).toFixed(2))} height={Number(height.toFixed(2))}
      className={cx('arcto-wordmark arcto-tld', className)} aria-hidden="true" focusable="false">
      <path d={WORDMARK_DOT} className="arcto-dot" />
      <path d={WORDMARK_MARKETS} className="arcto-ink-soft" />
    </svg>
  );
}

/**
 * Mark + "arcto.markets" (".markets" gives way on narrow headers: brand.css), and another product's label ("Docs") one
 * step smaller. Inside a link or button that carries its own aria-label, the whole logo is decorative.
 */
export function Logo({ product, size = 21, className, decorative = false }: { product?: string; size?: number; className?: string; decorative?: boolean }) {
  const label = product && product !== BRAND.product ? product : null;
  return (
    <span className={cx('arcto-logo', className)} aria-hidden={decorative || undefined} style={{ gap: `${Math.round(size * 0.35)}px` }}>
      <LogoMark size={Math.round(size * 1.5)} />
      <span className="arcto-name" role={decorative ? undefined : 'img'} aria-label={decorative ? undefined : label ? `${BRAND.domain} ${label}` : BRAND.domain}>
        <Wordmark size={size} label="" />
        <MarketsWord size={size} />
      </span>
      {label ? <span className="arcto-product" style={{ fontSize: `${Math.round((size * 15) / 21)}px` }} aria-hidden="true">{label}</span> : null}
    </span>
  );
}

export default Logo;
