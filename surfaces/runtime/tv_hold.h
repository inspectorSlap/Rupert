#pragma once
#include <QObject>
#include <QJsonObject>
#include <QSaveFile>
#include <QDateTime>
#include <QFile>
#include <QFileInfo>

// Keeps the tablet in its idle screen, never dark and never asleep, while it is the TV's remote,
// on battery too. When that is, is the interface's (presenters/TvHoldPresenter.qml); this only
// carries it to the power service, through one more fixed local mailbox: "tv-hold" is a lease the
// service forgets after 90 s unless it is written again, "tv-done" ends it at once. The service
// keeps its own limit (three hours without a touch) whatever is written here.
//
// A restart of the interface is not the end of the viewing. With the hold only in the interface's
// memory, a tablet updated while it was the TV's remote slept ten minutes later. So, while held, a
// marker beside the mailbox is renewed with each request, and an interface that starts within three
// minutes of the last one takes the hold up again (`resumed`). "tv-done" removes it; so does a
// restart of the tablet (/run).
class TvHold : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool resumed READ resumed CONSTANT)
public:
    explicit TvHold(QObject *parent = nullptr) : QObject(parent) {}
    Q_INVOKABLE void keep() { tell(true); }
    Q_INVOKABLE void done() { tell(false); }
    bool resumed() const {
        const QFileInfo held(marker);
        return held.isFile() && !held.isSymLink() && held.lastModified().secsTo(QDateTime::currentDateTime()) < 180;
    }
signals:
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    void tell(bool on) {
        QSaveFile f(path);
        const char *word = on ? "tv-hold" : "tv-done";
        const bool written = f.open(QIODevice::WriteOnly) && f.write(word, 7) == 7 && f.commit();
        if (on) { QSaveFile m(marker); if (m.open(QIODevice::WriteOnly)) m.commit(); }
        else QFile::remove(marker);
        // Said once per change, not once per renewal.
        if (on == holding && written == wrote) return;
        holding = on; wrote = written;
        emit diagnostic({{"event","tv_hold"},{"state",on ? "on" : "off"},{"result",written ? "requested" : "failed"}});
    }
    bool holding = false, wrote = true;
    // Fixed; only the unit tests (a friend) point them elsewhere.
    QString path = QStringLiteral("/run/rupert-surface/hold-request");
    QString marker = QStringLiteral("/run/rupert-surface/tv-held");
};
