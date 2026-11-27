import java.util.Properties

plugins {
    id("com.android.application")
    // Generates the AppFunctions service and its schema (APPFUNCTIONS.md).
    id("com.google.devtools.ksp")
}
// Push is optional: without a Firebase config the app syncs on its periodic
// job (about every 15 minutes) and when opened.
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")
// Version and build number come from the repository's package.json.
val budPackage = rootProject.file("../../package.json").readText()
val budVersion = Regex("\"version\":\\s*\"([^\"]+)\"").find(budPackage)!!.groupValues[1]
val budBuild = Regex("\"build\":\\s*(\\d+)").find(budPackage)!!.groupValues[1].toInt()
// Release signing is optional and kept out of Git: point BUD_ANDROID_SIGNING
// (or the default .local/signing/android.properties) at a properties file with
// storeFile, storePassword, keyAlias and keyPassword.
val signingFile = file(System.getenv("BUD_ANDROID_SIGNING") ?: "../../../.local/signing/android.properties")
val signing = Properties().apply { if (signingFile.exists()) signingFile.inputStream().use { load(it) } }
android {
    namespace = "dev.bud.app"
    compileSdk = 37
    defaultConfig {
        applicationId = "dev.bud.app"
        minSdk = 28
        targetSdk = 37
        versionCode = budBuild
        versionName = budVersion
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    if (signing.containsKey("storeFile")) {
        signingConfigs.create("release") {
            storeFile = signingFile.parentFile.resolve(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("release")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}
ksp { arg("appfunctions:aggregateAppFunctions", "true") }
dependencies {
    // Android 16+ on-device agents (Gemini); the service is disabled below API 36.
    implementation("androidx.appfunctions:appfunctions:1.0.0-alpha12")
    ksp("androidx.appfunctions:appfunctions-compiler:1.0.0-alpha12")
    // Already in the APK through AppFunctions (runtime scope); declared to compile withContext.
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation(platform("com.google.firebase:firebase-bom:34.19.0"))
    implementation("com.google.firebase:firebase-messaging")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20260814")
    androidTestImplementation("androidx.test:runner:1.7.0")
}
