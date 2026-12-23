# Brief: show XPIDL doc comments in the editor's hover

## Problem

Hovering `Services.appinfo.version` in Firefox's
`toolkit/mozapps/extensions/AddonManager.sys.mjs` shows the property signature
and a generated marker.

```
(property) nsIXULAppInfo.version: string
<!-- binding_to(idl, attribute, XPIDL_nsIXULAppInfo_version) -->
```

The docs exist in `xpcom/system/nsIXULAppInfo.idl`. Firefox's type generator
drops them. `xpcom/idl-parser/xpidl/typescript.py` writes no `doccomments` into
its `.d.json`, and `tools/ts/build_xpcom.js` writes only the `binding_to` marker.
Fixing the generator is the long-term fix, to be raised with its maintainer
first. This is the stopgap until then.

## Goal

A TypeScript language-service plugin that adds the IDL doc comment to the hover
of any XPCOM interface, method, attribute or constant. It should work in Zed
first and in any editor whose TypeScript server loads plugins (VS Code
included). WebIDL hovers show availability and JavaScript hovers link to
declarations in the local Firefox checkout. The plugin must preserve TypeScript
diagnostics.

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
5. Return the quick info with the marker swapped for the comment's prose.
   Present `@param`, `@return`, and `@returns` as the editor's native hover
   tags. Distinct XPIDL return descriptions share one return section, and
   existing editor tags take precedence for the same parameter or return value.
   When the declaration is found, add a link to its file
   on Searchfox using the path relative to the checkout. If an indexed revision
   is configured and local Git confirms the file matches it, link to the
   declaration line in that revision. Unverified files use a file-level link
   to `firefox-main`, where the path may differ across revisions.

For a generated `WEBIDL_` hover, match the interface and member to an actual
declaration under `dom/webidl` or `dom/chrome-webidl`. Read `Exposed`,
`SecureContext`, `Pref`, and `ChromeOnly` from the member and its enclosing
declarations. Qualify `ChromeOnly` exposure as privileged Firefox code.
Only show shared restrictions when the hover represents multiple overloads.
Append the resolved availability to the existing hover. Missing declarations
and declarations without availability details keep their original hover.
Skip generated `isInstance` helpers before looking up a source declaration.
For other filename misses, index declaration headers and parse the matching files.

For a JavaScript hover, use TypeScript's definition lookup. Check that the
declaring files exist on disk and resolve symlinks before checking whether they
are under the Firefox checkout. Skip build output such as top-level `obj*`
directories. Append a Searchfox link alongside the existing signature and
JSDoc when the definitions resolve to one JavaScript source file. Use a
declaration line when the definition position is unambiguous and the editor's
source snapshot matches the configured revision.

For an undocumented member of a returned JavaScript object, use the resolved
Firefox call. Follow direct calls and local `const` aliases, and confirm that
the selected member comes from the call's return type. If the function's
JSDoc has one matching list entry outside a fenced example, such as
`- forWindow(w): description`, show that entry on the member hover. Preserve
its paragraphs and inline JSDoc links. Keep the member's own JSDoc when it has any.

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

The optional `searchfoxRevision` plugin setting, or
`GECKO_IDL_DOCS_SEARCHFOX_REVISION` environment variable when the setting is
absent, takes the full commit ID from a Searchfox permalink. Both default to
unset. The file comparison uses local Git with on-demand remote fetching
disabled. Results are cached with the parsed IDL and refreshed if its
modification time changes.

## Loading it: the part to verify first

TypeScript 6.0.3's server looks for a plugin named in a tsconfig's
`compilerOptions.plugins` only in its probe locations and in the `node_modules`
that holds the TypeScript it runs from (`getGlobalPluginSearchPaths` in
`typescript.js`). Use the SDK from the Firefox checkout so the server can read
the project's compiler options. tsserver expects a package name for the plugin.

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
ln -s "$PWD" "$probe_dir/node_modules/typescript-plugin-gecko-hover-docs"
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
                "name": "typescript-plugin-gecko-hover-docs",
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

Open the Firefox checkout using the TypeScript SDK settings in the [README](../README.md#configure-zed).
Run `editor: restart language server` and hover `version` in
`Services.appinfo.version` in `toolkit/mozapps/extensions/AddonManager.sys.mjs`.
On macOS, locate the tsserver log that recorded the hover.

```sh
rg -n '"command":"quickinfo".*AddonManager\.sys\.mjs' "$TMPDIR"/tsserver-log-*/tsserver.log
```

In that log, verify that `Arguments:` points to the Firefox SDK's `tsserver.js`
and omits `--serverMode partialSemantic`. Look for this entry in the same log.

```text
[typescript-plugin-gecko-hover-docs] Activated with TypeScript 6.0.3
```

The hover should show `nsIXULAppInfo.version: string` and “The version of the XUL
application.” If the log says `Failed to load module`, verify that `location`
points to the directory containing `node_modules`. Restore your previous log
setting and restart the language server after the smoke test.

Hover `registerChrome` in `toolkit/components/extensions/Extension.sys.mjs`.
Look for `@param` entries for `manifestURI` and `entries`, including the
locale and override list, and the note that `destruct()` unregisters the entries.
Click **View XPIDL declaration on Searchfox** to open
`toolkit/mozapps/extensions/amIAddonManagerStartup.idl`.

Hover `hostPath` in the `nsIFile` declaration in
`tools/@types/generated/lib.gecko.xpcom.d.ts`. Its `@returns` entry
describes when the returned promise resolves or rejects.

In `tools/@types/generated/lib.gecko.dom.d.ts`, hover `readText` in the
`Clipboard` interface to see `Window` and the secure-context requirement.
Hover `maxActions` in the static `Notification` declaration to see the
`dom.webnotifications.actions.enabled` preference. Hover `generateQI` in
`ChromeUtils` to see that it is exposed on `Window` in privileged Firefox code.

In `browser/components/customizableui/CustomizableUI.sys.mjs`, hover `getWidget`
in the `getWidget(aWidgetId)` method and `forWindow` on the left side of the
`this.forWindow` assignment in `WidgetGroupWrapper`. Both hovers should show
**View JavaScript declaration on Searchfox** and link to `CustomizableUI.sys.mjs`.
The `getWidget` hover also shows its existing JSDoc.

To check a member of the returned widget in Zed, append this snippet to an
unsaved buffer for `toolkit/mozapps/extensions/AddonManager.sys.mjs`.

```js
const { CustomizableUI: propDocUI } = ChromeUtils.importESModule(
  "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs"
);
const propDocWidget = propDocUI.getWidget("downloads-button");
propDocWidget?.forWindow(window);
```

Hover `forWindow`. It should show the method signature, the description about
obtaining a single-window wrapper, and the Searchfox declaration link. Discard
the buffer changes after the check.

### End-to-end verification

With a Firefox Git checkout and its TypeScript SDK installed, run these
commands from the plugin repository. Replace `../firefox` with the checkout path
if needed.

```sh
npm run typecheck
npx vitest run
node test/tsserver-smoke.mjs ../firefox
```

The smoke test launches Firefox's tsserver with the plugin disabled and then
enabled. It checks XPIDL docs, WebIDL availability, Searchfox links for XPIDL
and JavaScript, docs for returned members, hover signatures and ranges, and
TypeScript diagnostics.
Additional cases use an in-memory buffer. The script uses a temporary plugin
probe directory and checks that Firefox's revision, local changes, and
non-ignored untracked files stay the same during the test.

The timing is the `registerChrome` quick-info round trip after a JavaScript hover
warms the TypeScript project. The first eligible request can
include TypeScript work and the initial IDL lookup. Five immediate repeats use
the same server and its caches.

## Out of scope

- Importing prose from WebIDL comments.
- Go-to-definition into the `.idl`.
- Any change under `.firefox/`.

## Done when

- Hovering `registerChrome` in Firefox's `Extension.sys.mjs` shows the `.idl`'s
  comment about entries in Zed.
- Hovering `Services.appinfo.version` in Firefox's `AddonManager.sys.mjs`
  shows the XPIDL comment with `firefoxPath` unset.
- Documented interfaces, attributes, constants, enums, and enum members show
  their IDL comments. Resolved declarations show a Searchfox link even when
  the declaration has no comment. With an indexed revision configured, a local
  file matching that revision links directly to the declaration line.
- `Clipboard.readText()` shows its `Window` and secure-context requirements.
  `Notification.maxActions` shows its Firefox preference. A generated WebIDL
  symbol with no matching source declaration keeps its original hover.
- TypeScript diagnostics report the same results with the plugin enabled and disabled.
- JavaScript hovers resolving to Firefox source gain a Searchfox link while
  keeping TypeScript's original signature and documentation. Declarations in
  the calling project outside Firefox keep their original hover.
- Hovering `forWindow` on a value returned by `CustomizableUI.getWidget()`
  shows the single-window wrapper description and the original signature.
