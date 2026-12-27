#pragma once
#include "capabilities.h"
#include <QByteArray>
#include <QHash>
#include <QJsonObject>
#include <QTimer>

// The family's messages on this tablet (protocol/comms-v1.md). Threads, people and messages; which
// service carries them is not known here, and a thread says itself what may be sent into it.
//
//   comms     { online, me, quiet, threads: [{ id, title, people: [{ id, name }], can, unseen }] },
//             or undefined until the gateway has said so in this session
//   chats     { <thread>: { messages: [...], more } }: oldest first; each message as the contract's,
//             with `from`, and `waiting`: true for one that is only on this tablet so far
//   media     { "<id>/<variant>": url | "" }: asked for and here, or "" when there is none
//
// What is written here is shown at once as `sending`. It stays on the tablet, with its recording or
// picture, until the gateway has answered for its id; a message that was not taken, or not answered
// for, is `failed` and stays there until a person tries again (again()) or throws it away (drop()).
// Nothing is sent a second time by itself, and the same id twice is one message for the gateway.
//
// Recordings and pictures that arrive are files in the session's own runtime directory (memory, not
// the disk), the newest `filesMost` of them, gone when the surface ends.
class CommsCapability : public Capability {
    Q_OBJECT
    Q_PROPERTY(QVariant comms READ comms NOTIFY changed)
    Q_PROPERTY(QVariantMap chats READ chats NOTIFY chatsChanged)
    Q_PROPERTY(QVariantMap media READ media NOTIFY mediaChanged)
public:
    CommsCapability(SurfaceTransport *, const Switch &);
    ~CommsCapability() override;
    QVariant comms() const { return known ? QVariant(state) : QVariant(); }
    QVariantMap chats() const;
    QVariantMap media() const { return files; }
    // The id of the new message, or "" when nothing was begun: not offered, or too many waiting.
    Q_INVOKABLE QString sendText(const QString &thread, const QString &text);
    // 16 kHz, 16-bit, mono; a JPEG. Handed over once, as bytes.
    QString sendVoice(const QString &thread, const QByteArray &pcm);
    QString sendPhoto(const QString &thread, const QByteArray &jpeg);
    Q_INVOKABLE bool again(const QString &id);
    // Forget one that was never taken. One the gateway has is not this tablet's to remove.
    Q_INVOKABLE bool drop(const QString &id);
    Q_INVOKABLE bool older(const QString &thread);
    Q_INVOKABLE bool seen(const QString &thread, const QString &id);
    Q_INVOKABLE bool fetch(const QString &id, const QString &variant);
    void setDirectory(const QString &path) { directory = path; }
    void frame(const QString &type, const QJsonObject &);      // SurfaceTransport's decoder for this contract
    void lost();                                               // the session ended
signals:
    void chatsChanged();
    void mediaChanged();
    // Someone else's message that was not here before and came by itself (never from a page).
    void arrived(const QString &thread, const QString &id, bool quiet);
    void diagnostic(const QJsonObject &event);
private:
    friend class SurfaceBindingTests;
    struct Out { QString id, thread, kind, text, reason; QByteArray data; qint64 at = 0, since = 0; bool sending = false; };
    static bool message(const QJsonValue &, QVariantMap &out);
    bool offered(const QString &thread, const QString &kind) const;
    QString begin(const QString &thread, const QString &kind, const QString &text, const QByteArray &data);
    void post(Out &);
    void pump();
    void tick();
    int waitingAt(const QString &id) const;
    void fail(Out &, const QString &reason);
    void put(const QVariantMap &);
    void nextFile();
    void fileDone(const QByteArray &);
    QVariantMap show(const Out &) const;
    bool known = false;
    QVariantMap state;
    struct Chat { QVariantList messages; bool more = false, fresh = false, asking = false; };
    QHash<QString, Chat> held;
    QList<Out> waiting;
    QString uploading; int uploadPart = 0;                     // the message whose parts are going out
    QTimer pumping, ticking;
    QVariantMap files; QStringList fileOrder;                  // oldest first
    QStringList wanted;                                        // "<id>/<variant>" asked for; the first is on its way
    QByteArray incoming; int incomingPart = 0; qint64 wantedAt = 0; bool asked = false;
    QString directory;
    static constexpr int waitingMost = 8, heldMost = 60, filesMost = 24;
    static constexpr qint64 answerMostMs = 100000, fileMostMs = 45000;
};
