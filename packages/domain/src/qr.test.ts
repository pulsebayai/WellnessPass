// 04 step A2 (FR-9, AC-18 unit side, O-6, D-47): the center QR is exactly https://<host in QR_HOSTS>/c/<slug>
// (D-25 slug rule), with at most one trailing '/'. Anything else is not a Wellness Pass center code (UX §3).
// qr.ts stays client-side (P-3: not synced to _shared).
import { describe, expect, it } from 'vitest';
import { QR_BASE_URL, QR_BASE_URL_FINAL, QR_HOSTS, centerQrUrl, parseCenterQr } from './qr';

// Owner decision 18 Dec (maint prod-qr-domain, D-47 final): the prod Vercel domain is the QR base and posters are final;
// the dev host stays accepted so dev/staging DRAFT posters already printed keep scanning.
const PROD_HOST = 'wellness-pass-india.vercel.app';
const DEV_HOST = 'wellnesspass-dev.vercel.app';
const HOSTS = [PROD_HOST, DEV_HOST] as const;

describe('QR_BASE_URL (final domain, owner 18 Dec, D-47)', () => {
  it('QR_BASE_URL_FINAL === true', () => {
    expect(QR_BASE_URL_FINAL).toBe(true);
  });

  it('QR_BASE_URL is the prod domain and its host is accepted', () => {
    expect(QR_BASE_URL).toBe(`https://${PROD_HOST}`);
    expect(QR_HOSTS).toContain(PROD_HOST);
  });

  it('QR_HOSTS is exactly the prod host and the dev host', () => {
    expect([...QR_HOSTS].sort()).toEqual([...HOSTS].sort());
  });

  it('QR_HOSTS are bare lowercase host names (no scheme, port, path)', () => {
    expect(QR_HOSTS.length).toBeGreaterThan(0);
    for (const h of QR_HOSTS) expect(h).toMatch(/^[a-z0-9]+([.-][a-z0-9]+)*$/);
  });

  it('centerQrUrl(slug) = <QR_BASE_URL>/c/<slug>', () => {
    expect(centerQrUrl('e2e-center')).toBe(`https://${PROD_HOST}/c/e2e-center`);
  });
});

const VALID_SLUGS = ['e2e-center', 'e2e-center-b', 'abc', 'lawspet-2', 'a'.repeat(40)];

describe('round-trip valid slugs', () => {
  it.each(VALID_SLUGS)('parseCenterQr(centerQrUrl(%s)) === slug', (slug) => {
    expect(parseCenterQr(centerQrUrl(slug))).toBe(slug);
  });

  it('every host in QR_HOSTS is accepted', () => {
    for (const h of QR_HOSTS) expect(parseCenterQr(`https://${h}/c/e2e-center`)).toBe('e2e-center');
  });

  it.each(HOSTS)('https://%s/c/<slug> → slug (prod and dev hosts)', (h) => {
    expect(parseCenterQr(`https://${h}/c/e2e-center`)).toBe('e2e-center');
  });
});

describe.each(HOSTS)('one trailing / ok (%s)', (HOST) => {
  it('https://<host>/c/<slug>/ → slug', () => {
    expect(parseCenterQr(`https://${HOST}/c/e2e-center/`)).toBe('e2e-center');
  });
  it('two trailing slashes → null', () => {
    expect(parseCenterQr(`https://${HOST}/c/e2e-center//`)).toBeNull();
  });
});

describe.each(HOSTS)('other host/scheme/path/query/fragment/userinfo/port/uppercase/trailing junk → null (%s)', (HOST) => {
  it.each([
    ['other host', 'https://example.test/c/e2e-center'],
    ['subdomain of an accepted host', `https://evil.${HOST}/c/e2e-center`],
    ['accepted host as a prefix', `https://${HOST}.evil.test/c/e2e-center`],
    ['host with trailing dot', `https://${HOST}./c/e2e-center`],
    ['http scheme', `http://${HOST}/c/e2e-center`],
    ['no scheme', `${HOST}/c/e2e-center`],
    ['protocol-relative', `//${HOST}/c/e2e-center`],
    ['other scheme', `wellnesspass://${HOST}/c/e2e-center`],
    ['uppercase scheme', `HTTPS://${HOST}/c/e2e-center`],
    ['uppercase host', `https://${HOST.toUpperCase()}/c/e2e-center`],
    ['other path prefix', `https://${HOST}/x/e2e-center`],
    ['uppercase path prefix', `https://${HOST}/C/e2e-center`],
    ['extra path segment', `https://${HOST}/c/e2e-center/extra`],
    ['nested prefix', `https://${HOST}/app/c/e2e-center`],
    ['empty slug', `https://${HOST}/c/`],
    ['no slug', `https://${HOST}/c`],
    ['query', `https://${HOST}/c/e2e-center?ref=poster`],
    ['empty query', `https://${HOST}/c/e2e-center?`],
    ['fragment', `https://${HOST}/c/e2e-center#top`],
    ['userinfo', `https://user@${HOST}/c/e2e-center`],
    ['userinfo with password', `https://user:pw@${HOST}/c/e2e-center`],
    ['explicit port 443', `https://${HOST}:443/c/e2e-center`],
    ['other port', `https://${HOST}:8443/c/e2e-center`],
    ['uppercase slug', `https://${HOST}/c/E2E-center`],
    ['slug too short', `https://${HOST}/c/ab`],
    ['slug too long', `https://${HOST}/c/${'a'.repeat(41)}`],
    ['reserved slug', `https://${HOST}/c/admin`],
    ['slug with double hyphen', `https://${HOST}/c/e2e--center`],
    ['slug with leading hyphen', `https://${HOST}/c/-e2e-center`],
    ['percent-encoded slug', `https://${HOST}/c/e2e%2Dcenter`],
    ['dot segment', `https://${HOST}/c/../c/e2e-center`],
    ['trailing space', `https://${HOST}/c/e2e-center `],
    ['leading space', ` https://${HOST}/c/e2e-center`],
    ['trailing newline', `https://${HOST}/c/e2e-center\n`],
    ['trailing junk', `https://${HOST}/c/e2e-centerX!`],
    ['two URLs', `https://${HOST}/c/e2e-center https://example.test/c/x`],
    ['plain text', 'e2e-center'],
    ['empty string', ''],
  ])('%s → null', (_name, text) => {
    expect(parseCenterQr(text)).toBeNull();
  });
});

describe('look-alikes of the prod and dev hosts → null', () => {
  it.each([
    ['prod host as a prefix (.evil.com)', `https://${PROD_HOST}.evil.com/c/e2e-center`],
    ['dev host as a prefix (.evil.com)', `https://${DEV_HOST}.evil.com/c/e2e-center`],
    ['prod host without hyphens', 'https://wellnesspassindia.vercel.app/c/e2e-center'],
    ['prod host missing one hyphen', 'https://wellnesspass-india.vercel.app/c/e2e-center'],
    ['prod host, other TLD', 'https://wellness-pass-india.vercel.com/c/e2e-center'],
    ['prod host, other suffix', 'https://wellness-pass-india.vercel.app.test/c/e2e-center'],
    ['unused Vercel alias (not in QR_HOSTS)', 'https://wellnesspass-nine.vercel.app/c/e2e-center'],
    ['old placeholder name', 'https://wellnesspass.vercel.app/c/e2e-center'],
    ['prod host with trailing dot', `https://${PROD_HOST}./c/e2e-center`],
    ['subdomain of the prod host', `https://evil.${PROD_HOST}/c/e2e-center`],
  ])('%s → null', (_name, text) => {
    expect(parseCenterQr(text)).toBeNull();
  });
});
