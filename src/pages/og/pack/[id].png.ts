import type { APIRoute } from 'astro';
import { packCard, shareCardResponse } from '../../../server/og-share-cards';

export const prerender = false;

/** Link preview for a shared pack (/packs?pack=majors). */
export const GET: APIRoute = ({ params, request, clientAddress }) => shareCardResponse(packCard(String(params.id ?? '')), request, clientAddress);
