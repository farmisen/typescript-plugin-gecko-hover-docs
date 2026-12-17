import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const pluginName = 'typescript-plugin-gecko-idl-docs';
const pluginRoot = fileURLToPath(new URL('..', import.meta.url));
const addonRoot = path.resolve(process.argv[2] ?? path.join(pluginRoot, '../render-addon-proto'));
const tsserver = path.join(addonRoot, '.firefox/node_modules/typescript/lib/tsserver.js');
const settings = 'extension/api/parent/ext-render-settings.js';
const browser = 'extension/shared/browser.mjs';
const panel = 'extension/api/parent/ext-render-panel.js';
const commandTimeout = 120_000;

const registerChrome = {
  file: panel, snippet: 'startup.registerChrome', symbol: 'registerChrome',
  before: 'XPIDL_amIAddonManagerStartup_registerChrome',
  after: ['An array of arrays', 'A locale package entry', 'A URL override entry'],
};
const createBrowser = {
  file: browser, snippet: 'export function createBrowser(', symbol: 'createBrowser', before: 'A browser for a site.',
};
const cases = [
  registerChrome,
  {
    file: browser, snippet: 'Services.appinfo.version', symbol: 'version',
    before: 'XPIDL_nsIXULAppInfo_version', after: ['The version of the XUL application.'],
  },
  {
    file: settings, snippet: 'Ci.nsIAboutModule.ALLOW_SCRIPT', symbol: 'ALLOW_SCRIPT',
    before: 'XPIDL_nsIAboutModule_ALLOW_SCRIPT', after: ['whether script should be enabled'],
  },
  {
    file: browser, snippet: '@type {nsIXULAppInfo', symbol: 'nsIXULAppInfo',
    before: 'XPIDL_nsIXULAppInfo', after: ['A scriptable interface to the nsXULAppAPI structure.'],
  },
  {
    file: browser, snippet: '@type {nsIEventTarget.DispatchFlags', symbol: 'DispatchFlags',
    before: '', after: ['Flags used to customize the behaviour of a `Dispatch` call.'],
  },
  {
    file: browser, snippet: 'Ci.nsIEventTarget.DISPATCH_AT_END', symbol: 'DISPATCH_AT_END',
    before: 'XPIDL_nsIEventTarget_DispatchFlags_DISPATCH_AT_END', after: ['the dispatch is occurring from a running event'],
  },
  { file: browser, snippet: 'document.title;', symbol: 'title', before: 'WEBIDL_Document_title' },
  {
    file: browser, snippet: 'Ci.nsIDocShell.APP_TYPE_UNKNOWN', symbol: 'APP_TYPE_UNKNOWN',
    before: 'XPIDL_nsIDocShell_AppType_APP_TYPE_UNKNOWN',
  },
  createBrowser,
];

function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: commandTimeout,
    killSignal: 'SIGKILL',
    ...options,
  });
  const label = [command, ...args].join(' ');
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(`${label} timed out after ${commandTimeout / 1000} seconds`, { cause: result.error });
  }
  if (result.error) throw result.error;
  assert.notEqual(result.status, null, `${label} ended with ${result.signal}`);
  return result;
}

function readGit(directory, args) {
  const result = runCommand('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: directory });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed in ${directory}\n${result.stderr}`);
  return result.stdout;
}

async function checkoutFingerprint(directory) {
  const root = realpathSync(directory);
  const fingerprint = createHash('sha256');
  fingerprint.update(`${root}\0${readGit(root, ['rev-parse', 'HEAD']).trim()}\0`);

  // HEAD identifies the unchanged files. Hash the current contents of dirty and untracked paths.
  const changed = readGit(root, ['diff', 'HEAD', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', '--']);
  const untracked = readGit(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  const files = new Set(`${changed}${untracked}`.split('\0').filter(Boolean));
  for (const file of [...files].sort()) {
    const filename = path.join(root, file);
    const stat = lstatSync(filename, { throwIfNoEntry: false });
    fingerprint.update(`${file}\0${stat?.mode ?? 'missing'}\0`);
    if (stat?.isSymbolicLink()) {
      fingerprint.update(`${readlinkSync(filename)}\0`);
    } else if (stat?.isFile()) {
      const contents = createHash('sha256');
      for await (const chunk of createReadStream(filename)) contents.update(chunk);
      fingerprint.update(contents.digest());
    }
  }
  return fingerprint.digest('hex');
}

async function workspaceFingerprint() {
  return {
    'Add-on checkout': await checkoutFingerprint(addonRoot),
    'Firefox checkout': await checkoutFingerprint(path.join(addonRoot, '.firefox')),
  };
}

async function assertWorkspaceUnchanged(expected, phase) {
  const current = await workspaceFingerprint();
  for (const [checkout, fingerprint] of Object.entries(expected)) {
    assert.ok(current[checkout] === fingerprint, `${checkout} changed during the ${phase} pass. Rerun on a stable snapshot.`);
  }
}

const snapshot = await workspaceFingerprint();

// Open a buffer with extra cases without writing to the add-on checkout.
const files = new Map([panel, browser, settings].map((file) => [file, readFileSync(path.join(addonRoot, file), 'utf8')]));
files.set(browser, `${files.get(browser)}
/** @type {nsIXULAppInfo | undefined} */
let xpidlSmokeAppInfo;
/** @type {nsIEventTarget.DispatchFlags | undefined} */
let xpidlSmokeFlags;
Ci.nsIEventTarget.DISPATCH_AT_END;
document.title;
Ci.nsIDocShell.APP_TYPE_UNKNOWN;
`);

function quickInfoLocation({ file, snippet, symbol }) {
  const source = files.get(file);
  const start = source.indexOf(snippet);
  const symbolOffset = snippet.indexOf(symbol);
  assert.notEqual(start, -1, `Missing ${snippet} in ${file}`);
  assert.notEqual(symbolOffset, -1, `Missing ${symbol} in ${snippet}`);
  const lines = source.slice(0, start + symbolOffset).split('\n');
  return { file: path.join(addonRoot, file), line: lines.length, offset: lines.at(-1).length + 1 };
}

function runAddonChecks() {
  return ['check', 'lint'].map((name) => {
    const result = runCommand(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', name], {
      cwd: addonRoot,
      shell: process.platform === 'win32',
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1' },
    });
    return { name, status: result.status, stdout: result.stdout, stderr: result.stderr };
  });
}

async function runSmokeTest(pluginArgs) {
  const server = spawn(process.execPath, [tsserver, '--disableAutomaticTypingAcquisition', ...pluginArgs], {
    cwd: addonRoot,
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 120_000,
  });
  const closed = once(server, 'close');
  const output = createInterface({ input: server.stdout });
  const lines = output[Symbol.asyncIterator]();
  let seq = 0;

  async function request(command, args) {
    const id = ++seq;
    server.stdin.write(`${JSON.stringify({ seq: id, type: 'request', command, arguments: args })}\n`);
    // tsserver sends one JSON message line after each Content-Length header.
    while (true) {
      const { value, done } = await lines.next();
      assert.ok(!done, `tsserver closed before responding to ${command}`);
      if (!value.startsWith('{')) continue;
      const response = JSON.parse(value);
      if (response.type !== 'response' || response.request_seq !== id) continue;
      assert.ok(response.success, response.message ?? `${command} failed`);
      return response.body;
    }
  }

  try {
    await request('configure', { preferences: { displayPartsForJSDoc: true } });
    await request('updateOpen', {
      openFiles: [...files].map(([file, fileContent]) => ({ file: path.join(addonRoot, file), fileContent })),
    });
    // Warm the TypeScript project without triggering an XPIDL lookup.
    const ordinaryHover = await request('quickinfo', quickInfoLocation(createBrowser));

    const location = quickInfoLocation(registerChrome);
    const start = performance.now();
    const firstHover = await request('quickinfo', location);
    const timings = [performance.now() - start];
    for (let repeat = 0; repeat < 5; repeat++) {
      const repeatStart = performance.now();
      const response = await request('quickinfo', location);
      timings.push(performance.now() - repeatStart);
      assert.deepEqual(response, firstHover);
    }

    const responses = new Map([[registerChrome, firstHover], [createBrowser, ordinaryHover]]);
    for (const item of cases) {
      if (!responses.has(item)) responses.set(item, await request('quickinfo', quickInfoLocation(item)));
    }
    return { responses, timings, checks: runAddonChecks() };
  } finally {
    server.stdin.end();
    output.close();
    await closed;
  }
}

function docText(documentation) {
  return Array.isArray(documentation) ? documentation.map(({ text }) => text).join('') : documentation ?? '';
}

const probe = mkdtempSync(path.join(tmpdir(), 'xpidl-smoke-'));
try {
  const nodeModules = path.join(probe, 'node_modules');
  mkdirSync(nodeModules);
  symlinkSync(pluginRoot, path.join(nodeModules, pluginName), 'junction');
  const baseline = await runSmokeTest([]);
  await assertWorkspaceUnchanged(snapshot, 'plugin-disabled');
  const enabled = await runSmokeTest(['--globalPlugins', pluginName, '--pluginProbeLocations', probe]);
  await assertWorkspaceUnchanged(snapshot, 'plugin-enabled');

  for (const item of cases) {
    const { symbol, before, after } = item;
    const original = baseline.responses.get(item);
    const current = enabled.responses.get(item);
    const originalDoc = docText(original.documentation);
    if (before) assert.ok(originalDoc.includes(before), `Expected ${before} in baseline hover for ${symbol}`);
    else assert.equal(originalDoc, '', `Expected an empty baseline hover for ${symbol}`);

    if (after) {
      for (const expected of after) {
        assert.ok(docText(current.documentation).includes(expected), `Missing ${expected} in hover for ${symbol}`);
      }
      assert.ok(!docText(current.documentation).includes('binding_to(idl,'), `Marker still visible for ${symbol}`);
      assert.deepEqual({ ...current, documentation: original.documentation }, original, symbol);
    } else {
      assert.deepEqual(current, original, symbol);
    }
    console.log(`${symbol}: ${after ? 'IDL docs with signature and range preserved' : 'identical quick info'}`);
  }

  for (const [index, result] of enabled.checks.entries()) {
    assert.deepEqual(result, baseline.checks[index], `npm run ${result.name} output or exit status changed`);
    console.log(`npm run ${result.name}: identical stdout, stderr and exit status (${result.status})`);
  }
  for (const [label, { timings: [first, ...repeats] }] of [['disabled', baseline], ['enabled', enabled]]) {
    const repeatTimes = repeats.map((time) => time.toFixed(1)).join(', ');
    console.log(`registerChrome (${label}): first ${first.toFixed(1)} ms. Repeats ${repeatTimes} ms.`);
  }
} finally {
  rmSync(probe, { recursive: true, force: true });
}
