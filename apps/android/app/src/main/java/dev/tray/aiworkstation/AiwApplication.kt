package dev.tray.aiworkstation

import android.app.Application
import android.content.Context
import dev.tray.aiworkstation.data.Repository
import dev.tray.aiworkstation.data.api.ApiClient
import dev.tray.aiworkstation.data.auth.KeystoreCipher
import dev.tray.aiworkstation.data.auth.PrefsStore
import dev.tray.aiworkstation.data.auth.SessionManager
import dev.tray.aiworkstation.data.auth.TokenStore
import dev.tray.aiworkstation.data.db.AppDatabase
import dev.tray.aiworkstation.data.realtime.RealtimeClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Dispatchers
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit

/** Manual DI container (no reflection frameworks). */
class AppContainer(context: Context) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val tokenStore = TokenStore(PrefsStore(context), KeystoreCipher())
    val session = SessionManager(tokenStore)
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false) // retries are explicit and idempotent
        .build()
    val api = ApiClient(http, { tokenStore.serverUrl }, session)
    val db = AppDatabase.create(context)
    val repo = Repository(api, session, tokenStore, db, File(context.cacheDir, "downloads"))
    val realtime = RealtimeClient(api, http, scope)
    val uiPrefs = context.getSharedPreferences("aiw_ui", Context.MODE_PRIVATE)
}

class AiwApplication : Application() {
    lateinit var container: AppContainer
        private set
    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}
