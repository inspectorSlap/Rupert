package rupert.phone

import androidx.work.ListenableWorker

sealed class SyncOutcome {
    data class Success(val detail: String? = null) : SyncOutcome()
    data class Skipped(val reason: String)         : SyncOutcome()
    data class Failed(val error: String)           : SyncOutcome()

    fun toWorkerResult(): ListenableWorker.Result = when (this) {
        is Success -> ListenableWorker.Result.success()
        is Skipped -> ListenableWorker.Result.success()
        is Failed  -> ListenableWorker.Result.retry()
    }

    /** What Life is told about this source (see completeSync). */
    fun toReport(): Map<String, Any?> = when (this) {
        is Success -> mapOf("status" to "ok",      "detail" to detail)
        is Skipped -> mapOf("status" to "skipped", "reason" to reason)
        is Failed  -> mapOf("status" to "error",   "error"  to error)
    }
}
