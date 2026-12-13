/**
 * Social v2 Share (docs/arcto-v2-plan.md step 4). Import from here:
 *   import { ShareButton, useShare } from '../share';
 * API and examples: ./useShare.tsx. The sheet: ./ShareSheet.tsx. Pure model (card, text, channels): ./share-model.ts.
 */
export { ShareButton, useShare, targetOf, type ShareButtonProps } from './useShare';
export { default as ShareSheet } from './ShareSheet';
export { type ShareTarget, type ShareKind, type ShareSide, type ShareLinkCard, type ShareChannel } from './share-model';
