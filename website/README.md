# Glossa Website Notes

The landing page is a static Cloudflare Pages site served from `website/public`. Keep the release CTA pointed at `releases/latest` and keep marketing copy independent from extension implementation details.

For implementation review, use `npm run preview:ui`. It builds the extension and serves the translation, settings, and popup pages from production bundles and styles. The translation preview entry calls the production content scanner and overlay; use that preview for overlay checks instead of maintaining a hand-copied sample or a second renderer.

Styles and marketing assets live under `website/public`. Reuse existing raster assets or generated bitmap images for image moments; do not add hand-drawn SVG illustration assets for this page.

The landing page uses fixed examples. It never sends text to a translation service or writes to Anki. Its shortcut takes precedence over the installed extension only while the reading sample has focus.

The Playwright checks in `tests/e2e/website.spec.ts` include the unpacked extension. Run `npm run build` before testing the website in isolation with `npm run test:e2e -- tests/e2e/website.spec.ts`. The full `npm run verify` command already builds the extension.
