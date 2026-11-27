package dev.bud.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

object Sync {
    val executor = Executors.newSingleThreadExecutor()

    private fun request(
        server: String,
        path: String,
        token: String?,
        body: JSONObject? = null,
    ): JSONObject {
        val uri = URI(server)
        require(
            uri.scheme == "https" &&
                uri.host != null &&
                uri.userInfo == null &&
                uri.query == null &&
                uri.fragment == null &&
                (uri.path.isNullOrEmpty() || uri.path == "/")
        ) {
            "Use an HTTPS server origin"
        }
        val connection = URL(server.trimEnd('/') + path).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 8000
            connection.readTimeout = 8000
            connection.instanceFollowRedirects = false
            token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use {
                    it.write(body.toString().toByteArray(Charsets.UTF_8))
                }
            }
            val code = connection.responseCode
            if (code !in 200..299) {
                val message =
                    try {
                        connection.errorStream?.bufferedReader()?.use {
                            JSONObject(it.readText()).optString("message")
                        }
                    } catch (_: Exception) {
                        null
                    }
                error(message?.takeIf { it.isNotBlank() } ?: "Server returned $code")
            }
            return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } finally {
            connection.disconnect()
        }
    }

    @Synchronized
    fun pair(context: Context, typed: String, code: String, name: String) {
        // People may type just the host from the dashboard; only HTTPS is accepted.
        val server = typed.trim().let { if ("://" in it) it else "https://$it" }.trimEnd('/')
        require(server.startsWith("https://")) { "Use the https:// server address" }
        val result =
            request(
                server,
                "/device/pair",
                null,
                JSONObject()
                    .put("code", code.trim())
                    .put("name", name.trim())
                    .put("platform", "android"),
            )
        Store(context)
            .saveCredential(
                server.trimEnd('/'),
                result.getString("deviceId"),
                result.getString("token"),
            )
        schedulePeriodic(context)
        fetch(context)
    }

    @Synchronized
    fun fetch(context: Context) {
        val store = Store(context)
        val token = store.token() ?: return
        val server = store.server() ?: return
        try {
            store.install(request(server, "/device/state", token))
            scheduleBoundaries(context)
            FocusAccessibilityService.current?.requestCheck()
            request(
                server,
                "/device/ack",
                token,
                JSONObject()
                    .put("version", store.snapshot().getLong("version"))
                    .put("policyVersion", 3)
                    .put("webBlocking", true)
                    .put("shortVideoVersion", 1)
                    .put("accessibilityEnabled", FocusAccessibilityService.current != null)
                    .put("exactAlarms", canExact(context))
                    .put("lastPushReceivedAt", store.lastPushReceivedAt())
                    .put("pushToken", store.pushToken() ?: JSONObject.NULL),
            )
            val catalogWarning =
                try {
                    syncCatalog(context)
                    ""
                } catch (_: Exception) {
                    "; app names could not sync. Try Sync now."
                }
            store.setStatus("Synced at " + java.time.LocalTime.now().withNano(0) + catalogWarning)
        } catch (e: Exception) {
            store.setStatus("Sync failed: ${e.message}. Cached sessions still apply.")
            throw e
        }
    }

    fun canExact(context: Context): Boolean =
        Build.VERSION.SDK_INT < 31 ||
            context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    fun scheduleBoundaries(context: Context) {
        val manager = context.getSystemService(AlarmManager::class.java)
        val pi =
            PendingIntent.getBroadcast(
                context,
                1,
                Intent(context, BoundaryReceiver::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        manager.cancel(pi)
        val next =
            Store(context)
                .sessions()
                .flatMap { Policy.boundaries(it) }
                .filter { it > System.currentTimeMillis() }
                .minOrNull() ?: return
        if (canExact(context)) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi)
        else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi)
    }

    fun schedulePeriodic(context: Context) {
        context
            .getSystemService(JobScheduler::class.java)
            .schedule(
                JobInfo.Builder(1, ComponentName(context, SyncJobService::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(15 * 60_000L)
                    .setPersisted(true)
                    .build()
            )
    }

    fun enqueue(context: Context) {
        context
            .getSystemService(JobScheduler::class.java)
            .schedule(
                JobInfo.Builder(2, ComponentName(context, SyncJobService::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setOverrideDeadline(5000)
                    .build()
            )
    }

    @Synchronized
    fun action(context: Context, path: String, body: JSONObject): JSONObject {
        val result = post(context, path, body)
        fetch(context)
        return result
    }

    /** One device command without the follow-up fetch, so callers can tell acceptance from installation. */
    @Synchronized
    fun post(context: Context, path: String, body: JSONObject): JSONObject {
        val store = Store(context)
        return request(
            store.server() ?: error("Pair first"),
            path,
            store.token() ?: error("Pair first"),
            body,
        )
    }

    @Synchronized
    fun syncCatalog(context: Context, force: Boolean = false) {
        val store = Store(context)
        val server = store.server() ?: return
        val token = store.token() ?: return
        val apps =
            if (store.catalogSharing()) AppCatalog.json(AppCatalog.read(context))
            else org.json.JSONArray()
        val signature = apps.toString()
        if (force || store.catalogSignature() != signature) {
            request(server, "/device/catalog", token, JSONObject().put("apps", apps))
            store.setCatalogSignature(signature)
        }
    }
}

class SyncJobService : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Sync.executor.execute {
            try {
                Sync.fetch(this)
                jobFinished(params, false)
            } catch (_: Exception) {
                jobFinished(params, true)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = true
}

class BoundaryReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        FocusAccessibilityService.current?.requestCheck()
        Sync.scheduleBoundaries(context)
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Sync.schedulePeriodic(context)
        Sync.scheduleBoundaries(context)
        Sync.enqueue(context)
    }
}
