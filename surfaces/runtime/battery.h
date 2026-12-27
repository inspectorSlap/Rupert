#pragma once
#include <QObject>
#include <QVariant>
#include <QTimer>
#include <QDir>
#include <QFile>

// The battery as the fuel gauge reports it. Read-only, re-read every five seconds.
//
// percent: a whole number 0 to 100, or undefined when no battery reports one.
//
// charging: true only while the gauge itself says so twice over: its status reads "Charging"
// and it measures current flowing into the battery. false when the gauge answers and that is
// not the case. Undefined when no battery reports a status and a current. A charger being
// plugged in is never used: on this hardware the charge guard can hold charging off with the
// charger connected, and a full battery on its charger takes no current, so "plugged in" and
// "charging" are different facts and only the second is offered.
class BatteryLevel : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariant percent READ percent NOTIFY changed)
    Q_PROPERTY(QVariant charging READ charging NOTIFY changed)
public:
    explicit BatteryLevel(QObject *parent = nullptr) : QObject(parent) {
        timer.setInterval(5000);
        connect(&timer, &QTimer::timeout, this, &BatteryLevel::refresh);
        timer.start();
        refresh();
    }
    QVariant percent() const { return value; }
    QVariant charging() const { return flow; }
    void refresh() {
        QVariant next, nextFlow;
        const QDir supplies(root);
        const auto names = supplies.entryList(QDir::Dirs | QDir::NoDotAndDotDot);
        for (int i = 0; i < qMin(16, int(names.size())) && !next.isValid(); ++i) {
            QFile type(supplies.filePath(names[i] + "/type"));
            if (!type.open(QIODevice::ReadOnly) || type.read(32).trimmed() != "Battery") continue;
            QFile capacity(supplies.filePath(names[i] + "/capacity"));
            if (!capacity.open(QIODevice::ReadOnly)) continue;
            bool ok = false;
            const int read = capacity.read(16).trimmed().toInt(&ok);
            if (!ok || read < 0 || read > 100) continue;
            next = read;
            // Same battery, or nothing: a status from one supply is never joined to a current
            // from another.
            QFile status(supplies.filePath(names[i] + "/status")), current(supplies.filePath(names[i] + "/current_now"));
            if (!status.open(QIODevice::ReadOnly) || !current.open(QIODevice::ReadOnly)) continue;
            const auto word = status.read(32).trimmed();
            static const QList<QByteArray> known{"Charging", "Discharging", "Not charging", "Full"};
            bool number = false;
            const qlonglong microamps = current.read(24).trimmed().toLongLong(&number);
            if (!known.contains(word) || !number) continue;
            nextFlow = word == "Charging" && microamps > 0;
        }
        if (next == value && nextFlow == flow) return;
        value = next; flow = nextFlow;
        emit changed();
    }
signals:
    void changed();
private:
    friend class SurfaceBindingTests;
    QString root = "/sys/class/power_supply";
    QVariant value, flow;
    QTimer timer;
};
