/**
 * The true minus sign for displayed negatives (owner, 7 Dec 2026): U+2212 has the plus sign's width and height, so
 * "+$12.40" and "−$3.10" line up in a column; a hyphen is shorter and sits low. Display only: what a person types,
 * CSV / tax exports, URLs and API payloads keep U+002D.
 */
export const MINUS = '−';

/**
 * Swaps a hyphen used as a minus sign for U+2212: one at the start of the text or after a space, "(", "≈" or "~", and
 * followed by a digit, "$" or ".". Dates ("2026-12-07"), ranges ("1-3") and words ("up-to-date") are left alone.
 */
export const displayMinus = (text: string) => text.replace(/(^|[\s(≈~])-(?=[\d$.])/g, `$1${MINUS}`);
