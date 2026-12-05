/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import pkg from './package.json' with { type: 'json' }

// Shown in the footer. The date is the BUILD's, which is the honest "last updated" for
// a static site: it changes exactly when what is served changes.
const built = new Date()
const BUILD_MONTH = built.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

// https://vite.dev/config/
export default defineConfig({
  // Stated rather than left to the default, because it is a deployment contract, not a
  // preference: the build emits absolute URLs (/assets/…, /favicon.svg), and the status
  // pages link to "/". The site must therefore be served from the root of its domain.
  // Hosting it under a sub-path — an S3 prefix, a /app/ route — 404s every asset until
  // this value matches that prefix. See infra/README.md (D-15).
  base: '/',
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_MONTH__: JSON.stringify(BUILD_MONTH),
  },
  test: {
    // The extraction Lambda lives at the repository root, next to `infra/`,
    // because it is deployed rather than bundled into the page. It shares the
    // wire contract in `src/extract/` with the browser, so it is tested by the
    // same run: `cd app && npm test` is the one command, as it is everywhere
    // else in this repository.
    // Scoped to `extract/` rather than `../lambda/**`: the Lambda has its own
    // `package.json` (the model SDK is server-side and must never reach the
    // browser bundle), and a bare `**` glob walks into its `node_modules` and
    // runs whatever tests its dependencies happen to ship.
    include: ['src/**/*.test.{ts,tsx}', '../lambda/extract/**/*.test.ts'],
  },
})
