const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const appDir = path.join(root, 'apps', 'mobile');
const androidDir = path.join(appDir, 'android');
const versionFile = path.join(appDir, 'android-version-code.txt');
const isWindows = process.platform === 'win32';

function loadEnv() {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(root, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*?)\s*$/);
      if (!match) continue;
      let [, key, value] = match;
      if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
      process.env[key] ??= value;
    }
  }
}

function run(command, args, options) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function apkPath(debug, tester = false) {
  return path.join(root, 'dist', `Bloomshock-Android${tester ? '-Tester' : ''}${debug ? '-Debug' : ''}.apk`);
}

function testerConfig() {
  const marker = process.env.EXPO_PUBLIC_TESTER_MARKER?.trim() || process.env.BLOOMSHOCK_TESTER_BUILD_MARKER?.trim();
  if (!marker || !/^[A-Za-z0-9_-]{32,256}$/.test(marker)) {
    throw new Error('EXPO_PUBLIC_TESTER_MARKER requires 32 to 256 URL-safe characters.');
  }
  if (process.env.TESTER_BUILD_TOKEN && marker !== process.env.TESTER_BUILD_TOKEN) {
    throw new Error('EXPO_PUBLIC_TESTER_MARKER must match the target API TESTER_BUILD_TOKEN.');
  }
  const rawApi = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/$/, '');
  let api;
  try { api = new URL(rawApi); } catch { /* The same error covers missing and malformed targets. */ }
  if (!api || api.protocol !== 'https:' || api.origin !== rawApi) {
    throw new Error('Set EXPO_PUBLIC_API_URL to the HTTPS origin of the API configured for this tester marker.');
  }
  return { marker, apiUrl: api.origin };
}

function assertReleaseSigning() {
  for (const key of ['ANDROID_KEYSTORE_PATH', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEYSTORE_ALIAS']) {
    if (!process.env[key]) throw new Error(`Release signing requires ${key}.`);
  }
  process.env.ANDROID_KEYSTORE_PATH = path.resolve(root, process.env.ANDROID_KEYSTORE_PATH);
  if (!existsSync(process.env.ANDROID_KEYSTORE_PATH)) throw new Error('Release keystore does not exist.');
  if (path.basename(process.env.ANDROID_KEYSTORE_PATH).toLowerCase() === 'debug.keystore' ||
      process.env.ANDROID_KEYSTORE_ALIAS.toLowerCase() === 'androiddebugkey') {
    throw new Error('Provide a release signing key.');
  }
}

function javaTool(tool, env = process.env) {
  const executable = isWindows ? `${tool}.exe` : tool;
  return env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', executable) : executable;
}

function verifyApkSignature(apk, debug = false) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error('Set ANDROID_HOME to verify the release signature.');
  const buildTools = path.join(sdk, 'build-tools');
  const signer = readdirSync(buildTools).filter(name => /^\d+(\.\d+){2}$/.test(name)).sort((a, b) =>
    b.localeCompare(a, 'en', { numeric: true })).map(name => path.join(buildTools, name, 'lib', 'apksigner.jar'))
    .find(file => existsSync(file));
  if (!signer) throw new Error('Android SDK Build-Tools with apksigner are required to verify release signing.');
  const certificate = execFileSync(javaTool('keytool'), ['-exportcert', ...(debug
    ? ['-keystore', path.join(androidDir, 'app', 'debug.keystore'), '-storepass', 'android', '-alias', 'androiddebugkey']
    : ['-keystore', process.env.ANDROID_KEYSTORE_PATH, '-storepass:env', 'ANDROID_KEYSTORE_PASSWORD', '-alias', process.env.ANDROID_KEYSTORE_ALIAS])]);
  const expected = createHash('sha256').update(certificate).digest('hex');
  const result = execFileSync(javaTool('java'), ['-jar', signer, 'verify', '--print-certs', apk], { encoding: 'utf8' });
  const signatures = [...result.matchAll(/certificate SHA-256 digest:\s*([\da-f]{64})/gi)];
  if (signatures.length !== 1 || signatures[0][1].toLowerCase() !== expected || /\bCN=Android Debug\b/i.test(result) !== debug) {
    throw new Error('APK signature does not match the expected signing certificate.');
  }
  console.log(result.trim());
}

function verifyHermes(archive, entry, expectedTester) {
  const directory = mkdtempSync(path.join(tmpdir(), 'bloomshock-'));
  try {
    const configEntry = 'assets/app.config';
    const entries = expectedTester === undefined ? [entry] : [entry, configEntry];
    execFileSync(javaTool('jar'), ['xf', archive, ...entries], { cwd: directory });
    const bundle = path.join(directory, entry);
    if (!existsSync(bundle)) throw new Error('Archive is missing the embedded JavaScript bundle.');
    const fd = openSync(bundle, 'r');
    const magic = Buffer.alloc(8);
    try {
      readSync(fd, magic);
    } finally {
      closeSync(fd);
    }
    if (magic.toString('hex') !== 'c61fbc03c103191f') throw new Error('Embedded bundle is not Hermes bytecode.');
    if (expectedTester !== undefined) {
      const { extra } = JSON.parse(readFileSync(path.join(directory, configEntry), 'utf8'));
      if (extra?.bloomshockTesterBuild !== Boolean(expectedTester) ||
          extra?.bloomshockTesterMarker !== expectedTester?.marker ||
          extra?.bloomshockTesterApiUrl !== expectedTester?.apiUrl) {
        throw new Error('The APK embedded tester classification, marker, or API origin does not match this build. Rebuild the APK.');
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function verifyAab(bundle) {
  const result = execFileSync(javaTool('jarsigner'), ['-J-Duser.language=en', '-J-Duser.country=US', '-verify',
    '-keystore', process.env.ANDROID_KEYSTORE_PATH, '-storepass:env', 'ANDROID_KEYSTORE_PASSWORD',
    bundle, process.env.ANDROID_KEYSTORE_ALIAS], { encoding: 'utf8' });
  if (!/^jar verified\.$/m.test(result.replace(/\r/g, '')) ||
      /unsigned entries|not signed by the specified alias/i.test(result)) {
    throw new Error('AAB signature does not match the configured release certificate.');
  }
  const certificate = execFileSync(javaTool('keytool'), ['-J-Duser.language=en', '-list', '-v',
    '-keystore', process.env.ANDROID_KEYSTORE_PATH, '-storepass:env', 'ANDROID_KEYSTORE_PASSWORD',
    '-alias', process.env.ANDROID_KEYSTORE_ALIAS], { encoding: 'utf8' });
  if (/\bCN=Android Debug\b/i.test(certificate)) throw new Error('Provide a release signing key.');
  verifyHermes(bundle, 'base/assets/index.android.bundle');
}

function verifyApk(apk, expectedTester) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error('Set ANDROID_HOME to inspect the APK.');
  const buildTools = path.join(sdk, 'build-tools');
  const aapt = readdirSync(buildTools).filter(name => /^\d+(\.\d+){2}$/.test(name)).sort((a, b) =>
    b.localeCompare(a, 'en', { numeric: true })).map(name => path.join(buildTools, name, isWindows ? 'aapt.exe' : 'aapt'))
    .find(file => existsSync(file));
  if (!aapt) throw new Error('Android SDK Build-Tools with aapt are required to inspect the APK.');
  const expected = readFileSync(versionFile, 'utf8').trim();
  const manifest = execFileSync(aapt, ['dump', 'badging', apk], { encoding: 'utf8' });
  const actual = /^package: .*\bversionCode='(\d+)'/m.exec(manifest)?.[1];
  if (actual !== expected) throw new Error(`APK versionCode ${actual ?? 'unknown'} does not match ${expected}.`);
  verifyHermes(apk, 'assets/index.android.bundle', expectedTester);
  console.log(manifest.match(/^native-code:.*$/m)?.[0] ?? '');
}

function build(args) {
  const debug = args.includes('--debug');
  const aab = args.includes('--aab');
  const tester = args.includes('--tester');
  if (debug && aab) throw new Error('--debug and --aab cannot be combined. Android App Bundles require release signing.');
  if (tester && aab) throw new Error('--tester is for tester APKs.');
  loadEnv();
  const expectedTester = tester ? testerConfig() : null;
  const clean = args.includes('--clean');
  if (!debug) assertReleaseSigning();
  const versionCode = readFileSync(versionFile, 'utf8').trim();
  const gradleFile = path.join(androidDir, 'app', 'build.gradle');
  const wrapper = path.join(androidDir, isWindows ? 'gradlew.bat' : 'gradlew');
  const currentGradle = existsSync(gradleFile) ? readFileSync(gradleFile, 'utf8') : '';
  const configStamp = path.join(androidDir, '.bloomshock-prebuild');
  const nativeConfig = createHash('sha256');
  for (const file of ['app.config.ts', 'package.json', 'plugins/with-android-build.cjs']) {
    nativeConfig.update(readFileSync(path.join(appDir, file)));
  }
  const fingerprint = nativeConfig.digest('hex');
  const env = { ...process.env, CI: '1', NODE_ENV: 'production', EAS_BUILD_PLATFORM: 'android', EXPO_NO_METRO_WORKSPACE_ROOT: '1' };
  for (const key of Object.keys(env)) {
    if (/^(BLOOMSHOCK_TESTER_(SIGNING|BUILD|BUILD_MARKER)|EXPO_PUBLIC_TESTER_MARKER)$/i.test(key) ||
        (debug && /^ANDROID_(KEYSTORE_|KEY_PASSWORD$)/i.test(key))) delete env[key];
  }
  env.BLOOMSHOCK_TESTER_BUILD = tester ? '1' : '0';
  if (expectedTester) {
    env.EXPO_PUBLIC_TESTER_MARKER = expectedTester.marker;
    env.EXPO_PUBLIC_API_URL = expectedTester.apiUrl;
  }
  if (debug) env.BLOOMSHOCK_TESTER_SIGNING = '1';
  if (clean || !existsSync(wrapper) || !existsSync(configStamp) || readFileSync(configStamp, 'utf8') !== fingerprint ||
      !currentGradle.includes('// Bloomshock signing') ||
      !currentGradle.includes('bloomshockCanvasProfile') ||
      !currentGradle.includes('rootProject.file("node_modules/.j")') ||
      !currentGradle.includes('// Bloomshock release signing guard') ||
      currentGradle.match(/\bversionCode\s+(\d+)/)?.[1] !== versionCode) {
    const expo = require.resolve('expo/bin/cli', { paths: [appDir] });
    run(process.execPath, [expo, 'prebuild', '--platform', 'android', '--no-install', ...(clean ? ['--clean'] : [])],
      { cwd: appDir, env });
    writeFileSync(configStamp, fingerprint);
  }
  const task = aab ? 'bundleRelease' : 'assembleRelease';
  const gradleArgs = [task, '--no-daemon'];
  if (isWindows) gradleArgs.push('--init-script', path.join(root, 'scripts', 'short-cxx.gradle'));
  const architectures = process.env.BLOOMSHOCK_ANDROID_ARCHITECTURES || (debug ? 'arm64-v8a' : undefined);
  if (architectures) {
    if (!/^(arm64-v8a|armeabi-v7a|x86_64|x86)(,(arm64-v8a|armeabi-v7a|x86_64|x86))*$/.test(architectures)) {
      throw new Error('Invalid BLOOMSHOCK_ANDROID_ARCHITECTURES.');
    }
    gradleArgs.push(`-PreactNativeArchitectures=${architectures}`);
  }
  console.log(`Running Gradle ${task}...`);
  if (isWindows) {
    run(javaTool('java', env), ['-classpath', path.join(androidDir, 'gradle', 'wrapper', 'gradle-wrapper.jar'),
      'org.gradle.wrapper.GradleWrapperMain', ...gradleArgs], { cwd: androidDir, env });
  } else run(wrapper, gradleArgs, { cwd: androidDir, env });
  const output = aab
    ? path.join(androidDir, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab')
    : path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!existsSync(output)) throw new Error(`Expected signed artifact at ${output}.`);
  if (aab) verifyAab(output);
  else {
    verifyApk(output, expectedTester);
    verifyApkSignature(output, debug);
  }
  const target = aab ? path.join(root, 'dist', 'Bloomshock-Android.aab') : apkPath(debug, tester);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(output, target);
  console.log(`${aab ? 'AAB' : 'APK'} ready: ${target}`);
}

if (require.main === module) build(process.argv.slice(2));
module.exports = { root, versionFile, loadEnv, run, apkPath, testerConfig, assertReleaseSigning, verifyApk, verifyApkSignature };
