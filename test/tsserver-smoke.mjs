import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const pluginName = 'typescript-plugin-gecko-hover-docs';
const pluginRoot = fileURLToPath(new URL('..', import.meta.url));
const firefoxRoot = path.resolve(process.argv[2] ?? path.join(pluginRoot, '../firefox'));
const tsserver = path.join(firefoxRoot, 'node_modules/typescript/lib/tsserver.js');
const manager = 'toolkit/mozapps/extensions/AddonManager.sys.mjs';
const extension = 'toolkit/components/extensions/Extension.sys.mjs';
const commandTimeout = 120_000;

const registerChrome = {
  file: extension, snippet: 'lazy.aomStartup.registerChrome', symbol: 'registerChrome',
  before: 'XPIDL_amIAddonManagerStartup_registerChrome',
  after: ['with a `destruct()` method'],
  tags: [
    ['param', 'manifestURI', 'The base manifest URI'],
    ['param', 'entries', 'An array of arrays', 'A locale package entry', 'A URL override entry'],
  ],
  source: 'toolkit/mozapps/extensions/amIAddonManagerStartup.idl',
};
const providerName = {
  file: manager, snippet: 'function providerName(', symbol: 'providerName', before: '',
  javascriptSource: manager,
};
const customizableUI = 'browser/components/customizableui/CustomizableUI.sys.mjs';
const cases = [
  registerChrome,
  {
    file: manager, snippet: 'Services.appinfo.version', symbol: 'version',
    before: 'XPIDL_nsIXULAppInfo_version', after: ['The version of the XUL application.'],
    tags: [['returns', 'an empty string if XREAppData.version is not set.']],
  },
  {
    file: manager, snippet: 'return file.hostPath();', symbol: 'hostPath',
    before: 'XPIDL_nsIFile_hostPath', after: ['Returns path as exists on the host.'],
    tags: [['returns', '`Promise<nsCString, nsresult>`', 'resolves with translated path', 'failed to translate the path.']],
  },
  {
    file: manager, snippet: 'return request.isPending();', symbol: 'isPending',
    before: 'XPIDL_nsIRequest_isPending', after: ['Indicates whether the request is pending.'],
    tags: [['return', 'TRUE if the request has yet to reach completion.', 'FALSE if the request has reached completion']],
  },
  {
    file: manager, snippet: 'clipboardHelper.copyStringToClipboard(', symbol: 'copyStringToClipboard',
    before: 'XPIDL_nsIClipboardHelper_copyStringToClipboard', after: ['copy string to given clipboard'],
    tags: [
      ['param', 'aString', 'the string to copy to the clipboard'],
      ['param', 'aClipboardID', 'the ID of the clipboard to copy to'],
      ['param', 'aSettingWindowContext', 'The window context that is setting the clipboard'],
      ['param', 'aSensitive', 'optional flag to indicate that data is sensitive'],
    ],
  },
  {
    file: manager, snippet: 'Ci.nsIAboutModule.ALLOW_SCRIPT', symbol: 'ALLOW_SCRIPT',
    before: 'XPIDL_nsIAboutModule_ALLOW_SCRIPT', after: ['whether script should be enabled'],
  },
  {
    file: manager, snippet: '@type {nsIXULAppInfo', symbol: 'nsIXULAppInfo',
    before: 'XPIDL_nsIXULAppInfo', after: ['A scriptable interface to the nsXULAppAPI structure.'],
  },
  {
    file: manager, snippet: '@type {nsIEventTarget.DispatchFlags', symbol: 'DispatchFlags',
    before: '', after: ['Flags used to customize the behaviour of a `Dispatch` call.'],
  },
  {
    file: manager, snippet: 'Ci.nsIEventTarget.DISPATCH_AT_END', symbol: 'DISPATCH_AT_END',
    before: 'XPIDL_nsIEventTarget_DispatchFlags_DISPATCH_AT_END', after: ['the dispatch is occurring from a running event'],
  },
  {
    file: manager, snippet: 'navigator.clipboard.readText();', symbol: 'readText', before: 'WEBIDL_Clipboard_readText',
    availability: ['Exposed on `Window`', 'Requires a secure context'],
  },
  {
    file: manager, snippet: 'Notification.maxActions;', symbol: 'maxActions', before: 'WEBIDL_Notification_maxActions',
    availability: ['Requires Firefox preference `dom.webnotifications.actions.enabled`'],
  },
  {
    file: manager, snippet: 'void ChromeUtils.generateQI([]);', symbol: 'generateQI', before: 'WEBIDL_ChromeUtils_generateQI',
    availability: ['Exposed on `Window` in privileged Firefox code'],
  },
  {
    file: manager, snippet: 'Clipboard.isInstance(', symbol: 'isInstance', before: 'WEBIDL_Clipboard_isInstance',
  },
  {
    file: manager, snippet: 'sourceLinkUi.getWidget(', symbol: 'getWidget',
    before: 'Get a wrapper object with information about the widget.', javascriptSource: customizableUI,
  },
  {
    file: manager, snippet: 'sourceLinkWidget?.forWindow(', symbol: 'forWindow', before: '',
    javascriptSource: customizableUI,
    returnedMemberDoc: 'a method to obtain a single window wrapper for a widget,\nin the window w passed as the only argument;',
  },
  {
    file: manager, snippet: 'Ci.nsIDocShell.APP_TYPE_UNKNOWN', symbol: 'APP_TYPE_UNKNOWN',
    before: 'XPIDL_nsIDocShell_AppType_APP_TYPE_UNKNOWN',
    source: 'docshell/base/nsIDocShell.idl',
  },
  providerName,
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

async function assertCheckoutUnchanged(expected, phase) {
  const current = await checkoutFingerprint(firefoxRoot);
  assert.equal(current, expected, `Firefox checkout changed during the ${phase} pass. Rerun on a stable snapshot.`);
}

const snapshot = await checkoutFingerprint(firefoxRoot);

// Open a buffer with extra cases without writing to the Firefox checkout.
const files = new Map([manager, extension].map((file) => [file, readFileSync(path.join(firefoxRoot, file), 'utf8')]));
files.set(manager, `${files.get(manager)}
/** @type {nsIXULAppInfo | undefined} */
let xpidlSmokeAppInfo;
/** @type {nsIEventTarget.DispatchFlags | undefined} */
let xpidlSmokeFlags;
Ci.nsIAboutModule.ALLOW_SCRIPT;
Ci.nsIEventTarget.DISPATCH_AT_END;
navigator.clipboard.readText();
Notification.maxActions;
void ChromeUtils.generateQI([]);
Clipboard.isInstance(navigator.clipboard);
const sourceLinkUi = ChromeUtils.importESModule("moz-src:///${customizableUI}").CustomizableUI;
const sourceLinkWidget = sourceLinkUi.getWidget("smoke-widget");
sourceLinkWidget?.forWindow(window);
Ci.nsIDocShell.APP_TYPE_UNKNOWN;
/** @param {nsIFile} file */
function xpidlSmokeHostPath(file) {
  return file.hostPath();
}
/** @param {nsIRequest} request */
function xpidlSmokePending(request) {
  return request.isPending();
}
/** @param {nsIClipboardHelper} clipboardHelper */
function xpidlSmokeClipboard(clipboardHelper) {
  clipboardHelper.copyStringToClipboard("", 0);
}
`);

function quickInfoLocation({ file, snippet, symbol }) {
  const source = files.get(file);
  const start = source.indexOf(snippet);
  const symbolOffset = snippet.indexOf(symbol);
  assert.notEqual(start, -1, `Missing ${snippet} in ${file}`);
  assert.notEqual(symbolOffset, -1, `Missing ${symbol} in ${snippet}`);
  const lines = source.slice(0, start + symbolOffset).split('\n');
  return { file: path.join(firefoxRoot, file), line: lines.length, offset: lines.at(-1).length + 1 };
}

async function runSmokeTest(pluginArgs) {
  const server = spawn(process.execPath, [tsserver, '--disableAutomaticTypingAcquisition', ...pluginArgs], {
    cwd: firefoxRoot,
    env: { ...process.env, GECKO_IDL_DOCS_SEARCHFOX_REVISION: '' },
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
      openFiles: [...files].map(([file, fileContent]) => ({ file: path.join(firefoxRoot, file), fileContent })),
    });
    // Warm the TypeScript project without triggering an IDL lookup.
    const ordinaryHover = await request('quickinfo', quickInfoLocation(providerName));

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

    const responses = new Map([[registerChrome, firstHover], [providerName, ordinaryHover]]);
    for (const item of cases) {
      if (!responses.has(item)) responses.set(item, await request('quickinfo', quickInfoLocation(item)));
    }
    const diagnostics = new Map();
    for (const file of files.keys()) {
      diagnostics.set(file, await request('semanticDiagnosticsSync', { file: path.join(firefoxRoot, file) }));
    }
    return { responses, timings, diagnostics };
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
  await assertCheckoutUnchanged(snapshot, 'plugin-disabled');
  const enabled = await runSmokeTest(['--globalPlugins', pluginName, '--pluginProbeLocations', probe]);
  await assertCheckoutUnchanged(snapshot, 'plugin-enabled');

  for (const item of cases) {
    const { symbol, before, after, source, tags, availability, javascriptSource, returnedMemberDoc } = item;
    const original = baseline.responses.get(item);
    const current = enabled.responses.get(item);
    const originalDoc = docText(original.documentation);
    if (before) assert.ok(originalDoc.includes(before), `Expected ${before} in baseline hover for ${symbol}`);
    else assert.equal(originalDoc, '', `Expected an empty baseline hover for ${symbol}`);

    if (javascriptSource) {
      const link = `[View JavaScript declaration on Searchfox](<https://searchfox.org/firefox-main/source/${javascriptSource}>)`;
      assert.equal(docText(current.documentation), [originalDoc, returnedMemberDoc, link].filter(Boolean).join('\n\n'), symbol);
      assert.deepEqual({ ...current, documentation: original.documentation }, original, symbol);
    } else if (availability) {
      const currentDoc = docText(current.documentation);
      assert.ok(currentDoc.startsWith(originalDoc), `Existing WebIDL documentation changed for ${symbol}`);
      for (const detail of availability) {
        assert.ok(currentDoc.includes(`- ${detail}`), `Missing ${detail} for ${symbol}`);
      }
      assert.deepEqual({ ...current, documentation: original.documentation }, original, symbol);
    } else if (after || source) {
      const currentDoc = docText(current.documentation);
      for (const expected of after ?? []) {
        assert.ok(currentDoc.includes(expected), `Missing ${expected} in hover for ${symbol}`);
      }
      if (after) assert.ok(!currentDoc.includes('binding_to(idl,'), `Marker still visible for ${symbol}`);
      if (source) {
        const link = `[View XPIDL declaration on Searchfox](<https://searchfox.org/firefox-main/source/${source}>)`;
        assert.ok(currentDoc.includes(link), `Missing Searchfox link for ${symbol}`);
        assert.ok(!originalDoc.includes(link), `Unexpected Searchfox link without the plugin for ${symbol}`);
      }
      const originalTags = original.tags ?? [];
      const addedTags = (current.tags ?? []).slice(originalTags.length);
      assert.deepEqual((current.tags ?? []).slice(0, originalTags.length), originalTags, symbol);
      assert.equal(addedTags.length, tags?.length ?? 0, `Unexpected tag count for ${symbol}`);
      for (const [index, [name, ...fragments]] of (tags ?? []).entries()) {
        const tag = addedTags[index];
        assert.equal(tag.name, name, symbol);
        const tagText = docText(tag.text);
        if (name === 'param') {
          assert.ok(tagText.startsWith(`${fragments[0]} `), `Wrong parameter in tag for ${symbol}`);
        }
        for (const fragment of name === 'param' ? fragments.slice(1) : fragments) {
          assert.ok(tagText.includes(fragment), `Missing ${fragment} from ${name} tag for ${symbol}`);
          assert.ok(!currentDoc.includes(fragment), `Duplicated ${fragment} in the hover for ${symbol}`);
        }
      }
      assert.deepEqual({ ...current, documentation: undefined, tags: undefined },
        { ...original, documentation: undefined, tags: undefined }, symbol);
    } else {
      assert.deepEqual(current, original, symbol);
    }
    const result = [after && 'IDL docs', returnedMemberDoc && 'returned member docs',
      (source || javascriptSource) && 'Searchfox link', availability && 'WebIDL availability']
      .filter(Boolean).join(' and ');
    console.log(`${symbol}: ${result ? `${result} with signature and range preserved` : 'identical quick info'}`);
  }

  for (const [file, diagnostics] of enabled.diagnostics) {
    assert.deepEqual(diagnostics, baseline.diagnostics.get(file), `Diagnostics changed for ${file}`);
    console.log(`${path.basename(file)}: identical TypeScript diagnostics`);
  }
  for (const [label, { timings: [first, ...repeats] }] of [['disabled', baseline], ['enabled', enabled]]) {
    const repeatTimes = repeats.map((time) => time.toFixed(1)).join(', ');
    console.log(`registerChrome (${label}): first ${first.toFixed(1)} ms. Repeats ${repeatTimes} ms.`);
  }
} finally {
  rmSync(probe, { recursive: true, force: true });
}
