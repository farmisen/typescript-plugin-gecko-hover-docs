/** @type {import('typescript').server.PluginModuleFactory} */
function init({ typescript }) {
  return {
    create(info) {
      info.project.projectService.logger.info(
        `[typescript-plugin-gecko-idl-docs] Activated with TypeScript ${typescript.version}`,
      );
      return info.languageService;
    },
  };
}

module.exports = init;
