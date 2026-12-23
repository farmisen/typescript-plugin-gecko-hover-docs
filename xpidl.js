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
const PARAMETER_NAME = /^(?:\[[^\]\s]+\]|[a-z_$][\w$.]*)(?=\s|[,:]|$)/i;
const EXCLUDED_DIRECTORIES = ['**/.git', '**/.hg', '**/node_modules', '**/obj*'];
// Most XPCOM interfaces have a matching filename in one of these source trees.
const PREFERRED_GLOBS = [
  '*.idl', 'toolkit/**/*.idl', 'xpcom/**/*.idl', 'dom/**/*.idl',
  'netwerk/**/*.idl', 'widget/**/*.idl', 'docshell/**/*.idl',
];

/** @param {string} comment */
function cleanComment(comment) {
  return comment.slice(3, -2).replace(/^[ \t]*\* ?/gm, '').trim();
}

/** @param {string} body */
function deindentTagBody(body) {
  const [first, ...continuation] = body.trimEnd().split(/\r?\n/);
  const margins = continuation.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length);
  const indentation = margins.length ? Math.min(...margins) : 0;
  return [first, ...continuation.map((line) => line.slice(indentation))].join('\n').trim();
}

/**
 * @param {string} name
 * @param {string} text
 * @param {readonly string[]} parameterNames
 * @returns {import('typescript').JSDocTagInfo[] | undefined}
 */
function parseHoverTag(name, text, parameterNames) {
  if (name !== 'param' && name !== 'return' && name !== 'returns') return;
  let body = deindentTagBody(text);
  const type = body.match(/^\{([^}\r\n]+)\}(?=\s|$)/);
  if (type) body = body.slice(type[0].length).trimStart();
  const typeLabel = type ? `\`${type[1]}\`` : '';

  if (name !== 'param') {
    const description = [typeLabel, body].filter(Boolean).join(' ');
    if (description) return [{ name, text: [{ text: description, kind: 'text' }] }];
    return;
  }

  const direction = body.match(/^\[(?:in|out|inout)\]\s+(?=\S)/i);
  if (direction) body = body.slice(direction[0].length);
  const parameter = body.match(PARAMETER_NAME)?.[0];
  if (!parameter) return;
  const parameters = [parameter];
  body = body.slice(parameter.length).trimStart();
  // A comma may introduce another parameter or separate the name from its prose.
  while (body.startsWith(',')) {
    body = body.slice(1).trimStart();
    const next = body.match(PARAMETER_NAME)?.[0];
    if (!next || !parameterNames.includes(next) || parameters.includes(next)) break;
    parameters.push(next);
    body = body.slice(next.length).trimStart();
  }
  const description = [typeLabel, direction?.[0].trim(), body.replace(/^:/, '').trimStart()].filter(Boolean).join(' ');
  return parameters.map((parameterName) => {
    const parts = [{ text: parameterName, kind: 'parameterName' }];
    if (description) parts.push({ text: ' ', kind: 'space' }, { text: description, kind: 'text' });
    return { name, text: parts };
  });
}

/** @param {string} source @param {readonly string[]} [parameterNames] */
function splitHoverDocumentation(source, parameterNames = []) {
  const blocks = [];
  let fence;
  for (const match of source.matchAll(/^[ \t]*(?:(`{3,}|~{3,})([^\r\n]*)|@([a-z][\w-]*)(?=[ \t\r\n]|$)[ \t]*)/gim)) {
    const [, delimiter, rest, name] = match;
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence) && !rest.trim()) fence = undefined;
    } else if (!fence) {
      blocks.push({ start: match.index, body: match.index + match[0].length, name });
    }
  }

  let comment = source.slice(0, blocks[0]?.start ?? source.length);
  /** @type {import('typescript').JSDocTagInfo[]} */
  const tags = [];
  /** @type {import('typescript').JSDocTagInfo | undefined} */
  let returnTag;
  const returnDescriptions = new Set();
  for (const [index, block] of blocks.entries()) {
    const end = blocks[index + 1]?.start ?? source.length;
    const parsed = parseHoverTag(block.name, source.slice(block.body, end), parameterNames);
    if (!parsed) {
      comment += source.slice(block.start, end);
    } else if (block.name === 'param') {
      tags.push(...parsed);
    } else {
      if (!returnTag) {
        returnTag = parsed[0];
        tags.push(returnTag);
      }
      const description = parsed[0].text?.[0]?.text;
      if (description) returnDescriptions.add(description);
    }
  }
  if (returnTag) returnTag.text = [{ text: [...returnDescriptions].join('\n\n'), kind: 'text' }];
  // Keep legacy prose formatting while preserving indentation inside structured tags.
  const prose = comment.trim().replace(/(^|\r?\n)[ \t]{4,}(?=(?:[-+*]|\d+[.)])[ \t])/g, '$1');
  return { comment: prose, tags };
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

module.exports = { createIdlLookup, splitHoverDocumentation };
