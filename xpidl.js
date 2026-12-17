/** @typedef {{ interfaceName: string, enumName?: string, memberName?: string }} IdlTarget */
/** @typedef {{ comment: string, variants: Map<string, string> }} IdlEnum */
/** @typedef {{ comment: string, members: Map<string, string>, enums: Map<string, IdlEnum> }} IdlInterface */

// Treat native C++ blocks, directives, comments and quoted strings as single tokens.
const BLOCK_COMMENT = String.raw`\/\*(?:[^*]|\*(?!\/))*\*\/`;
const LINE_COMMENT = String.raw`\/\/[^\r\n]*`;
const OPAQUE = String.raw`%\{[\s\S]*?%\}|#[^\r\n]*|${BLOCK_COMMENT}|${LINE_COMMENT}|"(?:\\[\s\S]|[^"\\])*"`;
const GAP = String.raw`(?:\s|${BLOCK_COMMENT}|${LINE_COMMENT})`;
const HEADER_TOKEN = new RegExp(
  String.raw`${OPAQUE}|\binterface${GAP}+(\w+)${GAP}*(?::${GAP}*\w+${GAP}*)?\{|[{};]`, 'g',
);
const MEMBER_TOKEN = new RegExp(`${OPAQUE}|\\w+|[{}()[\\];,=]`, 'g');
const EXCLUDED_DIRECTORIES = ['**/.git', '**/.hg', '**/node_modules', '**/obj*'];
// Most XPCOM interfaces have a matching filename in one of these source trees.
const PREFERRED_GLOBS = [
  '*.idl', 'toolkit/**/*.idl', 'xpcom/**/*.idl', 'dom/**/*.idl',
  'netwerk/**/*.idl', 'widget/**/*.idl', 'docshell/**/*.idl',
];

/** @param {string} comment */
function cleanComment(comment) {
  const text = comment.slice(3, -2).replace(/^[ \t]*\* ?/gm, '').trim();
  // Keep adjacent parameter descriptions separate and render aligned lists as Markdown lists.
  return text
    .replace(/([^\r\n])(\r?\n)(?=@param[ \t])/g, '$1$2$2')
    .replace(/(^|\r?\n)[ \t]{4,}(?=(?:[-+*]|\d+[.)])[ \t])/g, '$1');
}

/** @param {string} source */
function* interfaceHeaders(source) {
  let depth = 0;
  let comment = '';
  for (const match of source.matchAll(HEADER_TOKEN)) {
    const [token, name] = match;
    if (name || token === '{') {
      if (name && depth === 0) {
        yield { name, comment, start: match.index + token.length };
        comment = '';
      }
      depth++;
    } else if (token === '}') {
      depth--;
    } else if (depth === 0) {
      if (token.startsWith('/**')) comment = token;
      else if (token === ';' || token.startsWith('%{') || token.startsWith('#')) comment = '';
    }
  }
}

/** @param {IterableIterator<RegExpMatchArray>} tokens */
function readVariants(tokens) {
  /** @type {Map<string, string>} */
  const variants = new Map();
  let comment = '';
  let hasName = false;
  for (const [token] of tokens) {
    if (token === '}') break;
    if (token === ',') {
      hasName = false;
      comment = '';
    } else if (!hasName && token.startsWith('/**')) {
      comment = token;
    } else if (!hasName && /^\w/.test(token)) {
      hasName = true;
      if (comment) variants.set(token, cleanComment(comment));
    }
  }
  return variants;
}

/** @param {string} source @param {number} start */
function readMembers(source, start) {
  /** @type {Map<string, string>} */
  const members = new Map();
  /** @type {Map<string, IdlEnum>} */
  const enums = new Map();
  /** @type {string[]} */
  let declaration = [];
  let comment = '';
  let brackets = 0;
  const tokens = source.slice(start).matchAll(MEMBER_TOKEN);

  for (const [token] of tokens) {
    if (token === '[') brackets++;
    if (token === ']') {
      brackets--;
      continue;
    }
    if (brackets) continue;

    if (token === '}') break;
    if (token === '{' && declaration[0] === 'cenum' && declaration[1]) {
      enums.set(declaration[1], { comment: cleanComment(comment), variants: readVariants(tokens) });
      continue;
    }

    if (token === ';') {
      if (comment) {
        const [first] = declaration;
        let name;
        if (first === 'attribute' || first === 'readonly') name = declaration.at(-1);
        else if (first === 'const') name = declaration[declaration.indexOf('=') - 1];
        else if (first !== 'cenum') name = declaration[declaration.indexOf('(') - 1];
        if (name) members.set(name, cleanComment(comment));
      }
      declaration = [];
      comment = '';
    } else if (token.startsWith('/**') && declaration.length === 0) {
      comment = token;
    } else if (token.startsWith('%{')) {
      comment = '';
    } else if (!token.startsWith('/')) {
      declaration.push(token);
    }
  }

  return { members, enums };
}

/** @param {IdlInterface} iface @param {IdlTarget} target */
function getInterfaceComment(iface, { enumName, memberName }) {
  if (enumName) {
    const enumeration = iface.enums.get(enumName);
    return memberName ? enumeration?.variants.get(memberName) : enumeration?.comment;
  }
  return memberName ? iface.members.get(memberName) : iface.comment;
}

/** @param {Pick<import('typescript').System, 'directoryExists' | 'readDirectory' | 'readFile'>} sys @param {string} root */
function createIdlLookup(sys, root) {
  /** @type {Map<string, string[]> | undefined} */
  let filesByName;
  /** @type {Map<string, string> | undefined} */
  let interfaceFiles;
  /** @type {Map<string, Map<string, IdlInterface>>} */
  const parsedFiles = new Map();

  /** @param {string} file */
  function getParsedFile(file) {
    const cached = parsedFiles.get(file);
    if (cached) return cached;

    const source = sys.readFile(file);
    if (source === undefined) return;
    /** @type {Map<string, IdlInterface>} */
    const interfaces = new Map();
    for (const { name, comment, start } of interfaceHeaders(source)) {
      interfaces.set(name, { comment: cleanComment(comment), ...readMembers(source, start) });
    }
    parsedFiles.set(file, interfaces);
    return interfaces;
  }

  return {
    root,
    /** @param {IdlTarget} target */
    getComment(target) {
      const { interfaceName } = target;
      if (!filesByName) {
        if (!sys.directoryExists(root)) return;
        /** @type {Map<string, string[]>} */
        const names = new Map();
        for (const file of sys.readDirectory(root, ['.idl'], EXCLUDED_DIRECTORIES, PREFERRED_GLOBS)) {
          const name = file.slice(file.lastIndexOf('/') + 1, -4);
          const group = names.get(name);
          if (group) group.push(file);
          else names.set(name, [file]);
        }
        filesByName = names;
      }
      for (const file of filesByName.get(interfaceName) ?? []) {
        const iface = getParsedFile(file)?.get(interfaceName);
        if (iface) return getInterfaceComment(iface, target);
      }

      if (!interfaceFiles) {
        const files = new Map();
        for (const file of sys.readDirectory(root, ['.idl'], EXCLUDED_DIRECTORIES, ['**/*.idl'])) {
          const source = sys.readFile(file);
          if (source === undefined) continue;
          for (const { name } of interfaceHeaders(source)) {
            if (!files.has(name)) files.set(name, file);
          }
        }
        interfaceFiles = files;
      }

      const file = interfaceFiles.get(interfaceName);
      if (!file) return;
      const iface = getParsedFile(file)?.get(interfaceName);
      if (iface) return getInterfaceComment(iface, target);
    },
  };
}

module.exports = { createIdlLookup };
