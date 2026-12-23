# typescript-plugin-gecko-idl-docs Project Guide

A TypeScript language-service (tsserver) plugin that adds XPIDL docs, WebIDL
availability, and JavaScript source links to hovers using a local Firefox
checkout. It is a stopgap for
developers working with Gecko, in Zed first, until Firefox's type generator
emits the documentation itself.

## Critical rules

- **Never `git commit` or `git push` without explicit approval for this change.**
- **Never commit to `main` after the initial commit, except through the manual release
  workflow below.** Make a branch for each change and open a PR against `main`. The work
  stops once the PR is open: never merge it.
- A maintainer's manual `Release` dispatch from `main` authorizes the workflow to push
  its version-only commit and matching tag atomically. Only that workflow uses the
  `RELEASE_DEPLOY_KEY` secret in the `release` environment restricted to `main`.
- One branch per GitHub issue, named `<issue-number>-<short-slug>`.
- **Never commit secrets or env files.** `.env*` stays untracked.
- **Never edit the Firefox checkout** (`../firefox`). Read it, never change it.
- **No runtime dependencies.** Never `require('typescript')`: use the `typescript` object
  passed to `init`, which is the editor's copy (vtsls bundles its own). `typescript` is a
  devDependency for type checking only. Ask before adding any other dependency.

## Commands

- Typecheck: `npm run typecheck`, which runs `tsc --noEmit` with `checkJs` and `strict`.
- Tests: `npx vitest run` for the full suite or `npx vitest run <file> -t "<name>"`
  for a single test. Vitest 5 requires Node.js 22.12 or later in the 22.x series,
  Node.js 24.x, or Node.js 26 and later.
- Integration smoke test: `node test/tsserver-smoke.mjs ../firefox`.
  See the [end-to-end verification steps](docs/xpidl-hover-docs-brief.md#end-to-end-verification).

There is no build step: the editor loads the CommonJS `.js` source as is. Types live in
JSDoc (`@param {import('typescript').LanguageService} ...`). No formatter or linter has been
chosen. Don't invent commands for them.

Proven = typecheck and tests pass, plus the hover checks below. Typecheck and tests don't
load the plugin into a real tsserver. For a hover change, give the exact steps to see it
in Zed: the file in Firefox, the symbol to hover, and the expected text.

## Layout

- `docs/xpidl-hover-docs-brief.md`: the spec. It covers how the plugin works, how to load
  it, what is out of scope, and the "Done when" checks. Read it before any change.
- [Release guide](docs/releasing.md) for running the release workflow.

## Tracker & status

GitHub Issues on `farmisen/typescript-plugin-gecko-idl-docs` (`gh issue list`). The
brief's "Done when" list is the acceptance checklist.

## Plugin gotchas

- The hover path is synchronous: `getQuickInfoAtPosition` returns its value directly, so
  no promises or async code. Do no network access on hover. Try matching filenames in
  common Gecko source directories before building the full interface-to-file index.
  Build the indexes on demand and cache parsed files.
- Never break a hover. Any error inside the override must fall back to the original quick
  info, and every other language-service method passes through unchanged. Preserve
  hovers for JavaScript declared outside the Firefox checkout and WebIDL hovers
  for which the local declaration supplies no availability details.
- Never write to stdout (`console.log`): tsserver speaks its protocol over stdio. Log with
  `info.project.projectService.logger.info(...)`.
- Take the interface and member from the declaration's symbol and its parent, not by
  splitting the `binding_to` marker on `_`. Constant and enum names contain underscores
  (`XPIDL_nsIWebNavigation_LOAD_FLAGS_NONE`).
- In the `.idl`, attribute lists (`[implicit_jscontext]`, `[infallible]`, `[must_use]`)
  can sit between the `/** */` comment and the declaration, and signatures can span lines.
- Resolve a relative `firefoxPath` from `info.config` against the project folder.
  With the setting unset, check for `.firefox` in that folder first. Then look
  for a Firefox source root in the project's real directory or a parent.
- Load it as a vtsls global plugin first (`lsp.vtsls.settings.vtsls.tsserver.globalPlugins`
  in Zed). Ask before editing Zed's user settings.
  To confirm the plugin loaded, set `typescript.tsserver.log: "verbose"` and look for
  "Enabling plugin" or "Failed to load module".
- The plugin must preserve TypeScript diagnostics. Compare them with the plugin
  enabled and disabled in the Firefox smoke test.

<!-- bootstrap-project (unversioned) · axes: ts + other (tsserver plugin) + library · 2026-12-16 -->
