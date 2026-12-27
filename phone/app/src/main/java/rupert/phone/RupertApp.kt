package rupert.phone

import android.app.Application
import android.content.Context
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters

/**
 * Starts WorkManager with [MovedWorkers]. The manifest switches off WorkManager's own start, which would come first and
 * ignore it.
 */
class RupertApp : Application(), Configuration.Provider {
    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().setWorkerFactory(MovedWorkers).build()

    override fun onCreate() {
        super.onCreate()
        WorkManager.getInstance(this)
    }
}

/**
 * Android keeps each scheduled job by its class's full name. After an update from a build whose code had another package, a job
 * it left behind names a class that is gone: it would fail, and a repeating job that failed is never scheduled again. So a
 * worker is found by the last part of its name, whatever package it was scheduled under.
 */
object MovedWorkers : WorkerFactory() {
    private val workers = listOf(
        HealthSyncWorker::class.java, BodySyncWorker::class.java, PrusaSyncWorker::class.java, SyncCoordinatorWorker::class.java,
        LocationHeartbeatWorker::class.java, MotionPollerWorker::class.java, HealthBackfillWorker::class.java,
    )

    internal fun find(scheduledAs: String): Class<out ListenableWorker>? =
        workers.firstOrNull { it.simpleName == scheduledAs.substringAfterLast('.') }

    // Null means WorkManager looks the class up by its full name, as it does without this.
    override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters): ListenableWorker? =
        find(workerClassName)?.getDeclaredConstructor(Context::class.java, WorkerParameters::class.java)
            ?.newInstance(appContext, workerParameters)
}
