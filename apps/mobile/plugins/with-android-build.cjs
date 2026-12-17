const { withAppBuildGradle, withMainApplication, withProjectBuildGradle } = require('expo/config-plugins');

function replace(source, pattern, replacement) {
  if (!pattern.test(source)) throw new Error(`Unexpected Expo Android template: ${pattern}`);
  return source.replace(pattern, replacement);
}

module.exports = config => withProjectBuildGradle(withMainApplication(withAppBuildGradle(config, config => {
  const gradle = config.modResults;
  if (!gradle.contents.includes('// Bloomshock bundle environment')) {
    gradle.contents += `
// Bloomshock bundle environment: rebuild Hermes bytecode when the embedded API target changes.
tasks.matching { it.name.startsWith("createBundle") && it.name.endsWith("JsAndAssets") }.configureEach {
    inputs.property("bloomshockApiUrl", providers.environmentVariable("EXPO_PUBLIC_API_URL").orElse(""))
    inputs.property("bloomshockCanvasProfile", providers.environmentVariable("EXPO_PUBLIC_PROFILE_CANVAS").orElse(""))
}
`;
  }
  if (!gradle.contents.includes('bloomshockCanvasProfile')) {
    gradle.contents = gradle.contents.replace(
      'inputs.property("bloomshockApiUrl", providers.environmentVariable("EXPO_PUBLIC_API_URL").orElse(""))',
      'inputs.property("bloomshockApiUrl", providers.environmentVariable("EXPO_PUBLIC_API_URL").orElse(""))\n' +
      '    inputs.property("bloomshockCanvasProfile", providers.environmentVariable("EXPO_PUBLIC_PROFILE_CANVAS").orElse(""))',
    );
  }
  if (gradle.contents.includes('rootProject.file(".j")')) {
    gradle.contents = gradle.contents.replace('rootProject.file(".j")', 'rootProject.file("node_modules/.j")')
      .replace('inputs.file(rootProject.file("../tools/shorten-codegen.cjs"))',
        'inputs.file(rootProject.file("../tools/shorten-codegen.cjs"))\n        inputs.property("bloomshockAliasRoot", "node_modules/.j")');
  }
  if (!gradle.contents.includes('// Bloomshock codegen paths')) {
    gradle.contents += `
// Bloomshock codegen paths: Ninja on Windows cannot stat a path beyond MAX_PATH.
if (org.gradle.internal.os.OperatingSystem.current().isWindows()) {
    tasks.matching { it.name == "generateAutolinkingNewArchitectureFiles" }.configureEach {
        inputs.file(rootProject.file("../tools/shorten-codegen.cjs"))
        inputs.property("bloomshockAliasRoot", "node_modules/.j")
        doLast {
            providers.exec {
                workingDir(rootProject.projectDir)
                commandLine("node", "../tools/shorten-codegen.cjs",
                    layout.buildDirectory.file("generated/autolinking/src/main/jni/Android-autolinking.cmake").get().asFile,
                    rootProject.file("node_modules/.j"))
            }.result.get().assertNormalExitValue()
        }
    }
}
`;
  }
  if (gradle.contents.includes('// Bloomshock signing')) {
    gradle.contents = gradle.contents.replace('keyPassword System.getenv("ANDROID_KEY_PASSWORD") ?: storePassword',
      'keyPassword(System.getenv("ANDROID_KEY_PASSWORD") ?: System.getenv("ANDROID_KEYSTORE_PASSWORD"))');
    gradle.contents = gradle.contents.replace(/    android\.externalNativeBuild\.cmake\.buildStagingDirectory = rootProject\.file\("\.n\/app"\)\r?\n    android\.defaultConfig\.externalNativeBuild\.cmake\.arguments "-DCMAKE_OBJECT_PATH_MAX=(?:220|250)"\r?\n/, '');
  } else {
    gradle.contents = replace(gradle.contents, /react \{/, 'react {\n    debuggableVariants = []');
    gradle.contents = replace(gradle.contents, /signingConfigs \{/, `signingConfigs {
        // Bloomshock signing
        def keystore = System.getenv("ANDROID_KEYSTORE_PATH")
        if (keystore) {
            release {
                storeFile file(keystore)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEYSTORE_ALIAS")
                keyPassword(System.getenv("ANDROID_KEY_PASSWORD") ?: System.getenv("ANDROID_KEYSTORE_PASSWORD"))
            }
        }`);
  }
  if (!gradle.contents.includes('// Bloomshock release signing guard')) {
    gradle.contents = replace(gradle.contents,
      /(buildTypes \{[\s\S]*?\n        release \{[\s\S]*?)signingConfig signingConfigs\.(?:debug|findByName\("release"\))/,
      '$1signingConfig (System.getenv("BLOOMSHOCK_TESTER_SIGNING") == "1" ? signingConfigs.debug : signingConfigs.findByName("release"))');
  }
  gradle.contents = gradle.contents.replace(/\r?\n\/\/ Bloomshock release signing guard\r?\n[\s\S]*?\r?\n}\r?\n/, '\n');
  gradle.contents += `
// Bloomshock release signing guard
gradle.taskGraph.whenReady { graph ->
    if (graph.allTasks.any { it.project == project && it.name in ["assembleRelease", "bundleRelease", "packageRelease", "signReleaseBundle"] }) {
        def tester = System.getenv("BLOOMSHOCK_TESTER_SIGNING") == "1"
        if (tester && graph.allTasks.any { it.project == project && it.name in ["bundleRelease", "signReleaseBundle"] }) {
            throw new GradleException("Android App Bundles require a release signing key.")
        }
        if (!tester) {
            def signing = android.signingConfigs.findByName("release")
            if (!signing?.storeFile?.isFile() || !signing.storePassword || !signing.keyAlias ||
                signing.storeFile.name.equalsIgnoreCase("debug.keystore") || signing.keyAlias.equalsIgnoreCase("androiddebugkey")) {
                throw new GradleException("Release signing requires a valid release keystore, password and alias.")
            }
        }
    }
}
`;
  if (!gradle.contents.includes('// Bloomshock bundle version check')) {
    gradle.contents += `
// Bloomshock bundle version check
tasks.matching { it.name == "bundleRelease" }.configureEach {
    doLast {
        def bundle = layout.buildDirectory.file("outputs/bundle/release/app-release.aab").get().asFile
        new java.util.zip.ZipFile(bundle).withCloseable { zip ->
            zip.getInputStream(zip.getEntry("base/manifest/AndroidManifest.xml")).withCloseable { stream ->
                def manifest = com.android.aapt.Resources.XmlNode.parseFrom(stream).element
                def version = manifest.attributeList.find {
                    it.namespaceUri == "http://schemas.android.com/apk/res/android" && it.name == "versionCode"
                }
                def expected = rootProject.file("../android-version-code.txt").text.trim()
                if (!version || version.compiledItem.prim.intDecimalValue.toString() != expected) {
                    throw new GradleException("AAB versionCode does not match " + expected + ".")
                }
            }
        }
    }
}
`;
  }
  return config;
}), config => {
  const application = config.modResults;
  application.contents = application.contents.replace(
    /getUseDeveloperSupport\(\): Boolean = BuildConfig\.DEBUG/,
    'getUseDeveloperSupport(): Boolean = false',
  );
  if (!application.contents.includes('class BloomshockSoundPolicy')) {
    application.contents = replace(application.contents, /PackageList\(this\)\.packages\.apply \{/, `PackageList(this).packages.apply {
      add(BloomshockSoundPolicyPackage())`);
    application.contents += `

class BloomshockSoundPolicyPackage : com.facebook.react.ReactPackage {
  override fun createNativeModules(context: com.facebook.react.bridge.ReactApplicationContext) =
    listOf<com.facebook.react.bridge.NativeModule>(BloomshockSoundPolicy(context))
  override fun createViewManagers(context: com.facebook.react.bridge.ReactApplicationContext) =
    emptyList<com.facebook.react.uimanager.ViewManager<*, *>>()
}

class BloomshockSoundPolicy(private val context: com.facebook.react.bridge.ReactApplicationContext) :
  com.facebook.react.bridge.ReactContextBaseJavaModule(context) {
  override fun getName() = "BloomshockSoundPolicy"

  @com.facebook.react.bridge.ReactMethod
  fun mayPlay(promise: com.facebook.react.bridge.Promise) {
    val audio = context.getSystemService(android.media.AudioManager::class.java)
    val notifications = context.getSystemService(android.app.NotificationManager::class.java)
    promise.resolve(audio?.ringerMode == android.media.AudioManager.RINGER_MODE_NORMAL &&
      notifications?.currentInterruptionFilter == android.app.NotificationManager.INTERRUPTION_FILTER_ALL)
  }
}
`;
  }
  return config;
}), config => {
  const gradle = config.modResults;
  gradle.contents = gradle.contents.replace(/\r?\n\/\/ Bloomshock native staging:[\s\S]*?\r?\n}\r?\n/, '\n');
  return config;
});
