/** @typedef {{ interfaceName: string, enumName?: string, memberName?: string }} IdlTarget */
/** @typedef {{ comment: string, offset: number }} IdlDeclaration */
/** @typedef {IdlDeclaration & { variants: Map<string, IdlDeclaration> }} IdlEnum */
/** @typedef {IdlDeclaration & { members: Map<string, IdlDeclaration>, enums: Map<string, IdlEnum> }} IdlInterface */
/** @typedef {{ interfaces: Map<string, IdlInterface>, lineBreaks?: number[], modifiedTime?: number }} ParsedIdlFile */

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
        yield { name, comment, offset: match.index, start: match.index + token.length };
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

/** @param {IterableIterator<RegExpExecArray>} tokens @param {number} start */
function readVariants(tokens, start) {
  /** @type {Map<string, IdlDeclaration>} */
  const variants = new Map();
  let comment = '';
  let hasName = false;
  for (const match of tokens) {
    const [token] = match;
    if (token === '}') break;
    if (token === ',') {
      hasName = false;
      comment = '';
    } else if (!hasName && token.startsWith('/**')) {
      comment = token;
    } else if (!hasName && /^\w/.test(token)) {
      hasName = true;
      variants.set(token, { comment: cleanComment(comment), offset: start + match.index });
    }
  }
  return variants;
}

/** @param {string} source @param {number} start */
function readMembers(source, start) {
  /** @type {Map<string, IdlDeclaration>} */
  const members = new Map();
  /** @type {Map<string, IdlEnum>} */
  const enums = new Map();
  /** @type {RegExpExecArray[]} */
  let declaration = [];
  let comment = '';
  let brackets = 0;
  const tokens = source.slice(start).matchAll(MEMBER_TOKEN);

  for (const match of tokens) {
    const [token] = match;
    if (token === '[') brackets++;
    if (token === ']') {
      brackets--;
      continue;
    }
    if (brackets) continue;

    if (token === '}') break;
    const first = declaration[0]?.[0];
    const enumName = declaration[1];
    if (token === '{' && first === 'cenum' && enumName) {
      enums.set(enumName[0], {
        comment: cleanComment(comment), offset: start + enumName.index, variants: readVariants(tokens, start),
      });
      continue;
    }

    if (token === ';') {
      let name;
      if (first === 'attribute' || first === 'readonly') name = declaration.at(-1);
      else if (first === 'const') name = declaration[declaration.findIndex(([text]) => text === '=') - 1];
      else if (first !== 'cenum') name = declaration[declaration.findIndex(([text]) => text === '(') - 1];
      if (name) members.set(name[0], { comment: cleanComment(comment), offset: start + name.index });
      declaration = [];
      comment = '';
    } else if (token.startsWith('/**') && declaration.length === 0) {
      comment = token;
    } else if (token.startsWith('%{')) {
      comment = '';
    } else if (!token.startsWith('/')) {
      declaration.push(match);
    }
  }

  return { members, enums };
}

/** @param {IdlInterface} iface @param {IdlTarget} target */
function getInterfaceDeclaration(iface, { enumName, memberName }) {
  if (enumName) {
    const enumeration = iface.enums.get(enumName);
    return memberName ? enumeration?.variants.get(memberName) : enumeration;
  }
  return memberName ? iface.members.get(memberName) : iface;
}

/**
 * @param {Pick<import('typescript').System, 'directoryExists' | 'readDirectory' | 'readFile' | 'getModifiedTime'>} sys
 * @param {string} root
 * @param {(file: string, source: string) => boolean} [matchesSource]
 */
function createIdlLookup(sys, root, matchesSource) {
  /** @type {Map<string, string[]> | undefined} */
  let filesByName;
  /** @type {Map<string, string> | undefined} */
  let interfaceFiles;
  /** @type {Map<string, ParsedIdlFile>} */
  const parsedFiles = new Map();

  /** @param {string} file */
  function getParsedFile(file) {
    const modifiedTime = matchesSource ? sys.getModifiedTime?.(file)?.getTime() : undefined;
    const cached = parsedFiles.get(file);
    if (cached && cached.modifiedTime === modifiedTime) return cached;

    const source = sys.readFile(file);
    if (source === undefined) {
      parsedFiles.delete(file);
      return;
    }
    /** @type {Map<string, IdlInterface>} */
    const interfaces = new Map();
    for (const { name, comment, offset, start } of interfaceHeaders(source)) {
      interfaces.set(name, { comment: cleanComment(comment), offset, ...readMembers(source, start) });
    }
    const lineBreaks = matchesSource?.(file, source)
      ? Array.from(source.matchAll(/\r\n|[\r\n]/g), ({ index }) => index)
      : undefined;
    const parsed = { interfaces, modifiedTime, lineBreaks };
    parsedFiles.set(file, parsed);
    return parsed;
  }

  return {
    root,
    /** @param {IdlTarget} target */
    getDeclaration(target) {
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
      let file;
      let parsed;
      for (const candidate of filesByName.get(interfaceName) ?? []) {
        const candidateFile = getParsedFile(candidate);
        if (candidateFile?.interfaces.has(interfaceName)) {
          file = candidate;
          parsed = candidateFile;
          break;
        }
      }
      if (!file) {
        if (!interfaceFiles) {
          const files = new Map();
          for (const candidate of sys.readDirectory(root, ['.idl'], EXCLUDED_DIRECTORIES, ['**/*.idl'])) {
            const source = sys.readFile(candidate);
            if (source === undefined) continue;
            for (const { name } of interfaceHeaders(source)) {
              if (!files.has(name)) files.set(name, candidate);
            }
          }
          interfaceFiles = files;
        }
        file = interfaceFiles.get(interfaceName);
        if (!file) return;
        parsed = getParsedFile(file);
      }

      const iface = parsed?.interfaces.get(interfaceName);
      if (!iface) return;
      const declaration = getInterfaceDeclaration(iface, target);
      if (!declaration) return;
      const { comment, offset } = declaration;
      const lineBreaks = parsed?.lineBreaks;
      if (!lineBreaks) return { file, comment };
      const nextBreak = lineBreaks.findIndex((lineBreak) => lineBreak >= offset);
      return { file, comment, line: nextBreak === -1 ? lineBreaks.length + 1 : nextBreak + 1 };
    },
  };
}

module.exports = { createIdlLookup };
