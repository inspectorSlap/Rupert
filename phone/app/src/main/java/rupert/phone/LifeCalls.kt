package rupert.phone

import android.content.Context
import android.os.Build
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.android.gms.tasks.Tasks
import com.google.firebase.messaging.FirebaseMessaging
import com.google.gson.GsonBuilder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

private val json = GsonBuilder().serializeNulls().create()

/** Posts to one of Life's functions and returns the status it answered. A redirect isn't followed: the secret is for Life alone. */
internal fun postToLife(
    function: String,
    body: Map<String, Any?>,
    life: String = Config.LIFE_URL,
    secret: String = Config.BRIDGE_SECRET,
): Int {
    val connection = URL("$life/$function").openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 15_000
        connection.requestMethod = "POST"
        connection.setRequestProperty("Authorization", "Bearer $secret")
        connection.setRequestProperty("Content-Type", "application/json")
        connection.doOutput = true
        connection.outputStream.use { it.write(json.toJson(body).toByteArray()) }
        return connection.responseCode
    } finally {
        connection.disconnect()
    }
}

/** Tells Life that a sync finished, and which sources worked. Life waits for this after it asks for one. Throws if Life didn't take it. */
suspend fun completeSync(
    sources: Map<String, Map<String, Any?>>,
    hadError: Boolean,
    post: (String, Map<String, Any?>) -> Int = { function, body -> postToLife(function, body) },
) = runInterruptible(Dispatchers.IO) {
    val status = post("completeSync", mapOf("sources" to sources, "hadError" to hadError))
    if (status !in 200..299) throw IOException("completeSync answered $status")
}

/**
 * Gives Life this phone's push token. A worker, so it waits for a connection and tries again if Life can't be reached, and
 * two refreshes in a row arrive in order.
 */
class TokenRegistration(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    companion object {
        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<TokenRegistration>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("bridge-token", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }

        /** Another try can't help when Life refuses the token or the secret. */
        internal fun outcome(status: Int): Result = when (status) {
            in 200..299 -> Result.success()
            400, 401, 403 -> Result.failure()
            else -> Result.retry()
        }

        internal fun body(token: String, model: String): Map<String, Any?> = mapOf("fcmToken" to token, "deviceModel" to model)
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        try {
            val token = Tasks.await(FirebaseMessaging.getInstance().token, 30, TimeUnit.SECONDS)
            outcome(postToLife("registerDevice", body(token, Build.MODEL)))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.retry()
        }
    }
}
