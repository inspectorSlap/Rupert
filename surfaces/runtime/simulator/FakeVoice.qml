import QtQuick
// Simulator stand-in for VoiceNote (runtime/voice_note.h). No microphone and no sound.
QtObject {
    id: fake
    property string state: "idle"
    property int seconds: 0
    property real level: 0
    property string playing: ""
    property real position: 0
    property bool opens: true               // the microphone opens
    property var comms: null                // FakeComms
    signal heard()
    signal finished(string id)
    function record() { seconds = 0; level = 0; state = opens ? "starting" : "failed"; if (opens) start.restart(); return true }
    property Timer start: Timer { interval: 20; onTriggered: if (fake.state === "starting") fake.state = "recording" }
    // Tests and renders: someone says something for so long.
    function speak(forSeconds) { for (var i = 0; i < forSeconds * 10; ++i) { level = 0.25 + 0.7 * Math.abs(Math.sin(i * 0.7) * Math.sin(i * 0.23 + 1)); seconds = Math.floor((i + 1) / 10); heard() } }
    function stop() { if (state === "recording" || state === "starting") state = seconds > 0 ? "recorded" : "idle" }
    function cancel() { playing = ""; seconds = 0; state = "idle" }
    function send(thread) { if (state !== "recorded" || comms === null) return ""; var id = comms.send("voice", "", seconds); if (id !== "") cancel(); return id }
    function hear() { if (state !== "recorded") return false; playing = "preview"; return true }
    function play(id, url) { if (state === "recording") return false; playing = id; position = 0; return true }
    function stopPlaying() { playing = "" }
}
