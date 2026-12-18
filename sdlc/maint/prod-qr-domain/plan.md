# Plan: maint prod-qr-domain (R1 prod go-live)
Status: approved (owner chat 18 Dec 2026 21:12–21:27 IST) · Base: main

## Owner decision (D-47 "Open: final domain")
- Prod web = Vercel production domain **`wellness-pass-india.vercel.app`** (owner 18 Dec 21:27). It becomes the address encoded in every center QR (`QR_BASE_URL`) and posters are no longer DRAFT (`QR_BASE_URL_FINAL = true`).
- Owner may move to an own domain later: a later app update adds the new host to `QR_HOSTS` and keeps this one, so printed posters keep working in the app.
- `QR_HOSTS` = `wellness-pass-india.vercel.app` (prod) + `wellnesspass-dev.vercel.app` (kept so dev/staging DRAFT posters already printed or shown keep scanning in dev/staging apps). `wellnesspass-nine.vercel.app` is not used anywhere and is not added.
- Owner-approved change to existing tests that pin the placeholder (`qr.test.ts` "QR_BASE_URL_FINAL === false" etc.): they now pin the final values above; no other assertion loosened.

## Files that change
- `packages/domain/src/qr.ts` (builder: the three constants only)
- tests pinning the constants (tester): `packages/domain/src/qr.test.ts`, `packages/domain/src/checkin.test.ts`, `scripts/tests/center-qr.test.ts`, mobile tests that encode the dev host if they assert it is the only/base host (`apps/mobile/src/lib/checkin.test.ts`, `components/checkin/ScannerScreen.test.tsx`, `src/e2e-scan.test.tsx`), `apps/web/lib/local-sql-guard.test.ts` only if it pins the host
- `sdlc/product/architecture.md` D-47 amendment (architect; no lock held, owner OK)
- this plan

## Steps
- [ ] Q1 tester: update the pinned constants' tests (red), handoff.
- [ ] Q2 builder: qr.ts constants. Mobile change is JS-only (EAS Update), `mobile-native-unchanged` must stay green.
- [ ] Q3 architect: D-47 amended (final domain, owner 18 Dec; QR_HOSTS keeps dev for test posters).
- [ ] Q4 verifier, then owner OK to merge.

## Session log
