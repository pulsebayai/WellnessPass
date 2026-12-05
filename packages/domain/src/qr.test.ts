// 04 step A2 (FR-9, AC-18 unit side, O-6, D-47): the center QR is exactly https://<host in QR_HOSTS>/c/<slug>
// (D-25 slug rule), with at most one trailing '/'. Anything else is not a Wellness Pass center code (UX §3).
// qr.ts stays client-side (P-3: not synced to _shared).
import { describe, expect, it } from 'vitest';
import { QR_BASE_URL, QR_BASE_URL_FINAL, QR_HOSTS, centerQrUrl, parseCenterQr } from './qr';

const HOST = 'wellnesspass-dev.vercel.app';

describe('QR_BASE_URL (placeholder until the owner fixes the domain, O-6)', () => {
  it('QR_BASE_URL_FINAL === false', () => {
    expect(QR_BASE_URL_FINAL).toBe(false);
  });

  it('QR_BASE_URL is the dev placeholder and its host is accepted', () => {
    expect(QR_BASE_URL).toBe(`https://${HOST}`);
    expect(QR_HOSTS).toContain(HOST);
  });

  it('QR_HOSTS are bare lowercase host names (no scheme, port, path)', () => {
    expect(QR_HOSTS.length).toBeGreaterThan(0);
    for (const h of QR_HOSTS) expect(h).toMatch(/^[a-z0-9]+([.-][a-z0-9]+)*$/);
  });

  it('centerQrUrl(slug) = <QR_BASE_URL>/c/<slug>', () => {
    expect(centerQrUrl('e2e-center')).toBe(`https://${HOST}/c/e2e-center`);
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
});

describe('one trailing / ok', () => {
  it('https://<host>/c/<slug>/ → slug', () => {
    expect(parseCenterQr(`https://${HOST}/c/e2e-center/`)).toBe('e2e-center');
  });
  it('two trailing slashes → null', () => {
    expect(parseCenterQr(`https://${HOST}/c/e2e-center//`)).toBeNull();
  });
});

describe('other host/scheme/path/query/fragment/userinfo/port/uppercase/trailing junk → null', () => {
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
