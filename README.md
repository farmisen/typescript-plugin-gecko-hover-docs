# TypeScript plugin for Gecko IDL documentation

[![CI](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/actions/workflows/ci.yml)

This TypeScript language-service plugin adds XPIDL comments from a local Firefox
checkout to XPCOM hovers in Zed and Visual Studio Code. **View XPIDL declaration
on Searchfox** links to the declaring file's path in Searchfox's `firefox-main`
tree. Paths from an older branch or a local patch may be absent from that tree.
XPIDL parameter and return docs appear in the editor's usual hover format.
WebIDL hovers show the globals, secure-context requirements, and preference
gates declared in Firefox's source.
JavaScript hovers also link to declarations that TypeScript resolves inside
the local Firefox checkout. For returned objects, an undocumented member can
show its description from the Firefox function that returned it.

## Get the npm tarball

Download the `typescript-plugin-gecko-idl-docs-<version>.tgz` asset from
[GitHub Releases](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/releases)
when a release is available. To try the current source, run `npm pack`
from this repository and use the tarball it creates.

## Prepare Firefox

Follow Mozilla's [source setup guide](https://source.firefox.dev/docs/contributing/contribution_quickref.html#bootstrap-a-copy-of-the-firefox-source-code)
if you need a Firefox checkout. Both editors use the checkout's TypeScript SDK.
If `node_modules/typescript/lib/tsserver.js` is missing, run this command from
the root of the Firefox checkout.

```sh
./mach npm ci
```

## Configure Zed

Use Zed's `vtsls` language server. This setup was verified with Firefox's
TypeScript 6.0.3 SDK.

Install the tarball into a dedicated npm prefix. Replace `/path/to/plugin.tgz`
with the path to your tarball, keeping the quotes.

```sh
plugin_dir="$HOME/.local/share/gecko-idl-docs"
mkdir -p "$plugin_dir"
npm install --prefix "$plugin_dir" --no-save --no-package-lock "/path/to/plugin.tgz"
printf '%s\n' "$plugin_dir"
```

Open the Firefox checkout root as a Zed workspace and merge these entries into
its project settings.

```json
{
  "lsp": {
    "vtsls": {
      "settings": {
        "typescript": { "tsdk": "node_modules/typescript/lib" },
        "vtsls": { "autoUseWorkspaceTsdk": true }
      }
    }
  }
}
```

In Zed's user settings, add this entry to `vtsls.tsserver.globalPlugins`.
For `location`, use the absolute directory printed above. It should contain
`node_modules`.

```json
{
  "lsp": {
    "vtsls": {
      "settings": {
        "vtsls": {
          "tsserver": {
            "globalPlugins": [
              {
                "name": "typescript-plugin-gecko-idl-docs",
                "location": "/absolute/path/to/gecko-idl-docs",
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

## Configure VS Code

VS Code loads the npm plugin through a [local extension](https://code.visualstudio.com/api/references/contribution-points#contributestypescriptserverplugins).
The steps below open
an Extension Development Host with its own settings and extensions directory.
The setup was verified in VS Code 1.145.2 with Firefox's TypeScript 6.0.3 SDK.

In a shell with `npm` and the [VS Code `code` command](https://code.visualstudio.com/docs/configure/command-line),
replace the two paths below with your tarball and Firefox checkout paths.

```sh
tarball="/absolute/path/to/plugin.tgz"
firefox_dir="/absolute/path/to/firefox"
vscode_dir=$(mktemp -d)

cat > "$vscode_dir/package.json" <<'JSON'
{
  "name": "gecko-idl-docs-local",
  "publisher": "local",
  "version": "0.0.0",
  "engines": { "vscode": "^1.100.0" },
  "contributes": {
    "typescriptServerPlugins": [
      {
        "name": "typescript-plugin-gecko-idl-docs",
        "enableForWorkspaceTypeScriptVersions": true
      }
    ]
  }
}
JSON

npm install --prefix "$vscode_dir" --ignore-scripts --no-package-lock --save-exact "$tarball" &&
  code --new-window --user-data-dir "$vscode_dir/profile" \
    --extensions-dir "$vscode_dir/extensions" \
    --extensionDevelopmentPath="$vscode_dir" "$firefox_dir"
```

In the development window, run **Preferences: Open User Settings (JSON)**.
Replace the example path with the Firefox checkout's TypeScript `lib` directory.
These settings select Firefox's SDK and its `tsserver` language service.

```json
{
  "js/ts.tsdk.path": "/absolute/path/to/firefox/node_modules/typescript/lib",
  "js/ts.experimental.useTsgo": false
}
```

If VS Code prompts for Workspace Trust, trust your Firefox checkout to enable
its workspace SDK. Open a JavaScript file and run **TypeScript: Restart TS Server**.

## Verify the hover

Open one of these Firefox files and hover the indicated symbol. In Zed, run
`editor: restart language server` from the command palette first.

| File | Symbol | Expected documentation |
| --- | --- | --- |
| `toolkit/mozapps/extensions/AddonManager.sys.mjs` | `version` in `Services.appinfo.version` | “The version of the XUL application.” |
| `toolkit/components/extensions/Extension.sys.mjs` | `registerChrome` in `lazy.aomStartup.registerChrome` | Parameter docs for `manifestURI` and `entries`, including the locale and override forms. |
| `tools/@types/generated/lib.gecko.xpcom.d.ts` | `nsIFile.hostPath` | Return docs describing when the promise resolves or rejects. |
| `tools/@types/generated/lib.gecko.dom.d.ts` | `Clipboard.readText` | Exposed on `Window` and requires a secure context. |
| `tools/@types/generated/lib.gecko.dom.d.ts` | `Notification.maxActions` | Requires `dom.webnotifications.actions.enabled`. |
| `browser/components/customizableui/CustomizableUI.sys.mjs` | The `getWidget` method and the `this.forWindow` assignment in `WidgetGroupWrapper` | Searchfox links to the source file alongside TypeScript's existing hover content. |

See the [developer smoke test](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/blob/main/docs/xpidl-hover-docs-brief.md#zed-smoke-test)
for logging and troubleshooting steps.

## Pin Searchfox links to a revision

Copy the full 40-character commit ID from a Searchfox `firefox-main` permalink.
Set `GECKO_IDL_DOCS_SEARCHFOX_REVISION` in the editor's environment and restart
the TypeScript server. For a plugin configured in a `tsconfig.json` or
`jsconfig.json`, the plugin entry's `searchfoxRevision` takes precedence. Both
settings are optional and unset by default.

A link jumps to the declaration line when the commit is available in local Git
and the declaring source matches that revision. Verification requires Git with
`--no-lazy-fetch` support. When verification is unavailable, the hover links to
the file in Searchfox's current index. Restart the server after fetching a
missing revision to clear the lookup cache.

## Use with another Gecko project

If the project already loads Gecko's generated TypeScript declarations, run
this from the directory containing its `tsconfig.json` or `jsconfig.json`.
Replace `/absolute/path/to/firefox` with the path to your checkout.

```sh
if [ -e .firefox ] || [ -L .firefox ]; then
  printf '%s\n' 'Check that the existing .firefox points to your Firefox checkout.'
else
  ln -s "/absolute/path/to/firefox" .firefox
fi
```

Use the same Zed project settings with `tsdk` set to the absolute path to
`node_modules/typescript/lib` in that Firefox checkout.
