const { execFileSync } = require('node:child_process');
const { env } = require('node:process');
const { createIdlLookup, splitHoverDocumentation } = require('./xpidl');

const IDL_MARKER = /<!--\s*binding_to\(idl,/;
const XPIDL_MARKER = /<!--\s*binding_to\(idl,\s*(interface_name|method|attribute|const|class),\s*XPIDL_(\w+)\)\s*-->/;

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

/** @param {string} root @param {string} file @param {string} [revision] @param {number} [line] */
function getSourceLink(root, file, revision, line) {
  const path = getRelativeSourcePath(root, file);
  if (!path) return;

  const sourcePath = path.split('/').map(encodeURIComponent).join('/');
  const destination = revision && line ? `rev/${revision}/${sourcePath}#${line}` : `source/${sourcePath}`;
  return `[View XPIDL declaration on Searchfox](<https://searchfox.org/firefox-main/${destination}>)`;
}

/**
 * @param {Pick<import('typescript').System, 'resolvePath' | 'realpath' | 'directoryExists' | 'fileExists'>} sys
 * @param {string} projectDirectory
 */
function findFirefoxRoot(sys, projectDirectory) {
  const absolutePath = sys.resolvePath(projectDirectory);
  let directory = sys.realpath?.(absolutePath) ?? absolutePath;
  while (true) {
    if (sys.fileExists(`${directory}/moz.configure`) && sys.directoryExists(`${directory}/xpcom/idl-parser`)) {
      return directory;
    }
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
   * @param {string} kind
   * @param {string} binding
   */
  function resolveBinding(checker, name, kind, binding) {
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

    for (const declaration of declarations) {
      const target = getTarget(declaration, kind);
      if (target && [target.interfaceName, target.enumName, target.memberName].filter(Boolean).join('_') === binding) {
        const parameterNames = typescript.isMethodSignature(declaration)
          ? declaration.parameters.flatMap(({ name }) => typescript.isIdentifier(name) ? [name.text] : [])
          : [];
        return { target, parameterNames };
      }
    }
  }

  return {
    create(info) {
      info.project.projectService.logger.info(
        `[typescript-plugin-gecko-idl-docs] Activated with TypeScript ${typescript.version}`,
      );
      const service = info.languageService;
      const { sys } = typescript;
      const configuredRevision = info.config?.searchfoxRevision ?? env.GECKO_IDL_DOCS_SEARCHFOX_REVISION;
      const revision = typeof configuredRevision === 'string' && /^[0-9a-f]{40}$/i.test(configuredRevision)
        ? configuredRevision.toLowerCase()
        : undefined;
      /** @type {ReturnType<typeof createIdlLookup> | undefined} */
      let lookup;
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

      /** @type {import('typescript').LanguageService['getQuickInfoAtPosition']} */
      function getQuickInfoAtPosition(fileName, position) {
        const original = service.getQuickInfoAtPosition(fileName, position);
        if (!original) return original;
        const documentation = original.documentation ?? [];

        try {
          const index = documentation.findIndex((part) => XPIDL_MARKER.test(part.text));
          const marker = documentation[index]?.text.match(XPIDL_MARKER);
          if (!marker && (original.kind !== typescript.ScriptElementKind.typeElement ||
              documentation.some((part) => IDL_MARKER.test(part.text)))) return original;

          const program = service.getProgram();
          const sourceFile = program?.getSourceFile(fileName);
          if (!program || !sourceFile) return original;

          /**
           * @param {import('typescript').Node} node
           * @returns {import('typescript').Identifier | import('typescript').StringLiteralLike | undefined}
           */
          function nameAtPosition(node) {
            if (position < node.pos || position > node.end) return;
            if ((typescript.isIdentifier(node) || typescript.isStringLiteralLike(node)) &&
                position >= node.getStart(sourceFile)) return node;
            for (const child of node.getChildren(sourceFile)) {
              const name = nameAtPosition(child);
              if (name) return name;
            }
          }

          const name = nameAtPosition(sourceFile);
          if (!name) return original;

          const checker = program.getTypeChecker();
          const binding = marker ? resolveBinding(checker, name, marker[1], marker[2]) : undefined;
          const target = marker ? binding?.target : resolveEnumAlias(checker, name);
          if (!target) return original;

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
