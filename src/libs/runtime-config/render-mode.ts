import { connection } from 'next/server';

/**
 * Keep standalone builds bound to the running server's configuration. On
 * Vercel the root layout also reads request cookies/headers for localization.
 */
export async function renderPerRequestOutsideVercel(): Promise<void> {
  if (process.env.VERCEL !== '1') await connection();
}
