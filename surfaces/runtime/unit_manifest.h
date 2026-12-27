#pragma once
#include <QString>
#include <QStringList>

// The unit manifest, /etc/rupert-surface/unit.json, read by the runtime itself (`--unit FILE`):
// which surface pack this tablet shows, how it draws and which features (capabilities) it
// advertises. The same file and the same rules as runtime/appliance/unit.py's tolerant
// `session` read, which session.sh uses:
//
//   {"version": 1, "surface": "kitchen", "render": "software", "orientation": "portrait",
//    "gateway": {"host": ..., "port": ..., "server_name": ...},
//    "features": ["tv", "room-lights", "doorbell", "doorbell-call"]}
//
// - A feature this runtime does not know is left out with a warning, never fatal; so is the
//   doorbell's call without the doorbell, typing into the TV or its titles without the TV, and
//   an orientation it does not know. Anything else
//   malformed refuses the whole file, and the runtime then uses the flags it was given
//   (session.sh passes both).
// - The file must be a regular file (not a link), at most 4096 bytes, not writable by group or
//   others, and owned by root or by the user the runtime runs as.
// - "orientation" is the compositor's (session.sh holds the panel there before the runtime
//   starts) and "gateway" is checked for shape only: the credential file says where to connect.
namespace unit_manifest {
// Every feature this runtime can advertise, in the order the session passes its flags. The
// option is "--" + the name, and each is the capability of the same name (capabilities.h).
// runtime/appliance/unit.py keeps the same table (FEATURES); a feature is added in both.
struct Feature { const char *name; const char *description; };
inline constexpr Feature features[] = {
    {"tv", "Advertise the TV key capability; needs a gateway that knows it"},
    {"light-groups", "Advertise room level, tone and scenes; needs a gateway that knows it"},
    {"room-lights", "Advertise several independent lights and their scenes (room-lights-v1); needs a gateway that knows it"},
    {"doorbell", "Advertise the doorbell (doorbell-v1): a ring wakes the screen and chimes; needs a gateway that knows it"},
    {"doorbell-call", "With --doorbell, also advertise its call (doorbell-call-v1): Answer listens to and watches the door; needs a gateway that knows it"},
    {"tv-text", "With --tv, also advertise typing into the TV (tv-text-v1): the KEYBOARD key and slider; needs a gateway with the keyboard path to its TV"},
    {"tv-titles", "With --tv, also advertise finding a title and opening it on the TV (tv-titles-v1): the SEARCH page; needs a gateway whose room has titles"},
    {"comms", "Advertise the family's messages (comms-v1); needs a gateway that is a client of the messages service"},
    {"home-data", "Advertise display data from RupertHome, the weather (home-data-v1); needs a gateway that knows it"},
    {"groceries", "Advertise the house's groceries (groceries-v1): the plan, the list, the products; needs a gateway that knows it"},
    {"house", "Advertise the whole house (house-v1): every room's lights, each TV off; needs a gateway that knows it"},
    {"room-names", "Ask for the room's own names (room-names-v1): its lights' places, its scenes' words, its TV's name; needs a gateway that knows it"},
};
QStringList known();
}

struct UnitManifest {
    QString surface;          // "" when the manifest names none: the default interface
    QString render;           // software | opengl
    QStringList features;     // known features only, in unit_manifest::known() order
    QStringList warnings;     // what was left out, and why
};
namespace unit_manifest {
// Parse DATA; false (with `error`) refuses the whole manifest.
bool parse(const QByteArray &data, const QStringList &known, UnitManifest &out, QString &error);
// Read PATH with the file checks above, then parse it.
bool read(const QString &path, const QStringList &known, UnitManifest &out, QString &error);
}
