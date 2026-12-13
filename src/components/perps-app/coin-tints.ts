/**
 * A coin's own brand colour, for a soft glow behind its header and a face-off's corners (v3 round 2, owner: "panels have
 * nothing unique"). Only the colour of each project's mark; anything unknown falls back to the trade hue.
 */
const TINTS: Record<string, string> = {
  BTC: '#f7931a', ETH: '#7f95f0', SOL: '#9b6cff', HYPE: '#50e3c2', XRP: '#9fb0c4', DOGE: '#c2a633', BNB: '#f3ba2f', SUI: '#4da2ff',
  AVAX: '#e84142', NEAR: '#9ee6c3', ADA: '#4a7dff', APT: '#5ad8c6', LTC: '#a6b4c8', BCH: '#8dc351', XLM: '#c7d2e0', TRX: '#ff4b55',
  ARB: '#28a0f0', OP: '#ff0420', LINK: '#4f7cff', AAVE: '#b6509e', UNI: '#ff007a', ENA: '#c9d2dc', PENDLE: '#6ad0ff', TAO: '#c9d2dc',
  WLD: '#c9d2dc', FET: '#4f7cff', ZEC: '#f4b728', XMR: '#ff6600', DASH: '#1c8de0', kPEPE: '#5fae4e', kBONK: '#f7a33b', WIF: '#c99a6b',
  JUP: '#9fe870', PYTH: '#a080ff', ZK: '#8c8dfc', STRK: '#ec796b', LDO: '#59a3ff', EIGEN: '#9aa0ff', TON: '#0098ea', TIA: '#7b2bf9',
  'xyz:NVDA': '#76b900', 'xyz:TSLA': '#e82127', 'xyz:AAPL': '#c9d2dc', 'xyz:GOLD': '#e8c46a', 'xyz:SILVER': '#c0c8d2', 'xyz:CL': '#ff8a4c',
  'xyz:MSFT': '#00a4ef', 'xyz:GOOGL': '#4285f4', 'xyz:AMZN': '#ff9900', 'xyz:META': '#0081fb', 'io:ANTH': '#d97757',
};
export const coinTint = (coin: string | null | undefined) => (coin && TINTS[coin]) || null;
