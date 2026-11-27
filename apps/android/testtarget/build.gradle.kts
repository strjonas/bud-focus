plugins { id("com.android.application") }
android {
    namespace = "dev.bud.testtarget"
    compileSdk = 37
    defaultConfig { applicationId = "dev.bud.testtarget"; minSdk = 28; targetSdk = 37; versionCode = 1; versionName = "1.0" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_21; targetCompatibility = JavaVersion.VERSION_21 }
}
