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
