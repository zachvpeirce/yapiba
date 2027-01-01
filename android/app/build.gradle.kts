plugins {
    id("com.android.application")
}

// package.json is the only place the version is written.
val appVersion: String = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"")
    .find(rootDir.resolve("../package.json").readText())!!.groupValues[1]
val versionParts = appVersion.substringBefore('-').split('.').map(String::toInt)

android {
    namespace = "app.yapiba"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.yapiba"
        minSdk = 29
        targetSdk = 36
        versionName = appVersion
        versionCode = versionParts[0] * 10000 + versionParts[1] * 100 + versionParts[2]
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("org.unifiedpush.android:connector:3.3.6")
    // Delivery through Google, for a phone with Play services and no distributor app.
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
    testImplementation("junit:junit:4.13.2")
    // Android's own org.json is only a stub in unit tests.
    testImplementation("org.json:json:20250517")
}
