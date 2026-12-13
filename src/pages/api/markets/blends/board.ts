import type { APIRoute } from 'astro';
import { apiJson, ipLimit, logError, sessionAddress } from '../../../../server/markets-api';
import { board, boardDeps, myShares } from '../../../../server/markets-blend-board';
import { cached } from '../../../../server/redis';

export const prerender = false;

/** Blend board (P2), public: { ranked, fresh } shared blends (names only for public profiles, never addresses). */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('blend-board', request, clientAddress, 60);
  if (limited) return limited;
  const deps = boardDeps();
  if (!deps) return apiJson({ error: 'The board is unavailable right now.' }, 503);
  try {
    const viewer = await sessionAddress(request);
    // Shared for everyone for 60 s; "mine" is marked per viewer afterwards.
    const data = await cached(`blend-board:${deps.network}`, 60, () => board(null, deps));
    if (!viewer) return apiJson(data);
    const mine = new Set(Object.values(await myShares(viewer, deps)));
    const mark = (list: typeof data.ranked) => list.map((s) => ({ ...s, mine: mine.has(s.id) }));
    return apiJson({ ranked: mark(data.ranked), fresh: mark(data.fresh) });
  } catch (error) { logError('markets/blends/board', error); return apiJson({ error: 'The board is unavailable right now.' }, 503); }
};
