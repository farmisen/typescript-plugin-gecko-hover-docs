/** @typedef {'method' | 'attribute' | 'const'} MemberKind */
/** @typedef {{ interfaceName: string, member?: { name: string, kind: MemberKind, isStatic: boolean } }} WebIdlTarget */
/** @typedef {{ exposed?: string[], chromeOnly: boolean, secureContext: boolean, prefs: string[] }} Availability */
/** @typedef {{ name: string, partial: boolean, availability: Availability, members: Map<string, Availability[]> }} Definition */

const STRING = String.raw`"(?:\\[\s\S]|[^"\\])*"`;
const COMMENTS_OR_STRINGS = new RegExp(String.raw`${STRING}|/\*[\s\S]*?\*/|//[^\r\n]*`, 'g');
const ATTRIBUTES = String.raw`\[(?:${STRING}|[^\]"])*\]`;
const TOKEN = new RegExp(String.raw`${ATTRIBUTES}|${STRING}|[a-zA-Z_][\w-]*|[{}();=,:]`, 'g');
const DEFINITION_KIND = String.raw`(?:interface(?:\s+mixin)?|namespace)`;
const HEADER = new RegExp(String.raw`^(partial )?${DEFINITION_KIND} (\w+)(?: : \w+)?$`);
const INDEX_TOKEN = new RegExp(String.raw`${ATTRIBUTES}|${STRING}|\b${DEFINITION_KIND}\s+(\w+)\s*(?=:|\{)`, 'g');

/** @param {string} source */
function stripComments(source) {
  return source.replace(COMMENTS_OR_STRINGS, (token) => token.startsWith('/') ? ' ' : token);
}

/** @param {string} attributes */
function* splitAttributes(attributes) {
  let depth = 0;
  let start = 0;
  for (const { 0: token, index } of attributes.matchAll(new RegExp(String.raw`${STRING}|[(),]`, 'g'))) {
    if (token === '(') depth++;
    else if (token === ')') depth--;
    else if (token === ',' && depth === 0) {
      yield attributes.slice(start, index).trim();
      start = index + 1;
    }
  }
  yield attributes.slice(start).trim();
}

/** @param {string} [token] @returns {Availability} */
function readAvailability(token) {
  /** @type {Availability} */
  const availability = { chromeOnly: false, secureContext: false, prefs: [] };
  if (!token?.startsWith('[')) return availability;
  for (const attribute of splitAttributes(token.slice(1, -1))) {
    if (attribute === 'ChromeOnly') availability.chromeOnly = true;
    if (attribute === 'SecureContext') availability.secureContext = true;
    const exposed = attribute.match(/^Exposed\s*=\s*(\*|\w+|\(\s*\w+(?:\s*,\s*\w+)*\s*\))$/);
    if (exposed) availability.exposed = exposed[1].replace(/[()]/g, '').split(',').map((name) => name.trim());
    const pref = attribute.match(/^Pref\s*=\s*"([\w.-]+)"$/);
    if (pref) availability.prefs.push(pref[1]);
  }
  return availability;
}

/** @param {MemberKind} kind @param {string} name @param {boolean} isStatic */
function memberKey(kind, name, isStatic) {
  return `${kind}:${kind !== 'const' && isStatic}:${name}`;
}

/** @param {string[]} statement */
function getOperationName(statement) {
  if (statement.at(-1) !== ')') return;
  let depth = 0;
  // Start at the argument list so parentheses in a union return type are skipped.
  for (let index = statement.length - 1; index >= 2; index--) {
    const token = statement[index];
    if (token === ')') depth++;
    else if (token === '(') {
      depth--;
      if (depth === 0) return statement[index - 1];
    }
  }
}

/** @param {IterableIterator<RegExpExecArray>} tokens */
function readMembers(tokens) {
  /** @type {Map<string, Availability[]>} */
  const members = new Map();
  /** @type {string[]} */
  let statement = [];
  let depth = 0;
  for (const [token] of tokens) {
    if (token === '}' && depth === 0) return members;
    if (token === '{') depth++;
    if (token === '}') depth--;
    if (token !== ';' || depth !== 0) {
      statement.push(token);
      continue;
    }

    const attributes = statement[0]?.startsWith('[') ? statement.shift() : undefined;
    const isStatic = statement[0] === 'static';
    /** @type {MemberKind} */
    let kind;
    let name;
    if (statement[0] === 'const') {
      kind = 'const';
      name = statement[statement.indexOf('=') - 1];
    } else if (statement.includes('attribute')) {
      kind = 'attribute';
      name = statement.at(-1);
    } else {
      kind = 'method';
      name = getOperationName(statement);
    }
    if (name && /^\w/.test(name)) {
      const key = memberKey(kind, name, isStatic);
      const availability = readAvailability(attributes);
      const overloads = members.get(key);
      if (overloads) overloads.push(availability);
      else members.set(key, [availability]);
    }
    statement = [];
  }
}

/** @param {string} source */
function readDefinitions(source) {
  /** @type {Definition[]} */
  const definitions = [];
  const tokens = stripComments(source).matchAll(TOKEN);
  /** @type {string[]} */
  let header = [];
  for (const [token] of tokens) {
    if (token === '{') {
      const attributes = header[0]?.startsWith('[') ? header.shift() : undefined;
      const match = header.join(' ').match(HEADER);
      const members = readMembers(tokens);
      if (match && members) {
        definitions.push({ name: match[2], partial: Boolean(match[1]), availability: readAvailability(attributes), members });
      }
      header = [];
    } else if (token === ';') {
      header = [];
    } else {
      header.push(token);
    }
  }
  return definitions;
}

/** @param {Availability} parent @param {Availability} child @returns {Availability} */
function inheritAvailability(parent, child) {
  return {
    exposed: child.exposed ?? parent.exposed,
    chromeOnly: parent.chromeOnly || child.chromeOnly,
    secureContext: parent.secureContext || child.secureContext,
    prefs: [...new Set([...parent.prefs, ...child.prefs])],
  };
}

/** @param {Definition[]} definitions @param {WebIdlTarget} target */
function resolveAvailability(definitions, { interfaceName, member }) {
  const matching = definitions.filter((definition) => definition.name === interfaceName);
  const primary = matching.find((definition) => !definition.partial);
  if (!primary) return;
  if (!member) return primary.availability;

  const key = memberKey(member.kind, member.name, member.isStatic);
  const candidates = matching.flatMap((definition) => {
    const container = inheritAvailability(primary.availability, definition.availability);
    return (definition.members.get(key) ?? []).map((availability) => inheritAvailability(container, availability));
  });
  const first = candidates[0];
  if (!first) return;
  const exposed = first.exposed;
  return {
    exposed: exposed && candidates.every((item) =>
      item.chromeOnly === first.chromeOnly && item.exposed?.length === exposed.length &&
      exposed.every((global) => item.exposed?.includes(global)),
    ) ? exposed : undefined,
    chromeOnly: candidates.every((item) => item.chromeOnly),
    secureContext: candidates.every((item) => item.secureContext),
    prefs: first.prefs.filter((pref) => candidates.every((item) => item.prefs.includes(pref))),
  };
}

/** @param {Pick<import('typescript').System, 'readDirectory' | 'readFile'>} sys @param {string} root */
function createWebIdlLookup(sys, root) {
  const directories = [`${root}/dom/webidl`, `${root}/dom/chrome-webidl`];
  /** @type {Map<string, Definition[]>} */
  const parsedFiles = new Map();
  /** @type {Map<string, Set<string>> | undefined} */
  let index;

  /** @param {string} file */
  function getDefinitions(file) {
    const cached = parsedFiles.get(file);
    if (cached) return cached;
    const source = sys.readFile(file);
    const definitions = source === undefined ? [] : readDefinitions(source);
    parsedFiles.set(file, definitions);
    return definitions;
  }

  /** @param {string} file */
  function* definitionNames(file) {
    const cached = parsedFiles.get(file);
    if (cached) {
      for (const { name } of cached) yield name;
      return;
    }
    const source = sys.readFile(file);
    if (source === undefined) return;
    for (const [, name] of stripComments(source).matchAll(INDEX_TOKEN)) {
      if (name) yield name;
    }
  }

  return {
    root,
    /** @param {WebIdlTarget} target */
    getAvailability(target) {
      for (const directory of directories) {
        const definitions = getDefinitions(`${directory}/${target.interfaceName}.webidl`);
        const availability = resolveAvailability(definitions, target);
        if (availability) return availability;
      }

      if (!index) {
        /** @type {Map<string, Set<string>>} */
        const byName = new Map();
        for (const directory of directories) {
          for (const file of sys.readDirectory(directory, ['.webidl'])) {
            for (const name of definitionNames(file)) {
              const group = byName.get(name);
              if (group) group.add(file);
              else byName.set(name, new Set([file]));
            }
          }
        }
        index = byName;
      }
      const candidates = [...(index.get(target.interfaceName) ?? [])];
      return resolveAvailability(candidates.flatMap(getDefinitions), target);
    },
  };
}

module.exports = { createWebIdlLookup };
