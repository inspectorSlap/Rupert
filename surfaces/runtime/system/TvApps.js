.pragma library
// The streaming apps a TV remote can open (tv-app-v1), one catalogue for every surface: the
// gateway key, how the app is written in text, its short label and the colours of its drawn
// mark. A pack decides where and how big the marks are; it never keeps its own list.
// The marks are drawn placeholders until bundled icons replace them.

var order = ["app_hulu", "app_netflix", "app_prime", "app_hbo", "app_disney", "app_plex", "app_youtube"]

var apps = {
    app_hulu: { name: "Hulu", label: "HULU", mark: "hulu", bg: "#0B0C0F", ink: "#1CE783", size: 12 },
    app_netflix: { name: "Netflix", label: "NETFLIX", mark: "N", bg: "#0B0B0B", ink: "#E50914", size: 22 },
    app_prime: { name: "Prime Video", label: "PRIME", mark: "prime", bg: "#0F1A2A", ink: "#8EC9FF", size: 11 },
    app_hbo: { name: "HBO Max", label: "HBO", mark: "max", bg: "#2A2470", ink: "#FFFFFF", size: 12 },
    app_disney: { name: "Disney+", label: "DISNEY", mark: "D+", bg: "#0E1B4A", ink: "#FFFFFF", size: 14 },
    app_plex: { name: "Plex", label: "PLEX", mark: "plex", bg: "#1F1F1F", ink: "#E5A00D", size: 12 },
    app_youtube: { name: "YouTube", label: "YOUTUBE", mark: "▶", bg: "#FF0000", ink: "#FFFFFF", size: 16 }
}

// An app the catalogue does not know still gets a plain mark, never an error.
function app(key) {
    return apps[key] !== undefined ? apps[key]
         : { name: key, label: String(key).toUpperCase(), mark: "·", bg: "#1F1F1F", ink: "#FFFFFF", size: 12 }
}
