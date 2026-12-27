package rupert.phone

import android.content.Intent
import androidx.car.app.CarAppService
import androidx.car.app.Session
import androidx.car.app.validation.HostValidator

/**
 * Car App Library entry point for the "Talk to Rupert" chat UI in Android Auto.
 * Shows up as a separate app tile in the Android Auto launcher alongside the
 * existing media browser (Brain Insights / Director Messages).
 *
 * HostValidator.ALLOW_ALL_HOSTS_VALIDATOR is intentional — this is a personal
 * sideloaded dev app, not a Play Store release. For production you'd pin the
 * Android Auto host certificate hash here.
 */
class RupertCarAppService : CarAppService() {

    override fun createHostValidator(): HostValidator =
        HostValidator.ALLOW_ALL_HOSTS_VALIDATOR

    override fun onCreateSession(): Session = RupertSession()
}

class RupertSession : Session() {
    override fun onCreateScreen(intent: Intent) = ChatScreen(carContext)
}
