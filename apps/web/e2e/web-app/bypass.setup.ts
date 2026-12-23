// 14 pw-web project `web-app-setup` (hosted only, spec T1): dev and staging web apps sit behind Vercel Deployment
// Protection. Get a bypass cookie for the web-app origin once (secret VERCEL_WEB_APP_BYPASS) and save it to
// WP_WEB_APP_BYPASS_STORAGE (under RUNNER_TEMP, never test-results/). Without the secret the file holds no cookie
// (prod: protection off). Reads no other secret; prints nothing.
import { test as setup, request } from '@playwright/test';

setup('web-app bypass cookie', async ({ baseURL }) => {
  const file = process.env.WP_WEB_APP_BYPASS_STORAGE;
  if (!file) throw new Error('WP_WEB_APP_BYPASS_STORAGE is not set (set by e2e/web-app/playwright.config.ts)');
  const secret = process.env.VERCEL_WEB_APP_BYPASS;
  const ctx = await request.newContext({
    baseURL,
    extraHTTPHeaders: secret ? { 'x-vercel-protection-bypass': secret, 'x-vercel-set-bypass-cookie': 'true' } : {},
  });
  if (secret) await ctx.get('/', { maxRedirects: 5 });
  await ctx.storageState({ path: file });
  await ctx.dispose();
});
