// Hosted dev/staging sit behind Vercel Deployment Protection. Instead of sending the bypass header on every
// request (which also hits third parties like Sentry and breaks their CORS), get a bypass cookie for our
// own origin once and reuse it via storageState.
import { request, type FullConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

// Outside test-results/ so the bypass cookie is never uploaded as evidence (review S1).
export const STORAGE = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'wp-vercel-bypass.json');

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL as string;
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await request.newContext({
    baseURL,
    extraHTTPHeaders: secret ? { 'x-vercel-protection-bypass': secret, 'x-vercel-set-bypass-cookie': 'true' } : {},
  });
  if (secret) await ctx.get('/login', { maxRedirects: 5 });
  await ctx.storageState({ path: STORAGE });
  await ctx.dispose();
}
