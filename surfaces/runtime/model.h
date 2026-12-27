#pragma once
#include <QObject>
#include <QJsonObject>
#include <QJsonArray>
#include <QVariantList>
#include <QHash>

// The only interface between untrusted definitions and the bundled UI.
class SurfaceModel : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString title READ title NOTIFY changed)
    Q_PROPERTY(QVariantList controls READ controls NOTIFY changed)
    Q_PROPERTY(QString feedback READ feedback NOTIFY feedbackChanged)
    Q_PROPERTY(QString delivery READ delivery NOTIFY deliveryChanged)
public:
    explicit SurfaceModel(QString cache = {}, QObject *parent = nullptr);
    static bool validate(const QByteArray &, QJsonObject &, QString &);
    bool load(const QString &path, QString &error);
    bool accept(const QByteArray &, QString &error);
    QString fingerprint() const;
    bool applyPatch(const QByteArray &, QString &error);
    void setMockGateway(const QString &mode, int delayMs = 600, int timeoutMs = 2000);
    QString delivery() const { return deliveryMessage; }
    QString title() const { return state.value("title").toString(); }
    QVariantList controls() const { return state.value("controls").toArray().toVariantList(); }
    QString feedback() const { return message; }
    Q_INVOKABLE void interact(const QString &id, const QVariant &value);
signals:
    void changed();
    void feedbackChanged();
    void eventEmitted(const QJsonObject &event);
    void deliveryChanged();
private:
    bool persist(const QJsonObject &, QString &);
    QJsonObject state;
    QString cachePath, message;
    quint64 sequence = 0;
    QString mockMode, deliveryMessage = "No gateway · local changes only";
    QHash<quint64, QString> pending;
    int mockDelayMs = 600, mockTimeoutMs = 2000;
    void finishDelivery(quint64 sequence, const QString &outcome);
};
