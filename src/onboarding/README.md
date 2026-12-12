# Onboarding

`src/onboarding/onboarding.ts` is the first-run page entry point. It teaches the minimum setup needed to use Glossa and persists each completed choice through the shared settings RPC.

The opening sample and style editor use the same inline words as the reader. Examples never update vocabulary or send cards. Quick start leaves the saved settings intact, and skipping Anki discards unsaved connection edits.

The page uses the same form normalization and connection-operation boundaries as the options page. Offline reading requires no credentials. Online translation requires verification of the selected service. Anki is optional. Step identity and navigation rules live in the page source so this note does not duplicate the flow table.

Use `npm run typecheck` and the onboarding Playwright scenario when changing this page.
