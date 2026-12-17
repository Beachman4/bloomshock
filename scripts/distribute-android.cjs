const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { root, versionFile, loadEnv, run, apkPath, testerConfig, assertReleaseSigning, verifyApk, verifyApkSignature } = require('./build-android.cjs');

loadEnv();
const { values } = parseArgs({
  options: {
    app: { type: 'string' }, groups: { type: 'string' }, testers: { type: 'string' },
    notes: { type: 'string' }, debug: { type: 'boolean' }, tester: { type: 'boolean', default: true }, 'skip-build': { type: 'boolean' },
    bump: { type: 'boolean' },
  },
});
const app = values.app || process.env.FIREBASE_ANDROID_APP_ID;
if (!app) throw new Error('Set FIREBASE_ANDROID_APP_ID or pass --app.');
if (values.bump && values['skip-build']) throw new Error('--bump requires a new APK build.');
const expectedTester = testerConfig();
if (!values.debug) assertReleaseSigning();

if (values.bump) {
  const old = Number(readFileSync(versionFile, 'utf8').trim());
  if (!Number.isSafeInteger(old) || old < 1 || old >= 2_100_000_000) throw new Error('Cannot bump Android version code.');
  writeFileSync(versionFile, `${old + 1}\n`);
  console.log(`Bumped Android versionCode: ${old} -> ${old + 1}`);
}

const apk = apkPath(values.debug, values.tester);
if (!values['skip-build']) {
  run(process.execPath, [path.join(__dirname, 'build-android.cjs'), '--tester', ...(values.debug ? ['--debug'] : [])], { cwd: root });
}
if (!existsSync(apk)) throw new Error(`APK not found: ${apk}`);
if (values['skip-build']) {
  verifyApk(apk, expectedTester);
  verifyApkSignature(apk, values.debug);
}

let notes = values.notes;
if (notes === undefined) {
  try {
    notes = execFileSync('git', ['log', '-1', '--pretty=%s (%h)'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    notes = `Bloomshock Android build (${new Date().toISOString()})`;
  }
}
const groups = (values.groups ?? process.env.FIREBASE_TESTER_GROUPS ?? 'testers').trim();
const testers = (values.testers ?? process.env.FIREBASE_TESTERS ?? '').trim();
const args = ['appdistribution:distribute', apk, '--app', app, '--release-notes', notes];
if (groups) args.push('--groups', groups);
if (testers) args.push('--testers', testers);

if (process.platform !== 'win32') {
  run('firebase', args, { cwd: root });
} else {
  // Call an executable or the npm-installed JS entry with real argv. Tester input never enters cmd.exe.
  const candidates = execFileSync('where.exe', ['firebase'], { encoding: 'utf8' }).trim().split(/\r?\n/);
  const executable = candidates.find(file => file.toLowerCase().endsWith('.exe'));
  if (executable) run(executable, args, { cwd: root });
  else {
    const entry = candidates.map(file => path.join(path.dirname(file), 'node_modules/firebase-tools/lib/bin/firebase.js'))
      .find(file => existsSync(file));
    if (!entry) throw new Error('Install Firebase CLI as an executable or with npm.');
    run(process.execPath, [entry, ...args], { cwd: root });
  }
}
