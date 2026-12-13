/** Version of the perps location confirmation ("not in a restricted region"). Bump it when the restricted list changes:
 *  everyone confirms again. Stored per wallet in the browser and on the server (arcto_perps_attestations via /api/geo). */
// 8 Dec 2026: Myanmar named in the line (server/geo.ts always blocked it; the wording left it out). The list itself didn't
// change, so the version stays: a bump would switch Auto trading off for everyone until they confirm again.
export const ATTEST_VERSION = '2026-11-28'; // Russia, Belarus and US territories added to the restricted list
export const attestKey = (user: string) => `arcto:perps-attest:${user.toLowerCase()}`;
export const RESTRICTED_LINE = 'I’m not in the US, the UK, Russia, Belarus, Myanmar, Ontario or a sanctioned region, and I don’t use a VPN to hide my location.';
