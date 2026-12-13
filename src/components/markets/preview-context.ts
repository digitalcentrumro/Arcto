import { createContext, useContext } from 'react';

/**
 * Explore Arcto's previews (markets/explore/product-previews.tsx) render some products' own pages inside the Markets
 * page. Under this flag a page is a preview to play with (owner, 9 Dec 2026): its main button shows what it does instead of
 * "Sign in", tapping it does nothing, and the signed-out teasers are left out. Nothing is sent from a preview.
 */
export const InPreview = createContext(false);
export const useInPreview = () => useContext(InPreview);
