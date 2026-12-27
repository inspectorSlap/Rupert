#pragma once
#include <QFile>
#include <QObject>
#include <QSaveFile>

// Light or dark, for a pack that draws both (its Tokens say `twoLooks`). The choice is the person's: it is made in
// settings, kept in one word beside the saved interface and read again at the next start.
// Nothing kept, or not one of the two words: dark.
class Appearance : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString mode READ mode NOTIFY modeChanged)
public:
    explicit Appearance(const QString &file = {}, QObject *parent = nullptr) : QObject(parent), path(file) {
        QFile kept(path);
        if (!path.isEmpty() && kept.open(QIODevice::ReadOnly) && kept.read(16).trimmed() == "light") now = "light";
    }
    QString mode() const { return now; }
    // Shown at once. False: shown, but not kept (no place to keep it, or the disk refused).
    Q_INVOKABLE bool setMode(const QString &mode) {
        if (mode != "light" && mode != "dark") return false;
        if (mode != now) { now = mode; emit modeChanged(); }
        QSaveFile file(path);
        return !path.isEmpty() && file.open(QIODevice::WriteOnly) && file.write(mode.toLatin1() + '\n') > 0 && file.commit();
    }
signals:
    void modeChanged();
private:
    QString path, now = "dark";
};
