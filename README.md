# TypeScript plugin for Gecko IDL documentation

[![CI](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/actions/workflows/ci.yml)

This TypeScript language-service plugin adds XPIDL comments from a local Firefox
checkout to XPCOM hovers in Zed.

## Install the pilot tarball

Download the `typescript-plugin-gecko-idl-docs-<version>.tgz` asset from
[GitHub Releases](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/releases)
when a pilot release is available. To try the current source, run `npm pack`
from this repository and use the tarball it creates.

Install the tarball into a dedicated npm prefix. Replace `/path/to/plugin.tgz`
with the path to your tarball, keeping the quotes.

```sh
plugin_dir="$HOME/.local/share/gecko-idl-docs"
mkdir -p "$plugin_dir"
npm install --prefix "$plugin_dir" --no-save --no-package-lock "/path/to/plugin.tgz"
printf '%s\n' "$plugin_dir"
```

## Configure Zed

Use Zed's `vtsls` language server with the TypeScript SDK from your Firefox
checkout. The pilot was verified with Firefox's TypeScript 6.0.3 SDK.

If `node_modules/typescript/lib/tsserver.js` is missing, run this command
from the root of the Firefox checkout.

```sh
./mach npm ci
```

- `render-addon-proto` already selects the SDK at `.firefox/node_modules/typescript/lib`.
  Follow the [add-on setup instructions](https://github.com/Mozilla-Ocho/render-addon-proto#setup)
  to create the `.firefox` link to your checkout.
- Open the Firefox checkout root as a Zed workspace. Set `lsp.vtsls.settings.typescript.tsdk` to
  `node_modules/typescript/lib` and `lsp.vtsls.settings.vtsls.autoUseWorkspaceTsdk`
  to `true` in Zed's project settings.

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

## Verify the hover

Open one of these files in Zed and run `editor: restart language server` from
the command palette. Hover the indicated symbol.

| Workspace | File | Symbol | Expected documentation |
| --- | --- | --- | --- |
| Firefox | `toolkit/mozapps/extensions/AddonManager.sys.mjs` | `version` in `Services.appinfo.version` | “The version of the XUL application.” |
| `render-addon-proto` | `extension/api/parent/ext-render-panel.js` | `registerChrome` in `startup.registerChrome` | The IDL docs for `entries`, including the locale and override forms. |

See the [developer smoke test](https://github.com/farmisen/typescript-plugin-gecko-idl-docs/blob/main/docs/xpidl-hover-docs-brief.md#zed-smoke-test)
for logging and troubleshooting steps.
