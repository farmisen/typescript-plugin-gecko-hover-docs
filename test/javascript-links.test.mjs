import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { test } from 'vitest';
import init from '../index.js';

const sourcePath = 'browser/widgets.sys.mjs';
const contents = '/** Find a widget. */\nexport function getWidget() {}\n';

function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'gecko-js-links-')));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const firefox = path.join(root, 'firefox');
  const caller = path.join(root, 'caller');
  mkdirSync(path.join(firefox, 'browser'), { recursive: true });
  mkdirSync(path.join(firefox, 'xpcom', 'idl-parser'), { recursive: true });
  mkdirSync(caller);
  writeFileSync(path.join(firefox, 'moz.configure'), '');
  writeFileSync(path.join(firefox, sourcePath), contents);
  const linked = path.join(caller, '.firefox');
  symlinkSync(firefox, linked, 'junction');
  const declaration = path.join(linked, sourcePath);
  const local = path.join(caller, 'local.js');
  writeFileSync(local, 'function getWidget() {}\n');

  const original = {
    kind: ts.ScriptElementKind.functionElement,
    kindModifiers: '',
    textSpan: { start: 0, length: 9 },
    displayParts: [{ kind: 'text', text: 'function getWidget(): void' }],
    documentation: [{ kind: 'text', text: 'Find a widget.' }],
  };
  let source = ts.createSourceFile(declaration, contents, ts.ScriptTarget.ESNext);
  let definitions = [{ fileName: declaration, textSpan: { start: contents.indexOf('getWidget'), length: 9 } }];
  const service = {
    getQuickInfoAtPosition: () => original,
    getDefinitionAtPosition: () => definitions,
    getProgram: () => ({ getSourceFile: (file) => file === declaration ? source : undefined }),
  };
  return {
    firefox, caller, local, original, declaration,
    setDefinitions(replacement) { definitions = replacement; },
    setSource(text) { source = ts.createSourceFile(declaration, text, ts.ScriptTarget.ESNext); },
    plugin(config = {}) {
      return init({ typescript: ts }).create({
        languageService: service,
        config,
        project: { getCurrentDirectory: () => caller, projectService: { logger: { info() {} } } },
      });
    },
  };
}

function withLink(original, destination) {
  return {
    ...original,
    documentation: [...original.documentation, {
      kind: 'text', text: `\n\n[View JavaScript declaration on Searchfox](<https://searchfox.org/firefox-main/${destination}>)`,
    }],
  };
}

test('links JavaScript through the checkout symlink and rejects local or ambiguous declarations', (t) => {
  const { firefox, caller, local, original, declaration, plugin, setDefinitions } = fixture(t);
  const service = plugin();
  const hover = () => service.getQuickInfoAtPosition(local, 0);
  assert.deepEqual(hover(), withLink(original, `source/${sourcePath}`));

  const escape = path.join(firefox, 'browser', 'outside.js');
  symlinkSync(local, escape);
  const target = { fileName: declaration, textSpan: { start: 0, length: 9 } };
  for (const definitions of [
    [{ ...target, fileName: local }],
    [{ ...target, fileName: escape }],
    [target, { ...target, fileName: local }],
    [{ ...target, unverified: true }],
  ]) {
    setDefinitions(definitions);
    assert.equal(hover(), original);
  }

  setDefinitions([{ ...target, fileName: local }]);
  assert.equal(plugin({ firefoxPath: caller }).getQuickInfoAtPosition(local, 0), original);
});

test('preserves the hover for an unsaved declaration under a symlink to the caller', (t) => {
  const { firefox, caller, local, original, plugin, setDefinitions } = fixture(t);
  const linkedCaller = path.join(firefox, 'browser', 'caller');
  symlinkSync(caller, linkedCaller, 'junction');
  setDefinitions([{ fileName: path.join(linkedCaller, 'unsaved.js'), textSpan: { start: 0, length: 9 } }]);

  assert.equal(plugin().getQuickInfoAtPosition(local, 0), original);
});

test('preserves hovers in Firefox object directories and links ordinary JavaScript source', (t) => {
  const { firefox, local, original, plugin, setDefinitions } = fixture(t);
  const service = plugin();
  for (const directory of ['obj', 'obj-debug', 'objdir']) {
    const generated = path.join(firefox, directory, 'dist', 'widgets.js');
    mkdirSync(path.dirname(generated), { recursive: true });
    writeFileSync(generated, contents);
    setDefinitions([{ fileName: generated, textSpan: { start: 0, length: 9 } }]);

    assert.equal(service.getQuickInfoAtPosition(local, 0), original, directory);
  }

  const source = path.join(firefox, 'objects.js');
  writeFileSync(source, contents);
  setDefinitions([{ fileName: source, textSpan: { start: 0, length: 9 } }]);

  assert.deepEqual(service.getQuickInfoAtPosition(local, 0), withLink(original, 'source/objects.js'));
});

test('pins a verified JavaScript line and falls back when the source snapshot changes', (t) => {
  const { declaration, firefox, local, original, plugin, setDefinitions, setSource } = fixture(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', ['-C', firefox, ...args], { encoding: 'utf8', env }).trim();
  git('init', '--quiet', '--object-format=sha1');
  git('-c', 'core.autocrlf=false', 'add', '--', sourcePath);
  const tree = git('write-tree');
  const revision = git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-m', 'JavaScript source fixture');
  const service = plugin({ searchfoxRevision: revision });
  const hover = () => service.getQuickInfoAtPosition(local, 0);
  assert.deepEqual(hover(), withLink(original, `rev/${revision}/${sourcePath}#2`));
  assert.deepEqual(hover(), withLink(original, `rev/${revision}/${sourcePath}#2`));

  const target = { fileName: declaration, textSpan: { start: contents.indexOf('getWidget'), length: 9 } };
  setDefinitions([target, { ...target, textSpan: { start: 0, length: 1 } }]);
  assert.deepEqual(hover(), withLink(original, `source/${sourcePath}`));

  setDefinitions([target]);
  setSource(contents.replace('Find a widget.', 'Find the current widget.'));
  assert.deepEqual(hover(), withLink(original, `source/${sourcePath}`));
});

function returnedMemberFixture(t, firefoxSource, callerSource) {
  const { firefox, caller } = fixture(t);
  const file = path.join(caller, 'consumer.mjs');
  writeFileSync(path.join(firefox, sourcePath), firefoxSource);
  writeFileSync(file, callerSource);
  const service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCurrentDirectory: () => caller,
    getCompilationSettings: () => ({ allowJs: true, module: ts.ModuleKind.NodeNext }),
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptFileNames: () => [file],
    getScriptVersion: () => '0',
    getScriptSnapshot(fileName) {
      const text = ts.sys.readFile(fileName);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
  });
  t.onTestFinished(() => service.dispose());
  const wrapped = init({ typescript: ts }).create({
    languageService: service,
    config: {},
    project: { getCurrentDirectory: () => caller, projectService: { logger: { info() {} } } },
  });
  const link = `[View JavaScript declaration on Searchfox](<https://searchfox.org/firefox-main/source/${sourcePath}>)`;
  return {
    link,
    hover(snippet, member) {
      const start = callerSource.indexOf(snippet);
      assert.ok(start >= 0, snippet);
      const position = start + snippet.indexOf(member);
      const baseline = service.getQuickInfoAtPosition(file, position);
      const enhanced = wrapped.getQuickInfoAtPosition(file, position);
      assert.ok(baseline, snippet);
      assert.ok(enhanced, snippet);
      assert.deepEqual({ ...enhanced, documentation: baseline.documentation }, baseline, snippet);
      return { baseline, enhanced };
    },
  };
}

test('uses the resolved Firefox call to document only the matching returned member', (t) => {
  const firefoxSource = `
/**
 * Get a widget with these members:
 * - forWindow(win): Obtain a wrapper
 *   for a single window.
 * - titled: The parent description.
 * - duplicate: One description.
 * - duplicate: Another description.
 * - legacy: Use the newer member.
 * @returns A wrapper, including:
 * - count: The number of windows.
 */
export function getWidget() {
  return {
    forWindow(win) { return win; },
    /** The member's own documentation. */
    titled: true,
    duplicate: true,
    /** @deprecated Use forWindow instead. */
    legacy: true,
    count: 1,
    unlisted: true,
  };
}
`;
  const callerSource = `
import { getWidget } from '../firefox/browser/widgets.sys.mjs';
const widget = getWidget();
const alias = widget;
alias?.forWindow(0);
(getWidget()).forWindow(1);
widget.titled;
widget.duplicate;
widget.legacy;
widget["count"];
widget.unlisted;
/**
 * Return a widget from the calling project.
 * - forWindow(win): A description outside Firefox.
 */
function localWidget() { return getWidget(); }
localWidget().forWindow(2);
const ambiguous = Math.random() ? widget : localWidget();
ambiguous.forWindow(3);
let mutable = getWidget();
mutable = localWidget();
mutable.forWindow(4);
/** @type {typeof getWidget} */
const typedLocalWidget = localWidget;
typedLocalWidget().forWindow(5);
const chooseWidget = Math.random() ? getWidget : localWidget;
chooseWidget().forWindow(6);
const getFirefoxWidget = getWidget;
getFirefoxWidget().forWindow(7);
`;
  const { hover, link } = returnedMemberFixture(t, firefoxSource, callerSource);
  for (const [snippet, member, prose] of [
    ['alias?.forWindow(0)', 'forWindow', 'Obtain a wrapper\nfor a single window.'],
    ['(getWidget()).forWindow(1)', 'forWindow', 'Obtain a wrapper\nfor a single window.'],
    ['widget.titled', 'titled', "The member's own documentation."],
    ['widget.duplicate', 'duplicate', ''],
    ['widget.legacy', 'legacy', ''],
    ['widget["count"]', 'count', 'The number of windows.'],
    ['widget.unlisted', 'unlisted', ''],
    ['localWidget().forWindow(2)', 'forWindow', ''],
    ['ambiguous.forWindow(3)', 'forWindow', ''],
    ['mutable.forWindow(4)', 'forWindow', ''],
    ['typedLocalWidget().forWindow(5)', 'forWindow', ''],
    ['chooseWidget().forWindow(6)', 'forWindow', ''],
    ['getFirefoxWidget().forWindow(7)', 'forWindow', 'Obtain a wrapper\nfor a single window.'],
  ]) {
    const { enhanced } = hover(snippet, member);
    assert.equal(ts.displayPartsToString(enhanced.documentation), [prose, link].filter(Boolean).join('\n\n'), snippet);
  }
});

test('checks a factory method against the receiver value when an annotation supplies its type', (t) => {
  const { hover, link } = returnedMemberFixture(t, `
export class Widget { forWindow(win) { return win; } }
export const ui = {
  /**
   * - forWindow(win): Firefox factory documentation.
   */
  getWidget() { return new Widget(); },
};
`, `
import { ui, Widget } from '../firefox/browser/widgets.sys.mjs';
const firefoxUI = ui;
/** @type {typeof ui} */
const localUI = { ...ui, getWidget() { return new Widget(); } };
firefoxUI.getWidget().forWindow(1);
localUI.getWidget().forWindow(2);
localUI["getWidget"]().forWindow(3);
`);
  const { enhanced } = hover('firefoxUI.getWidget().forWindow(1)', 'forWindow');
  assert.equal(ts.displayPartsToString(enhanced.documentation), `Firefox factory documentation.\n\n${link}`);
  for (const call of ['localUI.getWidget().forWindow(2)', 'localUI["getWidget"]().forWindow(3)']) {
    assert.equal(ts.displayPartsToString(hover(call, 'forWindow').enhanced.documentation), link, call);
  }
});

test('reads named Markdown list items outside fences and keeps their continuation paragraphs', (t) => {
  const { hover, link } = returnedMemberFixture(t, `
class Widget { forWindow(win) { return win; } }
/**
 * ~~~md
 * - forWindow(win): An unrelated example.
 * ~~~
 * - forWindow(win): Obtain a single-window wrapper.
 *
 *   Throws if the window is closed.
 *  - sibling: A different entry.
 */
export function documented() { return new Widget(); }
/**
 * \`\`\`md
 * - forWindow(win): An unrelated example.
 * \`\`\`
 */
export function exampleOnly() { return new Widget(); }
`, `
import { documented, exampleOnly } from '../firefox/browser/widgets.sys.mjs';
documented().forWindow(1);
exampleOnly().forWindow(2);
`);
  const { enhanced } = hover('documented().forWindow(1)', 'forWindow');
  assert.equal(ts.displayPartsToString(enhanced.documentation),
    `Obtain a single-window wrapper.\n\nThrows if the window is closed.\n\n${link}`);
  assert.equal(ts.displayPartsToString(hover('exampleOnly().forWindow(2)', 'forWindow').enhanced.documentation), link);
});

test('keeps TypeScript display parts and their targets for inline JSDoc links', (t) => {
  const { hover, link } = returnedMemberFixture(t, `
export class Widget { forWindow(win) { return win; } }
/**
 * - forWindow(win): See {@link Widget | the wrapper class} for details.
 */
export function getWidget() { return new Widget(); }
`, `
import { getWidget } from '../firefox/browser/widgets.sys.mjs';
getWidget().forWindow(1);
`);
  const call = 'getWidget().forWindow(1)';
  const { baseline } = hover(call, 'getWidget');
  const nativeLink = baseline.documentation.filter(({ kind }) => kind.startsWith('link'));
  assert.ok(nativeLink.some((part) => part.kind === 'linkName' && part.target));
  const { enhanced } = hover(call, 'forWindow');
  assert.deepEqual(enhanced.documentation.filter(({ kind }) => kind.startsWith('link')), nativeLink);
  assert.match(ts.displayPartsToString(enhanced.documentation), /for details\./);
  assert.ok(ts.displayPartsToString(enhanced.documentation).endsWith(link));
});
