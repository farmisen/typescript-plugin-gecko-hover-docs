#!/usr/bin/env bash
set -euo pipefail

destination=$(cd "${1:?Provide an existing output directory}" && pwd)
version=$(node -p 'require("./package.json").version')
tarball=$(npm pack --ignore-scripts --pack-destination "$destination")

install_dir=$(mktemp -d)
trap 'rm -rf -- "$install_dir"' EXIT
cd "$install_dir"
npm install --offline --ignore-scripts --no-save --no-package-lock "$destination/$tarball" >&2
node - "$version" <<'NODE'
const assert = require('node:assert/strict');
const init = require('typescript-plugin-gecko-hover-docs');
const metadata = require('typescript-plugin-gecko-hover-docs/package.json');
assert.equal(typeof init, 'function', 'The installed plugin must export an initializer');
assert.equal(metadata.version, process.argv[2], 'The tarball must contain the requested version');
NODE

printf '%s\n' "$tarball"
