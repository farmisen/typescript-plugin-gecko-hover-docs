import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { test } from 'vitest';

import init from '../index.js';
import xpidl from '../xpidl.js';

const { createIdlLookup } = xpidl;

const idl = `
#include "nsISupports.idl"
%{C++
interface Base_Name { native fake; };
%}
/** This belongs to the forward declaration. */
interface Forward_Only;
/** Interface description. */
[scriptable, uuid(a-b-c)]
interface /* comment in the header */ Base_Name : nsISupports {
  /** Attribute description. */
  [infallible]
  readonly attribute
  ACString app_version;
  /** Constant description. */
  const unsigned long
    LOAD_FLAGS_NONE = (1 << 0);
  /** Enum description. */
  cenum Shutdown_Phase : 8 {
    /** Enum member description. */
    NOT_IN_SHUTDOWN = 0,
    UNDOCUMENTED = 1,
    /** Final variant description. */
    LAST_PHASE = 2
  };
  /** Other enum description. */
  cenum Other_Phase : 8 {
    /** Other enum member description. */
    NOT_IN_SHUTDOWN = 4
  };
  /** Enum without an XPIDL marker in the fixture. */
  cenum Local_Phase : 8 {
    LOCAL_START = 0
  };
  /** Enum behind a WebIDL-marked alias in the fixture. */
  cenum Web_Phase : 8 {
    WEB_START = 0
  };
  /** Method description. */
  [implicit_jscontext]
  long register_chrome(in long entry);
  attribute long no_docs;
};
/** Callback interface description. */
[scriptable, function]
interface Callback_Type : nsISupports {
  /** Callback method description. */
  void run();
};
interface No_Interface_Docs : nsISupports {};
`;

const generated = `
/** <!-- binding_to(idl, class, XPIDL_Base_Name_Shutdown_Phase) --> */
declare enum Base_Name_Shutdown_Phase {
  /** <!-- binding_to(idl, const, XPIDL_Base_Name_Shutdown_Phase_NOT_IN_SHUTDOWN) --> */
  NOT_IN_SHUTDOWN,
  /** <!-- binding_to(idl, const, XPIDL_Base_Name_Shutdown_Phase_UNDOCUMENTED) --> */
  UNDOCUMENTED,
  /** <!-- binding_to(idl, const, XPIDL_Base_Name_Shutdown_Phase_LAST_PHASE) --> */
  LAST_PHASE,
}
/** <!-- binding_to(idl, class, XPIDL_Base_Name_Other_Phase) --> */
declare enum Base_Name_Other_Phase {
  /** <!-- binding_to(idl, const, XPIDL_Base_Name_Other_Phase_NOT_IN_SHUTDOWN) --> */
  NOT_IN_SHUTDOWN,
}
declare enum Base_Name_Local_Phase { LOCAL_START }
/** <!-- binding_to(idl, class, XPIDL_Base_Name_Web_Phase) --> */
declare enum Base_Name_Web_Phase { WEB_START }
declare global {
  namespace Base_Name {
    type Shutdown_Phase = Base_Name_Shutdown_Phase;
    /** Existing alias documentation. */
    type Other_Phase = Base_Name_Other_Phase;
    type Local_Phase = Base_Name_Local_Phase;
    /** <!-- binding_to(idl, class, WEBIDL_Base_Name_Web_Phase) --> */
    type Web_Phase = Base_Name_Web_Phase;
  }
  /** <!-- binding_to(idl, interface_name, XPIDL_Base_Name) --> */
  interface Base_Name {
    /** <!-- binding_to(idl, attribute, XPIDL_Base_Name_app_version) --> */
    readonly app_version: string;
    /** <!-- binding_to(idl, const, XPIDL_Base_Name_LOAD_FLAGS_NONE) --> */
    readonly LOAD_FLAGS_NONE?: 1;
    /** <!-- binding_to(idl, method, XPIDL_Base_Name_register_chrome) --> */
    register_chrome(entry: number): number;
    /** <!-- binding_to(idl, attribute, XPIDL_Base_Name_no_docs) --> */
    no_docs: number;
  }
  interface Derived extends Base_Name {}
  type Constants<T> = { [K in keyof T]: T[K] extends number | undefined ? T[K] : never };
  const Ci: { Base_Name: Constants<Base_Name> & typeof Base_Name_Shutdown_Phase };
  const derived: Derived;
  type Extract<T, U> = T extends U ? T : never;
  type Callable<T> = T | Extract<T[keyof T], Function>;
  interface Function { apply: unknown; }
  /** <!-- binding_to(idl, interface_name, XPIDL_Callback_Type) --> */
  type Callback_Type = Callable<{
    /** <!-- binding_to(idl, method, XPIDL_Callback_Type_run) --> */
    run(): void;
  }>;
  const callback: Extract<Callback_Type, { run(): void }>;
  /** <!-- binding_to(idl, interface_name, XPIDL_No_Interface_Docs) --> */
  interface No_Interface_Docs {}
  interface WebThing {
    /** <!-- binding_to(idl, attribute, WEBIDL_WebThing_app_version) --> */
    app_version: string;
  }
  const webThing: WebThing;
}
export {};
`;

const script = `
derived.app_version;
derived["app_version"];
const {app_version: version} = derived;
version;
Ci.Base_Name.LOAD_FLAGS_NONE;
Ci.Base_Name.NOT_IN_SHUTDOWN;
Ci.Base_Name.UNDOCUMENTED;
derived.register_chrome(1);
derived["register_chrome"](1);
const { register_chrome } = derived;
register_chrome(1);
derived.no_docs;
/** @type {Base_Name | undefined} */
let app;
/** @type {Callback_Type | undefined} */
let callable;
/** @type {Base_Name.Shutdown_Phase | undefined} */
let phase;
/** @type {Base_Name.Other_Phase | undefined} */
let otherPhase;
/** @type {Base_Name.Local_Phase | undefined} */
let localPhase;
/** @type {Base_Name.Web_Phase | undefined} */
let webPhase;
/** @type {No_Interface_Docs | undefined} */
let undocumented;
callback.run();
webThing.app_version;
/** Local documentation. */
function local() {}
local();
`;

const idlWithTags = idl.replace('/** Method description. */', `/**
   * Method description.
   *
   * \`\`\`text
   * @param example This is literal example text.
   * \`\`\`
   *
   * @param {long} entry Some input.
   *        Continued explanation.
   *
   *        - A supported value.
   *          - A nested case.
   * @param [out] spare The optional output.
   * @return {long}
   *   The result.
   * @see Other API.
   */`);

function writeIdl(checkout, contents = idl) {
  const folder = path.join(checkout, 'xpcom');
  mkdirSync(folder, { recursive: true });
  const idlPath = path.join(folder, 'Base_Name.idl');
  writeFileSync(idlPath, contents);
  return idlPath;
}

function writeFirefoxCheckout(root, description = 'Firefox checkout description.') {
  mkdirSync(path.join(root, 'xpcom', 'idl-parser'), { recursive: true });
  writeFileSync(path.join(root, 'moz.configure'), '');
  writeIdl(root, idl.replace('Attribute description.', description));
}

function fixture(t, { idlSource = idl, typeSource = generated } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'xpidl-fixture-'));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, '.firefox');
  const idlPath = writeIdl(checkout, idlSource);
  const projectDirectory = ts.server.toNormalizedPath(root);
  const file = ts.server.toNormalizedPath(path.join(root, 'probe.js'));
  const types = ts.server.toNormalizedPath(path.join(root, 'lib.gecko.xpcom.d.ts'));
  const sources = { [file]: script, [types]: typeSource };
  const readSource = (name) => sources[ts.server.toNormalizedPath(name)];
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ allowJs: true, checkJs: true, noLib: true }),
    getScriptFileNames: () => Object.keys(sources),
    getScriptVersion: () => '0',
    getScriptSnapshot: (name) => {
      const source = readSource(name);
      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
    getCurrentDirectory: () => projectDirectory,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: (name) => readSource(name) !== undefined,
    readFile: readSource,
  });
  t.onTestFinished(() => service.dispose());

  function plugin(config = {}, sys = ts.sys, directory = projectDirectory) {
    return init({ typescript: { ...ts, sys } }).create({
      languageService: service,
      config,
      project: { getCurrentDirectory: () => ts.server.toNormalizedPath(directory), projectService: { logger: { info() {} } } },
    });
  }

  function hover(ls, snippet, symbol, caseFile = file) {
    const start = sources[caseFile].indexOf(snippet);
    assert.notEqual(start, -1, snippet);
    const offset = snippet.indexOf(symbol);
    assert.notEqual(offset, -1, symbol);
    return ls.getQuickInfoAtPosition(caseFile, start + offset + 1);
  }

  return { root, checkout, idlPath, types, service, hover, plugin };
}

function withSourceLink(comment, destination = 'source/xpcom/Base_Name.idl') {
  return `${comment}\n\n[View XPIDL declaration on Searchfox](<https://searchfox.org/firefox-main/${destination}>)`;
}

test('XPIDL hover resolves inherited members, declared and callable interfaces, and enums', (t) => {
  const { service, plugin, hover, types } = fixture(t);
  const wrapped = plugin();
  const cases = [
    ['derived.app_version;', 'app_version', 'Attribute description.'],
    ['derived["app_version"];', 'app_version', 'Attribute description.'],
    ['version;\nCi.', 'version', 'Attribute description.'],
    ['Ci.Base_Name.LOAD_FLAGS_NONE;', 'LOAD_FLAGS_NONE', 'Constant description.'],
    ['Ci.Base_Name.NOT_IN_SHUTDOWN;', 'NOT_IN_SHUTDOWN', 'Enum member description.'],
    ['declare enum Base_Name_Shutdown_Phase', 'Base_Name_Shutdown_Phase', 'Enum description.', types],
    ['declare enum Base_Name_Other_Phase', 'Base_Name_Other_Phase', 'Other enum description.', types],
    ['NOT_IN_SHUTDOWN,\n}', 'NOT_IN_SHUTDOWN', 'Other enum member description.', types],
    ['LAST_PHASE,\n}', 'LAST_PHASE', 'Final variant description.', types],
    ['@type {Base_Name', 'Base_Name', 'Interface description.'],
    ['@type {Callback_Type', 'Callback_Type', 'Callback interface description.'],
    ['callback.run();', 'run', 'Callback method description.'],
    ['derived.register_chrome(1);', 'register_chrome', 'Method description.'],
    ['derived["register_chrome"](1);', 'register_chrome', 'Method description.'],
    ['register_chrome(1);\nderived.no_docs', 'register_chrome', 'Method description.'],
  ];
  for (const [snippet, symbol, expected, caseFile] of cases) {
    const original = hover(service, snippet, symbol, caseFile);
    const updated = hover(wrapped, snippet, symbol, caseFile);
    assert.match(ts.displayPartsToString(original?.documentation), /XPIDL_/u, snippet);
    assert.equal(ts.displayPartsToString(updated?.documentation), withSourceLink(expected), snippet);
    assert.deepEqual({ ...updated, documentation: original.documentation }, original, snippet);
  }
});

test('formats XPIDL parameter and return tags while preserving multiline text and prose', (t) => {
  const { service, plugin, hover } = fixture(t, { idlSource: idlWithTags });
  const snippet = 'derived.register_chrome(1);';
  const name = 'register_chrome';
  const original = hover(service, snippet, name);
  const { documentation, tags, ...shape } = hover(plugin(), snippet, name);
  assert.deepEqual({ ...shape, documentation: undefined, tags: undefined },
    { ...original, documentation: undefined, tags: undefined });
  assert.equal(ts.displayPartsToString(documentation), withSourceLink([
    'Method description.', '', '```text', '@param example This is literal example text.', '```', '', '@see Other API.',
  ].join('\n')));
  assert.deepEqual(tags.map((tag) => [tag.name, ts.displayPartsToString(tag.text)]), [
    ['param', 'entry `long` Some input.\nContinued explanation.\n\n- A supported value.\n  - A nested case.'],
    ['param', 'spare [out] The optional output.'],
    ['return', '`long` The result.'],
  ]);
});

test('structures punctuated parameter names and combines distinct return descriptions', (t) => {
  const idlSource = idl.replace('/** Method description. */', `/**
     * Method description.
     * @param entry: Input value.
     * @param spare, the optional output.
     * @param x, y Coordinates for the operation.
     * @return The result on success.
     * @returns Zero on failure.
     * @return The result on success.
     */`);
  const typeSource = generated.replace('register_chrome(entry: number): number;',
    'register_chrome(entry: number, spare?: number, x?: number, y?: number): number;');
  const { plugin, hover } = fixture(t, { idlSource, typeSource });
  const updated = hover(plugin(), 'derived.register_chrome(1);', 'register_chrome');

  assert.equal(ts.displayPartsToString(updated.documentation), withSourceLink('Method description.'));
  assert.deepEqual(updated.tags.map((tag) => [tag.name, ts.displayPartsToString(tag.text)]), [
    ['param', 'entry Input value.'],
    ['param', 'spare the optional output.'],
    ['param', 'x Coordinates for the operation.'],
    ['param', 'y Coordinates for the operation.'],
    ['return', 'The result on success.\n\nZero on failure.'],
  ]);
});

test('keeps existing TypeScript tags and skips XPIDL entries that cover the same parameter or return', (t) => {
  const typeSource = generated.replace('/** <!-- binding_to(idl, method, XPIDL_Base_Name_register_chrome) --> */', `/**
     * Existing editor documentation.
     * <!-- binding_to(idl, method, XPIDL_Base_Name_register_chrome) -->
     * @param [entry=1] Existing parameter docs.
     * @returns Existing return docs.
     */`);
  const { service, plugin, hover } = fixture(t, { idlSource: idlWithTags, typeSource });
  const snippet = 'derived.register_chrome(1);';
  const name = 'register_chrome';
  const original = hover(service, snippet, name);
  const updated = hover(plugin(), snippet, name);
  assert.match(ts.displayPartsToString(updated.documentation), /Existing editor documentation\./);
  assert.deepEqual(updated.tags.slice(0, 2), original.tags);
  assert.deepEqual(updated.tags.map((tag) => tag.name), ['param', 'returns', 'param']);
  assert.equal(ts.displayPartsToString(updated.tags[2].text), 'spare [out] The optional output.');
});

test('uses the generated enum marker for public type aliases', (t) => {
  const { service, plugin, hover } = fixture(t);
  const wrapped = plugin();
  for (const [name, expected] of [
    ['Shutdown_Phase', 'Enum description.'],
    ['Other_Phase', 'Existing alias documentation.\n\nOther enum description.'],
  ]) {
    const original = hover(service, `@type {Base_Name.${name}`, name);
    const updated = hover(wrapped, `@type {Base_Name.${name}`, name);
    assert.doesNotMatch(ts.displayPartsToString(original.documentation), /XPIDL_/u);
    assert.equal(ts.displayPartsToString(updated.documentation), withSourceLink(expected));
    assert.deepEqual({ ...updated, documentation: original.documentation }, original);
  }
  for (const name of ['Local_Phase', 'Web_Phase']) {
    const snippet = `@type {Base_Name.${name}`;
    assert.deepEqual(hover(wrapped, snippet, name), hover(service, snippet, name));
  }
});

test('links to undocumented declarations in the resolved source file', (t) => {
  const { checkout, idlPath, service, plugin, hover } = fixture(t);
  const folder = path.join(checkout, 'xpcom', 'with # space');
  mkdirSync(folder);
  renameSync(idlPath, path.join(folder, 'Base_Name.idl'));
  const wrapped = plugin();
  for (const [snippet, symbol] of [
    ['derived.no_docs;', 'no_docs'],
    ['Ci.Base_Name.UNDOCUMENTED;', 'UNDOCUMENTED'],
    ['@type {No_Interface_Docs', 'No_Interface_Docs'],
  ]) {
    const original = hover(service, snippet, symbol);
    const updated = hover(wrapped, snippet, symbol);
    assert.equal(ts.displayPartsToString(updated.documentation),
      withSourceLink(ts.displayPartsToString(original.documentation), 'source/xpcom/with%20%23%20space/Base_Name.idl'));
    assert.deepEqual({ ...updated, documentation: original.documentation }, original);
  }
});

test('pins matching declarations to the indexed revision and falls back when the file changes', (t) => {
  const { checkout, idlPath, plugin, hover, types } = fixture(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', env }).trim();
  git('init', '--quiet', '--object-format=sha1');
  git('-c', 'core.autocrlf=false', 'add', '--', 'xpcom/Base_Name.idl');
  const tree = git('write-tree');
  const revision = git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-m', 'Searchfox fixture');
  const wrapped = plugin({ searchfoxRevision: revision });

  for (const [snippet, symbol, declaration, comment, caseFile] of [
    ['@type {Base_Name', 'Base_Name', 'interface /* comment in the header */ Base_Name', 'Interface description.'],
    ['derived.app_version;', 'app_version', 'ACString app_version;', 'Attribute description.'],
    ['Ci.Base_Name.LOAD_FLAGS_NONE;', 'LOAD_FLAGS_NONE', 'LOAD_FLAGS_NONE = ', 'Constant description.'],
    ['derived.register_chrome(1);', 'register_chrome', 'long register_chrome(', 'Method description.'],
    ['declare enum Base_Name_Shutdown_Phase', 'Base_Name_Shutdown_Phase', 'cenum Shutdown_Phase', 'Enum description.', types],
    ['Ci.Base_Name.NOT_IN_SHUTDOWN;', 'NOT_IN_SHUTDOWN', 'NOT_IN_SHUTDOWN = 0', 'Enum member description.'],
  ]) {
    const line = idl.split('\n').findIndex((text) => text.includes(declaration)) + 1;
    assert.ok(line > 0, declaration);
    const updated = hover(wrapped, snippet, symbol, caseFile);
    assert.equal(ts.displayPartsToString(updated.documentation),
      withSourceLink(comment, `rev/${revision}/xpcom/Base_Name.idl#${line}`));
  }

  writeIdl(checkout, `\n${idl.replace('Method description.', 'Locally edited description.')}`);
  const modifiedTime = new Date(Date.now() + 2000);
  utimesSync(idlPath, modifiedTime, modifiedTime);
  const edited = hover(wrapped, 'derived.register_chrome(1);', 'register_chrome');
  assert.equal(ts.displayPartsToString(edited.documentation), withSourceLink('Locally edited description.'));

  const missing = plugin({ searchfoxRevision: 'f'.repeat(40) });
  const unavailable = hover(missing, 'derived.register_chrome(1);', 'register_chrome');
  assert.equal(ts.displayPartsToString(unavailable.documentation), withSourceLink('Locally edited description.'));
});

test('preserves the generated WebIDL isInstance hover without probing IDL files', (t) => {
  const typeSource = `${generated}
declare const WebThing: {
  /** <!-- binding_to(idl, attribute, WEBIDL_WebThing_isInstance) --> */
  isInstance: IsInstance<WebThing>;
};
type IsInstance<T> = (value: unknown) => value is T;
`;
  const { types, service, plugin, hover } = fixture(t, { typeSource });
  let probes = 0;
  const wrapped = plugin({}, {
    ...ts.sys,
    readFile(file) { probes++; return ts.sys.readFile(file); },
    readDirectory(...args) { probes++; return ts.sys.readDirectory(...args); },
  });
  const original = hover(service, 'isInstance: IsInstance', 'isInstance', types);
  assert.match(ts.displayPartsToString(original.documentation), /WEBIDL_WebThing_isInstance/);
  assert.deepEqual(hover(wrapped, 'isInstance: IsInstance', 'isInstance', types), original);
  assert.equal(probes, 0);
});

test('falls back for missing declarations, WebIDL, JavaScript, missing paths and lookup errors', (t) => {
  const { checkout, service, plugin, hover } = fixture(t);
  writeIdl(checkout, idl.replace('attribute long no_docs;', ''));
  const wrapped = plugin();
  for (const [snippet, symbol] of [
    ['derived.no_docs;', 'no_docs'],
    ['webThing.app_version;', 'app_version'],
    ['local();', 'local'],
  ]) {
    assert.deepEqual(hover(wrapped, snippet, symbol), hover(service, snippet, symbol));
  }
  const original = hover(service, 'derived.app_version;', 'app_version');
  const missing = plugin({ firefoxPath: 'missing' });
  const broken = plugin({}, { ...ts.sys, readDirectory() { throw new Error('unreadable'); } });
  for (const candidate of [missing, broken]) {
    assert.deepEqual(hover(candidate, 'derived.app_version;', 'app_version'), original);
  }
});

test('discovers the nearest Firefox checkout lazily from a nested project', (t) => {
  const { root, service, plugin, hover } = fixture(t);
  const firefox = path.join(root, 'firefox');
  const directory = path.join(firefox, 'toolkit', 'mozapps');
  writeFirefoxCheckout(root, 'Enclosing checkout description.');
  writeFirefoxCheckout(firefox);
  mkdirSync(directory, { recursive: true });
  // An ancestor with just one Firefox marker should not stop the search.
  writeFileSync(path.join(firefox, 'toolkit', 'moz.configure'), '');

  let fileProbes = 0;
  let directoryProbes = 0;
  let idlScans = 0;
  const wrapped = plugin({}, {
    ...ts.sys,
    fileExists(file) { fileProbes++; return ts.sys.fileExists(file); },
    directoryExists(dir) { directoryProbes++; return ts.sys.directoryExists(dir); },
    readDirectory(...args) { idlScans++; return ts.sys.readDirectory(...args); },
  }, directory);
  assert.deepEqual(hover(wrapped, 'local();', 'local'), hover(service, 'local();', 'local'));
  assert.equal(idlScans, 0);

  const snippet = 'derived.app_version;';
  const original = hover(service, snippet, 'app_version');
  const updated = hover(wrapped, snippet, 'app_version');
  assert.equal(ts.displayPartsToString(updated.documentation), withSourceLink('Firefox checkout description.'));
  assert.deepEqual({ ...updated, documentation: original.documentation }, original);
  assert.ok(fileProbes > 0);
  const firstFileProbes = fileProbes;
  const firstDirectoryProbes = directoryProbes;
  assert.deepEqual(hover(wrapped, snippet, 'app_version'), updated);
  assert.equal(fileProbes, firstFileProbes);
  assert.equal(directoryProbes, firstDirectoryProbes + 1);
});

test('a .firefox link added during the session overrides a detected ancestor', (t) => {
  const { root, checkout, plugin, hover } = fixture(t);
  const firefox = path.join(root, 'firefox');
  const directory = path.join(firefox, 'toolkit');
  writeFirefoxCheckout(firefox);
  mkdirSync(directory);
  const wrapped = plugin({}, ts.sys, directory);
  const snippet = 'derived.app_version;';
  const symbol = 'app_version';
  assert.equal(ts.displayPartsToString(hover(wrapped, snippet, symbol).documentation), withSourceLink('Firefox checkout description.'));

  const link = path.join(directory, '.firefox');
  symlinkSync(checkout, link, 'junction');
  assert.equal(ts.displayPartsToString(hover(wrapped, snippet, symbol).documentation), withSourceLink('Attribute description.'));

  unlinkSync(link);
  assert.equal(ts.displayPartsToString(hover(wrapped, snippet, symbol).documentation), withSourceLink('Firefox checkout description.'));
});

test('discovers the Firefox checkout from a symlinked project directory', (t) => {
  const { root, plugin, hover } = fixture(t);
  const firefox = path.join(root, 'firefox');
  const directory = path.join(firefox, 'toolkit');
  const alias = path.join(root, 'toolkit-link');
  writeFirefoxCheckout(firefox);
  mkdirSync(directory);
  symlinkSync(directory, alias, 'junction');

  const wrapped = plugin({}, ts.sys, alias);
  const updated = hover(wrapped, 'derived.app_version;', 'app_version');
  assert.equal(ts.displayPartsToString(updated.documentation), withSourceLink('Firefox checkout description.'));
});

test('prefers an explicit path over .firefox and a project .firefox over source detection', (t) => {
  const { root, service, plugin, hover } = fixture(t);
  writeFirefoxCheckout(root);
  const configuredCheckout = path.join(root, 'chosen-checkout');
  writeIdl(configuredCheckout, idl.replace('Attribute description.', 'Configured checkout description.'));

  const config = { firefoxPath: '' };
  const wrapped = plugin(config);
  const snippet = 'derived.app_version;';
  const symbol = 'app_version';
  assert.equal(ts.displayPartsToString(hover(wrapped, snippet, symbol).documentation), withSourceLink('Attribute description.'));
  for (const configuredPath of ['chosen-checkout', configuredCheckout]) {
    config.firefoxPath = configuredPath;
    assert.equal(ts.displayPartsToString(hover(wrapped, snippet, symbol).documentation), withSourceLink('Configured checkout description.'));
  }
  config.firefoxPath = 'missing';
  assert.deepEqual(hover(wrapped, snippet, symbol), hover(service, snippet, symbol));
});

test('keeps the original hover when no checkout is available and picks up a later .firefox', (t) => {
  const { root, service, plugin, hover } = fixture(t);
  const directory = path.join(root, 'project');
  mkdirSync(directory);
  const wrapped = plugin({}, ts.sys, directory);
  const snippet = 'derived.app_version;';
  const symbol = 'app_version';
  assert.deepEqual(hover(wrapped, snippet, symbol), hover(service, snippet, symbol));

  writeIdl(path.join(directory, '.firefox'));
  assert.equal(ts.displayPartsToString(hover(wrapped, snippet, symbol).documentation), withSourceLink('Attribute description.'));
});

test('indexes preferred filenames once and parses each file once, preserving fallback', (t) => {
  const { checkout, idlPath } = fixture(t);
  let scans = 0;
  let reads = 0;
  const sys = {
    ...ts.sys,
    readDirectory(...args) { scans++; return ts.sys.readDirectory(...args); },
    readFile(file) {
      reads++;
      assert.equal(ts.server.toNormalizedPath(file), ts.server.toNormalizedPath(idlPath));
      return ts.sys.readFile(file);
    },
  };
  const lookup = createIdlLookup(sys, checkout);
  assert.deepEqual([scans, reads], [0, 0]);
  const file = ts.server.toNormalizedPath(idlPath);
  assert.deepEqual(lookup.getDeclaration({ interfaceName: 'Base_Name' }), { file, comment: 'Interface description.' });
  assert.deepEqual(lookup.getDeclaration({ interfaceName: 'Base_Name', enumName: 'Shutdown_Phase' }), { file, comment: 'Enum description.' });
  assert.deepEqual(lookup.getDeclaration({ interfaceName: 'Base_Name', memberName: 'app_version' }), { file, comment: 'Attribute description.' });
  assert.deepEqual([scans, reads], [1, 1]);
  // Callback_Type lives in Base_Name.idl, so its lookup needs the full index.
  assert.deepEqual(lookup.getDeclaration({ interfaceName: 'Callback_Type' }), { file, comment: 'Callback interface description.' });
  assert.equal(lookup.getDeclaration({ interfaceName: 'Forward_Only' }), undefined);
  assert.deepEqual([scans, reads], [2, 2]);
});
