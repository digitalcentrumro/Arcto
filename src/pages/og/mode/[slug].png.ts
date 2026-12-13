import type { APIRoute } from 'astro';
import { modeCard, shareCardResponse } from '../../../server/og-share-cards';

export const prerender = false;

/** Link preview for a shared mode page (/<slug>?ref=). */
export const GET: APIRoute = ({ params, request, clientAddress }) => shareCardResponse(modeCard(String(params.slug ?? '')), request, clientAddress);
