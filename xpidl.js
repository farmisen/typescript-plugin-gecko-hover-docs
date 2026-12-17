// Treat native C++ blocks, comments and quoted strings as single tokens in both passes.
const OPAQUE = String.raw`%\{[\s\S]*?%\}|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"`;
const INTERFACE = new RegExp(`${OPAQUE}|\\binterface\\s+(\\w+)\\s*(?::\\s*\\w+\\s*)?\\{`, 'g');
const MEMBER_TOKEN = new RegExp(`${OPAQUE}|\\w+|[{}()[\\];]`, 'g');
const NON_METHODS = new Set(['attribute', 'readonly', 'const', 'cenum']);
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

/** @param {string} source @param {number} start */
function readMethods(source, start) {
  /** @type {Map<string, string>} */
  const methods = new Map();
  /** @type {string[]} */
  let declaration = [];
  let comment = '';
  let brackets = 0;
  let braces = 0;

  for (const [token] of source.slice(start).matchAll(MEMBER_TOKEN)) {
    if (token === '[') brackets++;
    if (token === ']') {
      brackets--;
      continue;
    }
    if (brackets) continue;

    if (token === '{') braces++;
    if (token === '}') {
      if (braces === 0) break;
      braces--;
      continue;
    }
    if (braces) continue;

    if (token === ';') {
      const method = declaration[declaration.indexOf('(') - 1];
      if (comment && method && !NON_METHODS.has(declaration[0])) {
        methods.set(method, cleanComment(comment));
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

  return methods;
}

/** @param {Pick<import('typescript').System, 'directoryExists' | 'readDirectory' | 'readFile'>} sys @param {string} root */
function createIdlLookup(sys, root) {
  /** @type {Map<string, string[]> | undefined} */
  let filesByName;
  /** @type {Map<string, string> | undefined} */
  let interfaceFiles;
  /** @type {Map<string, Map<string, Map<string, string>>>} */
  const parsedFiles = new Map();

  /** @param {string} file */
  function getParsedFile(file) {
    const cached = parsedFiles.get(file);
    if (cached) return cached;

    const source = sys.readFile(file);
    if (source === undefined) return;
    const interfaces = new Map();
    for (const match of source.matchAll(INTERFACE)) {
      if (match[1]) interfaces.set(match[1], readMethods(source, match.index + match[0].length));
    }
    parsedFiles.set(file, interfaces);
    return interfaces;
  }

  return {
    root,
    /** @param {string} interfaceName @param {string} memberName */
    getMethodComment(interfaceName, memberName) {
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
        const methods = getParsedFile(file)?.get(interfaceName);
        if (methods) return methods.get(memberName);
      }

      if (!interfaceFiles) {
        const files = new Map();
        for (const file of sys.readDirectory(root, ['.idl'], EXCLUDED_DIRECTORIES, ['**/*.idl'])) {
          const source = sys.readFile(file);
          if (source === undefined) continue;
          for (const [, name] of source.matchAll(INTERFACE)) {
            if (name && !files.has(name)) files.set(name, file);
          }
        }
        interfaceFiles = files;
      }

      const file = interfaceFiles.get(interfaceName);
      if (!file) return;
      return getParsedFile(file)?.get(interfaceName)?.get(memberName);
    },
  };
}

module.exports = { createIdlLookup };
