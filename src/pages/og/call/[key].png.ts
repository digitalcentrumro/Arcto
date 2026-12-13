import type { APIRoute } from 'astro';
import { callCard, shareCardResponse } from '../../../server/og-share-cards';

export const prerender = false;

/** Link preview for a shared call (/calls?market=BTC&call=up): key "BTC-up". */
export const GET: APIRoute = ({ params, request, clientAddress }) => shareCardResponse(callCard(String(params.key ?? '')), request, clientAddress);
