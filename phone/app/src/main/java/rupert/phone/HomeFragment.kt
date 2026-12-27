package rupert.phone

import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import androidx.fragment.app.Fragment

// Home = a minimal SPLASH (Rupert logo). All utility — Director (admin), Notifications,
// Chat, Open PWA — lives behind the hamburger menu (see MainActivity.showMainMenu).
// The PWA is the operator surface; RupertDirector holds admin / deep-device controls.
class HomeFragment : Fragment() {
    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View =
        inflater.inflate(R.layout.fragment_home, container, false)
}
