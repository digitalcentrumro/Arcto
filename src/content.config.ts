import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

/** Public user documentation: one Markdown file per page in src/content/docs/<section-folder>/<slug>.md. */
export const DOC_SECTIONS = ['Getting started', 'Trading', 'Markets', 'Account & money', 'Fees', 'Trust & security', 'Help', 'Brand'] as const;
export type DocSection = (typeof DOC_SECTIONS)[number];

const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs' }),
  schema: z.object({
    title: z.string(),
    description: z.string().max(200),
    section: z.enum(DOC_SECTIONS),
    order: z.number().default(99),
  }),
});

export const collections = { docs };
