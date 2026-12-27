import QtQuick
// Synthetic data for the things that have no binding yet: the alarm and what is on the TV. This object exists only in the
// simulator binary. Presenters test for it with `typeof fixtures`, so on a device every mock
// capability is absent and the controls behind it are not created.
QtObject {
    // Mock capability names advertised for this run: "alarm", "nowplaying".
    property var capabilities: []
    property string tab: ""               // open on this tab
    property bool toneOpen: false         // open the Lights tab with the tone swatches showing
    property bool modeOpen: false         // kitchen: open the Lights tab with the ceiling's mode choice showing
    property string nowIso: ""            // fixed clock for repeatable screenshots; "" = real time
    // The wake screen (presenters/WakePresenter.qml). false shows a state uncovered, as it is
    // once the wake screen has given way; a limit above 0 replaces the ten seconds.
    property bool wakeCover: true
    property int wakeLimitMs: 0
    // The doorbell (presenters/DoorbellPresenter.qml): above 0 replaces the ring card's 60 s and
    // the person banner's 10 minutes.
    property int doorbellRingMs: 0
    property int doorbellPersonMs: 0
    // The call: above 0 replaces the failed screen's 10 s, and fixes the "m:ss" shown (renders).
    property int doorbellFailedMs: 0
    property int doorbellCallSeconds: 0
    // The TV keyboard (tv-text-v1), for renders: "" leaves it down; "open" raises it at start as
    // the KEYBOARD key does, types `tvType` and with `tvSend` presses SEND; "hidden" then lowers it.
    property string tvKeyboard: ""
    property string tvType: ""
    property bool tvSend: false

    // Saving a scene (scene-save-v1), for renders: "holding" draws the ring part-way, "confirm" opens the sheet,
    // "saved" says Yes so the hint offers UNDO, "undone" then takes it back, "notsaved" is a save the gateway failed.
    property string saveStage: ""
    property string saveScene: ""

    property string alarm: "6:45"

    // "nowplaying": what the TV is showing. No TV binding carries any of this yet.
    property string title: "Living Planet"
    property string episode: "S2 · E4"
    property string remaining: "32 MIN LEFT"
    property real progress: 0.38
    property int volume: 18
    property bool playing: true
}
