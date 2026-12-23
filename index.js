const { execFileSync } = require('node:child_process');
const { env } = require('node:process');
const { createWebIdlLookup } = require('./webidl');
const { createIdlLookup, splitHoverDocumentation } = require('./xpidl');

const IDL_MARKER = /<!--\s*binding_to\(idl,/;
const XPIDL_MARKER = /<!--\s*binding_to\(idl,\s*(interface_name|method|attribute|const|class),\s*XPIDL_(\w+)\)\s*-->/;
const WEBIDL_MARKER = /<!--\s*binding_to\(idl,\s*(class|method|attribute|const),\s*WEBIDL_(\w+)\)\s*-->/g;
const JAVASCRIPT_SOURCE = /\.(?:[cm]?js|jsx)$/i;

/** @param {import('./webidl').Availability} availability */
function describeAvailability({ exposed, chromeOnly, secureContext, prefs }) {
  const details = [];
  if (exposed?.length) {
    const globals = exposed.includes('*') ? 'all globals' : exposed.map((name) => `\`${name}\``).join(', ');
    details.push(`Exposed on ${globals}${chromeOnly ? ' in privileged Firefox code' : ''}`);
  } else if (chromeOnly) {
    details.push('Available only to privileged Firefox code');
  }
  if (secureContext) details.push('Requires a secure context');
  if (prefs.length) {
    const names = prefs.map((pref) => `\`${pref}\``).join(', ');
    details.push(`Requires Firefox ${prefs.length === 1 ? 'preference' : 'preferences'} ${names}`);
  }
  return details;
}

/** @param {import('typescript').JSDocTagInfo} tag */
function getHoverTagKey({ name, text }) {
  if (name === 'return' || name === 'returns') return 'returns';
  if (name === 'param') {
    const parameter = text?.find((part) => part.kind === 'parameterName')?.text ??
      text?.map((part) => part.text).join('').trim().match(/^\S+/)?.[0];
    if (parameter) return `param:${parameter.replace(/^\[([^=\]]+)(?:=[^\]]*)?\]$/, '$1')}`;
  }
}

/** @param {string} root @param {string} file */
function getRelativeSourcePath(root, file) {
  const prefix = root.replaceAll('\\', '/').replace(/\/+$/, '') + '/';
  const filePath = file.replaceAll('\\', '/');
  if (!filePath.startsWith(prefix)) return;

  const segments = filePath.slice(prefix.length).split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return;

  return segments.join('/');
}

/** @param {import('typescript').SymbolDisplayPart[]} parts @param {number} start @param {number} end */
function sliceDisplayParts(parts, start, end) {
  const selected = [];
  let offset = 0;
  for (const part of parts) {
    const next = offset + part.text.length;
    if (offset >= end) break;
    if (next > start) {
      const text = part.text.slice(Math.max(0, start - offset), end - offset);
      if (text) selected.push(text === part.text ? part : { ...part, text });
    }
    offset = next;
  }
  return selected;
}

/**
 * @param {import('typescript').SymbolDisplayPart[]} parts
 * @param {{ text: string, offset: number }[]} lines
 * @param {number} index
 * @param {RegExpExecArray} entry
 */
function readMemberEntry(parts, lines, index, entry) {
  const { text, offset } = lines[index];
  const description = sliceDisplayParts(parts, offset + text.length - entry[3].length, offset + text.length);
  let last = index;
  let indent = Infinity;
  for (let next = index + 1; next < lines.length; next++) {
    const leading = lines[next].text.search(/\S/);
    if (leading < 0) continue;
    if (leading < entry[1].length) break;
    indent = Math.min(indent, leading);
    last = next;
  }
  for (const line of lines.slice(index + 1, last + 1)) {
    if (description.length) description.push({ kind: 'text', text: '\n' });
    if (line.text.trim()) {
      description.push(...sliceDisplayParts(parts, line.offset + indent, line.offset + line.text.length));
    }
  }
  return description;
}

/** @param {(import('typescript').SymbolDisplayPart[] | undefined)[]} sections @param {string} member */
function getMemberDescription(sections, member) {
  /** @type {import('typescript').SymbolDisplayPart[] | undefined} */
  let description = undefined;
  for (const parts of sections) {
    if (!parts?.length) continue;
    const text = parts.map((part) => part.text).join('');
    const lines = Array.from(text.matchAll(/[^\n]*(?:\n|$)/g), (line) => ({
      text: line[0].replace(/\r?\n$/, ''), offset: line.index,
    }));
    let fence;
    for (const [index, line] of lines.entries()) {
      const marker = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line.text);
      if (fence) {
        if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
        continue;
      }
      if (marker) {
        fence = marker[1];
        continue;
      }
      const entry = /^([ \t]*[-*+][ \t]+)`?([^`:\s()]+)(?:\([^)]*\))?`?[ \t]*:[ \t]*(.*)$/.exec(line.text);
      if (entry?.[2] !== member) continue;
      if (description !== undefined) return;
      description = readMemberEntry(parts, lines, index, entry);
    }
  }
  return description?.length ? description : undefined;
}

/** @param {string} root @param {string} revision @param {string} file @param {string} source */
function matchesRevision(root, revision, file, source) {
  const relativePath = getRelativeSourcePath(root, file);
  if (!relativePath) return false;

  try {
    const committed = execFileSync('git', [
      '--no-lazy-fetch', '--no-replace-objects', '-C', root, 'cat-file', 'blob', `${revision}^{commit}:${relativePath}`,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 250, killSignal: 'SIGKILL', windowsHide: true });
    return committed.replaceAll('\r\n', '\n') === source.replaceAll('\r\n', '\n');
  } catch {
    return false;
  }
}

/**
 * @param {string} root
 * @param {string} file
 * @param {string} [revision]
 * @param {number} [line]
 * @param {'XPIDL' | 'JavaScript'} [kind]
 */
function getSourceLink(root, file, revision, line, kind = 'XPIDL') {
  const path = getRelativeSourcePath(root, file);
  if (!path) return;

  const sourcePath = path.split('/').map(encodeURIComponent).join('/');
  const destination = revision && line ? `rev/${revision}/${sourcePath}#${line}` : `source/${sourcePath}`;
  return `[View ${kind} declaration on Searchfox](<https://searchfox.org/firefox-main/${destination}>)`;
}

/**
 * @param {Pick<import('typescript').System, 'directoryExists' | 'fileExists'>} sys
 * @param {string} directory
 */
function isFirefoxRoot(sys, directory) {
  return sys.fileExists(`${directory}/moz.configure`) && sys.directoryExists(`${directory}/xpcom/idl-parser`);
}

/**
 * @param {Pick<import('typescript').System, 'resolvePath' | 'realpath' | 'directoryExists' | 'fileExists'>} sys
 * @param {string} projectDirectory
 */
function findFirefoxRoot(sys, projectDirectory) {
  const absolutePath = sys.resolvePath(projectDirectory);
  let directory = sys.realpath?.(absolutePath) ?? absolutePath;
  while (true) {
    if (isFirefoxRoot(sys, directory)) return directory;
    const parent = sys.resolvePath(`${directory}/..`);
    if (parent === directory) return null;
    directory = parent;
  }
}

/** @type {import('typescript').server.PluginModuleFactory} */
function init({ typescript }) {
  /** @type {WeakMap<import('typescript').SourceFile, Map<string, { interfaceName: string, enumName: string }>>} */
  const enumOwners = new WeakMap();

  /** @param {import('typescript').Node} node */
  function getGeneratedEnumAlias(node) {
    if (!typescript.isTypeAliasDeclaration(node) || !typescript.isTypeReferenceNode(node.type) ||
        !typescript.isIdentifier(node.type.typeName) || !typescript.isModuleBlock(node.parent) ||
        !typescript.isIdentifier(node.parent.parent.name)) return;

    // Gecko emits `namespace Interface { type Enum = Interface_Enum; }`.
    const interfaceName = node.parent.parent.name.text;
    const enumName = node.name.text;
    const typeName = node.type.typeName;
    if (`${interfaceName}_${enumName}` === typeName.text) return { interfaceName, enumName, typeName };
  }

  /** @param {import('typescript').EnumDeclaration} declaration */
  function getEnumOwner(declaration) {
    const sourceFile = declaration.getSourceFile();
    let owners = enumOwners.get(sourceFile);
    if (!owners) {
      /** @type {Map<string, { interfaceName: string, enumName: string }>} */
      const aliases = new Map();

      /** @param {import('typescript').Node} node */
      function visit(node) {
        if (typescript.isModuleBlock(node)) {
          for (const statement of node.statements) {
            const alias = getGeneratedEnumAlias(statement);
            if (!alias) continue;
            const { interfaceName, enumName, typeName } = alias;
            aliases.set(typeName.text, { interfaceName, enumName });
          }
        }
        if (typescript.isSourceFile(node) || typescript.isModuleDeclaration(node) || typescript.isModuleBlock(node)) {
          typescript.forEachChild(node, visit);
        }
      }

      visit(sourceFile);
      enumOwners.set(sourceFile, aliases);
      owners = aliases;
    }
    return owners.get(declaration.name.text);
  }

  /** @param {import('typescript').Node} node */
  function getInterfaceName(node) {
    if (typescript.isInterfaceDeclaration(node)) return node.name.text;
    if (typescript.isTypeAliasDeclaration(node) && typescript.isTypeReferenceNode(node.type) &&
        typescript.isIdentifier(node.type.typeName) && node.type.typeName.text === 'Callable') return node.name.text;
  }

  /** @param {import('typescript').Declaration} declaration @param {string} kind @returns {import('./xpidl').IdlTarget | undefined} */
  function getTarget(declaration, kind) {
    if (kind === 'interface_name') {
      const interfaceName = getInterfaceName(declaration);
      if (interfaceName) return { interfaceName };
    } else if (kind === 'class' && typescript.isEnumDeclaration(declaration)) {
      return getEnumOwner(declaration);
    } else if (kind === 'const' && typescript.isEnumMember(declaration) && typescript.isIdentifier(declaration.name)) {
      const owner = getEnumOwner(declaration.parent);
      if (owner) return { ...owner, memberName: declaration.name.text };
    } else if ((kind === 'method' && typescript.isMethodSignature(declaration)) ||
        ((kind === 'attribute' || kind === 'const') && typescript.isPropertySignature(declaration))) {
      const parent = declaration.parent;
      const owner = typescript.isTypeLiteralNode(parent) && typescript.isTypeReferenceNode(parent.parent)
        ? parent.parent.parent
        : parent;
      const interfaceName = getInterfaceName(owner);
      if (interfaceName && typescript.isIdentifier(declaration.name)) {
        return { interfaceName, memberName: declaration.name.text };
      }
    }
  }

  /** @param {import('typescript').TypeChecker} checker @param {import('typescript').Node} name */
  function getReferencedSymbol(checker, name) {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol && (symbol.flags & typescript.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
  }

  /**
   * @param {import('typescript').SourceFile} sourceFile
   * @param {number} position
   * @param {import('typescript').Node} [node]
   * @returns {import('typescript').Identifier | import('typescript').StringLiteralLike | undefined}
   */
  function nameAtPosition(sourceFile, position, node = sourceFile) {
    if (position < node.pos || position > node.end) return;
    if ((typescript.isIdentifier(node) || typescript.isStringLiteralLike(node)) &&
        position >= node.getStart(sourceFile)) return node;
    for (const child of node.getChildren(sourceFile)) {
      const name = nameAtPosition(sourceFile, position, child);
      if (name) return name;
    }
  }

  /** @param {import('typescript').TypeChecker} checker @param {import('typescript').Expression} expression */
  function followLocalConstAliases(checker, expression) {
    while (true) {
      if (typescript.isParenthesizedExpression(expression)) {
        expression = expression.expression;
        continue;
      }
      if (!typescript.isIdentifier(expression)) return expression;
      const declarations = checker.getSymbolAtLocation(expression)?.getDeclarations();
      if (declarations?.length !== 1 || !typescript.isVariableDeclaration(declarations[0])) return expression;
      const declaration = declarations[0];
      const initializer = declaration.initializer;
      if (!typescript.isVariableDeclarationList(declaration.parent) ||
          !(declaration.parent.flags & typescript.NodeFlags.Const) || !initializer ||
          initializer.getSourceFile() !== expression.getSourceFile() || initializer.end > expression.pos) return expression;
      expression = initializer;
    }
  }

  /** @param {import('typescript').TypeChecker} checker @param {import('typescript').Expression} callee */
  function getCalleeDeclarations(checker, callee) {
    if (!typescript.isPropertyAccessExpression(callee) && !typescript.isElementAccessExpression(callee)) {
      return getReferencedSymbol(checker, callee)?.getDeclarations();
    }
    const name = typescript.isPropertyAccessExpression(callee) ? callee.name : callee.argumentExpression;
    if (!typescript.isIdentifier(name) && !typescript.isStringLiteralLike(name)) return;
    if (typescript.isElementAccessExpression(callee) && !typescript.isStringLiteralLike(name)) return;

    // The receiver's declared type can hide a replacement method in its initializer.
    const receiver = followLocalConstAliases(checker, callee.expression);
    const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
    return checker.getPropertyOfType(type, name.text)?.getDeclarations();
  }

  /** @param {import('typescript').TypeChecker} checker @param {import('typescript').Node} name */
  function resolveEnumAlias(checker, name) {
    const symbol = getReferencedSymbol(checker, name);
    for (const declaration of symbol?.getDeclarations() ?? []) {
      const alias = getGeneratedEnumAlias(declaration);
      if (!alias) continue;

      const enumeration = checker.getSymbolAtLocation(alias.typeName);
      if (!enumeration?.getDeclarations()?.some((node) =>
        typescript.isEnumDeclaration(node) && node.getSourceFile() === declaration.getSourceFile(),
      )) continue;

      const hasMarker = enumeration.getDocumentationComment(checker).some((part) => {
        const marker = part.text.match(XPIDL_MARKER);
        return marker?.[1] === 'class' && marker[2] === alias.typeName.text;
      });
      if (hasMarker) return { interfaceName: alias.interfaceName, enumName: alias.enumName };
    }
  }

  /**
   * @param {import('typescript').TypeChecker} checker
   * @param {import('typescript').Identifier | import('typescript').StringLiteralLike} name
   */
  function getBindingDeclarations(checker, name) {
    const symbol = getReferencedSymbol(checker, name);
    let declarations = symbol?.getDeclarations() ?? [];
    const bindingElement = declarations.find(typescript.isBindingElement);
    if (bindingElement && typescript.isObjectBindingPattern(bindingElement.parent)) {
      const propertyName = bindingElement.propertyName ?? bindingElement.name;
      let key;
      if (typescript.isComputedPropertyName(propertyName)) {
        const keyType = checker.getTypeAtLocation(propertyName.expression);
        if (keyType.isStringLiteral()) key = keyType.value;
      } else if (typescript.isIdentifier(propertyName) || typescript.isStringLiteralLike(propertyName)) {
        key = propertyName.text;
      }
      if (key !== undefined) {
        const sourceType = checker.getTypeAtLocation(bindingElement.parent);
        declarations = checker.getPropertyOfType(sourceType, key)?.getDeclarations() ?? [];
      }
    } else if (typescript.isIdentifier(name) && typescript.isShorthandPropertyAssignment(name.parent)) {
      declarations = checker.getPropertySymbolOfDestructuringAssignment(name)?.getDeclarations() ?? declarations;
    }
    return declarations;
  }

  /**
   * @param {import('typescript').TypeChecker} checker
   * @param {import('typescript').Identifier | import('typescript').StringLiteralLike} name
   * @param {string} kind
   * @param {string} binding
   */
  function resolveBinding(checker, name, kind, binding) {
    for (const declaration of getBindingDeclarations(checker, name)) {
      const target = getTarget(declaration, kind);
      if (target && [target.interfaceName, target.enumName, target.memberName].filter(Boolean).join('_') === binding) {
        const parameterNames = typescript.isMethodSignature(declaration)
          ? declaration.parameters.flatMap(({ name }) => typescript.isIdentifier(name) ? [name.text] : [])
          : [];
        return { target, parameterNames };
      }
    }
  }

  /**
   * @param {import('typescript').Declaration} declaration
   * @param {string} kind
   * @param {string} binding
   * @returns {import('./webidl').WebIdlTarget | undefined}
   */
  function getWebIdlTarget(declaration, kind, binding) {
    if (!declaration.getSourceFile().isDeclarationFile) return;
    if (kind === 'class') {
      if ((typescript.isInterfaceDeclaration(declaration) || typescript.isVariableDeclaration(declaration) ||
          typescript.isModuleDeclaration(declaration)) && typescript.isIdentifier(declaration.name) &&
          declaration.name.text === binding) return { interfaceName: binding };
      return;
    }
    if (kind === 'method') {
      if (!typescript.isMethodSignature(declaration) && !typescript.isFunctionDeclaration(declaration)) return;
    } else if (kind === 'attribute' || kind === 'const') {
      if (!typescript.isPropertySignature(declaration) && !typescript.isVariableDeclaration(declaration)) return;
    } else {
      return;
    }

    const name = declaration.name;
    if (!name || (!typescript.isIdentifier(name) && !typescript.isStringLiteralLike(name))) return;
    const scope = typescript.isVariableDeclaration(declaration) ? declaration.parent.parent.parent : declaration.parent;
    let interfaceName;
    let isStatic = false;
    if (typescript.isInterfaceDeclaration(scope)) {
      interfaceName = scope.name.text;
    } else if (typescript.isTypeLiteralNode(scope) && typescript.isVariableDeclaration(scope.parent) &&
        typescript.isIdentifier(scope.parent.name)) {
      // Gecko's TypeScript generator adds these helpers without a WebIDL declaration.
      if (name.text === 'isInstance' && typescript.isPropertySignature(declaration) &&
          declaration.type && typescript.isTypeReferenceNode(declaration.type) &&
          typescript.isIdentifier(declaration.type.typeName) && declaration.type.typeName.text === 'IsInstance') return;
      interfaceName = scope.parent.name.text;
      isStatic = true;
    } else if (typescript.isModuleBlock(scope) && typescript.isIdentifier(scope.parent.name)) {
      interfaceName = scope.parent.name.text;
    } else if (typescript.isSourceFile(scope) && binding.endsWith(`_${name.text}`)) {
      // Global DOM declarations have no TypeScript owner. The symbol provides the member suffix.
      interfaceName = binding.slice(0, -name.text.length - 1);
    }
    if (interfaceName && `${interfaceName}_${name.text}` === binding) {
      return { interfaceName, member: { name: name.text, kind, isStatic } };
    }
  }

  return {
    create(info) {
      info.project.projectService.logger.info(
        `[typescript-plugin-gecko-hover-docs] Activated with TypeScript ${typescript.version}`,
      );
      const service = info.languageService;
      const { sys } = typescript;
      const configuredRevision = info.config?.searchfoxRevision ?? env.GECKO_IDL_DOCS_SEARCHFOX_REVISION;
      const revision = typeof configuredRevision === 'string' && /^[0-9a-f]{40}$/i.test(configuredRevision)
        ? configuredRevision.toLowerCase()
        : undefined;
      /** @type {ReturnType<typeof createIdlLookup> | undefined} */
      let lookup;
      /** @type {ReturnType<typeof createWebIdlLookup> | undefined} */
      let webIdlLookup;
      /** @type {{ root: string, revisions: WeakMap<import('typescript').SourceFile, boolean> } | undefined} */
      let javascriptCheckout;
      /** @type {{ projectDirectory: string, linkedCheckout: string, sourceRoot?: string | null } | undefined} */
      let defaultCheckout;

      function getFirefoxRoot() {
        const projectDirectory = info.project.getCurrentDirectory();
        const firefoxPath = info.config?.firefoxPath;
        if (typeof firefoxPath === 'string' && firefoxPath) {
          return sys.resolvePath(
            /^(?:[a-z]:)?[\\/]/i.test(firefoxPath) ? firefoxPath : `${projectDirectory}/${firefoxPath}`,
          );
        }

        if (defaultCheckout?.projectDirectory !== projectDirectory) {
          defaultCheckout = {
            projectDirectory,
            linkedCheckout: sys.resolvePath(`${projectDirectory}/.firefox`),
          };
        }
        if (sys.directoryExists(defaultCheckout.linkedCheckout)) return defaultCheckout.linkedCheckout;

        if (defaultCheckout.sourceRoot === undefined) {
          defaultCheckout.sourceRoot = findFirefoxRoot(sys, projectDirectory);
        }
        return defaultCheckout.sourceRoot;
      }

      /** @param {string} root @param {string} fileName */
      function getJavaScriptSource(root, fileName) {
        if (!JAVASCRIPT_SOURCE.test(fileName) || !sys.fileExists(fileName)) return;
        const file = sys.realpath?.(fileName) ?? fileName;
        const relativePath = getRelativeSourcePath(root, file);
        if (!relativePath || !JAVASCRIPT_SOURCE.test(file)) return;
        const directories = relativePath.split('/').slice(0, -1);
        if (directories[0]?.startsWith('obj') || directories.some((directory) =>
          directory === 'node_modules' || directory === '.git' || directory === '.hg' || directory.startsWith('obj-'))) return;
        return file;
      }

      /**
       * @param {NonNullable<typeof javascriptCheckout>} checkout
       * @param {string} fileName
       * @param {number} position
       */
      function getJavaScriptSourceLink({ root, revisions }, fileName, position) {
        const definitions = service.getDefinitionAtPosition(fileName, position);
        if (!definitions?.length || definitions.some((definition) => definition.unverified)) return;

        const first = definitions[0];
        const file = getJavaScriptSource(root, first.fileName);
        if (!file) return;
        if (definitions.slice(1).some((definition) =>
          getJavaScriptSource(root, definition.fileName) !== file)) return;

        let line;
        if (revision && definitions.every((definition) => definition.textSpan.start === first.textSpan.start)) {
          const source = service.getProgram()?.getSourceFile(first.fileName);
          if (source) {
            let verified = revisions.get(source);
            if (verified === undefined) {
              verified = matchesRevision(root, revision, file, source.text);
              revisions.set(source, verified);
            }
            if (verified) line = source.getLineAndCharacterOfPosition(first.textSpan.start).line + 1;
          }
        }
        return getSourceLink(root, file, revision, line, 'JavaScript');
      }

      /** @param {string} root @param {string} fileName @param {number} position */
      function getReturnedMemberDescription(root, fileName, position) {
        const program = service.getProgram();
        const source = program?.getSourceFile(fileName);
        if (!program || !source) return;
        const member = nameAtPosition(source, position);
        if (!member) return;
        const access = member.parent;
        if (!((typescript.isPropertyAccessExpression(access) && access.name === member) ||
              (typescript.isElementAccessExpression(access) && access.argumentExpression === member &&
                typescript.isStringLiteralLike(member)))) return;

        const checker = program.getTypeChecker();
        const call = followLocalConstAliases(checker, access.expression);
        if (!typescript.isCallExpression(call)) return;
        const signature = checker.getResolvedSignature(call);
        const declaration = signature?.getDeclaration();
        if (!signature || !declaration) return;

        // A type annotation can supply the signature of a different function.
        const callee = followLocalConstAliases(checker, call.expression);
        if (callee !== declaration) {
          const declarations = getCalleeDeclarations(checker, callee);
          if (declarations?.length !== 1) return;
          const [owner] = declarations;
          if (owner !== declaration && (!typescript.isPropertyAssignment(owner) || owner.initializer !== declaration)) return;
        }
        if (!getJavaScriptSource(root, declaration.getSourceFile().fileName)) return;

        const receiver = checker.getNonNullableType(checker.getTypeAtLocation(access.expression));
        const selected = checker.getPropertyOfType(receiver, member.text)?.getDeclarations();
        const returned = checker.getNonNullableType(checker.getTypeAtLocation(call));
        const candidates = checker.getPropertyOfType(returned, member.text)?.getDeclarations();
        if (!selected?.length || !candidates || selected.some((item) => !candidates.includes(item))) return;

        const documentation = [signature.getDocumentationComment(checker), ...signature.getJsDocTags()
          .filter(({ name }) => name === 'returns' || name === 'return').map(({ text }) => text)];
        return getMemberDescription(documentation, member.text);
      }

      /**
       * @param {import('typescript').QuickInfo} original
       * @param {string} fileName
       * @param {number} position
       */
      function addJavaScriptHover(original, fileName, position) {
        const root = getFirefoxRoot();
        if (!root) return original;
        const canonicalRoot = sys.realpath?.(root) ?? root;
        if (javascriptCheckout?.root !== canonicalRoot) {
          if (!isFirefoxRoot(sys, canonicalRoot)) return original;
          javascriptCheckout = { root: canonicalRoot, revisions: new WeakMap() };
        }

        const link = getJavaScriptSourceLink(javascriptCheckout, fileName, position);
        const documentation = original.documentation ?? [];
        const { memberVariableElement, memberFunctionElement, memberGetAccessorElement, memberSetAccessorElement } = typescript.ScriptElementKind;
        const canDescribe = !original.tags?.length && !documentation.some((part) => part.text.trim()) &&
          (original.kind === memberVariableElement || original.kind === memberFunctionElement ||
            original.kind === memberGetAccessorElement || original.kind === memberSetAccessorElement);
        const prose = canDescribe ? getReturnedMemberDescription(canonicalRoot, fileName, original.textSpan.start) : undefined;
        if (!prose && !link) return original;
        const updated = documentation.slice();
        if (prose) {
          if (updated.length) updated.push({ kind: 'text', text: '\n\n' });
          updated.push(...prose);
        }
        if (link) updated.push({ kind: 'text', text: updated.length ? `\n\n${link}` : link });
        return { ...original, documentation: updated };
      }

      /** @type {import('typescript').LanguageService['getQuickInfoAtPosition']} */
      function getQuickInfoAtPosition(fileName, position) {
        const original = service.getQuickInfoAtPosition(fileName, position);
        if (!original) return original;
        const documentation = original.documentation ?? [];

        try {
          const index = documentation.findIndex((part) => XPIDL_MARKER.test(part.text));
          const marker = documentation[index]?.text.match(XPIDL_MARKER);
          const webMarkers = marker ? [] : documentation.flatMap((part) => [...part.text.matchAll(WEBIDL_MARKER)]);
          const webMarker = webMarkers[0];
          if (!marker && !webMarker) {
            if (documentation.some((part) => IDL_MARKER.test(part.text))) return original;
            if (original.kind !== typescript.ScriptElementKind.typeElement) {
              return addJavaScriptHover(original, fileName, position);
            }
          }

          const program = service.getProgram();
          const sourceFile = program?.getSourceFile(fileName);
          if (!program || !sourceFile) return original;

          const name = nameAtPosition(sourceFile, position);
          if (!name) return original;

          const checker = program.getTypeChecker();
          if (webMarker) {
            if (webMarkers.some((match) => match[0] !== webMarker[0])) return original;
            const declarations = getBindingDeclarations(checker, name);
            const targets = declarations.map((declaration) => getWebIdlTarget(declaration, webMarker[1], webMarker[2]));
            const target = targets[0];
            if (!target || targets.some((item) => !item || item.member?.isStatic !== target.member?.isStatic)) return original;

            const root = getFirefoxRoot();
            if (!root) return original;
            if (!webIdlLookup || webIdlLookup.root !== root) webIdlLookup = createWebIdlLookup(sys, root);
            const availability = webIdlLookup.getAvailability(target);
            if (!availability) return original;
            const details = describeAvailability(availability);
            if (!details.length) return original;
            return {
              ...original,
              documentation: [...documentation, {
                kind: 'text', text: `\n\n**WebIDL availability**\n\n- ${details.join('\n- ')}`,
              }],
            };
          }

          const binding = marker ? resolveBinding(checker, name, marker[1], marker[2]) : undefined;
          const target = marker ? binding?.target : resolveEnumAlias(checker, name);
          if (!target) return marker ? original : addJavaScriptHover(original, fileName, position);

          const root = getFirefoxRoot();
          if (!root) {
            lookup = undefined;
            return original;
          }
          if (!lookup || lookup.root !== root) {
            lookup = createIdlLookup(sys, root, revision ? matchesRevision.bind(null, root, revision) : undefined);
          }
          const declaration = lookup.getDeclaration(target);
          if (!declaration) return original;
          const { file, line } = declaration;
          const { comment, tags } = splitHoverDocumentation(declaration.comment, binding?.parameterNames);
          const link = getSourceLink(root, file, revision, line);
          if (!comment && !link && !tags.length) return original;

          const updated = documentation.slice();
          if (declaration.comment && marker) {
            const text = updated[index].text.replace(XPIDL_MARKER, () => comment);
            if (text) updated[index] = { ...updated[index], text };
            else updated.splice(index, 1);
          } else if (comment) {
            updated.push({ text: documentation.length ? `\n\n${comment}` : comment, kind: 'text' });
          }
          if (link) updated.push({ text: updated.length ? `\n\n${link}` : link, kind: 'text' });

          const existingTags = original.tags ?? [];
          const seenKeys = new Set(existingTags.map(getHoverTagKey));
          const addedTags = tags.filter((tag) => {
            const key = getHoverTagKey(tag);
            if (!key) return true;
            if (seenKeys.has(key)) return false;
            seenKeys.add(key);
            return true;
          });
          return {
            ...original,
            documentation: updated,
            ...(addedTags.length ? { tags: [...existingTags, ...addedTags] } : {}),
          };
        } catch {
          return original;
        }
      }

      return new Proxy(service, {
        get(target, name, receiver) {
          return name === 'getQuickInfoAtPosition'
            ? getQuickInfoAtPosition
            : Reflect.get(target, name, receiver);
        },
      });
    },
  };
}

module.exports = init;
