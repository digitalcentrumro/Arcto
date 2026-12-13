/**
 * The Account page's sections, in tab order. The id is the address hash (/account#acct-security opens Security), so
 * links from docs, the assistant (lib/assistant/link-map.ts) and the app land on the right one.
 */
export const ACCOUNT_PATH = '/account';

export const ACCOUNT_SECTIONS = [
  { id: 'acct-profile', label: 'Profile' },
  { id: 'acct-spaces', label: 'Spaces' },
  { id: 'acct-money', label: 'Money' },
  { id: 'acct-security', label: 'Security' },
  { id: 'acct-alerts', label: 'Alerts' },
  { id: 'acct-trading', label: 'Trading' },
  { id: 'acct-support', label: 'Support' },
  { id: 'acct-danger', label: 'Danger zone' },
] as const satisfies ReadonlyArray<{ id: string; label: string }>;

export type AccountSectionId = (typeof ACCOUNT_SECTIONS)[number]['id'];

export const accountHref = (section?: AccountSectionId) => (section ? `${ACCOUNT_PATH}#${section}` : ACCOUNT_PATH);
