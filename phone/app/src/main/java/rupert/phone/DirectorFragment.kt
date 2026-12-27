package rupert.phone

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.work.Constraints
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

// Director = the ADMIN surface (insights / tick / sync / dashboard link), reached from
// the hamburger menu. The PWA is the operator surface; RupertDirector holds admin controls.
class DirectorFragment : Fragment() {

    companion object {
        private const val TAG = "RupertAI"
    }

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View =
        inflater.inflate(R.layout.fragment_director, container, false)

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        view.findViewById<TextView>(R.id.dashboardLink).setOnClickListener {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Config.WEB_APP_URL)))
        }

        view.findViewById<View>(R.id.syncNowBtn).setOnClickListener {
            triggerSync()
        }

        view.findViewById<android.widget.Button>(R.id.runTickBtn).setOnClickListener {
            runBrainTick(view)
        }

        loadInsights(view)
    }

    // ── Insights via HTTP ─────────────────────────────────────────────────────

    private fun loadInsights(view: View) {
        val container = view.findViewById<LinearLayout>(R.id.insightsContainer)
        val empty     = view.findViewById<TextView>(R.id.insightsEmpty)
        val statusLabel = view.findViewById<TextView>(R.id.statusLabel)
        val statusDot   = view.findViewById<View>(R.id.statusDot)

        empty.visibility = View.VISIBLE
        empty.text = "Loading…"

        lifecycleScope.launch {
            try {
                val json = withContext(Dispatchers.IO) {
                    val conn = URL(Config.BRAIN_INSIGHTS_URL).openConnection() as HttpURLConnection
                    conn.connectTimeout = 10_000
                    conn.readTimeout    = 15_000
                    conn.setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                    val code = conn.responseCode
                    if (code != 200) throw Exception("HTTP $code")
                    JSONObject(conn.inputStream.bufferedReader().readText())
                }

                // Status from lastTickAt
                val lastTickAt = json.optString("lastTickAt", "")
                if (lastTickAt.isNotEmpty()) {
                    val ts      = java.time.Instant.parse(lastTickAt).toEpochMilli()
                    val ageMs   = System.currentTimeMillis() - ts
                    val ageHours = TimeUnit.MILLISECONDS.toHours(ageMs)
                    val ageMin   = TimeUnit.MILLISECONDS.toMinutes(ageMs)
                    val ageStr = when {
                        ageMin < 60  -> "${ageMin}m ago"
                        ageHours < 24 -> "${ageHours}h ago"
                        else -> SimpleDateFormat("MMM d", Locale.US).format(Date(ts))
                    }
                    val active = ageHours < 4
                    statusLabel.text = if (active) "Active · Last tick $ageStr" else "Idle · Last tick $ageStr"
                    statusDot.background?.setTint(
                        if (active) Color.parseColor("#6FCF97") else Color.parseColor("#555555")
                    )
                }

                val insightsArr = json.optJSONArray("insights")
                if (insightsArr == null || insightsArr.length() == 0) {
                    empty.visibility = View.VISIBLE
                    empty.text = "No insights yet."
                    return@launch
                }

                empty.visibility = View.GONE
                container.removeAllViews()
                val inflater = LayoutInflater.from(requireContext())

                for (i in 0 until insightsArr.length()) {
                    val ins = insightsArr.optJSONObject(i) ?: continue
                    val row = inflater.inflate(R.layout.item_insight, container, false)

                    val title    = ins.optString("title", "")
                    val message  = ins.optString("message", "")
                    val priority = ins.optInt("priority", 3)
                    val category = ins.optString("category", "").uppercase()
                    val channel  = ins.optString("channel", "")

                    row.findViewById<TextView>(R.id.insightPriority).text = priority.toString()
                    row.findViewById<TextView>(R.id.insightTitle).text    = title
                    row.findViewById<TextView>(R.id.insightCategory).text = category
                    row.findViewById<TextView>(R.id.insightChannel).apply {
                        text = channel
                        visibility = if (channel.isEmpty()) View.GONE else View.VISIBLE
                    }

                    val messageView = row.findViewById<TextView>(R.id.insightMessage)
                    val chevron     = row.findViewById<TextView>(R.id.insightChevron)
                    messageView.text = message

                    val header = row.findViewById<LinearLayout>(R.id.insightHeader)
                    header.setOnClickListener {
                        val expanded = messageView.visibility == View.VISIBLE
                        messageView.visibility = if (expanded) View.GONE else View.VISIBLE
                        chevron.text = if (expanded) "▸" else "▾"
                    }

                    container.addView(row)
                }
            } catch (e: Exception) {
                Log.w(TAG, "HomeFragment: insights load failed: ${e.message}")
                empty.visibility = View.VISIBLE
                empty.text = "Failed to load insights."
            }
        }
    }

    // ── Brain Tick ────────────────────────────────────────────────────────────

    private fun runBrainTick(view: View) {
        val btn         = view.findViewById<android.widget.Button>(R.id.runTickBtn)
        val statusLabel = view.findViewById<android.widget.TextView>(R.id.statusLabel)

        btn.isEnabled = false
        btn.text = "Running…"
        statusLabel.text = "Brain tick running…"

        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val conn = URL(Config.TICK_NOW_URL).openConnection() as java.net.HttpURLConnection
                    conn.requestMethod = "POST"
                    conn.connectTimeout = 10_000
                    conn.readTimeout    = 90_000
                    conn.connect()
                    conn.responseCode // wait for completion
                }
                statusLabel.text = "Tick complete — refreshing…"
                // Brief delay for Firestore write to propagate
                kotlinx.coroutines.delay(1500)
                loadInsights(view)
            } catch (e: Exception) {
                Log.w(TAG, "Brain tick failed: ${e.message}")
                statusLabel.text = "Tick failed"
            } finally {
                btn.isEnabled = true
                btn.text = "Tick"
            }
        }
    }

    // ── Sync ──────────────────────────────────────────────────────────────────

    private fun triggerSync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        WorkManager.getInstance(requireContext()).apply {
            enqueue(OneTimeWorkRequestBuilder<HealthSyncWorker>().setConstraints(constraints).build())
            enqueue(OneTimeWorkRequestBuilder<BodySyncWorker>().setConstraints(constraints).build())
            enqueue(OneTimeWorkRequestBuilder<PrusaSyncWorker>().setConstraints(constraints).build())
        }
        view?.findViewById<View>(R.id.syncNowBtn)?.let {
            (it as? android.widget.Button)?.text = "Syncing…"
            it.postDelayed({ (it as? android.widget.Button)?.text = "Sync Now" }, 4000)
        }
    }
}
