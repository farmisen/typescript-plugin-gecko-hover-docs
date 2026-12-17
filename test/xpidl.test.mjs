import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'xpidl-4-fixture-'));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, '.firefox');
  const folder = path.join(checkout, 'xpcom');
  mkdirSync(folder, { recursive: true });
  const idlPath = path.join(folder, 'Base_Name.idl');
  writeFileSync(idlPath, idl);
  const projectDirectory = ts.server.toNormalizedPath(root);
  const file = ts.server.toNormalizedPath(path.join(root, 'probe.js'));
  const types = ts.server.toNormalizedPath(path.join(root, 'lib.gecko.xpcom.d.ts'));
  const sources = { [file]: script, [types]: generated };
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

  function plugin(config = {}, sys = ts.sys) {
    return init({ typescript: { ...ts, sys } }).create({
      languageService: service,
      config,
      project: { getCurrentDirectory: () => projectDirectory, projectService: { logger: { info() {} } } },
    });
  }

  function hover(ls, snippet, symbol, caseFile = file) {
    const start = sources[caseFile].indexOf(snippet);
    assert.notEqual(start, -1, snippet);
    const offset = snippet.indexOf(symbol);
    assert.notEqual(offset, -1, symbol);
    return ls.getQuickInfoAtPosition(caseFile, start + offset + 1);
  }

  return { checkout, idlPath, types, service, hover, plugin };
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
    assert.equal(ts.displayPartsToString(updated?.documentation), expected, snippet);
    assert.deepEqual({ ...updated, documentation: original.documentation }, original, snippet);
  }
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
    assert.equal(ts.displayPartsToString(updated.documentation), expected);
    assert.deepEqual({ ...updated, documentation: original.documentation }, original);
  }
  for (const name of ['Local_Phase', 'Web_Phase']) {
    const snippet = `@type {Base_Name.${name}`;
    assert.deepEqual(hover(wrapped, snippet, name), hover(service, snippet, name));
  }
});

test('falls back for missing comments, WebIDL, JavaScript, missing paths and lookup errors', (t) => {
  const { service, plugin, hover } = fixture(t);
  const wrapped = plugin();
  for (const [snippet, symbol] of [
    ['derived.no_docs;', 'no_docs'],
    ['Ci.Base_Name.UNDOCUMENTED;', 'UNDOCUMENTED'],
    ['@type {No_Interface_Docs', 'No_Interface_Docs'],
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
  assert.equal(lookup.getComment({ interfaceName: 'Base_Name' }), 'Interface description.');
  assert.equal(lookup.getComment({ interfaceName: 'Base_Name', enumName: 'Shutdown_Phase' }), 'Enum description.');
  assert.equal(lookup.getComment({ interfaceName: 'Base_Name', memberName: 'app_version' }), 'Attribute description.');
  assert.deepEqual([scans, reads], [1, 1]);
  // Callback_Type lives in Base_Name.idl, so its lookup needs the full index.
  assert.equal(lookup.getComment({ interfaceName: 'Callback_Type' }), 'Callback interface description.');
  assert.equal(lookup.getComment({ interfaceName: 'Forward_Only' }), undefined);
  assert.deepEqual([scans, reads], [2, 2]);
});
