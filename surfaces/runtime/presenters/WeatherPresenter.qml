import QtQuick
// The weather from RupertHome (protocol/home-data-v1.md), from the `home-data` capability:
// `weather` ({ state, fetchedAt, units, current, daily }, undefined until the gateway says).
// One presenter, owned by the frame (system/frame/SurfaceFrame.qml), so every page and the
// resting screen say the same. Display only: there is nothing to press and nothing is sent.
//
// - `present` gates every place it is drawn. Without it nothing is drawn, not even a dash.
// - Stale weather always carries its age (with the link down nobody says it is stale: after an hour
//   it is), and after six hours it is not shown: the temperature of
//   this morning is not the weather.
// - `icon` is a word for the pack's own picture, or "" where the source does not know the sky.
QtObject {
    id: root
    property var clock: null                 // ClockPresenter
    // Its capability by name (runtime/capabilities.h); null on a runtime without it.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("home-data") : null
    readonly property int oldestMinutes: 360
    readonly property int daysShown: 3

    // What the gateway says in this session, or null; and the last it said, kept while the link is
    // down, so a moment without it moves nothing on the screen.
    readonly property var told: source !== null && source !== undefined && source.weather !== undefined && source.weather !== null ? source.weather : null
    property var report: null
    onToldChanged: if (told !== null) report = told
    Component.onCompleted: if (told !== null) report = told
    readonly property bool clockKnown: clock !== null && clock.valid
    readonly property bool stale: report !== null && (report.state !== "fresh" || told === null && ageMinutes >= 60)
    readonly property int ageMinutes: report !== null && clockKnown ? Math.max(0, Math.floor((clock.now.getTime() - Date.parse(report.fetchedAt)) / 60000)) : 0
    readonly property bool present: report !== null && clockKnown && (!stale || ageMinutes <= oldestMinutes)
    readonly property string age: !present || !stale ? "" : ageMinutes < 60 ? ageMinutes + " MIN AGO" : Math.floor(ageMinutes / 60) + " H AGO"

    readonly property var skies: ({ "clear": "Clear", "partly-cloudy": "Partly cloudy", "cloudy": "Cloudy", "fog": "Fog", "drizzle": "Drizzle", "rain": "Rain",
                                    "snow": "Snow", "sleet": "Sleet", "thunderstorm": "Storms", "wind": "Windy" })
    function degrees(n) { return n === null || n === undefined ? "" : n + "°" }
    function iconFor(sky) { return skies[sky] !== undefined ? sky : "" }

    // Now.
    readonly property string temp: present ? degrees(report.current.temp) : ""
    readonly property string word: present ? skies[report.current.condition] || "" : ""
    readonly property string high: present ? degrees(report.current.high) : ""
    readonly property string low: present ? degrees(report.current.low) : ""
    readonly property string icon: {
        if (!present) return ""
        var sky = iconFor(report.current.condition)
        return night && (sky === "clear" || sky === "partly-cloudy") ? sky + "-night" : sky
    }
    // Beside a date: "41°", or "41° · 2 H AGO".
    readonly property string temperature: age === "" ? temp : temp + " · " + age

    // Whether the sun is down, for the moon in place of the sun and nothing else: the length of
    // the day at about 40 degrees north, round noon by the sun. Good to about half an hour.
    readonly property bool night: {
        if (!clockKnown) return false
        var now = clock.now, year = now.getFullYear()
        var day = Math.floor((now - new Date(year, 0, 1)) / 86400000)
        var summer = new Date(year, 0, 1).getTimezoneOffset() - now.getTimezoneOffset()
        var half = 6 + 1.5 * Math.sin(2 * Math.PI * (day - 80) / 365)
        return Math.abs(now.getHours() + (now.getMinutes() - summer) / 60 - 12) > half
    }

    // The days after today, [{ label, icon, word, high, low }]: all of daysShown or none.
    readonly property var days: {
        if (!present) return []
        var names = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"], now = clock.now, out = []
        var today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        for (var i = 0; i < report.daily.length && out.length < daysShown; ++i) {
            var row = report.daily[i], p = row.date.split("-"), d = new Date(p[0], p[1] - 1, p[2])
            if (d.getTime() > today)
                out.push({ label: names[d.getDay()], icon: iconFor(row.condition), word: skies[row.condition] || "", high: degrees(row.high), low: degrees(row.low) })
        }
        return out.length === daysShown ? out : []
    }
}
