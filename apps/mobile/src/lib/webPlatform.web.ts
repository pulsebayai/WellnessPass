// SPIKE 14-A1 prototype: web bootstrap marker for the watchdog.
export function installWebPlatform(): void {
  (window as unknown as { __wpBooted?: boolean }).__wpBooted = true;
  document.getElementById('wp-fallback')?.remove();
}
