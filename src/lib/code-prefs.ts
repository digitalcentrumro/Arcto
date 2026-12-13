/**
 * Which actions ask for the two-step code (owner, 7 Dec 2026): each user picks. Some people want a code on everything,
 * others want fewer prompts. Only actions that can't move money to someone else are optional; the ones a thief with a
 * stolen session would need to take money out always ask (ALWAYS_CODE), and so does switching any of these off.
 *
 * Shared by the browser (which asks) and the server (which stores the choice and wants a step-up proof to switch one off).
 */

export const OPTIONAL_CODE_ACTIONS = [
  { id: 'withdraw', label: 'Withdraw', hint: 'To one of your saved addresses only' },
  { id: 'vault.join', label: 'Join a vault', hint: null },
  { id: 'gift.send', label: 'Send a gift', hint: null },
  { id: 'space.remove', label: 'Remove a Space', hint: 'Its money moves to your main Space first' },
] as const;

export type CodeAction = (typeof OPTIONAL_CODE_ACTIONS)[number]['id'];
export type CodePrefs = Record<CodeAction, boolean>;

/** Every optional action asks by default (the safer start). */
export const DEFAULT_CODE_PREFS: CodePrefs = Object.freeze(
  Object.fromEntries(OPTIONAL_CODE_ACTIONS.map((action) => [action.id, true])) as CodePrefs,
);

/** Always ask, whatever the choices: the ways money could leave the account, and turning protection off. */
export const ALWAYS_CODE = [
  'Add or remove a withdrawal address',
  'Turn on or raise Auto trading',
  'Back up your wallet key',
  'Delete your account',
  'Turn off any of the codes above',
] as const;

export const isCodeAction = (value: unknown): value is CodeAction =>
  typeof value === 'string' && OPTIONAL_CODE_ACTIONS.some((action) => action.id === value);

/** Stored or sent choices → full prefs. Unknown keys are dropped; anything but a real `false` means "ask". */
export function parseCodePrefs(raw: unknown): CodePrefs {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return Object.fromEntries(OPTIONAL_CODE_ACTIONS.map((action) => [action.id, source[action.id] !== false])) as CodePrefs;
}

/**
 * True when `action` goes ahead without the code: the user switched its code off AND two-factor is still on. With
 * two-factor removed (in Privy, outside these settings) the switch is hidden, so it must not leave the action with no
 * check at all: it asks again (audit, 8 Dec 2026). Unknown prefs (null) = ask.
 */
export const codeSkipped = (prefs: CodePrefs | null, action: CodeAction, mfaOn: () => boolean) => prefs?.[action] === false && mfaOn();

/** True when `next` stops asking for something `current` asks for (that change needs the code). */
export const relaxes = (current: CodePrefs, next: CodePrefs) =>
  OPTIONAL_CODE_ACTIONS.some((action) => current[action.id] && !next[action.id]);
