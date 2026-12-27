#include "transport.h"
#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonArray>
#include <QTextStream>
#include <QTimer>
#include <QTemporaryDir>
#include <QUrl>
#include <QFile>
int main(int argc,char **argv) {
    QCoreApplication app(argc,argv);
    if (argc != 4) return 2;
    SurfaceModel model;
    SurfaceTransport net(&model);
    QString error;
    if (!net.configure(QString::fromLocal8Bit(argv[1]),error)) return 3;
    net.setAddressMemory(QString::fromLocal8Bit(argv[1]) + ".address");
    const bool sendEvent = QString::fromLocal8Bit(argv[3]) == "send";
    const bool sendLight = QString::fromLocal8Bit(argv[3]) == "light";
    // "tv:<key>,<key>,...": advertise the TV capability and press each key once, in order,
    // as soon as the TV is usable. A key the row does not offer is still attempted, so the
    // local refusal can be observed.
    const QString mode = QString::fromLocal8Bit(argv[3]);
    const QStringList tvKeys = mode.startsWith("tv:") ? mode.mid(3).split(',', Qt::SkipEmptyParts) : QStringList();
    net.setTvEnabled(mode.startsWith("tv"));
    bool tvPressed = false;
    // "room:level=30", "room:tone=blue", "room:scene=night" or "room:power=on": advertise the room capability
    // and make that one request once, as soon as it can be made.
    // A trailing "@N" asks of group row N instead of the first (a room with its ceiling has two).
    QStringList roomAsk = mode.startsWith("room:") ? mode.mid(5).split('=') : QStringList();
    int roomRow = 0;
    if (roomAsk.size() == 2 && roomAsk[1].contains('@')) { roomRow = roomAsk[1].section('@',1).toInt(); roomAsk[1] = roomAsk[1].section('@',0,0); }
    net.setLightGroupsEnabled(mode.startsWith("room:") || mode=="room");
    // "lights:<target>,<kind>=<value>", for example "lights:room,scene=morning",
    // "lights:kitchen,level=40", "lights:room,power=off": advertise room-lights-v1, print the
    // room as it is reported, and make that one request once, as soon as the room is enabled.
    // "lights" alone only watches.
    const bool roomLights = mode.startsWith("lights");
    net.setRoomLightsEnabled(roomLights);
    QString lightsTarget, lightsKind, lightsValue; bool lightsAsked = false; QString lightsView;
    if (mode.startsWith("lights:")) {
        const auto spec = mode.mid(7); lightsTarget = spec.section(',',0,0);
        lightsKind = spec.section(',',1).section('=',0,0); lightsValue = spec.section('=',1);
    }
    // "doorbell": advertise doorbell-v1 (and nothing else optional), print the doorbell as it is
    // reported and each new event, and the assembled clip's size and first bytes once it is
    // ready. Clips are written to a temporary directory removed on exit. The probe asks for
    // nothing itself: the binding asks for a clip, once, when told one exists.
    const bool doorbell = mode == "doorbell";
    net.setDoorbellEnabled(doorbell);
    QTemporaryDir clips;
    if (doorbell) net.setClipDirectory(clips.path());
    QString doorbellView;
    QObject::connect(&net,&SurfaceTransport::doorbellEvent,[&](const QString &id,const QString &kind) {
        QTextStream(stdout) << QJsonDocument(QJsonObject{{"event","doorbell_event"},{"id",id},{"kind",kind}}).toJson(QJsonDocument::Compact) << Qt::endl;
    });
    bool roomAsked = false;
    QString roomView;
    QString tvView;
    QObject::connect(&net,&SurfaceTransport::tvResult,[&](const QString &action,const QString &key,const QString &outcome) {
        QTextStream(stdout) << QJsonDocument(QJsonObject{{"event","tv_result"},{"action_id",action},{"key",key},{"outcome",outcome}}).toJson(QJsonDocument::Compact) << Qt::endl;
    });
    bool sent = false, offlineTried = false;
    QObject::connect(&net,&SurfaceTransport::statusChanged,[&] {
        if (mode.startsWith("room") && net.lightGroups().isValid()) {
            const QJsonObject view{{"event","room_view"},{"groups",QJsonArray::fromVariantList(net.lightGroups().toList())},
                                   {"scenes",QJsonArray::fromVariantList(net.scenes().toList())}};
            const QString text = QJsonDocument(view).toJson(QJsonDocument::Compact);
            if (text != roomView) { roomView = text; QTextStream(stdout) << text << Qt::endl; }
            const auto row = net.lightGroups().toList().value(roomRow).toMap();
            if (!roomAsked && roomAsk.size() == 2 && row.value(roomAsk[0] == "power" ? "switchEnabled" : "enabled").toBool()) {
                roomAsked = true;
                QTimer::singleShot(50,&net,[&,row] {
                    if (roomAsk[0] == "level") net.setGroupLevel(row.value("id").toString(),roomAsk[1].toInt());
                    else if (roomAsk[0] == "tone") net.setGroupTone(row.value("id").toString(),roomAsk[1]);
                    else if (roomAsk[0] == "power") net.setGroupPower(row.value("id").toString(),roomAsk[1] == "on");
                    else net.setScene(roomAsk[1]);
                });
            }
        }
        if (roomLights && net.roomLights().isValid()) {
            const auto room = net.roomLights().toMap();
            const QString text = QJsonDocument(QJsonObject{{"event","room_lights_view"},{"room",QJsonObject::fromVariantMap(room)}}).toJson(QJsonDocument::Compact);
            if (text != lightsView) { lightsView = text; QTextStream(stdout) << text << Qt::endl; }
            if (!lightsAsked && !lightsKind.isEmpty() && room.value("enabled").toBool()) {
                lightsAsked = true;
                QTimer::singleShot(50,&net,[&] {
                    QVariant value = lightsValue;
                    if (lightsKind == "power") value = lightsValue == "on";
                    else if (lightsKind == "level") value = lightsValue.toInt();
                    const bool accepted = net.roomLightSet(lightsTarget,lightsKind,value);
                    QTextStream(stdout) << QJsonDocument(QJsonObject{{"event","room_light_request"},{"accepted",accepted}}).toJson(QJsonDocument::Compact) << Qt::endl;
                });
            }
        }
        if (doorbell) {
            QJsonObject view{{"event","doorbell_view"},{"known",net.doorbell().isValid()}};
            if (net.doorbell().isValid()) view["doorbell"] = QJsonObject::fromVariantMap(net.doorbell().toMap());
            const QString text = QJsonDocument(view).toJson(QJsonDocument::Compact);
            if (text != doorbellView) {
                doorbellView = text; QTextStream(stdout) << text << Qt::endl;
                const auto latest = net.doorbell().toMap().value("latest").toMap();
                QFile clip(QUrl(latest.value("clipUrl").toString()).toLocalFile());
                if (latest.value("clipState").toString() == "ready" && clip.open(QIODevice::ReadOnly)) {
                    const auto bytes = clip.readAll();
                    QTextStream(stdout) << QJsonDocument(QJsonObject{{"event","doorbell_clip_file"},{"id",latest.value("id").toString()},
                        {"bytes",int(bytes.size())},{"head",QString::fromLatin1(bytes.left(6))}}).toJson(QJsonDocument::Compact) << Qt::endl;
                }
            }
        }
        const auto tvRows = net.tvs().toList();
        if (mode.startsWith("tv")) {
            QJsonObject view{{"event","tv_view"},{"known",net.tvs().isValid()}};
            if (!tvRows.isEmpty()) view["row"] = QJsonObject::fromVariantMap(tvRows.first().toMap());
            const QString text = QJsonDocument(view).toJson(QJsonDocument::Compact);
            if (text != tvView) { tvView = text; QTextStream(stdout) << text << Qt::endl; }
        }
        if (!tvPressed && !tvKeys.isEmpty() && !tvRows.isEmpty() && tvRows.first().toMap().value("enabled").toBool()) {
            tvPressed = true;
            const auto id = tvRows.first().toMap().value("id").toString();
            QTimer::singleShot(50,&net,[&,id] {
                for (const auto &key : tvKeys) {
                    const bool accepted = net.tvKey(id,key);
                    QTextStream(stdout) << QJsonDocument(QJsonObject{{"event","tv_press"},{"key",key},{"accepted",accepted}}).toJson(QJsonDocument::Compact) << Qt::endl;
                }
            });
        }
        if (sendLight && !net.lights().isEmpty()) {
            const auto row=net.lights().first().toMap();
            const QJsonObject view{{"event","light_view"},{"on",row.value("on").toBool()},
                {"pending",row.value("pending").toBool()},{"enabled",row.value("enabled").toBool()},
                {"status",net.lightStatus()},{"outcome",row.value("outcome").toString()}};
            QTextStream(stdout) << QJsonDocument(view).toJson(QJsonDocument::Compact) << Qt::endl;
        }
        if (sendLight && !sent && !net.lights().isEmpty()) {
            const auto light=net.lights().first().toMap();
            if (light.value("enabled").toBool()) {sent=true;QTimer::singleShot(50,&net,[&,light] {net.setLight(light.value("id").toString(),true);});}
        }
    });
    QObject::connect(&net,&SurfaceTransport::diagnostic,[&](const QJsonObject &e) {
        QTextStream(stdout) << QJsonDocument(e).toJson(QJsonDocument::Compact) << Qt::endl;
        if (sent && !offlineTried && e.value("event") == QJsonValue("transport_status") && e.value("status").toString().startsWith("Offline")) {
            offlineTried = true;
            QTimer::singleShot(50,&model,[&] { model.interact("relax",true); });
        }
        if (sendEvent && !sent && e.value("event") == QJsonValue("gateway_snapshot_applied")) {
            sent = true;
            QTimer::singleShot(50,&model,[&] { model.interact("relax",true); });
        }
    });
    net.start(); QTimer::singleShot(QString::fromLocal8Bit(argv[2]).toInt(),&app,&QCoreApplication::quit);
    return app.exec();
}
