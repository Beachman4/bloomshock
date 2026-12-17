const { getDefaultConfig } = require('expo/metro-config');
const { createHash } = require('node:crypto');
const path = require('node:path');

const config = getDefaultConfig(__dirname);
const publicEnvironment = Object.entries(process.env)
  .filter(([name]) => name.startsWith('EXPO_PUBLIC_'))
  .sort(([left], [right]) => left.localeCompare(right));
const publicEnvironmentHash = createHash('sha256').update(JSON.stringify(publicEnvironment)).digest('hex');
config.cacheVersion = [config.cacheVersion, publicEnvironmentHash].filter(Boolean).join(':');
const packages = path.resolve(__dirname, '../../packages');
const workspace = path.dirname(packages);
config.watchFolders = [...new Set([...config.watchFolders, workspace])];
config.resolver.nodeModulesPaths = [
  path.join(__dirname, 'node_modules'),
  path.join(workspace, 'node_modules'),
];
config.resolver.assetExts.push('bin');
const getTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const options = await getTransformOptions(...args);
  return { ...options, transform: { ...options.transform, inlineRequires: true } };
};
config.resolver.resolveRequest = (context, name, platform) => {
  const relativeOrigin = path.relative(packages, context.originModulePath);
  if (!relativeOrigin.startsWith('..') && !path.isAbsolute(relativeOrigin) &&
      name.startsWith('.') && name.endsWith('.js')) {
    // Strip the extension so Metro can select the TS source and its platform variant.
    name = name.slice(0, -3);
  }
  return context.resolveRequest(context, name, platform);
};

module.exports = config;
