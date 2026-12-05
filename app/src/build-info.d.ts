/**
 * Injected by `define` in vite.config.ts — the package version and the build's month.
 * Wrapped in `declare global` because `moduleDetection: force` makes every file a module.
 */
export {};

declare global {
  const __APP_VERSION__: string;
  const __BUILD_MONTH__: string;
}
