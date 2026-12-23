import assert from 'node:assert/strict';
import { test } from 'vitest';
import webidl from '../webidl.js';

function fixture(sources) {
  const root = '/firefox';
  const reads = [];
  const scans = [];
  const lookup = webidl.createWebIdlLookup({
    readFile(file) {
      reads.push(file);
      return sources[file.slice(root.length + 1)];
    },
    readDirectory(directory) {
      scans.push(directory);
      return Object.keys(sources).map((name) => `${root}/${name}`).filter((file) => file.startsWith(`${directory}/`));
    },
  }, root);
  return { lookup, reads, scans };
}

test('reads interface and static member availability from matching filenames', () => {
  const { lookup, reads, scans } = fixture({
    'dom/webidl/Clipboard.webidl': `
      // [Pref="unrelated"] interface Clipboard { };
      [SecureContext, Exposed=Window, NamedConstructor=Example(DOMString label)]
      interface Clipboard : EventTarget {
        [NewObject] Promise<DOMString> readText();
        (DOMString or undefined) readValue((DOMString or long) index);
      };`,
    'dom/webidl/Notification.webidl': `
      [Exposed=(Window,Worker)] interface Notification : EventTarget {
        [Pref="dom.webnotifications.actions.enabled"]
        static readonly attribute unsigned long maxActions;
      };`,
  });
  const clipboard = { interfaceName: 'Clipboard', member: { name: 'readText', kind: 'method', isStatic: false } };
  assert.deepEqual(lookup.getAvailability(clipboard), { exposed: ['Window'], chromeOnly: false, secureContext: true, prefs: [] });
  assert.deepEqual(lookup.getAvailability(clipboard), { exposed: ['Window'], chromeOnly: false, secureContext: true, prefs: [] });
  assert.deepEqual(lookup.getAvailability({
    interfaceName: 'Clipboard', member: { name: 'readValue', kind: 'method', isStatic: false },
  }), { exposed: ['Window'], chromeOnly: false, secureContext: true, prefs: [] });
  assert.deepEqual(lookup.getAvailability({
    interfaceName: 'Notification', member: { name: 'maxActions', kind: 'attribute', isStatic: true },
  }), { exposed: ['Window', 'Worker'], chromeOnly: false, secureContext: false, prefs: ['dom.webnotifications.actions.enabled'] });
  assert.deepEqual(reads, ['/firefox/dom/webidl/Clipboard.webidl', '/firefox/dom/webidl/Notification.webidl']);
  assert.deepEqual(scans, []);
});

test('indexes headers and parses only candidate files for partial interfaces', () => {
  const { lookup, scans, reads } = fixture({
    'dom/webidl/Widget.webidl': `
      [Exposed=(Window,Worker), Pref="dom.widget.enabled"] interface Widget { };
      interface Other { };`,
    'dom/webidl/Unrelated.webidl': `
      /* partial interface Widget { }; */
      [Func="interface Widget {", Exposed=Window] interface Unrelated { };`,
    'dom/chrome-webidl/WidgetExtras.webidl': `
      [Exposed=Window, SecureContext] partial interface Widget {
        [Pref="dom.widget.feature.enabled"]
        void activate(DOMString name);
        void activate(long id);
        [Pref="dom.widget.limit.enabled", Func="literals:[Pref=ignored],()"]
        attribute unsigned long limit;
        [ChromeOnly] attribute unsigned long privilegedLimit;
      };`,
  });
  assert.deepEqual(lookup.getAvailability({
    interfaceName: 'Widget', member: { name: 'activate', kind: 'method', isStatic: false },
  }), { exposed: ['Window'], chromeOnly: false, secureContext: true, prefs: ['dom.widget.enabled'] });
  assert.deepEqual(lookup.getAvailability({
    interfaceName: 'Widget', member: { name: 'limit', kind: 'attribute', isStatic: false },
  }), { exposed: ['Window'], chromeOnly: false, secureContext: true, prefs: ['dom.widget.enabled', 'dom.widget.limit.enabled'] });
  assert.deepEqual(lookup.getAvailability({
    interfaceName: 'Widget', member: { name: 'privilegedLimit', kind: 'attribute', isStatic: false },
  }), { exposed: ['Window'], chromeOnly: true, secureContext: true, prefs: ['dom.widget.enabled'] });
  assert.equal(lookup.getAvailability({
    interfaceName: 'Widget', member: { name: 'missing', kind: 'attribute', isStatic: false },
  }), undefined);
  assert.deepEqual(scans, ['/firefox/dom/webidl', '/firefox/dom/chrome-webidl']);
  assert.deepEqual(reads, [
    '/firefox/dom/webidl/Widget.webidl',
    '/firefox/dom/chrome-webidl/Widget.webidl',
    '/firefox/dom/webidl/Unrelated.webidl',
    '/firefox/dom/chrome-webidl/WidgetExtras.webidl',
    '/firefox/dom/chrome-webidl/WidgetExtras.webidl',
  ]);
  assert.deepEqual(lookup.getAvailability({ interfaceName: 'Unrelated' }),
    { exposed: ['Window'], chromeOnly: false, secureContext: false, prefs: [] });
  assert.equal(reads.at(-1), '/firefox/dom/webidl/Unrelated.webidl');
  assert.equal(reads.length, 6);
});
