# 04-B · B11(h) manual check on a real Android phone (dev)

Date: 2026-12-08 · Tester: owner (Sid Krishnaraj) · Recorded by: orchestrator
Build: EAS build c0d4730a-cae3-40f5-a21b-a76b989b7fa0 (dev profile, 1.1.0, commit 09d5948 = PR #53 head), deploy.yml run 47991690931 (target dev, mobile true).
Dev-channel EAS Update for runtime 1.1.0: group f17d9fb3-3309-4109-8bcf-fde8fe09ac4a, android update 01a2540f-2698-7617-ae71-5eec836cc41e.
Test member: pool phone from the 7xxxx range (never deleted, D-38), created in the dev console by E2E Admin. No real names or phones appear in this file or in the screenshots.

| Item (plan B11(h)) | Result | Evidence |
|---|---|---|
| Install 1.1.0 over 1.0.x: still signed in, wallet kept | PASS (owner) | owner report |
| App info: version 1.1.0, Camera permission listed, no Microphone | PASS (owner) | owner report; checked in Settings → Apps (USB/wireless debugging unavailable) |
| Camera permission: ask, deny, "Don't ask again" → Open Settings → return | PASS (owner) | owner report |
| Scan a printed DRAFT poster, a screen, dim light; foreign QR refused | PASS (owner) | owner report |
| Phone camera on the QR opens `/c/e2e-center` | PASS (owner) | owner report |
| **Stopwatch, scan → token, first order** | **PASS: 40 s (target < 60 s)** | owner report |
| Status, wallet row, balance −1, history; reopen shows no second notice or vibration | PASS (owner) | owner report |
| Scan again → "already checked in", no second order | PASS (owner) | screenshot below |
| TalkBack (scanner, order, status) | PASS (owner) | owner report |
| Large font ("012" on one line) | PASS (owner) | owner report |
| **M-1 (1): `wellnesspass://e2e-scan?url=…`** → Expo Router unmatched route, no scanner, no Confirm | **PASS** (owner: "not found") | fired from a link page in Chrome on the phone (adb unavailable; owner Option B) + CI bundle check below |
| **M-1 positive control: `wellnesspass://checkin/e2e-center`** reaches the app | **PASS**. With an active visit the route correctly goes to the existing order ("You're already checked in at E2E Center, token 001.") instead of Confirm. | `b11-m1-positive-control-already-checked-in.jpg` |

## M-1 bundle check in CI (owner Option B, throwaway branch `ci/m1-bundle-check`, never merged)
Run 48073887983 (success): searched both JS bundles for the route key `e2e-scan`, with positive controls `./scan.tsx` and `./checkin/[slug].tsx`.
- **Embedded bundle in the installed APK** (downloaded from EAS build c0d4730a, Hermes magic `c61fbc03`): `e2e-scan`=0, controls 1/1 → **[Certain] the route is not in the APK**.
- **Dev-channel update**: the served manifest is update 01a2540f (= this deploy's group). Expo's asset CDN returned 403 to the CI runner, so the bundle was rebuilt from commit 09d5948 with the deploy's env (no `EXPO_PUBLIC_WP_SCAN_HOOK`): `e2e-scan`=0, controls 1/1. The rebuilt hash differs from the served hash (`HW0uXOzk…`), so this is **[Likely]**, not byte-proven. Hard guard on the flag: issue #64 (R1, before the first staging APK). The owner's on-phone tap (row above) ran with the update loaded.

## Still to do (B11(i))
After merge, repeat both M-1 links on the same phone once the post-merge dev EAS Update has loaded (restart the app twice).

## Noted, not blocking
"Updated <time>" at the bottom of the status screen sits under the Android navigation bar in the screenshot [Uncertain whether it scrolls into view]; filed as issue #68.

## B11(i) post-merge repeat (2026-12-08 20:52 IST)
PR #53 merged as 52889ea; deploy 48091107539 published dev EAS Update group be9bcc92-4ded-4dbb-b530-b912f589c826 (runtime 1.1.0). Owner restarted the app twice, then tapped both links on the same phone:
- `wellnesspass://e2e-scan?url=…` → Expo Router "Unmatched Route" / "Page could not be found", no scanner, no Confirm: **PASS** (`b11i-post-merge-e2e-scan-unmatched.jpg`).
- `wellnesspass://checkin/e2e-center` → app opens on the existing order ("already checked in", token 001): **PASS** (`b11i-post-merge-checkin-link.jpg`).
- [Likely] the post-merge update was loaded (two restarts as specified); the screens do not show the update id.
- Follow-up: the default Unmatched Route screen echoes the link URL and offers a Sitemap → issue #69 (before the first staging APK).
