import QtQuick
import QtTest
import "../system"
import "../system/frame"
// The shared TV keyboard (runtime/system/TvKeyboard.qml), on its own: the binding's side
// (tv-text-v1, presenters/TvTextPresenter.qml; the frame wires it, tested in each pack's tests) is
// played here through the component's properties, signals and answer(). Most cases turn LIVE off
// to look at one request at a time; LIVE (the default) has its own cases. Simulator checks: they
// say nothing about touch, timing or rendering on the tablet.
TestCase {
    id: test
    name: "TvKeyboard"
    width: 400; height: 640
    visible: true
    when: windowShown

    // A dark pack's tokens (the family room's colours) and a light one (the kitchen's).
    BaseTokens {
        id: darkTokens
        readonly property color text: "#E8E8EC"
        readonly property color textMuted: fade(text, 0.62)
        readonly property color accent: "#4ECDC4"
        readonly property color accent2: "#7EC8E3"
        readonly property color amber: "#F2C46D"
        readonly property color red: "#E0705A"
    }
    BaseTokens {
        id: lightTokens
        readonly property string icons: "dark"
        readonly property color text: "#111217"
        readonly property color textMuted: "#5A6270"
        readonly property color accent: "#D4377A"
        readonly property color accent2: "#BB2E6B"
        readonly property color amber: "#B45309"
        readonly property color red: "#DC2626"
    }

    Item { id: screen; width: 400; height: 640 }
    Component {
        id: maker
        TvKeyboard { theme: darkTokens; sheet: "#0E0F14"; liveMs: 60; sentMs: 200 }
    }
    SignalSpy { id: sent; signalName: "sendText" }
    SignalSpy { id: ended; signalName: "endText" }
    SignalSpy { id: hidden; signalName: "hideRequested" }

    property var kb: null
    function make(props) {
        kb = createTemporaryObject(maker, screen, props || { live: false })
        verify(kb !== null)
        kb.open = true
        kb.link = "open"
        kb.power = "on"
        for (var s of [sent, ended, hidden]) { s.target = kb; s.clear() }
        tryCompare(kb, "y", 640 - 324)
        return kb
    }
    function part(name) { var p = findChild(kb, name); verify(p !== null, name); return p }
    function tap(name) { var p = part(name); mouseClick(p, p.width / 2, p.height / 2) }
    function type(word) { for (var i = 0; i < word.length; ++i) tap(word.charAt(i) === " " ? "kb-space" : "kb-key-" + word.charAt(i)) }
    function stateWord() { return part("kb-state").text }

    function test_letters_build_the_line_and_nothing_is_sent_while_typing() {
        make()
        type("the kite")
        compare(kb.text, "the kite")
        compare(part("kb-text").text, "the kite")
        compare(sent.count, 0)
        compare(ended.count, 0)
    }

    function test_shift_capitalises_one_letter() {
        make()
        tap("kb-shift")
        verify(kb.shift)
        type("ab")
        compare(kb.text, "Ab")
        verify(!kb.shift)
    }

    function test_delete_removes_one_and_holding_it_clears_the_line() {
        make()
        type("abc")
        tap("kb-delete")
        compare(kb.text, "ab")
        kb.text = "x🎬"        // an emoji is two units and one delete
        tap("kb-delete")
        compare(kb.text, "x")
        type("yz")
        var del = part("kb-delete")
        mousePress(del, del.width / 2, del.height / 2)
        wait(650)
        mouseRelease(del, del.width / 2, del.height / 2)
        compare(kb.text, "")
    }

    function test_numbers_and_symbols_page() {
        make()
        tap("kb-page")
        compare(kb.page, "symbols")
        compare(part("kb-page").label, "ABC")
        type("2049")
        tap("kb-key-&")
        tap("kb-key-+")
        compare(kb.text, "2049&+")
        tap("kb-page")
        compare(kb.page, "letters")
    }

    function test_the_line_stops_at_two_hundred_utf16_units() {
        make()
        kb.text = "a".repeat(199)
        tap("kb-key-b")
        compare(kb.text.length, 200)
        tap("kb-key-c")
        compare(kb.text.length, 200)
        verify(!kb.insert("🎬"))
        kb.text = "a".repeat(198)
        verify(kb.insert("🎬"))
        compare(kb.text.length, 200)
    }

    function test_send_sends_the_line_once_then_ends_the_input() {
        make()
        type("comet")
        tap("kb-send")
        compare(sent.count, 1)
        compare(sent.signalArguments[0][0], "comet")
        compare(kb.pending, "send")
        compare(stateWord(), "SENDING")
        // One at a time: SEND waits, keys still edit the line locally.
        tap("kb-send")
        compare(sent.count, 1)
        kb.answer("sent")
        compare(ended.count, 1)
        compare(kb.pending, "end")
        kb.answer("sent")
        compare(kb.pending, "")
        compare(kb.text, "")
        compare(stateWord(), "SENT")
        tryCompare(part("kb-state"), "text", "")
        compare(sent.count, 1)
        compare(ended.count, 1)
    }

    function test_an_uncertain_or_refused_send_is_shown_never_resent() {
        make()
        type("news")
        tap("kb-send")
        kb.answer("unknown")
        compare(stateWord(), "NOT CONFIRMED")
        compare(kb.text, "news")
        compare(ended.count, 0)
        wait(100)
        compare(sent.count, 1)
        tap("kb-send")                       // a new tap is a new request
        compare(sent.count, 2)
        kb.answer("not-sent")
        compare(stateWord(), "NOT SENT")
        tap("kb-send")
        kb.answer("sent")
        kb.answer("refused")                 // the end refused
        compare(stateWord(), "NOT SENT")
        compare(kb.text, "news")
        // Typing starts again from a clean word.
        tap("kb-key-s")
        compare(stateWord(), "")
    }

    function test_sending_never_waits_for_the_link_or_the_tvs_text_box() {
        // The gateway opens its connection on demand, and some TVs never say their box is up:
        // the state is shown, never obeyed. The answer says what happened.
        make()
        type("abc")
        var n = 0
        for (var link of ["closed", "connecting", "pairing", "refused", "unavailable", "open"]) {
            kb.link = link; kb.field = null
            verify(part("kb-send").opacity === 1, link)
            tap("kb-send")
            n += 1
            compare(sent.count, n, link)
            kb.answer("not-sent")
        }
        kb.field = false
        tap("kb-send")
        compare(sent.count, n + 1)
    }

    function test_a_tv_row_saying_off_holds_nothing_back_but_offline_does() {
        // The row can say off while the TV is on and silent; the person can see it.
        make()
        kb.power = "off"
        compare(stateWord(), "")
        type("ab")
        compare(kb.text, "ab")
        kb.power = "unknown"
        kb.online = false
        compare(stateWord(), "")
        type("c")
        tap("kb-send")
        compare(kb.text, "ab")
        compare(sent.count, 0)
    }

    function test_state_words() {
        make()
        var cases = [["connecting", null, "CONNECTING"], ["pairing", null, "ALLOW ON TV"], ["refused", null, "NOT ALLOWED ON TV"],
                     ["unavailable", null, "TV NOT ANSWERING"], ["closed", null, ""], ["open", null, ""],
                     ["open", true, "TV READY"], ["open", false, "NO TEXT BOX ON TV"]]
        for (var c of cases) {
            kb.link = c[0]; kb.field = c[1]
            compare(stateWord(), c[2], c[0] + " " + c[1])
        }
        kb.field = false                     // a soft hint: muted, never amber
        compare(String(part("kb-state").color), String(darkTokens.textMuted))
        kb.field = true
        compare(part("kb-state").color, darkTokens.accent)
    }

    function test_no_text_box_on_the_tv_still_sends() {
        make()
        kb.field = false
        type("x")
        tap("kb-send")
        compare(sent.count, 1)
    }

    function test_live_sends_the_line_after_a_pause_one_at_a_time() {
        make()
        tap("kb-live")
        verify(kb.live)
        compare(part("kb-send").label, "SEND")
        kb.insert("t"); kb.insert("h")      // two keys, no pause between them
        tryCompare(sent, "count", 1)
        compare(sent.signalArguments[0][0], "th")
        kb.insert("e"); kb.insert(" "); kb.insert("b")    // typed while the first is out
        wait(150)
        compare(sent.count, 1)
        kb.answer("sent")
        tryCompare(sent, "count", 2)
        compare(sent.signalArguments[1][0], "the b")
        kb.answer("sent")
        wait(150)
        compare(sent.count, 2)               // nothing new to send
        tap("kb-send")                       // the TV has the line: only the end
        compare(ended.count, 1)
        compare(sent.count, 2)
        kb.answer("sent")
        compare(stateWord(), "SENT")
        compare(kb.text, "")
    }

    function test_live_is_on_by_default() {
        var fresh = createTemporaryObject(maker, screen)
        verify(fresh !== null)
        verify(fresh.live)
        compare(findChild(fresh, "kb-send").label, "SEND")
    }

    function test_live_typing_is_not_shown_as_sending() {
        make({ live: true })
        kb.insert("a")
        tryCompare(sent, "count", 1)
        compare(kb.pending, "send")
        compare(stateWord(), "")
        compare(part("kb-text").opacity, 1)
        verify(part("kb-caret").visible)
    }

    function test_live_send_sends_the_newest_line_then_ends() {
        make({ live: true })
        kb.insert("a"); kb.insert("b")
        tryCompare(sent, "count", 1)                 // "ab" is out
        kb.insert("c")
        tap("kb-send")                               // waits for "ab"'s answer
        compare(sent.count, 1)
        compare(stateWord(), "SENDING")
        kb.answer("sent")
        compare(sent.count, 2)                       // the newest line, before the end
        compare(sent.signalArguments[1][0], "abc")
        compare(ended.count, 0)
        kb.answer("sent")
        compare(ended.count, 1)
        kb.answer("sent")
        compare(stateWord(), "SENT")
        compare(kb.text, "")
        wait(150)
        compare(sent.count, 2)
    }

    function test_live_send_before_the_pause_sends_the_line_once_then_ends() {
        make({ live: true })
        kb.insert("o"); kb.insert("k")
        tap("kb-send")
        compare(sent.count, 1)
        compare(sent.signalArguments[0][0], "ok")
        kb.answer("sent")
        compare(ended.count, 1)
        kb.answer("sent")
        wait(150)
        compare(sent.count, 1)                       // the pause after the keys sends nothing more
    }

    function test_hide_asks_and_closing_slides_it_down() {
        make()
        tap("kb-hide")
        compare(hidden.count, 1)
        kb.open = false
        tryCompare(kb, "y", 640)
        tryCompare(kb, "visible", false)
        kb.open = true
        tryCompare(kb, "y", 640 - 324)
    }

    function test_keys_are_on_a_39_pitch_and_52_tall() {
        make()
        var q = part("kb-key-q"), w = part("kb-key-w"), p = part("kb-key-p")
        compare(w.x - q.x, 39)
        compare(q.height, 52)
        compare(q.width, 35)
        verify(p.x + p.width <= 400 - 7 + 0.5)
        var del = part("kb-delete"), m = part("kb-key-m")
        verify(del.x - (m.x + m.width) >= 3.9)
        verify(part("kb-send").width >= 48 && part("kb-hide").width >= 48)
    }

    function test_themed_by_the_pack() {
        make()
        compare(kb.ink, kb.sheet)            // dark pack: SEND ink is the sheet colour
        var light = createTemporaryObject(maker, screen, { theme: lightTokens, sheet: "#FFFFFF" })
        verify(light !== null)
        compare(light.ink, Qt.color("#FFFFFF"))
        verify(!light.dark)
    }
}
