#pragma once
#include <QObject>
#include <QSaveFile>

// Wakes the panel, or keeps it awake, from the interface: the same fixed mailbox a ring at the door uses
// (/run/rupert-surface/wake-request, "ring"; doorbell_alert.h), which the power service takes as a touch. For a recipe
// that arrives and while one is open; how often and how long is the interface's (presenters/RecipesPresenter.qml).
class ScreenWake : public QObject {
    Q_OBJECT
public:
    explicit ScreenWake(QObject *parent = nullptr) : QObject(parent) {}
    Q_INVOKABLE bool wake() {
        QSaveFile f(QStringLiteral("/run/rupert-surface/wake-request"));
        return f.open(QIODevice::WriteOnly) && f.write("ring", 4) == 4 && f.commit();
    }
};
