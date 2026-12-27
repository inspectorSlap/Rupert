#include "unit_manifest.h"
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSet>
#ifdef Q_OS_UNIX
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace {
constexpr int most = 4096;
bool full(const QRegularExpression &p, const QString &s) { return p.match(s).hasMatch(); }
const QRegularExpression &word() { static const QRegularExpression p("\\A[a-z]{1,32}\\z"); return p; }
const QRegularExpression &name() { static const QRegularExpression p("\\A[a-z][a-z-]{0,31}\\z"); return p; }
const QRegularExpression &host() { static const QRegularExpression p("\\A[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\\z"); return p; }

// unit.py refuses a key that appears twice in any object; QJsonDocument keeps one of them. So
// the text (already parsed, hence well-formed) is walked once for object keys.
bool duplicateKeys(const QByteArray &text) {
    struct Level { bool object; bool wantKey; QSet<QString> keys; };
    QList<Level> stack;
    for (int i = 0; i < text.size(); ++i) {
        const char c = text[i];
        if (c == '{') { stack.append(Level{true, true, {}}); continue; }
        if (c == '[') { stack.append(Level{false, false, {}}); continue; }
        if (c == '}' || c == ']') { if (!stack.isEmpty()) stack.removeLast(); continue; }
        if (c == ',' && !stack.isEmpty() && stack.last().object) { stack.last().wantKey = true; continue; }
        if (c != '"') continue;
        int j = i + 1;
        while (j < text.size() && text[j] != '"') j += text[j] == '\\' ? 2 : 1;
        if (!stack.isEmpty() && stack.last().object && stack.last().wantKey) {
            // The key as JSON decodes it, so "a" and "a" are the same key.
            const auto key = QJsonDocument::fromJson("[" + text.mid(i, j - i + 1) + "]").array().first().toString();
            if (stack.last().keys.contains(key)) return true;
            stack.last().keys.insert(key);
            stack.last().wantKey = false;
        }
        i = j;
    }
    return false;
}
// A whole number ("version", the gateway's "port"). unit.py also refuses one spelled with a
// fraction (1.0); the runtime takes it as 1. session.sh passes --unit only for a manifest
// unit.py accepted, so this is never wider on a tablet.
bool integer(const QJsonValue &v) { return v.isDouble() && v.toDouble() == double(v.toInteger()); }
}

QStringList unit_manifest::known() {
    QStringList out;
    for (const auto &f : features) out.append(QString::fromLatin1(f.name));
    return out;
}

bool unit_manifest::parse(const QByteArray &data, const QStringList &known, UnitManifest &out, QString &error) {
    out = UnitManifest{};
    if (data.size() > most) { error = "larger than 4096 bytes"; return false; }
    QJsonParseError problem;
    const auto doc = QJsonDocument::fromJson(data, &problem);
    if (problem.error != QJsonParseError::NoError) { error = "not JSON"; return false; }
    if (!doc.isObject()) { error = "not an object"; return false; }
    if (duplicateKeys(data)) { error = "a key appears twice"; return false; }
    const auto m = doc.object();
    static const QSet<QString> keys{"version", "surface", "render", "orientation", "gateway", "features"};
    for (const auto &k : m.keys()) if (!keys.contains(k)) { error = "unknown key"; return false; }
    if (!integer(m.value("version")) || m.value("version").toInteger() != 1) { error = "version must be 1"; return false; }
    // null is no surface, as in unit.py.
    if (m.contains("surface") && !m.value("surface").isNull() && !(m.value("surface").isString() && full(word(), m.value("surface").toString()))) {
        error = "surface must be 1 to 32 lower-case letters"; return false;
    }
    const auto render = m.value("render").toString();
    if (render != "software" && render != "opengl") { error = "render must be software or opengl"; return false; }
    static const QStringList orientations{"portrait", "landscape", "portrait-flipped", "landscape-flipped"};
    if (m.contains("orientation") && !(m.value("orientation").isString() && orientations.contains(m.value("orientation").toString())))
        out.warnings.append("unknown orientation; the session holds the screen portrait");
    if (m.contains("gateway")) {
        const auto g = m.value("gateway").toObject();
        if (!m.value("gateway").isObject() || g.size() != 3 || !g.contains("host") || !g.contains("port") || !g.contains("server_name")) {
            error = "gateway must have host, port and server_name"; return false;
        }
        for (const auto *k : {"host", "server_name"})
            if (!g.value(k).isString() || !full(host(), g.value(k).toString())) { error = QString("gateway %1 is malformed").arg(k); return false; }
        if (!integer(g.value("port")) || g.value("port").toInteger() < 1 || g.value("port").toInteger() > 65535) {
            error = "gateway port is malformed"; return false;
        }
    }
    const auto list = m.value("features");
    if (!list.isArray() || list.toArray().size() > 32) { error = "features must be a list"; return false; }
    QStringList named;
    for (const auto &f : list.toArray()) {
        if (!f.isString() || !full(name(), f.toString())) { error = "a feature name is malformed"; return false; }
        if (named.contains(f.toString())) { error = "a feature appears twice"; return false; }
        named.append(f.toString());
    }
    QStringList kept;
    for (const auto &f : named) {
        if (!known.contains(f)) { out.warnings.append("ignoring unknown feature " + f); continue; }
        if (f == "doorbell-call" && !named.contains("doorbell")) { out.warnings.append("ignoring doorbell-call without doorbell"); continue; }
        if (f == "tv-text" && !named.contains("tv")) { out.warnings.append("ignoring tv-text without tv"); continue; }
        if (f == "tv-titles" && !named.contains("tv")) { out.warnings.append("ignoring tv-titles without tv"); continue; }
        kept.append(f);
    }
    for (const auto &f : known) if (kept.contains(f)) out.features.append(f);
    out.surface = m.value("surface").toString();
    out.render = render;
    return true;
}

bool unit_manifest::read(const QString &path, const QStringList &known, UnitManifest &out, QString &error) {
    out = UnitManifest{};
    QByteArray data;
#ifdef Q_OS_UNIX
    // Opened once, without following a link, and every check made on what was opened.
    const int fd = ::open(QFile::encodeName(path).constData(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) { error = "cannot open"; return false; }
    struct stat st {};
    if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) { ::close(fd); error = "not a regular file"; return false; }
    if ((st.st_uid != 0 && st.st_uid != ::geteuid()) || (st.st_mode & 022)) {
        ::close(fd); error = "not owned by root (or this user), or writable by others"; return false;
    }
    data.resize(most + 1);
    qsizetype got = 0;
    for (;;) {
        const auto n = ::read(fd, data.data() + got, size_t(data.size() - got));
        if (n <= 0) break;
        got += n;
        if (got == data.size()) break;
    }
    ::close(fd);
    data.resize(got);
#else
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) { error = "cannot open"; return false; }
    data = file.read(most + 1);
#endif
    return parse(data, known, out, error);
}
