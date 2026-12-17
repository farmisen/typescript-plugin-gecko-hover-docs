const { createIdlLookup } = require('./xpidl');

const METHOD_MARKER = /<!--\s*binding_to\(idl,\s*method,\s*XPIDL_(\w+)\)\s*-->/;

/** @type {import('typescript').server.PluginModuleFactory} */
function init({ typescript }) {
  /**
   * @param {import('typescript').TypeChecker} checker
   * @param {import('typescript').Identifier | import('typescript').StringLiteralLike} name
   * @param {string} binding
   */
  function resolveMethod(checker, name, binding) {
    const symbol = checker.getSymbolAtLocation(name);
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
      if (!typescript.isMethodSignature(declaration) ||
          !typescript.isIdentifier(declaration.name) ||
          !typescript.isInterfaceDeclaration(declaration.parent)) continue;

      const interfaceName = declaration.parent.name.text;
      const memberName = declaration.name.text;
      if (`${interfaceName}_${memberName}` === binding) return { interfaceName, memberName };
    }
  }

  return {
    create(info) {
      info.project.projectService.logger.info(
        `[typescript-plugin-gecko-idl-docs] Activated with TypeScript ${typescript.version}`,
      );
      const service = info.languageService;
      /** @type {ReturnType<typeof createIdlLookup> | undefined} */
      let lookup;

      /** @type {import('typescript').LanguageService['getQuickInfoAtPosition']} */
      function getQuickInfoAtPosition(fileName, position) {
        const original = service.getQuickInfoAtPosition(fileName, position);
        const documentation = original?.documentation;
        if (!documentation) return original;

        try {
          const index = documentation.findIndex((part) => METHOD_MARKER.test(part.text));
          const marker = documentation[index]?.text.match(METHOD_MARKER);
          if (!marker) return original;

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
            return typescript.forEachChild(node, nameAtPosition);
          }

          const name = nameAtPosition(sourceFile);
          if (!name) return original;

          const method = resolveMethod(program.getTypeChecker(), name, marker[1]);
          if (!method) return original;

          const firefoxPath = typeof info.config?.firefoxPath === 'string' && info.config.firefoxPath
            ? info.config.firefoxPath
            : '.firefox';
          const root = typescript.sys.resolvePath(
            /^(?:[a-z]:)?[\\/]/i.test(firefoxPath)
              ? firefoxPath
              : `${info.project.getCurrentDirectory()}/${firefoxPath}`,
          );
          if (!lookup || lookup.root !== root) lookup = createIdlLookup(typescript.sys, root);
          const comment = lookup.getMethodComment(method.interfaceName, method.memberName);
          if (!comment) return original;

          const updated = documentation.slice();
          updated[index] = {
            ...updated[index],
            text: updated[index].text.replace(METHOD_MARKER, () => comment),
          };
          return { ...original, documentation: updated };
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
