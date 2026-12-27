import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("kotlin-parcelize")
}

// Everything that differs from one person to the next, keys included, comes from phone/local.properties, which git ignores.
// local.properties.example lists every setting.
val settingsFile = rootProject.file("local.properties")
val settings = Properties().apply { if (settingsFile.exists()) settingsFile.inputStream().use(::load) }
fun setting(name: String): String = settings.getProperty(name)?.trim().orEmpty()

val codePackage = "rupert.phone"
val required = listOf(
    "APP_ID", "APP_NAME", "LIFE_URL", "WEB_APP_URL", "BRIDGE_SECRET",
    "FIREBASE_APP_ID", "FIREBASE_SENDER_ID", "FIREBASE_PROJECT_ID", "FIREBASE_API_KEY",
)
val problems = required.filter { setting(it).isEmpty() }.map { "$it is missing" } +
    listOf("LIFE_URL", "WEB_APP_URL").filter { setting(it).isNotEmpty() && !setting(it).startsWith("https://") }.map { "$it must start with https://" } +
    listOf("APP_ID").filter { setting(it) == codePackage }.map { "$it can't be $codePackage, which is the name of the code" }
if (problems.isNotEmpty()) throw GradleException(
    "phone/local.properties isn't ready: ${problems.joinToString(", ")}. Copy local.properties.example to local.properties and fill it in. See phone/README.md.")

fun quoted(value: String) = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

// Samsung's own library isn't in this repository. With it in app/libs the app also reads Samsung Health; without it, Health Connect alone.
val hasSamsungLibrary = !fileTree("libs") { include("samsung-health-data-api-*.aar") }.isEmpty

android {
    namespace = codePackage
    compileSdk = 35

    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        applicationId = setting("APP_ID")
        minSdk = 29
        targetSdk = 35
        versionCode = 4
        versionName = "4.0"

        manifestPlaceholders["appName"] = setting("APP_NAME")

        for (name in listOf("BRIDGE_SECRET", "OPERATOR_NAME", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID", "PRINTER_NAME", "PRINTER_USER", "PRINTER_PASSWORD")) {
            buildConfigField("String", name, quoted(setting(name)))
        }
        for (name in listOf("LIFE_URL", "WEB_APP_URL")) buildConfigField("String", name, quoted(setting(name).trimEnd('/')))

        // The names Firebase reads at start. Google's own plugin would write the same ones from google-services.json.
        resValue("string", "google_app_id", setting("FIREBASE_APP_ID"))
        resValue("string", "gcm_defaultSenderId", setting("FIREBASE_SENDER_ID"))
        resValue("string", "project_id", setting("FIREBASE_PROJECT_ID"))
        resValue("string", "google_api_key", setting("FIREBASE_API_KEY"))
    }

    sourceSets["main"].java.srcDir(if (hasSamsungLibrary) "src/samsung/java" else "src/withoutSamsung/java")

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    kotlinOptions {
        jvmTarget = "1.8"
    }
}

/** Android allows plain HTTP only to the hosts named here. That is the printer, by its name, or nothing. */
abstract class NetworkConfig : DefaultTask() {
    @get:Input abstract val printer: Property<String>
    @get:OutputDirectory abstract val folder: DirectoryProperty

    @TaskAction fun write() {
        val exception = if (printer.get().isEmpty()) "" else """
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">${printer.get()}.local</domain>
    </domain-config>"""
        folder.file("xml/network_security_config.xml").get().asFile.apply { parentFile.mkdirs() }
            .writeText("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<network-security-config>$exception\n</network-security-config>\n")
    }
}
androidComponents.onVariants { variant ->
    val config = tasks.register<NetworkConfig>("${variant.name}NetworkConfig") { printer.set(setting("PRINTER_NAME")) }
    variant.sources.res?.addGeneratedSourceDirectory(config, NetworkConfig::folder)
}

dependencies {
    // Samsung Health Data SDK, if you put it in app/libs (see README)
    implementation(fileTree(mapOf("dir" to "libs", "include" to listOf("*.aar", "*.jar"))))
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.7.0")
    implementation("androidx.work:work-runtime-ktx:2.9.0")
    implementation("com.google.code.gson:gson:2.10.1")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("com.google.android.material:material:1.11.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
    implementation("androidx.fragment:fragment-ktx:1.6.2")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")

    // Firebase BOM — keeps all Firebase library versions in sync
    implementation(platform("com.google.firebase:firebase-bom:33.1.0"))
    implementation("com.google.firebase:firebase-messaging-ktx")

    // Health Connect — reads body weight (scale data) from any HC-compatible app
    implementation("androidx.health.connect:connect-client:1.1.0-alpha10")

    // Used by the libraries here, which ask for an older one with a known security problem
    implementation("com.google.guava:guava:32.0.1-android")

    testImplementation("junit:junit:4.13.2")

    // FusedLocationProviderClient + ActivityRecognition — battery-efficient location
    implementation("com.google.android.gms:play-services-location:21.3.0")

    // Android Auto — MediaBrowserServiceCompat + MediaSessionCompat
    implementation("androidx.media:media:1.7.0")

    // Android Auto — Car App Library (template-based chat UI)
    implementation("androidx.car.app:app:1.4.0")
}
