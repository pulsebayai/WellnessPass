// Member check-in client (04). B3a: only the scan entry point exists, so the camera scanner (B4) and the
// E2E-only route `app/e2e-scan` (B3a) share one handler. Its real behaviour (parse the center QR, invalid-code
// copy, navigate to Confirm center) and the submit/retry rules (D-48) arrive in B3/B4.

/**
 * Single entry for a scanned code: the camera's decoded text, or the already-decoded `url` param of the
 * E2E-only route. Callers pass the text unchanged; any parsing belongs here.
 */
export function onScanned(text: string): void {
  // Placeholder until B4 (thin typed entry; intentionally no behaviour yet).
  void text;
}
