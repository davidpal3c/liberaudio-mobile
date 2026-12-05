// The core package lives outside this app root (`../core`), so Metro has to be
// told to watch it and to look in its node_modules as well. Without this the
// `screenshot-rescue-core` symlink resolves during typecheck and fails at
// bundle time.
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const coreRoot = path.resolve(projectRoot, "../core");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [coreRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(coreRoot, "node_modules"),
];

module.exports = config;
