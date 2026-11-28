import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// Release signing: developer-owned key kept OUTSIDE the repository (signing/keystore.properties is git-ignored).
val signingProps = Properties().apply {
    val f = rootProject.file("../signing/keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "com.tray.controldeck"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.tray.controldeck"
        minSdk = 29
        targetSdk = 36
        versionCode = 3
        versionName = "1.2.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (signingProps.getProperty("storeFile") != null) {
            create("release") {
                storeFile = rootProject.file("../signing/" + signingProps.getProperty("storeFile"))
                storePassword = signingProps.getProperty("storePassword")
                keyAlias = signingProps.getProperty("keyAlias")
                keyPassword = signingProps.getProperty("keyPassword")
            }
        }
    }

    // Two separate apps from one code base (same signing key):
    //  tablet → com.tray.controldeck        (TRAY Control Deck, rotates freely, full grid as designed in Studio)
    //  phone  → com.tray.controldeck.phone  (TRAY Deck Phone, portrait, compact phone layout; installs next to the tablet app)
    flavorDimensions += "form"
    productFlavors {
        create("tablet") {
            dimension = "form"
            buildConfigField("String", "FORM_FACTOR", "\"tablet\"")
            resValue("string", "app_name", "TRAY Control Deck")
            manifestPlaceholders["orientation"] = "unspecified"
        }
        create("phone") {
            dimension = "form"
            applicationIdSuffix = ".phone"
            versionNameSuffix = "-phone"
            buildConfigField("String", "FORM_FACTOR", "\"phone\"")
            resValue("string", "app_name", "TRAY Deck Phone")
            manifestPlaceholders["orientation"] = "userPortrait"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true; buildConfig = true }
    packaging { resources { excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "META-INF/versions/9/OSGI-INF/MANIFEST.MF") } }
    testOptions { unitTests.isReturnDefaultValues = true }
    lint { abortOnError = false; checkReleaseBuilds = true }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.10.00")
    implementation(composeBom)
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.camera:camera-camera2:1.5.1")
    implementation("androidx.camera:camera-lifecycle:1.5.1")
    implementation("androidx.camera:camera-view:1.5.1")
    implementation("com.google.zxing:core:3.5.3")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}


// ── Theme runtime + built-in themes are shared with the Windows Studio (repo/themes). They are copied into the APK's
// WebView assets at build time: assets/ui/fx/{themefx.js, themefx.css, builtin-themes.js}. Edit themes/, not these copies.
val themesDir = rootProject.file("../themes")
val genThemeAssets = layout.buildDirectory.dir("generated/themeAssets")
val bundleThemes by tasks.registering {
    inputs.dir(themesDir.resolve("builtin")); inputs.dir(themesDir.resolve("runtime"))
    outputs.dir(genThemeAssets)
    doLast {
        val out = genThemeAssets.get().asFile.resolve("ui/fx"); out.deleteRecursively(); out.mkdirs()
        themesDir.resolve("runtime").listFiles { f -> f.extension in setOf("js", "css") }!!.forEach { it.copyTo(out.resolve(it.name), true) }
        val themes = themesDir.resolve("builtin").listFiles { f -> f.extension == "json" }!!.sortedBy { it.name }.map { it.readText().trim() }
        // ES module (the WebView CSP forbids fetch/connect, imports are allowed)
        out.resolve("builtin-themes.js").writeText("// generated from themes/builtin — do not edit\nexport default [\n" + themes.joinToString(",\n") + "\n];\n")
    }
}
android.sourceSets.getByName("main").assets.srcDir(genThemeAssets)
tasks.named("preBuild") { dependsOn(bundleThemes) }
