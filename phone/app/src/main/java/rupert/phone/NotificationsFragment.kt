package rupert.phone

import android.app.NotificationManager
import android.content.Context
import android.os.Bundle
import android.util.Log
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import androidx.fragment.app.Fragment
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

class NotificationsFragment : Fragment() {

    companion object {
        private const val TAG = "RupertAI"
        private val http = OkHttpClient()
    }

    private lateinit var swipeRefresh: SwipeRefreshLayout
    private lateinit var bookingsSection: View
    private lateinit var sectionDivider: View
    private lateinit var bookingCount: TextView
    private lateinit var bookingList: RecyclerView
    private lateinit var notifCount: TextView
    private lateinit var notifList: RecyclerView
    private lateinit var notifEmpty: TextView

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View =
        inflater.inflate(R.layout.fragment_notifications, container, false)

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        swipeRefresh   = view.findViewById(R.id.swipeRefresh)
        bookingsSection = view.findViewById(R.id.bookingsSection)
        sectionDivider = view.findViewById(R.id.sectionDivider)
        bookingCount   = view.findViewById(R.id.bookingCount)
        bookingList    = view.findViewById(R.id.bookingList)
        notifCount     = view.findViewById(R.id.notifCount)
        notifList      = view.findViewById(R.id.notifList)
        notifEmpty     = view.findViewById(R.id.notifEmpty)

        bookingList.layoutManager = LinearLayoutManager(requireContext())
        bookingList.isNestedScrollingEnabled = false

        notifList.layoutManager = LinearLayoutManager(requireContext())
        notifList.isNestedScrollingEnabled = false

        swipeRefresh.setColorSchemeColors(0xFFF2C94C.toInt(), 0xFF6FCF97.toInt())
        swipeRefresh.setProgressBackgroundColorSchemeColor(0xFF1A1A2E.toInt())
        swipeRefresh.setOnRefreshListener { loadAll() }

        loadAll()
    }

    override fun onResume() {
        super.onResume()
        // Silently re-register FCM token so Life always has a working token,
        // even if onNewToken was missed due to battery optimization.
        FirebaseMessaging.getInstance().token.addOnSuccessListener {
            context?.let { TokenRegistration.enqueue(it) }
            // Clear the notification badge by dismissing all Rupert notifications — opening
            // this screen is the intent signal that you have seen them.
            val mgr = requireContext().getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            mgr.cancelAll()
        }
    }

    private fun loadAll() {
        swipeRefresh.isRefreshing = true
        lifecycleScope.launch {
            try {
                val bookingsDeferred = async(Dispatchers.IO) { fetchPendingBookings() }
                val notifDeferred    = async(Dispatchers.IO) { fetchNotificationLog() }

                val bookings = bookingsDeferred.await()
                val notifs   = notifDeferred.await()

                renderBookings(bookings)
                renderNotifications(notifs)
            } catch (e: Exception) {
                Log.w(TAG, "NotificationsFragment load failed: ${e.message}")
                notifEmpty.visibility = View.VISIBLE
                notifEmpty.text = "Failed to load. Pull to retry."
                notifList.visibility = View.GONE
            } finally {
                swipeRefresh.isRefreshing = false
            }
        }
    }

    // ── Pending bookings ────────────────────────────────────────────────────────

    private fun fetchPendingBookings(): List<BookingItem> {
        val conn = java.net.URL(Config.PENDING_BOOKINGS_URL).openConnection() as java.net.HttpURLConnection
        conn.connectTimeout = 10_000
        conn.readTimeout    = 15_000
        conn.setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
        try {
            if (conn.responseCode != 200) return emptyList()
            val json = JSONObject(conn.inputStream.bufferedReader().readText())
            val arr  = json.optJSONArray("bookings") ?: return emptyList()
            return (0 until arr.length()).mapNotNull { i ->
                val obj = arr.optJSONObject(i) ?: return@mapNotNull null
                BookingItem(
                    requestId         = obj.optString("requestId"),
                    status            = obj.optString("status"),
                    title             = obj.optString("title").ifBlank { null },
                    attendeeName      = obj.optString("attendeeName").ifBlank { null },
                    selectedSlotLabel = obj.optString("selectedSlotLabel").ifBlank { null },
                    context           = obj.optString("context").ifBlank { null },
                    createdAt         = obj.optString("createdAt").ifBlank { null },
                )
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun renderBookings(bookings: List<BookingItem>) {
        if (bookings.isEmpty()) {
            bookingsSection.visibility = View.GONE
            sectionDivider.visibility  = View.GONE
            return
        }
        bookingsSection.visibility = View.VISIBLE
        sectionDivider.visibility  = View.VISIBLE
        bookingCount.text = "${bookings.size}"
        bookingList.adapter = BookingAdapter(bookings) { requestId, action ->
            performBookingAction(requestId, action)
        }
    }

    private fun performBookingAction(requestId: String, action: String) {
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val body = JSONObject().apply {
                    put("requestId", requestId)
                    put("action", action)
                }.toString().toRequestBody("application/json".toMediaType())

                val req = Request.Builder()
                    .url(Config.CONFIRM_BOOKING_URL)
                    .addHeader("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
                    .post(body)
                    .build()

                http.newCall(req).execute().use { resp ->
                    Log.i(TAG, "booking $action: HTTP ${resp.code}")
                }
            } catch (e: Exception) {
                Log.e(TAG, "booking $action failed: ${e.message}")
            }
            // Reload to reflect the updated state
            withContext(Dispatchers.Main) { loadAll() }
        }
    }

    // ── Notification log ─────────────────────────────────────────────────────────

    private fun fetchNotificationLog(): List<NotifItem> {
        val conn = java.net.URL(Config.NOTIFICATION_LOG_URL).openConnection() as java.net.HttpURLConnection
        conn.connectTimeout = 10_000
        conn.readTimeout    = 15_000
        conn.setRequestProperty("Authorization", "Bearer ${Config.BRIDGE_SECRET}")
        try {
            if (conn.responseCode != 200) return emptyList()
            val json = JSONObject(conn.inputStream.bufferedReader().readText())
            val arr  = json.optJSONArray("items") ?: return emptyList()
            return (0 until arr.length()).mapNotNull { i ->
                val obj = arr.optJSONObject(i) ?: return@mapNotNull null
                val deliveredStr = obj.optString("deliveredAt", "")
                val deliveredAt = if (deliveredStr.isNotEmpty())
                    Date(java.time.Instant.parse(deliveredStr).toEpochMilli()) else Date()
                NotifItem(
                    channel     = obj.optString("channel", ""),
                    content     = obj.optString("content", ""),
                    deliveredAt = deliveredAt,
                    trigger     = obj.optString("trigger", ""),
                )
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun renderNotifications(items: List<NotifItem>) {
        notifCount.text = "${items.size}"
        if (items.isEmpty()) {
            notifEmpty.visibility = View.VISIBLE
            notifList.visibility  = View.GONE
            return
        }
        notifEmpty.visibility = View.GONE
        notifList.visibility  = View.VISIBLE
        notifList.adapter = NotifAdapter(items)
    }
}

// ── Data classes ───────────────────────────────────────────────────────────────

data class BookingItem(
    val requestId:         String,
    val status:            String,
    val title:             String?,
    val attendeeName:      String?,
    val selectedSlotLabel: String?,
    val context:           String?,
    val createdAt:         String?,
)

data class NotifItem(
    val channel:    String,
    val content:    String,
    val deliveredAt: Date,
    val trigger:    String,
)

private fun ageStr(epochMs: Long): String {
    val age    = System.currentTimeMillis() - epochMs
    val min    = TimeUnit.MILLISECONDS.toMinutes(age)
    val h      = TimeUnit.MILLISECONDS.toHours(age)
    return when {
        min < 60 -> "${min}m ago"
        h   < 24 -> "${h}h ago"
        else     -> SimpleDateFormat("MMM d", Locale.US).format(Date(epochMs))
    }
}

// ── Booking adapter ────────────────────────────────────────────────────────────

class BookingAdapter(
    private val items: List<BookingItem>,
    private val onAction: (requestId: String, action: String) -> Unit,
) : RecyclerView.Adapter<BookingAdapter.VH>() {

    inner class VH(view: View) : RecyclerView.ViewHolder(view) {
        val status:   TextView = view.findViewById(R.id.bookingStatus)
        val age:      TextView = view.findViewById(R.id.bookingAge)
        val title:    TextView = view.findViewById(R.id.bookingTitle)
        val attendee: TextView = view.findViewById(R.id.bookingAttendee)
        val slot:     TextView = view.findViewById(R.id.bookingSlot)
        val actions:  View     = view.findViewById(R.id.bookingActions)
        val confirm:  Button   = view.findViewById(R.id.bookingConfirm)
        val skip:     Button   = view.findViewById(R.id.bookingSkip)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH =
        VH(LayoutInflater.from(parent.context).inflate(R.layout.item_booking_pending, parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]

        holder.status.text = when (item.status) {
            "pending_confirmation" -> "CONFIRM NEEDED"
            "awaiting_options"     -> "FINDING SLOT"
            else                   -> item.status.uppercase()
        }

        holder.age.text = try {
            item.createdAt?.let { ageStr(java.time.Instant.parse(it).toEpochMilli()) } ?: ""
        } catch (_: Exception) { "" }

        holder.title.text = item.title?.ifBlank { null }
            ?: item.context?.ifBlank { null }
            ?: "Booking Request"

        if (!item.attendeeName.isNullOrBlank()) {
            holder.attendee.text = "with ${item.attendeeName}"
            holder.attendee.visibility = View.VISIBLE
        } else {
            holder.attendee.visibility = View.GONE
        }

        if (!item.selectedSlotLabel.isNullOrBlank()) {
            holder.slot.text = item.selectedSlotLabel
            holder.slot.visibility = View.VISIBLE
        } else {
            holder.slot.visibility = View.GONE
        }

        if (item.status == "pending_confirmation") {
            holder.actions.visibility = View.VISIBLE
            holder.confirm.setOnClickListener { onAction(item.requestId, "confirm") }
            holder.skip.setOnClickListener    { onAction(item.requestId, "abort") }
        } else {
            holder.actions.visibility = View.GONE
        }
    }

}

// ── Notification adapter ───────────────────────────────────────────────────────

class NotifAdapter(
    private val items: List<NotifItem>,
) : RecyclerView.Adapter<NotifAdapter.VH>() {

    inner class VH(view: View) : RecyclerView.ViewHolder(view) {
        val channel: TextView = view.findViewById(R.id.notifChannel)
        val time:    TextView = view.findViewById(R.id.notifTime)
        val content: TextView = view.findViewById(R.id.notifContent)
        val link:    TextView = view.findViewById(R.id.notifLink)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH =
        VH(LayoutInflater.from(parent.context).inflate(R.layout.item_notification, parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(holder: VH, position: Int) {
        val item = items[position]
        holder.channel.text = item.channel.uppercase()
        holder.time.text    = ageStr(item.deliveredAt.time)
        holder.content.text = item.content

        val url = extractUrl(item.content)
        if (url != null) {
            holder.link.visibility = View.VISIBLE
            holder.link.setOnClickListener {
                val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))
                holder.itemView.context.startActivity(intent)
            }
        } else {
            holder.link.visibility = View.GONE
        }
    }

    private fun extractUrl(text: String): String? =
        Regex("https?://\\S+").find(text)?.value?.trimEnd('.', ')', ',')
}
