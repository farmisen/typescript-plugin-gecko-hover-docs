# Brief: show XPIDL doc comments in the editor's hover

## Problem

Hovering a Gecko XPCOM member in an add-on file (say `startup.registerChrome` in
`extension/api/parent/ext-render-panel.js`) shows its signature but no docs. The
hover text is only a marker:

```
(method) amIAddonManagerStartup.registerChrome(manifestURI: nsIURI, entries: any): nsIJSRAIIHelper
<!-- binding_to(idl, method, XPIDL_amIAddonManagerStartup_registerChrome) -->
```

The docs exist in the `.idl` file
(`.firefox/toolkit/mozapps/extensions/amIAddonManagerStartup.idl`). Firefox's
type generator drops them: `xpcom/idl-parser/xpidl/typescript.py` writes no
`doccomments` into its `.d.json`, and `tools/ts/build_xpcom.js` writes only the
`binding_to` marker. Fixing the generator is the long-term fix, to be raised
with its maintainer first. This is the stopgap until then.

## Goal

A TypeScript language-service plugin that adds the IDL doc comment to the hover
of any XPCOM interface, method, attribute or constant. It should work in Zed
first and in any editor whose TypeScript server loads plugins (VS Code
included). It must not change what `npm run check` reports.

## How it works

A tsserver plugin is a CommonJS module exporting
`function init({ typescript }) { return { create(info) { ... } } }`. `create`
returns a proxy of `info.languageService` that overrides
`getQuickInfoAtPosition`:

1. Call the real `getQuickInfoAtPosition`.
2. If its `documentation` text holds `binding_to(idl, <kind>, XPIDL_...)`, find
   the interface and member. Taking them from the declaration's symbol and its
   parent is safer than splitting the marker on `_`: constants and enums have
   underscores in their names (`XPIDL_nsIWebNavigation_LOAD_FLAGS_NONE`). A
   generated enum type alias such as `nsIEventTarget.DispatchFlags` gets its
   binding marker from the underlying enum declaration.
3. Find the `.idl` that declares `interface <name>` under the Firefox checkout.
   On the first eligible hover, index filenames in common Gecko component
   directories and check a matching file for the interface declaration.
   If that search misses, build and cache the full declaration index.
4. Pull the declaration's `/** ... */` comment. This includes interfaces,
   methods, attributes, constants, and documented XPIDL enums and variants.
   Watch for attribute lists between the comment and the declaration
   (`[implicit_jscontext]`, `[infallible]`, `[must_use]`) and for multiline
   declarations.
5. Return the quick info with the marker swapped for the cleaned-up comment.
   Optionally add a link to the line on Searchfox
   (`https://searchfox.org/firefox-main/source/<path>#<line>`).

`init` hands over the editor's own `typescript`, so the plugin needs no
runtime dependency of its own. The optional `firefoxPath` plugin setting
accepts an absolute path or a path relative to the project folder. With the
setting unset, the plugin checks for `.firefox` on each XPIDL hover so it can
pick up a link added during an editor session. It falls back to looking for a
Firefox source root in the project's real directory or a parent.

Keep it fast: no network on hover, and cache parsed files. Read docs from the
local checkout, since it matches the code being checked. searchfox-cli is a
possible fallback for an interface the checkout doesn't have, but it isn't needed
for a first version.

## Loading it: the part to verify first

TypeScript 6.0.3's server looks for a plugin named in a tsconfig's
`compilerOptions.plugins` only in its probe locations and in the `node_modules`
that holds the TypeScript it runs from (`getGlobalPluginSearchPaths` in
`typescript.js`). `render-addon-proto` configures vtsls to use the TypeScript
SDK in the linked Firefox checkout. tsserver expects a package name for the
plugin. Two ways in:

- **Global plugin, no repo change.** vtsls's `vtsls.tsserver.globalPlugins`
  setting takes a package `name` and a `location` where tsserver can resolve it.
  In Zed, this goes in `lsp.vtsls.settings.vtsls.tsserver.globalPlugins`.
  Set `enableForWorkspaceTypeScriptVersions` to `true` for the Firefox SDK.
- **In the repo.** Put the plugin in a folder like `tools/ts-plugins/xpidl-docs/`
  with its own `package.json`, add it as a `file:` dev dependency (a new
  dependency: ask first), list it in `tsconfig.json`'s `plugins` by `name`, and
  point vtsls's `typescript.tsserver.pluginPaths` at it. A checked-in
  `.zed/settings.json` could carry that setting for every Zed user.

### Zed smoke test

From this plugin repository, create a dedicated probe directory. The
`node_modules` symlink lets tsserver find the package by name.

```sh
probe_dir=$(mktemp -d)
mkdir "$probe_dir/node_modules"
ln -s "$PWD" "$probe_dir/node_modules/typescript-plugin-gecko-idl-docs"
printf '%s\n' "$probe_dir"
```

In Zed's user settings, merge these keys into the existing settings and set
`location` to the printed absolute path:

```json
{
  "lsp": {
    "vtsls": {
      "settings": {
        "typescript": {
          "tsserver": { "log": "verbose" }
        },
        "vtsls": {
          "tsserver": {
            "globalPlugins": [
              {
                "name": "typescript-plugin-gecko-idl-docs",
                "location": "/absolute/path/to/probe-directory",
                "enableForWorkspaceTypeScriptVersions": true
              }
            ]
          }
        }
      }
    }
  }
}
```

Open `extension/api/parent/ext-render-panel.js` in `render-addon-proto`,
run `editor: restart language server` from Zed's command palette, and hover
`registerChrome` to trigger semantic quick info. On macOS, find the tsserver
log that recorded the hover:

```sh
rg -n '"command":"quickinfo".*amIAddonManagerStartup\.registerChrome' \
  "$TMPDIR"/tsserver-log-*/tsserver.log
```

In that log, verify that `Arguments:` points to the Firefox SDK's `tsserver.js`
and omits `--serverMode partialSemantic`. Look for this entry in the same log:

```text
[typescript-plugin-gecko-idl-docs] Activated with TypeScript 6.0.3
```

Check these four hovers in `render-addon-proto`:

| File | Symbol | Expected hover |
| --- | --- | --- |
| `extension/api/parent/ext-render-panel.js` | `registerChrome` in `startup.registerChrome` | The existing method signature and IDL docs for `entries`, including the four-element `locale` and three-element `override` forms. |
| `extension/shared/browser.mjs` | `version` in `Services.appinfo.version` | The `nsIXULAppInfo.version: string` signature and a description of the XUL application's version. |
| `extension/api/parent/ext-render-settings.js` | `ALLOW_SCRIPT` in `Ci.nsIAboutModule.ALLOW_SCRIPT` | The `ALLOW_SCRIPT: 2` signature and an explanation of when scripting is enabled for an `about:` URI. |
| `extension/shared/browser.mjs` | `createBrowser` | The add-on's existing signature and JSDoc beginning with “A browser for a site.” |

In a Firefox source workspace with its TypeScript SDK selected, open
`toolkit/mozapps/extensions/AddonManager.sys.mjs` and hover `version` in
`Services.appinfo.version`. With `firefoxPath` unset, the hover should show
`nsIXULAppInfo.version: string` and “The version of the XUL application.”

If the log says `Failed to load module`, verify that `location`
points to the directory containing `node_modules`. The skip message for the
add-on's existing unnamed `transform` plugin entry is expected. The default
for `typescript.tsserver.log` is `off`. Restore your previous log setting and
restart the language server again after the smoke test.

### End-to-end verification

With Git checkouts of the add-on and Firefox, the add-on's dependencies
installed, and its `.firefox` link in place, run these commands from this
plugin repository:

```sh
npm run typecheck
npx vitest run
node test/tsserver-smoke.mjs ../render-addon-proto
```

The smoke test launches the linked Firefox SDK's tsserver twice with the same
add-on files, once with the plugin disabled and once with it enabled. It checks
that IDL docs appear with the original signatures and hover ranges, compares
the complete WebIDL, undocumented XPIDL, and ordinary JavaScript hovers, then
compares `npm run check` and `npm run lint` by stdout, stderr, and exit status.
The additional hover cases use an in-memory buffer. The script uses a temporary
plugin probe directory and leaves the add-on files and Zed settings untouched.
It checks both checkouts' revisions, local changes, and non-ignored untracked
files after each pass and stops if the snapshot changed. Keep the installed
dependencies fixed during the run. Each npm command has a two-minute timeout,
and the lint comparisons run with the update notifier disabled.

The timing is the `registerChrome` quick-info round trip after an ordinary
JavaScript hover warms the TypeScript project. The first eligible request can
include TypeScript work and the initial IDL lookup. Five immediate repeats use
the same server and its caches.

#### Verification record

On 2026-12-16, all four Zed hovers above matched the expected text in Zed
1.33.0 with Firefox's TypeScript 6.0.3 SDK. The automated run used plugin
revision `bd00a3b`, `render-addon-proto` revision `972a7c5`, Firefox revision
`47c309b`, and Node.js 22.22.2. The TypeScript and Vitest checks passed, and
both add-on commands produced identical output and exited with status `0`.

| Plugin | First `registerChrome` request | Five repeat requests |
| --- | ---: | --- |
| Disabled | 207.6 ms | 0.8, 0.6, 0.7, 0.4, 0.3 ms |
| Enabled | 391.2 ms | 0.9, 0.6, 0.7, 0.5, 0.4 ms |

## Out of scope

- WebIDL members (`binding_to(idl, attribute, WEBIDL_...)`) come from another
  generator, `build_dom.js`, and their `.webidl` comments are sparse. Leave them
  for later.
- Go-to-definition into the `.idl`.
- Any change under `.firefox/`.

## Done when

- Hovering `registerChrome` in `ext-render-panel.js` shows the `.idl`'s comment
  about entries in Zed.
- Hovering `Services.appinfo.version` in Firefox's `AddonManager.sys.mjs`
  shows the XPIDL comment with `firefoxPath` unset.
- Documented interfaces, attributes, constants, enums, and enum members show
  their IDL comments. Declarations without IDL comments keep their original
  hover.
- `npm run check` and `npm run lint` report the same as before.
- A non-XPCOM hover (any of this repo's own functions) is unchanged.
