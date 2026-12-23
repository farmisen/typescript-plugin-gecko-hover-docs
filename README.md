# Gecko Hover Docs

[![CI](https://github.com/farmisen/typescript-plugin-gecko-hover-docs/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/farmisen/typescript-plugin-gecko-hover-docs/actions/workflows/ci.yml)

Gecko Hover Docs is a TypeScript language-service plugin for browsing Firefox
source in Zed and Visual Studio Code. It uses a local Firefox checkout to add
XPIDL documentation, WebIDL availability, and JavaScript member descriptions to
hovers. XPIDL hovers show parameter and return documentation in the editor's
usual format. WebIDL hovers show the globals, secure-context requirements, and
preference gates declared in Firefox's source. JavaScript hovers can describe
undocumented members using the Firefox function that returned them.

Searchfox links point to XPIDL and JavaScript declarations in the `firefox-main`
tree. Paths from an older branch or a local patch may be absent from that tree.

## Get the npm tarball

Download the `typescript-plugin-gecko-hover-docs-<version>.tgz` asset from
[GitHub Releases](https://github.com/farmisen/typescript-plugin-gecko-hover-docs/releases)
when a release is available. To try the current source, run `npm pack`
from this repository and use the tarball it creates.

## Update Gecko Hover Docs

[Get the new npm tarball](#get-the-npm-tarball). If your editor still loads
`typescript-plugin-gecko-idl-docs`, follow the [package rename migration](#upgrade-an-existing-installation).

### Update Zed

For a tarball installation, use the `location` in your existing
`vtsls.tsserver.globalPlugins` entry if the directory is dedicated to Gecko Hover
Docs. npm can remove other plugins from a shared directory. If your location is
shared, set `plugin_dir` to a new directory and set the Gecko Hover Docs entry's
`location` to that directory after installing the tarball.

```sh
plugin_dir="/absolute/path/to/dedicated/plugin/directory"
tarball="/path/to/new-plugin.tgz"
mkdir -p "$plugin_dir" &&
  npm install --prefix "$plugin_dir" --no-save --no-package-lock "$tarball" &&
  npm list --prefix "$plugin_dir" --depth=0 typescript-plugin-gecko-hover-docs
```

Check that the listed version matches the tarball you installed.

If Zed loads the plugin through a symlink, update the checkout it points to.
If the checkout is on the branch you want to follow, run `git pull --ff-only`
from the plugin checkout. Run `git log -1 --oneline` there to confirm the
revision you wanted to load.

Run `editor: restart language server` from Zed's command palette, then
[verify the hover](#verify-the-hover).

### Update VS Code

For an installed VSIX, [prepare the wrapper](#prepare-a-local-extension) with
the new tarball. Use the installed extension's `publisher` and `name`, and set
the wrapper's `version` higher than the installed version. [Build and install
the updated VSIX](#install-the-vsix) in the profile you use for Firefox. Confirm
the wrapper version in that profile's extension list, then reload the window.

For an Extension Development Host, install the new tarball in the directory
you passed as `--extensionDevelopmentPath` when opening that window.

```sh
vscode_dir="/absolute/path/to/local-extension"
tarball="/path/to/new-plugin.tgz"
npm install --prefix "$vscode_dir" --ignore-scripts --no-package-lock --save-exact "$tarball" &&
  npm list --prefix "$vscode_dir" --depth=0 typescript-plugin-gecko-hover-docs
```

Check that the listed version matches the tarball you installed.

After either update, open a Firefox JavaScript file and run **TypeScript:
Restart TS Server**, then [verify the hover](#verify-the-hover).

### Check a tarball with the same version

If a locally packed update has the same npm version as the previous build,
compare the installed package to the new tarball. Set `install_dir` to the Zed
plugin directory or the Extension Development Host wrapper directory, and use
the same `tarball` path you installed from.

```sh
install_dir="/absolute/path/to/plugin-or-wrapper/directory"
check_dir=$(mktemp -d) &&
  tar -xzf "$tarball" -C "$check_dir" &&
  diff -r "$check_dir/package" "$install_dir/node_modules/typescript-plugin-gecko-hover-docs"
```

An empty diff confirms the installed package contents match the tarball.

## Upgrade an existing installation

The package and TypeScript plugin ID are now `typescript-plugin-gecko-hover-docs`.
If you used `typescript-plugin-gecko-idl-docs`, get a tarball with the new package
name and update your editor's plugin registration.

### Zed

1. For a tarball install, follow the install steps in [Update Zed](#update-zed).
   If you use a checkout symlink, create a symlink named
   `typescript-plugin-gecko-hover-docs` under the existing location's
   `node_modules` pointing to the plugin checkout.
2. In `vtsls.tsserver.globalPlugins`, replace the old plugin `name` with
   `typescript-plugin-gecko-hover-docs`.
3. Run `editor: restart language server` from the command palette.

### VS Code

For a wrapper installed from a VSIX, [prepare a local extension](#prepare-a-local-extension)
with the new tarball. Use your installed wrapper's `publisher` and `name` in the
manifest, and set `version` higher than the installed version. For example, use
`publisher: local`, `name: gecko-idl-docs-local`, and `version: 0.0.2` to upgrade
`local.gecko-idl-docs-local` version `0.0.1`. [Package and install the VSIX](#install-the-vsix)
to refresh VS Code's extension registration, then reload the window and verify
the hover.

For an Extension Development Host, [prepare a local extension](#prepare-a-local-extension)
with the new tarball and [open a development window](#open-a-development-window).

### Project-configured plugin

If your project's `tsconfig.json` or `jsconfig.json` registers the plugin in
`compilerOptions.plugins`, replace the old development dependency with the new
tarball or checkout and update the project's lockfile. Change the plugin entry's
`name` to `typescript-plugin-gecko-hover-docs` and keep any `firefoxPath` and
`searchfoxRevision` options. Restart the language server and verify the hover.

If you cloned this plugin's repository, update your `origin` remote to the
new clone URL. For SSH, run this from the plugin checkout.

```sh
git remote set-url origin git@github.com:farmisen/typescript-plugin-gecko-hover-docs.git
```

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
plugin_dir="$HOME/.local/share/gecko-hover-docs"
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
                "name": "typescript-plugin-gecko-hover-docs",
                "location": "/absolute/path/to/gecko-hover-docs",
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
The setup was verified in VS Code 1.151.1 with Firefox's TypeScript 6.0.3 SDK.

### Prepare a local extension

In a shell with `npm` and the [VS Code `code` command](https://code.visualstudio.com/docs/configure/command-line),
replace the path below with your tarball path. For a VSIX upgrade, also set the
manifest's `name`, `publisher`, and `version` as described above.

```sh
tarball="/absolute/path/to/plugin.tgz"
vscode_dir=$(mktemp -d)

cat > "$vscode_dir/package.json" <<'JSON'
{
  "name": "gecko-hover-docs-local",
  "displayName": "Gecko Hover Docs",
  "publisher": "local",
  "version": "0.0.0",
  "engines": { "vscode": "^1.100.0" },
  "contributes": {
    "typescriptServerPlugins": [
      {
        "name": "typescript-plugin-gecko-hover-docs",
        "enableForWorkspaceTypeScriptVersions": true
      }
    ]
  }
}
JSON

npm install --prefix "$vscode_dir" --ignore-scripts --no-package-lock --save-exact "$tarball"
```

### Install the VSIX

Package the wrapper in the same shell. [Microsoft's VSIX packaging guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#packaging-extensions)

```sh
(cd "$vscode_dir" && npx --yes @vscode/vsce package --allow-missing-repository --out "$vscode_dir/gecko-hover-docs.vsix")
```

Install into the VS Code profile you use for Firefox. For the default profile,
run these commands.

```sh
code --install-extension "$vscode_dir/gecko-hover-docs.vsix" &&
  code --list-extensions --show-versions
```

For a named profile, set `profile` to its name and pass it to both commands.

```sh
profile="Firefox Development"
code --profile "$profile" --install-extension "$vscode_dir/gecko-hover-docs.vsix" &&
  code --profile "$profile" --list-extensions --show-versions
```

Check that the list shows your wrapper's `publisher.name` at the version you
packaged. If you use custom `--user-data-dir` or `--extensions-dir` options,
pass the same options to both commands.

If VS Code is open, run **Developer: Reload Window** after installation.

### Open a development window

To use an Extension Development Host with separate settings and extensions,
launch it in the same shell with your Firefox checkout path.

```sh
firefox_dir="/absolute/path/to/firefox"
code --new-window --user-data-dir "$vscode_dir/profile" \
  --extensions-dir "$vscode_dir/extensions" \
  --extensionDevelopmentPath="$vscode_dir" "$firefox_dir"
```

### Select the Firefox TypeScript SDK

In the VS Code window, run **Preferences: Open User Settings (JSON)**.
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

See the [developer smoke test](https://github.com/farmisen/typescript-plugin-gecko-hover-docs/blob/main/docs/xpidl-hover-docs-brief.md#zed-smoke-test)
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
