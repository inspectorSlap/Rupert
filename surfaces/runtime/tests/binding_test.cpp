#include <QtTest>
#include "transport.h"
#include "brightness.h"
#include "battery.h"
#include "doorbell_alert.h"
#include "tv_hold.h"
#include "doorbell_call_sound.h"
#include "speaker.h"
#include "comms.h"
#include "household.h"
#include "appearance.h"
#include "voice_note.h"
#include "message_alert.h"
class SurfaceBindingTests : public QObject {
    Q_OBJECT
    const QString event="11111111-1111-1111-1111-111111111111";
    // tv-titles-v1.
    // Invented titles. A ref is 16 to 24 characters the gateway issued; it names nothing.
    const QString refA="RefAaaaaaaaaaaaa1",refB="RefBbbbbbbbbbbbb2",refC="RefCccccccccccccc3",thumbA="ThumbAaaaaaaaaaa1",thumbB="ThumbBbbbbbbbbbb2";
    const QString searchId="22222222-2222-4222-8222-222222222222";
    // The smallest thing the contract calls a JPEG: the frame's check is its first three bytes
    // and its size. Whether it decodes to a picture is the store's (title_thumbs.h).
    const QByteArray jpegBytes=QByteArray::fromHex("ffd8ffdb0043")+QByteArray(64,'\x01')+QByteArray::fromHex("ffd9");
    void seed(SurfaceTransport &t) {
        t.ready=true;t.lastReceive.start();t.activeLightControl="left";t.latestLightEvent=event;
        t.lightStates={QVariantMap{{"id","left"},{"label","Left"},{"available",true},{"on",false}}};
        t.pending[event]=t.uptime.elapsed();t.lightRequests[event]=true;t.lightOutcomes["left"]="sending";
    }
    QString outcome(SurfaceTransport &t) {return t.lights().first().toMap().value("outcome").toString();}
    void ack(SurfaceTransport &t) {t.message({{"v",1},{"type","ack"},{"event_id",event},{"outcome","received"},{"execution","pending"}});}
    void result(SurfaceTransport &t,QString execution,QJsonValue observed) {t.message({{"v",1},{"type","action_result"},{"event_id",event},{"execution",execution},{"observed",observed}});}
private slots:
    void outcomeSurvivesPollingAndRejectsLateResult() {
        SurfaceModel m;SurfaceTransport t(&m);seed(t);QCOMPARE(outcome(t),"sending");ack(t);QCOMPARE(outcome(t),"received");
        result(t,"state-confirmed",true);QCOMPARE(outcome(t),"confirmed");
        t.message({{"v",1},{"type","lighting"},{"lights",QJsonArray{QJsonObject{{"id","left"},{"label","Left"},{"available",true},{"on",true}}}}});
        QCOMPARE(outcome(t),"confirmed");result(t,"unknown",QJsonValue::Null);QCOMPARE(outcome(t),"confirmed");
    }
    void aLightIsLoggedOnlyWhenItChanges() {
        // The states come every few seconds; logging each one filled half of a tablet's log.
        SurfaceModel m;SurfaceTransport t(&m);seed(t);QStringList logged;
        connect(&t,&SurfaceTransport::diagnostic,[&](const QJsonObject &e){if (e.value("stage")==QJsonValue("tablet_state_received")) logged.append(e.value("control").toString()+(!e.value("available").toBool()?" away":e.value("observed").toBool()?" on":" off"));});
        const auto states=[&](QJsonValue left,QJsonValue right){QJsonArray rows;for (const auto &[id,on] : {std::pair{QString("left"),left},std::pair{QString("right"),right}}) rows.append(QJsonObject{{"id",id},{"label",id},{"available",on.isBool()},{"on",on}});t.message({{"v",1},{"type","lighting"},{"lights",rows}});};
        states(true,false);states(true,false);states(true,false);QCOMPARE(logged,(QStringList{"left on","right off"}));
        states(true,true);states(true,true);QCOMPARE(logged.mid(2),QStringList{"right on"});
        states(QJsonValue::Null,true);states(QJsonValue::Null,true);states(true,true);QCOMPARE(logged.mid(3),(QStringList{"left away","left on"}));QVERIFY(t.ready);
    }
    void disconnectAndTimeoutAreUnknown() {
        SurfaceModel m;SurfaceTransport t(&m);seed(t);t.retry();QCOMPARE(outcome(t),"unknown");QVERIFY(!t.lights().first().toMap().value("enabled").toBool());
        SurfaceTransport timeout(&m);seed(timeout);timeout.pending[event]=-6000;
        QMetaObject::invokeMethod(&timeout.watchdog,"timeout",Qt::DirectConnection);QCOMPARE(outcome(timeout),"unknown");QVERIFY(timeout.lightRequests.isEmpty());
    }
    void aLateAckForARequestGivenUpOnIsDroppedNotFatal() {
        // A receipt held up past 5 s used to end the whole session.
        SurfaceModel m;
        // The watchdog also pings: no socket here, so the probe stands in for it.
        const auto watch=[](SurfaceTransport &t){t.sendProbe=[](const QJsonObject &){return true;};QMetaObject::invokeMethod(&t.watchdog,"timeout",Qt::DirectConnection);};
        SurfaceTransport t(&m);seed(t);t.pending[event]=-6000;watch(t);
        QCOMPARE(outcome(t),"unknown");QVERIFY(t.ready);
        ack(t);QVERIFY(t.ready);QCOMPARE(outcome(t),"unknown");
        result(t,"state-confirmed",true);QVERIFY(t.ready);QCOMPARE(outcome(t),"unknown");      // never turned into a success
        QVERIFY(t.lights().first().toMap().value("enabled").toBool());                           // free for the next request
        // A receipt for an id this session never sent still ends it.
        t.message({{"v",1},{"type","ack"},{"event_id","22222222-2222-2222-2222-222222222222"},{"outcome","received"},{"execution","pending"}});
        QVERIFY(!t.ready);
        // The same for a group request and a room-lights request.
        SurfaceTransport g(&m);roomSeed(g);roomWait(g,"level","level:room",30);g.pending[event]=-6000;watch(g);
        QCOMPARE(group(g).value("outcome").toString(),"unknown");
        ack(g);QVERIFY(g.ready);roomResult(g,"state-confirmed");QVERIFY(g.ready);QCOMPARE(group(g).value("outcome").toString(),"unknown");
        SurfaceTransport r(&m);lightsSeed(r);lightsWait(r,"room","power",true);r.pending[event]=-6000;watch(r);
        QCOMPARE(r.roomLights().toMap().value("outcome").toMap().value("result").toString(),"unknown");
        ack(r);QVERIFY(r.ready);
        // A new session remembers nothing of the old one's ids.
        r.retry();QVERIFY(r.expired.isEmpty());r.reconnect.stop();r.ready=true;r.lastReceive.start();ack(r);QVERIFY(!r.ready);
    }
    void unconfirmedAndContradictoryResult() {
        SurfaceModel m;SurfaceTransport t(&m);seed(t);ack(t);result(t,"unknown",false);QCOMPARE(outcome(t),"unknown");
        SurfaceTransport bad(&m);seed(bad);ack(bad);result(bad,"state-confirmed",false);QCOMPARE(outcome(bad),"unknown");QVERIFY(!bad.ready);
    }
    void powerPhaseFailsClosedAndPreservesBrightness() {
        ScreenBrightness b;
        for (const auto &phase : {"awake","dim","off"}) {
            b.applyState(QJsonDocument(QJsonObject{{"version",1},{"updated",100},{"percent",80},{"phase",phase}}).toJson(),101);
            QCOMPARE(b.phase(),QString(phase));QCOMPARE(b.percent(),80);QVERIFY(b.available());
        }
        b.applyState(R"({"version":1,"updated":100,"percent":80,"phase":"off"})",106);QCOMPARE(b.phase(),"unknown");QVERIFY(!b.available());
        b.applyState(R"({"version":1,"updated":100,"percent":80,"phase":"unexpected"})",101);QCOMPARE(b.phase(),"unknown");
        b.applyState(R"({"version":1,"updated":100,"percent":80})",101);QCOMPARE(b.phase(),"unknown");QVERIFY(b.available());
        b.applyState(QByteArray(1025,'x'),101);QCOMPARE(b.phase(),"unknown");QVERIFY(!b.available());
    }
    void connectionPhaseTracksReadiness() {
        SurfaceModel m;SurfaceTransport t(&m);
        QCOMPARE(t.connectionPhase(),"offline");QVERIFY(!t.synchronized());
        int changes=0;connect(&t,&SurfaceTransport::statusChanged,[&]{++changes;});
        t.setPhase("authenticating");QCOMPARE(t.connectionPhase(),"authenticating");QCOMPARE(changes,1);
        t.setPhase("authenticating");QCOMPARE(changes,1);                       // no change, no signal
        // Anything received before the first snapshot is a protocol error: back to offline.
        t.message({{"v",1},{"type","pong"}});QCOMPARE(t.connectionPhase(),"offline");QVERIFY(!t.synchronized());
        // A lost session is offline however it was lost, and never reports synchronized.
        SurfaceTransport live(&m);seed(live);live.phase="synchronized";live.retry();
        QCOMPARE(live.connectionPhase(),"offline");QVERIFY(!live.synchronized());
        // start() without a configuration attempts nothing and claims nothing.
        SurfaceTransport idle(&m);idle.start();QCOMPARE(idle.connectionPhase(),"offline");
    }
    QByteArray mailbox(QJsonObject extra,int updated=100) {
        QJsonObject d{{"version",1},{"updated",updated},{"percent",62},{"phase","awake"}};
        for (auto it=extra.begin();it!=extra.end();++it) d[it.key()]=it.value();
        return QJsonDocument(d).toJson(QJsonDocument::Compact);
    }
    void configuredDurationsAreReadOnlyAndFailClosed() {
        ScreenBrightness b;
        b.applyState(mailbox({}),101);                                           // an older daemon
        QVERIFY(b.available());QVERIFY(!b.dimSeconds().isValid());QVERIFY(!b.offSeconds().isValid());QVERIFY(!b.batterySleepSeconds().isValid());
        b.applyState(mailbox({{"dim_seconds",120},{"off_seconds",300},{"battery_suspend_seconds",0}}),101);
        QCOMPARE(b.dimSeconds(),QVariant(120));QCOMPARE(b.offSeconds(),QVariant(300));QCOMPARE(b.batterySleepSeconds(),QVariant(0));
        for (const QJsonValue &bad : {QJsonValue(-1),QJsonValue(7201),QJsonValue(1.5),QJsonValue("120"),QJsonValue(true),QJsonValue(QJsonValue::Null)}) {
            b.applyState(mailbox({{"dim_seconds",bad},{"off_seconds",300}}),101);
            QVERIFY(!b.dimSeconds().isValid());QCOMPARE(b.offSeconds(),QVariant(300));
        }
        b.applyState(mailbox({{"dim_seconds",120}}),106);                         // stale mailbox
        QVERIFY(!b.available());QVERIFY(!b.dimSeconds().isValid());
    }
    void brightnessWriteIsAcknowledgedBySerial() {
        QTemporaryDir dir;ScreenBrightness b;b.requestPath=dir.filePath("request");b.statePath=dir.filePath("none");
        auto sent=[&]{QFile f(b.requestPath);return f.open(QIODevice::ReadOnly)?f.readAll():QByteArray();};
        // No acknowledging daemon: the old bare request, and no claim about the result.
        b.applyState(mailbox({}),101);QCOMPARE(b.writeState(),"unavailable");QCOMPARE(b.writeReason(),"no-acknowledgement");
        b.setPercent(40);QCOMPARE(sent(),QByteArray("40"));QCOMPARE(b.writeState(),"unavailable");
        // An acknowledging daemon that last handled serial 7 for some earlier runtime.
        b.applyState(mailbox({{"request_serial",7},{"request_result","applied"}}),101);
        QCOMPARE(b.writeState(),"idle");QCOMPARE(b.writeReason(),"");
        b.setPercent(55);QCOMPARE(sent(),QByteArray("55 8"));QCOMPARE(b.writeState(),"pending");
        // The same percent showing up is not an acknowledgement; nor is the older serial.
        b.applyState(mailbox({{"percent",55},{"request_serial",7},{"request_result","applied"}}),101);QCOMPARE(b.writeState(),"pending");
        b.applyState(mailbox({{"percent",55},{"request_serial",8},{"request_result","applied"}}),101);QCOMPARE(b.writeState(),"applied");
        // A second request; the daemon reports it could not apply it.
        b.setPercent(90);QCOMPARE(sent(),QByteArray("90 9"));QCOMPARE(b.writeState(),"pending");
        b.applyState(mailbox({{"request_serial",9},{"request_result","failed"}}),101);
        QCOMPARE(b.writeState(),"failed");QCOMPARE(b.writeReason(),"not-applied");
        // Rapid requests: only the newest is waited for.
        b.setPercent(10);b.setPercent(20);QCOMPARE(sent(),QByteArray("20 11"));
        b.applyState(mailbox({{"request_serial",10},{"request_result","applied"}}),101);QCOMPARE(b.writeState(),"pending");
        b.applyState(mailbox({{"request_serial",11},{"request_result","applied"}}),101);QCOMPARE(b.writeState(),"applied");
        // No answer in time is a failure, and a late answer for it is then ignored.
        b.setPercent(30);b.writeTimeoutMs=0;QTest::qWait(5);b.refresh();
        QCOMPARE(b.writeState(),"failed");QCOMPARE(b.writeReason(),"timeout");
        // Out-of-range and unavailable requests write nothing.
        QFile::remove(b.requestPath);b.applyState(mailbox({{"request_serial",12}}),101);
        b.setPercent(0);b.setPercent(101);QVERIFY(!QFile::exists(b.requestPath));
        b.applyState(mailbox({{"request_serial",12}}),106);b.setPercent(50);QVERIFY(!QFile::exists(b.requestPath));
        // A request that cannot be written is a failure, not a silent success.
        b.applyState(mailbox({{"request_serial",12}}),101);b.requestPath=dir.filePath("missing/request");
        b.setPercent(50);QCOMPARE(b.writeState(),"failed");QCOMPARE(b.writeReason(),"mailbox-write");
        // Malformed acknowledgement fields mean the daemon cannot acknowledge.
        ScreenBrightness c;
        for (const QJsonValue &bad : {QJsonValue(-1),QJsonValue(1.5),QJsonValue("7"),QJsonValue(1e12)}) {
            c.applyState(mailbox({{"request_serial",bad}}),101);QCOMPARE(c.writeState(),"unavailable");
        }
    }
    // ---- TV -------------------------------------------------------------------------------
    QJsonObject tvRow(QJsonValue power=true,QJsonValue muted=QJsonValue::Null,QJsonArray keys={"power_on","power_off","up","ok","mute_toggle"}) {
        return {{"id","tv"},{"available",true},{"power",power},{"muted",muted},{"keys",keys}};
    }
    void tvFrame(SurfaceTransport &t,QJsonArray rows) {t.message({{"v",1},{"type","tv"},{"tvs",rows}});}
    void tvReply(SurfaceTransport &t,QString id,QString outcome) {t.message({{"v",1},{"type","tv_result"},{"action_id",id},{"outcome",outcome}});}
    QVariantMap tv(SurfaceTransport &t) {return t.tvs().toList().value(0).toMap();}
    // A session that is synchronized with a TV reported, without a socket: a key is put in
    // the waiting table exactly as tvKey() does after a successful send.
    void tvSeed(SurfaceTransport &t) {
        t.ready=true;t.tvEnabled=true;t.lastReceive.start();tvFrame(t,{tvRow()});
    }
    QString tvWait(SurfaceTransport &t,QString id,QString key) {
        t.tvPending.insert(id,{"tv",key,t.uptime.elapsed()});t.tvLastAction["tv"]=id;t.tvLastKey["tv"]=key;t.tvLastOutcome["tv"]="sending";return id;
    }
    void tvIsAbsentUntilTheGatewayReportsOne() {
        SurfaceModel m;SurfaceTransport t(&m);t.ready=true;t.tvEnabled=true;t.lastReceive.start();
        QVERIFY(!t.tvs().isValid());                                   // undefined in QML
        QVERIFY(!t.tvKey("tv","up"));
        tvFrame(t,{tvRow(false,true)});
        const auto row=tv(t);
        QCOMPARE(row.value("id").toString(),"tv");QVERIFY(row.value("enabled").toBool());
        QCOMPARE(row.value("power"),QVariant(false));QCOMPARE(row.value("muted"),QVariant(true));
        QCOMPARE(row.value("keys").toStringList(),QStringList({"power_on","power_off","up","ok","mute_toggle"}));
        QCOMPARE(row.value("lastOutcome").toString(),"idle");
        // Unknown power and mute stay null: never false.
        tvFrame(t,{tvRow(QJsonValue::Null,QJsonValue::Null)});
        QVERIFY(tv(t).value("power").isNull());QVERIFY(tv(t).value("muted").isNull());
        // An unavailable TV has no state and offers nothing.
        tvFrame(t,{QJsonObject{{"id","tv"},{"available",false},{"power",QJsonValue::Null},{"muted",QJsonValue::Null},{"keys",QJsonArray{}}}});
        QVERIFY(!tv(t).value("enabled").toBool());QVERIFY(t.ready);
        // A lost session forgets the TV until it is reported again.
        t.retry();QVERIFY(!t.tvs().isValid());
    }
    void tvFramesAreValidatedStrictly() {
        SurfaceModel m;
        const QList<QJsonArray> bad{
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",false}}},                               // no keys
            {QJsonObject{{"id","TV"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{}}}},
            {QJsonObject{{"id","tv"},{"available","yes"},{"power",true},{"muted",false},{"keys",QJsonArray{}}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power","on"},{"muted",false},{"keys",QJsonArray{}}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",1},{"keys",QJsonArray{}}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",false},{"keys","up"}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{"KEY_UP"}}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{"up","up"}}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{7}}}},
            {QJsonObject{{"id","tv"},{"available",false},{"power",false},{"muted",QJsonValue::Null},{"keys",QJsonArray{}}}},   // unavailable but "off"
            {QJsonObject{{"id","tv"},{"available",false},{"power",QJsonValue::Null},{"muted",QJsonValue::Null},{"keys",QJsonArray{"up"}}}},
            {QJsonObject{{"id","tv"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{}},{"entity","x"}}},
            {tvRow(),tvRow()},                                                                                            // duplicate id
            {QJsonObject{{"id","a"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{}}},
             QJsonObject{{"id","b"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{}}},
             QJsonObject{{"id","c"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{}}}}};
        for (const auto &rows : bad) {
            SurfaceTransport t(&m);tvSeed(t);tvFrame(t,rows);
            QVERIFY2(!t.ready,QJsonDocument(rows).toJson(QJsonDocument::Compact));QVERIFY(!t.tvs().isValid());
        }
        // A runtime that did not ask for TV treats a TV frame or result as a protocol error.
        SurfaceTransport off(&m);off.ready=true;off.lastReceive.start();tvFrame(off,{tvRow()});QVERIFY(!off.ready);
        SurfaceTransport off2(&m);off2.ready=true;off2.lastReceive.start();tvReply(off2,event,"sent");QVERIFY(!off2.ready);
    }
    void appsFrame(SurfaceTransport &t,QJsonObject over={}) {
        QJsonObject f{{"v",1},{"type","tv_apps"},{"tv","tv"},{"front","app_netflix"},
                      {"recent",QJsonArray{QJsonObject{{"app","app_netflix"},{"at","2026-12-09T16:20:00Z"}},QJsonObject{{"app","app_youtube"},{"at","2026-12-08T10:00:00Z"}}}},
                      {"pins",QJsonArray{QJsonObject{{"label","House of the Lantern"},{"app","app_hbo"}}}}};
        for (auto it=over.constBegin();it!=over.constEnd();++it) f[it.key()]=it.value();
        t.message(f);
    }
    void whatIsOnTheTvAndItsRecents() {
        SurfaceModel m;SurfaceTransport t(&m);tvSeed(t);
        QVERIFY(!t.tvApps().isValid());                                 // undefined until reported
        QVERIFY(!t.tvRecentRemove("tv","app_netflix"));                 // nothing to remove yet
        appsFrame(t);QVERIFY(t.ready);
        const auto a=t.tvApps().toMap();
        QCOMPARE(a.value("tv").toString(),"tv");QCOMPARE(a.value("front").toString(),"app_netflix");
        QCOMPARE(a.value("recent").toList().size(),2);QCOMPARE(a.value("recent").toList().value(1).toMap().value("app").toString(),"app_youtube");
        QCOMPARE(a.value("pins").toList().value(0).toMap().value("label").toString(),"House of the Lantern");
        appsFrame(t,{{"front",QJsonValue::Null}});QVERIFY(t.tvApps().toMap().value("front").isNull());
        // Only an app in the recents shown now, for this TV, and only while connected.
        QVERIFY(!t.tvRecentRemove("tv","app_hbo"));QVERIFY(!t.tvRecentRemove("other","app_netflix"));
        t.retry();QVERIFY(!t.tvApps().isValid());QVERIFY(!t.tvRecentRemove("tv","app_netflix"));
    }
    void tvAppsFramesAreValidatedStrictly() {
        SurfaceModel m;
        const QList<QJsonObject> bad{
            {{"tv","TV"}},{{"front","netflix"}},{{"front",7}},{{"recent","x"}},{{"pins",QJsonObject{}}},
            {{"recent",QJsonArray{QJsonObject{{"app","app_netflix"},{"at","yesterday"}}}}},
            {{"recent",QJsonArray{QJsonObject{{"app","app_netflix"},{"at","2026-12-09T16:20:00Z"}},QJsonObject{{"app","app_netflix"},{"at","2026-12-09T16:20:00Z"}}}}},
            {{"recent",QJsonArray{QJsonObject{{"app","app_netflix"},{"at","2026-12-09T16:20:00Z"},{"title","x"}}}}},
            {{"pins",QJsonArray{QJsonObject{{"label",""},{"app","app_hbo"}}}}},
            {{"pins",QJsonArray{QJsonObject{{"label",QString(41,'x')},{"app","app_hbo"}}}}},
            {{"pins",QJsonArray{QJsonObject{{"label","a\nb"},{"app","app_hbo"}}}}},
            {{"pins",QJsonArray{QJsonObject{{"label","x"},{"app","KEY_UP"}}}}},
            {{"title","House of the Lantern"}}};
        for (const auto &over : bad) {
            SurfaceTransport t(&m);tvSeed(t);appsFrame(t,over);
            QVERIFY2(!t.ready,QJsonDocument(over).toJson(QJsonDocument::Compact));QVERIFY(!t.tvApps().isValid());
        }
        QJsonArray nine;for (int i=0;i<9;++i) nine.append(QJsonObject{{"app",QString("app_a%1").arg(i)},{"at","2026-12-09T16:20:00Z"}});
        SurfaceTransport many(&m);tvSeed(many);appsFrame(many,{{"recent",nine}});QVERIFY(!many.ready);
        // A runtime that did not ask for TV treats it as a protocol error.
        SurfaceTransport off(&m);off.ready=true;off.lastReceive.start();appsFrame(off);QVERIFY(!off.ready);
    }
    void tvKeyIsRefusedLocallyWhenItCannotBeSent() {
        SurfaceModel m;SurfaceTransport t(&m);tvSeed(t);
        QVERIFY(!t.tvKey("tv","shows"));QVERIFY(!t.tvKey("other","up"));QVERIFY(!t.tvKey("tv",""));QVERIFY(t.ready);
        for (int n=0;n<5;++n) tvWait(t,QString("0000000%1-1111-1111-1111-111111111111").arg(n),"up");
        QVERIFY(!t.tvKey("tv","up"));QVERIFY(t.ready);QCOMPARE(t.tvPending.size(),5);     // full: refused, not queued
        SurfaceTransport disabled(&m);tvSeed(disabled);disabled.tvEnabled=false;QVERIFY(!disabled.tvKey("tv","up"));
        SurfaceTransport offline(&m);tvSeed(offline);offline.ready=false;QVERIFY(!offline.tvKey("tv","up"));
        // Offered and connected, but no socket: the send fails, nothing waits, and the press is refused.
        SurfaceTransport unsent(&m);tvSeed(unsent);QVERIFY(!unsent.tvKey("tv","up"));QVERIFY(unsent.tvPending.isEmpty());
    }
    void tvResultsAreCorrelatedToTheirOwnKey() {
        SurfaceModel m;SurfaceTransport t(&m);tvSeed(t);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvResult,[&](QString a,QString k,QString o){seen.append({a,k,o});});
        const QString a="aaaaaaaa-1111-1111-1111-111111111111",b="bbbbbbbb-1111-1111-1111-111111111111",c="cccccccc-1111-1111-1111-111111111111";
        tvWait(t,a,"up");tvWait(t,b,"ok");
        QCOMPARE(tv(t).value("lastKey").toString(),"ok");QCOMPARE(tv(t).value("lastOutcome").toString(),"sending");
        tvReply(t,b,"sent");QCOMPARE(tv(t).value("lastOutcome").toString(),"sent");
        tvReply(t,a,"expired");                                       // the older key's result...
        QCOMPARE(tv(t).value("lastOutcome").toString(),"sent");       // ...does not overwrite the newer one
        QCOMPARE(seen,QList<QStringList>({{b,"ok","sent"},{a,"up","expired"}}));
        // Each key gets its first result once. Repeats, and results for keys never sent, change nothing.
        tvReply(t,b,"unknown");tvReply(t,c,"sent");tvReply(t,a,"confirmed");QCOMPARE(seen.size(),2);QVERIFY(t.ready);
        // Only a key with a reportable effect can be confirmed, and only after it was sent.
        tvWait(t,c,"power_off");tvReply(t,c,"confirmed");QCOMPARE(seen.size(),2);
        tvReply(t,c,"sent");tvReply(t,c,"confirmed");tvReply(t,c,"unconfirmed");
        QCOMPARE(seen.mid(2),QList<QStringList>({{c,"power_off","sent"},{c,"power_off","confirmed"}}));
        QCOMPARE(tv(t).value("lastOutcome").toString(),"confirmed");
        tvWait(t,a,"ok");tvReply(t,a,"sent");tvReply(t,a,"confirmed");QCOMPARE(seen.last(),QStringList({a,"ok","sent"}));
        // Malformed results end the session.
        for (const auto &bad : {QJsonObject{{"v",1},{"type","tv_result"},{"action_id","x"},{"outcome","sent"}},
                                QJsonObject{{"v",1},{"type","tv_result"},{"action_id",a},{"outcome","ok"}},
                                QJsonObject{{"v",1},{"type","tv_result"},{"action_id",a},{"outcome",true}}}) {
            SurfaceTransport s(&m);tvSeed(s);s.message(bad);QVERIFY(!s.ready);
        }
    }
    void tvKeyWithNoAnswerIsUnknownAndNeverResent() {
        SurfaceModel m;SurfaceTransport t(&m);tvSeed(t);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvResult,[&](QString a,QString k,QString o){seen.append({a,k,o});});
        const QString a="aaaaaaaa-1111-1111-1111-111111111111",b="bbbbbbbb-1111-1111-1111-111111111111";
        // An app or On may have to wake the TV first, and is waited for longer than any other key.
        QCOMPARE(SurfaceTransport::tvResultMost("up"),8000);QCOMPARE(SurfaceTransport::tvResultMost("power_off"),8000);
        QCOMPARE(SurfaceTransport::tvResultMost("app_netflix"),75000);QCOMPARE(SurfaceTransport::tvResultMost("power_on"),75000);
        tvWait(t,a,"up");t.tvPending[a].at=-9000;
        QMetaObject::invokeMethod(&t.watchdog,"timeout",Qt::DirectConnection);
        QCOMPARE(seen,QList<QStringList>({{a,"up","unknown"}}));QVERIFY(t.tvPending.isEmpty());
        QCOMPARE(t.tvLastOutcome.value("tv"),"unknown");
        // (With no socket in this test the watchdog's ping then ends the session.)
        SurfaceTransport late(&m);tvSeed(late);connect(&late,&SurfaceTransport::tvResult,[&](QString x,QString k,QString o){seen.append({x,k,o});});
        tvWait(late,a,"up");late.tvFinish(a,late.tvPending.take(a),"unknown");QCOMPARE(seen.size(),2);
        tvReply(late,a,"sent");QCOMPARE(seen.size(),2);QCOMPARE(tv(late).value("lastOutcome").toString(),"unknown");   // too late to count
        // A lost session: every key still waiting is unknown, once.
        tvWait(late,b,"ok");tvWait(late,a,"power_on");tvReply(late,a,"sent");late.retry();
        QCOMPARE(seen.last(),QStringList({b,"ok","unknown"}));QCOMPARE(seen.size(),4);QVERIFY(late.tvPending.isEmpty());QVERIFY(late.tvFollowUp.isEmpty());
    }
    // ---- typing into the TV (tv-text-v1) ----------------------------------------------------
    void textSeed(SurfaceTransport &t,QList<QJsonObject> &sent) {
        tvSeed(t);t.tvTextEnabled=true;t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
    }
    void textState(SurfaceTransport &t,QJsonValue link,QJsonValue field=QJsonValue::Null,QString tv="tv") {
        t.message({{"v",1},{"type","tv_text_state"},{"tv",tv},{"link",link},{"field",field}});
    }
    void textReply(SurfaceTransport &t,QString id,QJsonValue outcome) {t.message({{"v",1},{"type","tv_text_result"},{"action_id",id},{"outcome",outcome}});}
    void tvTextIsAbsentUntilTheGatewaySaysAndForgottenWithTheSession() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);textSeed(t,sent);
        QVERIFY(!t.tvText().isValid());                               // undefined in QML
        textState(t,"connecting");QVERIFY(t.ready);
        auto s=t.tvText().toMap();QCOMPARE(s.value("tv").toString(),"tv");QCOMPARE(s.value("link").toString(),"connecting");QVERIFY(s.value("field").isNull());
        textState(t,"open");QVERIFY(t.tvText().toMap().value("field").isNull());
        textState(t,"open",true);QCOMPARE(t.tvText().toMap().value("field"),QVariant(true));
        textState(t,"open",false);QCOMPARE(t.tvText().toMap().value("field"),QVariant(false));
        for (const auto *link : {"closed","pairing","refused","unavailable"}) {textState(t,link);QCOMPARE(t.tvText().toMap().value("link").toString(),QString(link));}
        QVERIFY(t.ready);
        t.retry();QVERIFY(!t.tvText().isValid());
    }
    void tvTextFramesAreValidatedStrictly() {
        SurfaceModel m;
        const QList<QJsonObject> bad{
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"link","closed"},{"field",false}},          // a box reported while not connected
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"link","paired"},{"field",QJsonValue::Null}},
            {{"v",1},{"type","tv_text_state"},{"tv","TV"},{"link","open"},{"field",QJsonValue::Null}},
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"link","open"},{"field","yes"}},
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"link",1},{"field",QJsonValue::Null}},
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"link","open"}},
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"link","open"},{"field",true},{"text","x"}},
            {{"v",1},{"type","tv_text_state"},{"tv","tv"},{"state","open"},{"field",true}},
            {{"v",1},{"type","tv_text_result"},{"action_id","x"},{"outcome","sent"}},
            {{"v",1},{"type","tv_text_result"},{"action_id",event},{"outcome","confirmed"}},
            {{"v",1},{"type","tv_text_result"},{"action_id",event},{"outcome",true}},
            {{"v",1},{"type","tv_text_result"},{"action_id",event},{"outcome","sent"},{"text","x"}}};
        for (const auto &frame : bad) {
            QList<QJsonObject> sent;SurfaceTransport t(&m);textSeed(t,sent);t.message(frame);
            QVERIFY2(!t.ready,QJsonDocument(frame).toJson(QJsonDocument::Compact));QVERIFY(!t.tvText().isValid());
        }
        // A runtime that did not ask for it, or asked for it without the TV, takes neither frame.
        for (const auto &[tvOn,textOn] : QList<std::pair<bool,bool>>{{true,false},{false,true},{false,false}}) {
            SurfaceTransport t(&m);t.ready=true;t.lastReceive.start();t.tvEnabled=tvOn;t.tvTextEnabled=textOn;
            textState(t,"open");QVERIFY(!t.ready);
            SurfaceTransport r(&m);r.ready=true;r.lastReceive.start();r.tvEnabled=tvOn;r.tvTextEnabled=textOn;
            textReply(r,event,"sent");QVERIFY(!r.ready);
        }
    }
    void tvTextRequestsThatCannotBeMadeSendNothing() {
        SurfaceModel m;QList<QJsonObject> sent;
        {SurfaceTransport t(&m);textSeed(t,sent);t.tvTextEnabled=false;
         QVERIFY(!t.tvKeyboard("tv",true));QVERIFY(!t.tvTextSend("tv","x"));QVERIFY(!t.tvTextEnd("tv"));}
        {SurfaceTransport t(&m);textSeed(t,sent);t.tvEnabled=false;
         QVERIFY(!t.tvKeyboard("tv",true));QVERIFY(!t.tvTextSend("tv","x"));}
        {SurfaceTransport t(&m);textSeed(t,sent);t.ready=false;
         QVERIFY(!t.tvKeyboard("tv",true));QVERIFY(!t.tvTextSend("tv","x"));QVERIFY(!t.tvTextEnd("tv"));}
        {SurfaceTransport t(&m);t.ready=true;t.tvEnabled=t.tvTextEnabled=true;t.lastReceive.start();t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
         QVERIFY(!t.tvKeyboard("tv",true));}                       // no TV reported yet
        SurfaceTransport t(&m);textSeed(t,sent);
        QVERIFY(!t.tvKeyboard("other",true));QVERIFY(!t.tvTextSend("other","x"));QVERIFY(!t.tvTextEnd("other"));
        // Lines the contract does not take are refused here, never sent to end the session.
        const QString emoji=QString::fromUtf8("\xF0\x9F\x8E\xAC");
        for (const auto &line : {QString(),QString(201,'a'),QString("two\nlines"),QString("tab\there"),QString(QChar(0x7f)),
                                 QString(QChar(0xD83C)),QString(QChar(0xDFAC))+"a",emoji.repeated(100)+"a"})
            QVERIFY2(!t.tvTextSend("tv",line),qPrintable(line.left(20)));
        QVERIFY(sent.isEmpty());
        QVERIFY(t.tvTextSend("tv",emoji.repeated(100)));             // 200 UTF-16 units: the most
        QCOMPARE(sent.size(),1);
        // Offered and connected, but no socket: the send fails and nothing waits.
        SurfaceTransport unsent(&m);tvSeed(unsent);unsent.tvTextEnabled=true;
        QVERIFY(!unsent.tvKeyboard("tv",true));QVERIFY(!unsent.tvTextSend("tv","x"));QVERIFY(unsent.tvTextAction.isEmpty());
    }
    void tvTextIsOneRequestAtATimeEachWithOneResult() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);textSeed(t,sent);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvTextResult,[&](QString a,QString o){seen.append({a,o});});
        QVERIFY(t.tvKeyboard("tv",true));
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","tv_keyboard"},{"tv","tv"},{"open",true}}));
        // Text may be sent whatever the TV has said about its own keyboard.
        QVERIFY(t.tvTextSend("tv","lanterns adrift"));
        const auto first=sent.last();
        QCOMPARE(first.value("type").toString(),"tv_text");QCOMPARE(first.value("action").toString(),"send");
        QCOMPARE(first.value("text").toString(),"lanterns adrift");QCOMPARE(first.value("tv").toString(),"tv");
        QCOMPARE(first.size(),6);
        const auto a=first.value("action_id").toString();QVERIFY(!QUuid::fromString(a).isNull());
        QVERIFY(!t.tvTextSend("tv","stranger"));QVERIFY(!t.tvTextEnd("tv"));QCOMPARE(sent.size(),2);  // one at a time
        QVERIFY(t.tvKeyboard("tv",true));QCOMPARE(sent.size(),3);   // the keyboard frame is not a text request
        textReply(t,"bbbbbbbb-1111-1111-1111-111111111111","sent");QVERIFY(seen.isEmpty());QVERIFY(t.ready);   // not waited on: nothing
        textReply(t,a,"sent");QCOMPARE(seen,QList<QStringList>({{a,"sent"}}));
        textReply(t,a,"unknown");QCOMPARE(seen.size(),1);QVERIFY(t.ready);                                 // once
        QVERIFY(t.tvTextEnd("tv"));
        const auto end=sent.last();QCOMPARE(end.value("action").toString(),"end");QVERIFY(!end.contains("text"));QCOMPARE(end.size(),5);
        textReply(t,end.value("action_id").toString(),"refused");QCOMPARE(seen.last(),QStringList({end.value("action_id").toString(),"refused"}));
        QVERIFY(t.tvKeyboard("tv",false));QCOMPARE(sent.last().value("open"),QJsonValue(false));
        // Nothing the tablet sends carries anything but the text itself: the log has no text.
        QList<QJsonObject> logged;connect(&t,&SurfaceTransport::diagnostic,[&](const QJsonObject &o){logged.append(o);});
        QVERIFY(t.tvTextSend("tv","secret words"));
        for (const auto &o : logged) QVERIFY(!QJsonDocument(o).toJson().contains("secret"));
        QCOMPARE(logged.last().value("units").toInt(),12);
    }
    void tvTextWithNoAnswerIsUnknownAndNeverResent() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);textSeed(t,sent);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvTextResult,[&](QString a,QString o){seen.append({a,o});});
        QVERIFY(t.tvTextSend("tv","x"));const auto a=sent.last().value("action_id").toString();
        t.tvTextAt=-9000;
        QMetaObject::invokeMethod(&t.watchdog,"timeout",Qt::DirectConnection);
        QCOMPARE(seen,QList<QStringList>({{a,"unknown"}}));QVERIFY(t.tvTextAction.isEmpty());
        // (With no socket the watchdog's ping then ends the session; a late result changes nothing.)
        QList<QJsonObject> sent2;SurfaceTransport late(&m);textSeed(late,sent2);
        connect(&late,&SurfaceTransport::tvTextResult,[&](QString x,QString o){seen.append({x,o});});
        QVERIFY(late.tvTextSend("tv","x"));const auto b=sent2.last().value("action_id").toString();
        late.tvTextFinish("unknown");textReply(late,b,"sent");QCOMPARE(seen.last(),QStringList({b,"unknown"}));QCOMPARE(seen.size(),2);QVERIFY(late.ready);
        // A lost session: the request out is unknown, once, and nothing is sent again.
        QVERIFY(late.tvTextEnd("tv"));const auto c=sent2.last().value("action_id").toString();const auto count=sent2.size();
        late.retry();QCOMPARE(seen.last(),QStringList({c,"unknown"}));QCOMPARE(seen.size(),3);QCOMPARE(sent2.size(),count);
        late.retry();QCOMPARE(seen.size(),3);
    }
    // ---- room level, tone and scenes ------------------------------------------------------
    QJsonObject room(QJsonValue level=70,bool anyOn=true,QJsonValue tone="warm",bool mixed=false,bool available=true) {
        return {{"id","room"},{"available",available},{"dimmable",true},{"any_on",anyOn},{"level",level},{"mixed",mixed},{"tone",tone},{"tones",QJsonArray{"warm","blue"}}};
    }
    QJsonArray sceneRows(QString active="") {
        QJsonArray rows; for (const auto &id : {"morning","all_off"}) rows.append(QJsonObject{{"id",id},{"available",true},{"active",QString(id)==active}}); return rows;
    }
    // ---- finding a title and opening it on the TV (tv-titles-v1) ---------------------------
    QJsonObject recentRow(QString ref,QString title,QJsonValue thumb,bool keep=false,QString service="app_hulu") {
        return {{"ref",ref},{"title",title},{"year",2023},{"kind","series"},{"service",service},{"at","2026-12-10T20:41:00Z"},{"keep",keep},{"thumb",thumb}};
    }
    QJsonObject titlesFrame(QJsonObject over={}) {
        QJsonObject f{{"v",1},{"type","tv_titles"},{"tv","tv"},{"services",QJsonArray{"app_netflix","app_hulu"}},
            {"opened",QJsonObject{{"ref",refA},{"title","The Lantern Keepers"},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","here"}}},
            {"recent",QJsonArray{recentRow(refA,"The Lantern Keepers",thumbA),recentRow(refB,"Harbor Nine",QJsonValue::Null,true,"app_netflix")}}};
        for (auto it=over.constBegin();it!=over.constEnd();++it) f[it.key()]=it.value();
        return f;
    }
    QJsonObject foundTitle(QJsonObject over={}) {
        QJsonObject t{{"title","Lanternfish"},{"year",2019},{"kind","movie"},{"description","A survey crew follows a glow to the bottom of the trench."},{"thumb",thumbB},
            {"offers",QJsonArray{QJsonObject{{"ref",refC},{"service","app_netflix"},{"link",true}}}}};
        for (auto it=over.constBegin();it!=over.constEnd();++it) t[it.key()]=it.value();
        return t;
    }
    QJsonObject resultsFrame(QString id,QString state,QJsonArray titles) {return {{"v",1},{"type","tv_title_results"},{"search_id",id},{"state",state},{"titles",titles}};}
    QJsonObject openResult(QString id,QString outcome,QJsonValue reason=QJsonValue::Undefined) {
        QJsonObject f{{"v",1},{"type","tv_title_result"},{"action_id",id},{"outcome",outcome}};
        if (!reason.isUndefined()) f["reason"]=reason;
        return f;
    }
    QJsonObject thumbFrame(QString thumb,const QByteArray &bytes,QString tv="tv") {
        return {{"v",1},{"type","tv_title_thumb"},{"tv",tv},{"thumb",thumb},{"data",QString::fromLatin1(bytes.toBase64())}};
    }
    // The frames of one type among those sent (the watchdog adds its ping and health).
    static QList<QJsonObject> ofType(const QList<QJsonObject> &sent,const QString &type) {
        QList<QJsonObject> out;for (const auto &f : sent) if (f.value("type").toString()==type) out.append(f);return out;
    }
    void titlesSeed(SurfaceTransport &t,QList<QJsonObject> &sent) {
        tvSeed(t);t.tvTitlesEnabled=true;t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
        t.message(titlesFrame());
    }
    void tvTitlesAreAbsentUntilTheGatewaySaysAndForgottenWithTheSession() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);
        tvSeed(t);t.tvTitlesEnabled=true;t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
        QVERIFY(!t.tvTitles().isValid());                              // undefined in QML
        QVERIFY(!t.tvTitleSearch("tv","lantern"));QVERIFY(sent.isEmpty());   // nothing before the gateway speaks of titles
        QSignalSpy changed(&t,&SurfaceTransport::tvTitlesChanged),tvs(&t,&SurfaceTransport::tvsChanged);
        t.message(titlesFrame());QVERIFY(t.ready);QCOMPARE(changed.size(),1);QCOMPARE(tvs.size(),0);
        const auto s=t.tvTitles().toMap();
        QCOMPARE(s.value("tv").toString(),"tv");QCOMPARE(s.value("services").toStringList(),QStringList({"app_netflix","app_hulu"}));
        const auto opened=s.value("opened").toMap();
        QCOMPARE(opened.value("title").toString(),"The Lantern Keepers");QCOMPARE(opened.value("service").toString(),"app_hulu");
        QCOMPARE(opened.value("by").toString(),"here");QCOMPARE(opened.value("at").toString(),"2026-12-10T20:41:00Z");
        const auto recent=s.value("recent").toList();QCOMPARE(recent.size(),2);
        QCOMPARE(recent[0].toMap().value("thumb").toString(),thumbA);QVERIFY(recent[1].toMap().value("thumb").isNull());
        QCOMPARE(recent[1].toMap().value("keep"),QVariant(true));QCOMPARE(recent[0].toMap().value("year").toInt(),2023);
        // Nothing opened, no recents, a library server's name, a title with no year.
        t.message(titlesFrame({{"opened",QJsonValue::Null},{"recent",QJsonArray{}}}));QVERIFY(t.ready);
        QVERIFY(t.tvTitles().toMap().value("opened").isNull());QVERIFY(t.tvTitles().toMap().value("recent").toList().isEmpty());
        auto labelled=recentRow(refA,"Tin Kite Summer",QJsonValue::Null);labelled["label"]="Attic";labelled["year"]=QJsonValue::Null;labelled["kind"]="movie";
        t.message(titlesFrame({{"opened",QJsonValue::Null},{"recent",QJsonArray{labelled}}}));QVERIFY(t.ready);
        QCOMPARE(t.tvTitles().toMap().value("recent").toList().first().toMap().value("label").toString(),"Attic");
        QVERIFY(t.tvTitles().toMap().value("recent").toList().first().toMap().value("year").isNull());
        // A lost session forgets it: the next session's gateway says it again.
        t.retry();QVERIFY(!t.tvTitles().isValid());
    }
    void tvTitlesFramesAreValidatedStrictly() {
        // The contract's bounds, from protocol_limits.h: never a number written here.
        const int resultsMost=rupert_protocol::tv_title_results_most,descriptionMost=rupert_protocol::tv_title_description_units_most;
        const QString long81(81,'x'),longDescription(descriptionMost+1,'x');
        const auto titlesOf=[&](int n) {QJsonArray a;for (int i=0;i<n;++i) a.append(foundTitle());return a;};
        QList<QJsonObject> bad;
        // tv_titles
        bad << titlesFrame({{"extra",1}}) << titlesFrame({{"tv","TV"}}) << titlesFrame({{"tv",7}})
            << titlesFrame({{"services","app_hulu"}}) << titlesFrame({{"services",QJsonArray{"app_hulu","app_hulu","app_netflix"}}})
            << titlesFrame({{"services",QJsonArray{"hulu","app_netflix"}}})
            << titlesFrame({{"services",QJsonArray{"app_a","app_b","app_c","app_d","app_e","app_f","app_g","app_h","app_i"}}})
            << titlesFrame({{"services",QJsonArray{"app_netflix"}}})                                  // a title on a service the frame does not list
            << titlesFrame({{"opened",false}}) << titlesFrame({{"opened",QJsonObject{}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title","x"},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","everyone"}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref","short"},{"title","x"},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","here"}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title",""},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","here"}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title",long81},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","here"}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title","two\nlines"},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","here"}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title","x"},{"service","app_hulu"},{"at","8:41 PM"},{"by","here"}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title","x"},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"by","here"},{"playing",true}}}})
            << titlesFrame({{"opened",QJsonObject{{"ref",refA},{"title","x"},{"service","app_plex"},{"at","2026-12-10T20:41:00Z"},{"by","here"}}}})
            << titlesFrame({{"recent",QJsonObject{}}})
            // held is only ever present as true.
            << titlesFrame({{"held",false}}) << titlesFrame({{"held","yes"}}) << titlesFrame({{"held",1}}) << titlesFrame({{"held",QJsonValue::Null}})
            << titlesFrame({{"held",true},{"extra",1}});
        const auto row=[&](QJsonObject over,QStringList drop={}) {
            auto r=recentRow(refB,"Harbor Nine",QJsonValue::Null);
            for (auto it=over.constBegin();it!=over.constEnd();++it) r[it.key()]=it.value();
            for (const auto &k : drop) r.remove(k);
            return titlesFrame({{"recent",QJsonArray{r}}});
        };
        bad << row({{"ref","org.example.app"}}) << row({{"title",7}}) << row({{"title",long81}}) << row({{"year",1492}}) << row({{"year",2101}}) << row({{"year","2023"}}) << row({{"year",2023.5}})
            << row({{"kind","episode"}}) << row({{"service","app_plex"}}) << row({{"service","netflix"}}) << row({{"at","yesterday"}}) << row({{"keep","yes"}})
            << row({{"thumb","https://images.example/p.jpg"}}) << row({{"thumb",false}}) << row({{"label",""}}) << row({{"label",QString(41,'x')}})
            << row({{"progress",0.4}}) << row({},{"thumb"}) << row({},{"keep"}) << row({},{"year"});
        // The same title twice, nine recents, five kept.
        bad << titlesFrame({{"recent",QJsonArray{recentRow(refA,"a",QJsonValue::Null),recentRow(refA,"b",QJsonValue::Null)}}});
        QJsonArray nine,fiveKept;
        for (int i=0;i<9;++i) nine.append(recentRow(QString("Ref%1aaaaaaaaaaaaa").arg(i),"t",QJsonValue::Null));
        for (int i=0;i<5;++i) fiveKept.append(recentRow(QString("Ref%1aaaaaaaaaaaaa").arg(i),"t",QJsonValue::Null,true));
        bad << titlesFrame({{"recent",nine}}) << titlesFrame({{"recent",fiveKept}});
        // tv_title_results
        const auto found=[&](QJsonObject over,QStringList drop={}) {
            auto t=foundTitle(over);for (const auto &k : drop) t.remove(k);
            return resultsFrame(searchId,"found",{t});
        };
        const auto offer=[&](QJsonObject o) {return found({{"offers",QJsonArray{o}}});};
        bad << resultsFrame("not-a-uuid","none",{}) << resultsFrame(searchId,"searching",{}) << resultsFrame(searchId,"found",{})
            << resultsFrame(searchId,"none",{foundTitle()}) << resultsFrame(searchId,"unavailable",{foundTitle()}) << resultsFrame(searchId,"refused",{foundTitle()})
            << resultsFrame(searchId,"found",titlesOf(resultsMost+1))
            << found({{"title",""}}) << found({{"title",long81}}) << found({{"description",longDescription}}) << found({{"description","a\tb"}}) << found({{"description",QJsonValue::Null}})
            << found({{"year",1869}}) << found({{"kind","film"}}) << found({{"thumb","p.jpg"}}) << found({{"offers",QJsonObject{}}})
            << found({{"length","1 H 48 MIN"}}) << found({},{"description"}) << found({},{"offers"})
            << found({{"offers",QJsonArray{QJsonObject{{"ref",refC},{"service","app_netflix"},{"link",true}},QJsonObject{{"ref",refC},{"service","app_hulu"},{"link",true}}}}})
            << found({{"offers",QJsonArray{QJsonObject{{"ref",refA},{"service","app_netflix"},{"link",true}},QJsonObject{{"ref",refB},{"service","app_netflix"},{"link",true}},
                                           QJsonObject{{"ref",refC},{"service","app_netflix"},{"link",true}},QJsonObject{{"ref","RefDddddddddddddd4"},{"service","app_netflix"},{"link",true}},
                                           QJsonObject{{"ref","RefEeeeeeeeeeeeee5"},{"service","app_netflix"},{"link",true}}}}})
            << offer({{"ref",refC},{"service","app_netflix"}}) << offer({{"ref",refC},{"service","app_netflix"},{"link","yes"}})
            << offer({{"ref","90072593"},{"service","app_netflix"},{"link",true}}) << offer({{"ref",refC},{"service","Netflix"},{"link",true}})
            << offer({{"ref",refC},{"service","app_netflix"},{"link",true},{"id","90072593"}}) << offer({{"ref",refC},{"service","app_netflix"},{"link",true},{"label",""}})
            << offer({{"ref",refC},{"service","app_plex"},{"link",true},{"tags",""}}) << offer({{"ref",refC},{"service","app_plex"},{"link",true},{"tags",QString(41,'t')}})
            << offer({{"ref",refC},{"service","app_plex"},{"link",true},{"tags",7}}) << offer({{"ref",refC},{"service","app_plex"},{"link",true},{"label","A"},{"tags","4K"},{"x","y"}});
        auto extraResults=resultsFrame(searchId,"none",{});extraResults["more"]=true;bad << extraResults;
        // tv_title_result: opened and opened-app-only carry no reason, every other outcome its own.
        bad << openResult("not-a-uuid","opened") << openResult(event,"playing") << openResult(event,"opened","busy") << openResult(event,"opened-app-only","app")
            << openResult(event,"refused") << openResult(event,"refused","gone") << openResult(event,"not-sent") << openResult(event,"not-sent","busy")
            << openResult(event,"unknown") << openResult(event,"unknown","held") << openResult(event,"unknown",7) << openResult(event,"sent");
        auto extraResult=openResult(event,"refused","busy");extraResult["title"]="x";bad << extraResult;
        // tv_title_thumb: a JPEG as base64 within the bound, or "": never an address.
        bad << thumbFrame(thumbA,QByteArray::fromHex("474946383961")+QByteArray(40,'\0')) << thumbFrame(thumbA,QByteArray::fromHex("ffd8"))
            << thumbFrame(thumbA,QByteArray::fromHex("ffd8ff")+QByteArray(24574,'\x01')) << thumbFrame("p.jpg",jpegBytes) << thumbFrame(thumbA,jpegBytes,"TV");
        auto address=thumbFrame(thumbA,jpegBytes);address["data"]="https://images.example/p.jpg";bad << address;
        auto spaced=thumbFrame(thumbA,jpegBytes);spaced["data"]=spaced.value("data").toString().insert(8,' ');bad << spaced;
        auto typed=thumbFrame(thumbA,jpegBytes);typed["data"]=QJsonValue::Null;bad << typed;
        auto extraThumb=thumbFrame(thumbA,jpegBytes);extraThumb["url"]="x";bad << extraThumb;
        for (const auto &frame : bad) {
            SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
            t.titleSearch=searchId;t.titleAction=event;t.titleThumbAsked=thumbA;
            const auto before=t.tvTitles();
            t.message(frame);
            QVERIFY2(!t.ready,QJsonDocument(frame).toJson(QJsonDocument::Compact).left(300));
        }
        // What the contract does take, at its bounds.
        QList<QJsonObject> good;
        QJsonArray eight;for (int i=0;i<8;++i) eight.append(recentRow(QString("Ref%1aaaaaaaaaaaaa").arg(i),QString(80,'t'),QJsonValue::Null,i<4));
        good << titlesFrame({{"recent",eight}}) << titlesFrame({{"services",QJsonArray{}},{"opened",QJsonValue::Null},{"recent",QJsonArray{}}})
             << titlesFrame({{"held",true}}) << titlesFrame({{"held",true},{"opened",QJsonValue::Null},{"recent",QJsonArray{}}})
             << row({{"year",1870}}) << row({{"year",2100}}) << row({{"label",QString(40,'x')}}) << row({{"thumb",QString(24,'a')}})
             << resultsFrame(searchId,"found",{foundTitle(),foundTitle({{"offers",QJsonArray{}},{"thumb",QJsonValue::Null},{"year",QJsonValue::Null},{"description",""}}),foundTitle(),foundTitle(),foundTitle(),foundTitle()})
             << resultsFrame(searchId,"found",titlesOf(resultsMost))
             << found({{"description",QString(descriptionMost,'d')}}) << offer({{"ref",refC},{"service","app_plex"},{"link",false},{"label","Attic"}})
             << offer({{"ref",refC},{"service","app_plex"},{"link",true},{"label","Attic"},{"tags",QString(40,'t')}}) << offer({{"ref",refC},{"service","app_plex"},{"link",true},{"tags","4K · REMUX"}})
             << resultsFrame(searchId,"none",{}) << resultsFrame(searchId,"unavailable",{}) << resultsFrame(searchId,"refused",{})
             << openResult(event,"opened") << openResult(event,"opened-app-only") << openResult(event,"refused","tv-off") << openResult(event,"refused","held")
             << openResult(event,"not-sent","gone") << openResult(event,"not-sent","helper") << openResult(event,"unknown","no-report") << openResult(event,"unknown","error")
             << thumbFrame(thumbA,jpegBytes) << thumbFrame(thumbA,QByteArray()) << thumbFrame(thumbA,QByteArray::fromHex("ffd8ff")+QByteArray(24573,'\x01'));
        for (const auto &frame : good) {
            SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
            t.titleSearch=searchId;t.titleAction=event;t.titleThumbAsked=thumbA;
            t.message(frame);
            QVERIFY2(t.ready,QJsonDocument(frame).toJson(QJsonDocument::Compact).left(300));
        }
        // None of its frames is taken by a runtime that did not advertise tv-titles (or the TV).
        for (const auto &frame : {titlesFrame(),resultsFrame(searchId,"none",{}),openResult(event,"opened"),thumbFrame(thumbA,QByteArray())}) for (const bool tvOn : {false,true}) {
            SurfaceModel m;SurfaceTransport t(&m);t.ready=true;t.lastReceive.start();t.tvEnabled=tvOn;t.tvTitlesEnabled=!tvOn;
            t.message(frame);QVERIFY2(!t.ready,QJsonDocument(frame).toJson(QJsonDocument::Compact));
        }
    }
    void aSearchIsOneAtATimeWithOneAnswer() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QList<QVariantList> seen;connect(&t,&SurfaceTransport::tvTitleResults,[&](QString id,QString state,QVariantList titles){seen.append({id,state,titles});});
        QList<QJsonObject> logged;connect(&t,&SurfaceTransport::diagnostic,[&](const QJsonObject &e){logged.append(e);});
        // The words the contract does not take are never sent.
        const QString emoji=QString::fromUtf8("\xF0\x9F\x8E\xAC");
        for (const auto &words : {QString(""),QString("a"),QString(81,'x'),QString("two\nlines"),QString("tab\there"),QString(QChar(0xD83C))+"x",emoji.repeated(40)+"a"})
            QVERIFY2(!t.tvTitleSearch("tv",words),qPrintable(words.left(12)));
        QVERIFY(!t.tvTitleSearch("other","lantern"));QVERIFY(sent.isEmpty());
        QVERIFY(t.tvTitleSearch("tv",emoji.repeated(40)));              // 80 UTF-16 units: the most
        QCOMPARE(sent.size(),1);const auto first=sent.last();
        QCOMPARE(first.keys(),QStringList({"search_id","text","tv","type","v"}));QCOMPARE(first.value("type").toString(),"tv_title_search");
        QVERIFY(!QUuid::fromString(first.value("search_id").toString()).isNull());
        // One at a time: FIND again while it is out sends nothing.
        QVERIFY(!t.tvTitleSearch("tv","lantern"));QCOMPARE(sent.size(),1);
        // An answer to another search changes nothing; this one's answer arrives once.
        t.message(resultsFrame(searchId,"none",{}));QVERIFY(t.ready);QVERIFY(seen.isEmpty());
        const auto id=first.value("search_id").toString();
        t.message(resultsFrame(id,"found",{foundTitle(),foundTitle({{"title","A Lantern for Winter"},{"year",QJsonValue::Null},{"thumb",QJsonValue::Null},{"description",""},{"offers",QJsonArray{}}})}));
        QCOMPARE(seen.size(),1);QCOMPARE(seen[0][0].toString(),id);QCOMPARE(seen[0][1].toString(),"found");
        const auto titles=seen[0][2].toList();QCOMPARE(titles.size(),2);
        const auto one=titles[0].toMap(),two=titles[1].toMap();
        QCOMPARE(one.value("title").toString(),"Lanternfish");QCOMPARE(one.value("year").toInt(),2019);QCOMPARE(one.value("kind").toString(),"movie");
        QCOMPARE(one.value("thumb").toString(),thumbB);
        const auto offers=one.value("offers").toList();QCOMPARE(offers.size(),1);
        QCOMPARE(offers[0].toMap().value("ref").toString(),refC);QCOMPARE(offers[0].toMap().value("service").toString(),"app_netflix");QCOMPARE(offers[0].toMap().value("link"),QVariant(true));
        QVERIFY(two.value("year").isNull());QVERIFY(two.value("thumb").isNull());QVERIFY(two.value("offers").toList().isEmpty());
        // The same answer again is to no search this session waits on: dropped.
        t.message(resultsFrame(id,"found",{foundTitle()}));QVERIFY(t.ready);QCOMPARE(seen.size(),1);
        // The next search may go. none, unavailable and refused arrive as they are.
        for (const auto *state : {"none","unavailable","refused"}) {
            QVERIFY(t.tvTitleSearch("tv","lanternz"));
            t.message(resultsFrame(sent.last().value("search_id").toString(),state,{}));
            QCOMPARE(seen.last()[1].toString(),QString(state));QVERIFY(seen.last()[2].toList().isEmpty());
        }
        // The words searched are never in a diagnostic: only how long they are.
        const auto text=QJsonDocument(QJsonArray::fromVariantList([&]{QVariantList l;for (const auto &e : logged) l.append(e.toVariantMap());return l;}())).toJson();
        QVERIFY(!text.contains("lantern"));QVERIFY(!text.contains("Lantern"));QVERIFY(!text.contains(refC.toLatin1()));QVERIFY(text.contains("\"units\""));
    }
    void aSearchWithNoAnswerCouldNotBeMade() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvTitleResults,[&](QString id,QString state,QVariantList){seen.append({id,state});});
        QVERIFY(t.tvTitleSearch("tv","lantern"));const auto a=sent.last().value("search_id").toString();
        t.titleSearchAt=-30000;t.watchdog.setInterval(1);t.watchdog.start();QTRY_COMPARE(seen.size(),1);t.watchdog.stop();
        QCOMPARE(seen[0],QStringList({a,"unavailable"}));QVERIFY(t.ready);
        // Its late answer is dropped, and it is never sent again.
        t.message(resultsFrame(a,"found",{foundTitle()}));QVERIFY(t.ready);QCOMPARE(seen.size(),1);QCOMPARE(ofType(sent,"tv_title_search").size(),1);
        QVERIFY(!t.tvTitleOpen("tv",refC));                           // a ref from an answer that was not taken
        // A search out when the session is lost could not be made either.
        QVERIFY(t.tvTitleSearch("tv","harbor"));const auto b=sent.last().value("search_id").toString();
        t.retry();QCOMPARE(seen.last(),QStringList({b,"unavailable"}));QCOMPARE(ofType(sent,"tv_title_search").size(),2);
    }
    void anOpenIsOneRefOnceWithExactlyOneResult() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvTitleResult,[&](QString a,QString o,QString r){seen.append({a,o,r});});
        // Only a ref the gateway gave: a recent, or an offer of the last search that found something.
        QVERIFY(!t.tvTitleOpen("tv",refC));QVERIFY(!t.tvTitleOpen("tv","org.example.app"));QVERIFY(!t.tvTitleOpen("other",refA));QVERIFY(sent.isEmpty());
        QVERIFY(t.tvTitleOpen("tv",refA));QCOMPARE(sent.size(),1);
        const auto first=sent.last();const auto a=first.value("action_id").toString();
        // Exactly the contract's fields: no app, no content id, no payload.
        QCOMPARE(first.keys(),QStringList({"action_id","ref","tv","type","v"}));QCOMPARE(first.value("type").toString(),"tv_title_open");QCOMPARE(first.value("ref").toString(),refA);
        QVERIFY(!t.tvTitleOpen("tv",refB));QCOMPARE(sent.size(),1);   // one open at a time
        t.message(openResult(event,"opened"));QVERIFY(seen.isEmpty());  // not this open's
        t.message(openResult(a,"opened"));QCOMPARE(seen,QList<QStringList>({{a,"opened",""}}));
        t.message(openResult(a,"refused","busy"));QCOMPARE(seen.size(),1);QVERIFY(t.ready);   // a second result changes nothing
        // An offer of a search.
        QVERIFY(t.tvTitleSearch("tv","lantern"));t.message(resultsFrame(sent.last().value("search_id").toString(),"found",{foundTitle()}));
        QVERIFY(t.tvTitleOpen("tv",refC));const auto b=sent.last().value("action_id").toString();QVERIFY(a!=b);
        t.message(openResult(b,"not-sent","gone"));QCOMPARE(seen.last(),QStringList({b,"not-sent","gone"}));
        // A search that found nothing leaves no offer to open; the recents stay.
        QVERIFY(t.tvTitleSearch("tv","lanternz"));t.message(resultsFrame(sent.last().value("search_id").toString(),"none",{}));
        QVERIFY(!t.tvTitleOpen("tv",refC));QVERIFY(t.tvTitleOpen("tv",refB));
        t.message(openResult(sent.last().value("action_id").toString(),"opened-app-only"));QCOMPARE(seen.last()[1],"opened-app-only");
        // A title that left the recents can no longer be opened by its old ref.
        t.message(titlesFrame({{"opened",QJsonValue::Null},{"recent",QJsonArray{recentRow(refB,"Harbor Nine",QJsonValue::Null,false,"app_netflix")}}}));
        const auto count=sent.size();QVERIFY(!t.tvTitleOpen("tv",refA));QCOMPARE(sent.size(),count);
    }
    void anOpenWithNoResultIsUnknownAndNeverResent() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QList<QStringList> seen;connect(&t,&SurfaceTransport::tvTitleResult,[&](QString a,QString o,QString r){seen.append({a,o,r});});
        QVERIFY(t.tvTitleOpen("tv",refA));const auto a=sent.last().value("action_id").toString();
        t.titleActionAt=-90000;t.watchdog.setInterval(1);t.watchdog.start();QTRY_COMPARE(seen.size(),1);t.watchdog.stop();
        QCOMPARE(seen[0],QStringList({a,"unknown","no-result"}));QCOMPARE(ofType(sent,"tv_title_open").size(),1);
        // The late result never turns the unknown into opened.
        t.message(openResult(a,"opened"));QVERIFY(t.ready);QCOMPARE(seen.size(),1);
        // Lost with the session: unknown once, and the next session gets nothing of it.
        QVERIFY(t.tvTitleOpen("tv",refB));const auto b=sent.last().value("action_id").toString();
        t.retry();QCOMPARE(seen.last(),QStringList({b,"unknown","no-result"}));QCOMPARE(seen.size(),2);QCOMPARE(ofType(sent,"tv_title_open").size(),2);
        QVERIFY(!t.tvTitleOpen("tv",refA));                           // not connected: nothing is kept for later
    }
    void theHoldIsSaidByTheGatewayAndLiftedByOneResume() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QSignalSpy changed(&t,&SurfaceTransport::tvTitlesChanged);
        // No hold: the property has no `held` at all.
        QVERIFY(!t.tvTitles().toMap().contains("held"));
        t.message(titlesFrame({{"held",true}}));QVERIFY(t.ready);QCOMPARE(changed.size(),1);
        QCOMPARE(t.tvTitles().toMap().value("held"),QVariant(true));
        // Held, the recents and the search are as before: only opening is the gateway's to refuse.
        QCOMPARE(t.tvTitles().toMap().value("recent").toList().size(),2);
        QVERIFY(t.tvTitleSearch("tv","lantern"));QCOMPARE(sent.size(),1);
        // "TV is working": exactly the contract's frame, for this gateway's TV and no other.
        QVERIFY(!t.tvTitleResume("other"));QCOMPARE(sent.size(),1);
        QVERIFY(t.tvTitleResume("tv"));
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","tv_title_resume"},{"tv","tv"}}));
        QCOMPARE(ofType(sent,"tv_title_resume").size(),1);
        // The answer is the state without `held`.
        t.message(titlesFrame());QVERIFY(t.ready);QCOMPARE(changed.size(),2);
        QVERIFY(!t.tvTitles().toMap().contains("held"));
        // Not connected, or before the gateway spoke of titles: nothing is sent.
        t.ready=false;QVERIFY(!t.tvTitleResume("tv"));QCOMPARE(ofType(sent,"tv_title_resume").size(),1);
        SurfaceTransport fresh(&m);QList<QJsonObject> none;
        tvSeed(fresh);fresh.tvTitlesEnabled=true;fresh.sendProbe=[&none](const QJsonObject &o){none.append(o);return true;};
        QVERIFY(!fresh.tvTitleResume("tv"));QVERIFY(none.isEmpty());
    }
    void removeAndKeepNameOnlyARecent() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QVERIFY(!t.tvTitleRemove("tv",refC));QVERIFY(!t.tvTitleRemove("other",refA));QVERIFY(!t.tvTitleKeep("tv",refC,true));QVERIFY(sent.isEmpty());
        QVERIFY(t.tvTitleRemove("tv",refA));
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","tv_title_remove"},{"tv","tv"},{"ref",refA}}));
        QVERIFY(t.tvTitleKeep("tv",refB,false));
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","tv_title_keep"},{"tv","tv"},{"ref",refB},{"keep",false}}));
        // The list changes only when the gateway sends the shortened one.
        QCOMPARE(t.tvTitles().toMap().value("recent").toList().size(),2);
        t.ready=false;QVERIFY(!t.tvTitleRemove("tv",refA));QVERIFY(!t.tvTitleKeep("tv",refB,true));QCOMPARE(sent.size(),2);
    }
    void picturesAreAskedForOneAtATimeAndHeldInABoundedCache() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);titlesSeed(t,sent);
        QStringList stored,dropped;
        t.setTvTitleThumbStore({[&](const QString &h,const QByteArray &bytes){if (bytes.endsWith("bad")) return false;stored.append(h);return true;},[&](const QString &h){dropped.append(h);}});
        QSignalSpy thumbs(&t,&SurfaceTransport::tvTitleThumbsChanged),titles(&t,&SurfaceTransport::tvTitlesChanged);
        QVERIFY(t.tvTitleThumbs().toMap().isEmpty());
        // Only a handle the gateway gave, for its TV.
        QVERIFY(!t.tvTitleThumb("tv","https://images.example/p.jpg"));QVERIFY(!t.tvTitleThumb("tv",thumbB));QVERIFY(!t.tvTitleThumb("other",thumbA));QVERIFY(sent.isEmpty());
        QVERIFY(t.tvTitleThumb("tv",thumbA));
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","tv_title_thumb_get"},{"tv","tv"},{"thumb",thumbA}}));
        QVERIFY(t.tvTitleThumb("tv",thumbA));QCOMPARE(sent.size(),1);   // wanted again while out: asked once
        // A picture nobody asked for is dropped; the one asked for is stored once.
        t.message(thumbFrame(thumbB,jpegBytes));QVERIFY(t.ready);QVERIFY(stored.isEmpty());QCOMPARE(thumbs.size(),0);
        t.message(thumbFrame(thumbA,jpegBytes));
        QCOMPARE(stored,QStringList({thumbA}));QCOMPARE(thumbs.size(),1);QCOMPARE(titles.size(),0);
        QCOMPARE(t.tvTitleThumbs().toMap().value(thumbA).toString(),"image://tv-title/"+thumbA);
        QVERIFY(t.tvTitleThumb("tv",thumbA));QCOMPARE(sent.size(),1);   // held: nothing is asked
        t.message(thumbFrame(thumbA,jpegBytes));QCOMPARE(stored.size(),1);   // a second copy is not asked for: dropped
        // Twenty more titles from a search and the recents: one request out, the rest wait in order.
        QJsonArray rows;QStringList handles;
        for (int i=0;i<8;++i) { handles.append(QString("Thumb%1aaaaaaaaaaaa").arg(i,2,10,QChar('0')));rows.append(recentRow(QString("Ref%1aaaaaaaaaaaa").arg(i,2,10,QChar('0')),"t",handles.last())); }
        t.message(titlesFrame({{"opened",QJsonValue::Null},{"recent",rows}}));
        for (const auto &h : handles) QVERIFY(t.tvTitleThumb("tv",h));
        QCOMPARE(sent.size(),2);QCOMPARE(sent.last().value("thumb").toString(),handles[0]);
        // "" is no picture; bytes the store will not take are no picture either. Each is drawn as none.
        t.message(thumbFrame(handles[0],QByteArray()));QCOMPARE(sent.size(),3);QCOMPARE(sent.last().value("thumb").toString(),handles[1]);
        QVERIFY(t.tvTitleThumbs().toMap().contains(handles[0]));QCOMPARE(t.tvTitleThumbs().toMap().value(handles[0]).toString(),QString());
        QVERIFY(!t.tvTitleThumb("tv",handles[0]));QCOMPARE(sent.size(),3);   // said to have none: not asked again this session
        t.message(thumbFrame(handles[1],jpegBytes+"bad"));QCOMPARE(t.tvTitleThumbs().toMap().value(handles[1]).toString(),QString());
        // One that never comes is given up on, drawn as none, and the next is asked for.
        QCOMPARE(sent.last().value("thumb").toString(),handles[2]);
        t.titleThumbAt=-20000;t.watchdog.setInterval(1);t.watchdog.start();QTRY_COMPARE(ofType(sent,"tv_title_thumb_get").last().value("thumb").toString(),handles[3]);t.watchdog.stop();
        QCOMPARE(t.tvTitleThumbs().toMap().value(handles[2]).toString(),QString());
        t.message(thumbFrame(handles[2],jpegBytes));QVERIFY(t.ready);QVERIFY(!stored.contains(handles[2]));   // late: dropped
        for (int i=3;i<8;++i) t.message(thumbFrame(handles[i],jpegBytes));
        QCOMPARE(stored.size(),6);QCOMPARE(ofType(sent,"tv_title_thumb_get").size(),9);QVERIFY(dropped.isEmpty());
        // The cache holds one search's results and the recents (and two more): the one wanted
        // longest ago goes first, and is forgotten in the store too.
        const int heldMost=SurfaceTransport::titleThumbsHeldMost;
        QCOMPARE(heldMost,rupert_protocol::tv_title_results_most+rupert_protocol::tv_title_recent_most+2);
        const int rounds=(heldMost+8)/8;                             // enough eights to pass the bound
        for (int round=0;round<rounds;++round) {
            QJsonArray more;QStringList next;
            for (int i=0;i<8;++i) { next.append(QString("Thumb%1%2aaaaaaaaaaa").arg(round).arg(i,2,10,QChar('0')));more.append(recentRow(QString("Ref%1%2aaaaaaaaaaa").arg(round).arg(i,2,10,QChar('0')),"t",next.last())); }
            t.message(titlesFrame({{"opened",QJsonValue::Null},{"recent",more}}));
            for (const auto &h : next) QVERIFY(t.tvTitleThumb("tv",h));
            for (const auto &h : next) t.message(thumbFrame(h,jpegBytes));
        }
        QCOMPARE(t.titleThumbsHeld.size(),heldMost);QCOMPARE(dropped.size(),6+8*rounds-heldMost);QCOMPARE(dropped.first(),thumbA);
        QVERIFY(!t.tvTitleThumbs().toMap().contains(thumbA));
        int held=0;for (const auto &url : t.tvTitleThumbs().toMap()) if (!url.toString().isEmpty()) ++held;
        QCOMPARE(held,heldMost);
        // A whole search's pictures may be wanted at once: one request is out, the rest wait here
        // in order, and as many may wait as the contract lets be outstanding; one more is refused
        // here, never sent.
        const int resultsMost=rupert_protocol::tv_title_results_most,waitingMost=rupert_protocol::tv_title_thumbs_outstanding_most;
        QCOMPARE(SurfaceTransport::titleThumbsWaitingMost,waitingMost);QVERIFY(resultsMost<waitingMost);
        SurfaceTransport q(&m);QList<QJsonObject> out;titlesSeed(q,out);
        const auto handle=[](int i) {return QString("ThumbR%1aaaaaaaaa").arg(i,2,10,QChar('0'));};
        const auto search=[&](int from,int n) {
            QJsonArray many;for (int i=from;i<from+n;++i) many.append(foundTitle({{"thumb",handle(i)}}));
            QVERIFY(q.tvTitleSearch("tv","lantern"));q.message(resultsFrame(out.last().value("search_id").toString(),"found",many));QVERIFY(q.ready);
        };
        search(0,resultsMost);
        for (int i=0;i<resultsMost;++i) QVERIFY(q.tvTitleThumb("tv",handle(i)));
        QCOMPARE(ofType(out,"tv_title_thumb_get").size(),1);          // one at a time
        QCOMPARE(q.titleThumbQueue.size(),resultsMost-1);
        // A second search's pictures join the ones still waiting, up to the bound.
        search(resultsMost,resultsMost);
        int taken=0;for (int i=resultsMost;i<2*resultsMost;++i) if (q.tvTitleThumb("tv",handle(i))) ++taken;
        QCOMPARE(q.titleThumbQueue.size(),waitingMost);QCOMPARE(taken,waitingMost-(resultsMost-1));
        QCOMPARE(ofType(out,"tv_title_thumb_get").size(),1);
        // The session ending forgets what waits and what had none; pictures held stay.
        const auto before=t.tvTitleThumbs().toMap();t.retry();
        for (auto it=before.constBegin();it!=before.constEnd();++it) QCOMPARE(t.tvTitleThumbs().toMap().contains(it.key()),!it.value().toString().isEmpty());
        QVERIFY(t.titleThumbQueue.isEmpty());QVERIFY(t.titleThumbAsked.isEmpty());
        // With no store (a runtime without the provider) nothing is held: every picture is none.
        SurfaceTransport bare(&m);QList<QJsonObject> none;titlesSeed(bare,none);
        QVERIFY(bare.tvTitleThumb("tv",thumbA));bare.message(thumbFrame(thumbA,jpegBytes));
        QCOMPARE(bare.tvTitleThumbs().toMap().value(thumbA).toString(),QString());QVERIFY(bare.ready);
    }
    void roomFrame(SurfaceTransport &t,QJsonArray groups,QJsonArray scenes) {t.message({{"v",1},{"type","light_groups"},{"groups",groups},{"scenes",scenes}});}
    void roomSeed(SurfaceTransport &t) {
        t.ready=true;t.groupsEnabled=true;t.lastReceive.start();
        t.lightStates={QVariantMap{{"id","left"},{"label","Left"},{"available",true},{"on",true}}};
        roomFrame(t,{room()},sceneRows());
    }
    // What groupSet() leaves behind after a successful send (there is no socket in these tests).
    void roomWait(SurfaceTransport &t,QString kind,QString key,QJsonValue value,QString target="room") {
        t.pending[event]=t.uptime.elapsed();t.groupEvent=event;t.groupKind=kind;t.groupKey=key;t.groupValue=value;t.groupTarget=target;t.groupOutcomes[key]="sending";
    }
    void roomResult(SurfaceTransport &t,QString execution) {t.message({{"v",1},{"type","light_set_result"},{"event_id",event},{"execution",execution}});}
    QVariantMap group(SurfaceTransport &t) {return t.lightGroups().toList().value(0).toMap();}
    QVariantMap scene(SurfaceTransport &t,QString id) {for (const auto &e : t.scenes().toList()) if (e.toMap().value("id").toString()==id) return e.toMap(); return {};}
    void roomIsAbsentUntilReportedAndNeverGuessed() {
        SurfaceModel m;SurfaceTransport t(&m);t.ready=true;t.groupsEnabled=true;t.lastReceive.start();
        QVERIFY(!t.lightGroups().isValid());QVERIFY(!t.scenes().isValid());
        roomFrame(t,{room()},sceneRows("morning"));
        QCOMPARE(group(t).value("level"),QVariant(70));QVERIFY(group(t).value("enabled").toBool());QCOMPARE(group(t).value("tone").toString(),"warm");
        QCOMPARE(group(t).value("outcome").toString(),"idle");QVERIFY(!group(t).value("pending").toBool());
        QVERIFY(scene(t,"morning").value("active").toBool());QVERIFY(scene(t,"all_off").value("enabled").toBool());
        // Lamps that report no level or tone: null, and still settable.
        roomFrame(t,{room(QJsonValue::Null,true,QJsonValue::Null)},sceneRows());
        QVERIFY(group(t).value("level").isNull());QVERIFY(group(t).value("tone").isNull());QVERIFY(group(t).value("enabled").toBool());
        // No lamp on: nothing to set, so not enabled. Scenes still are.
        roomFrame(t,{room(QJsonValue::Null,false,QJsonValue::Null)},sceneRows("all_off"));
        QVERIFY(!group(t).value("enabled").toBool());QVERIFY(scene(t,"morning").value("enabled").toBool());
        t.retry();QVERIFY(!t.lightGroups().isValid());QVERIFY(!t.scenes().isValid());
    }
    void roomFramesAreValidatedStrictly() {
        SurfaceModel m;
        auto with=[&](QString key,QJsonValue value){auto r=room();r[key]=value;return r;};
        auto without=[&](QString key){auto r=room();r.remove(key);return r;};
        const QList<QJsonObject> bad{with("level",0),with("level",101),with("level",50.5),with("level","70"),with("tone","amber"),with("tone",7),
            with("tones",QJsonArray{"warm","warm"}),with("tones",QJsonArray{"Warm"}),with("tones","warm"),with("mixed","no"),with("any_on",1),with("id","Room"),
            with("entity","light.x"),without("tones"),without("mixed"),
            room(70,false),room(QJsonValue::Null,false,"warm"),room(QJsonValue::Null,false,QJsonValue::Null,true),
            room(QJsonValue::Null,true,QJsonValue::Null,false,false)};
        for (const auto &row : bad) {
            SurfaceTransport t(&m);roomSeed(t);roomFrame(t,{row},sceneRows());
            QVERIFY2(!t.ready,QJsonDocument(row).toJson(QJsonDocument::Compact));QVERIFY(!t.lightGroups().isValid());
        }
        const QList<QJsonArray> badScenes{{QJsonObject{{"id","morning"},{"available",false},{"active",true}}},{QJsonObject{{"id","Morning"},{"available",true},{"active",false}}},
            {QJsonObject{{"id","morning"},{"available",true}}},{QJsonObject{{"id","a"},{"available",true},{"active",false}},QJsonObject{{"id","a"},{"available",true},{"active",false}}}};
        for (const auto &rows : badScenes) {SurfaceTransport t(&m);roomSeed(t);roomFrame(t,{room()},rows);QVERIFY(!t.ready);}
        SurfaceTransport off(&m);off.ready=true;off.lastReceive.start();roomFrame(off,{room()},sceneRows());QVERIFY(!off.ready);   // never asked for it
    }
    void patternsMatchTheWholeStringNotATrailingNewline() {
        // protocol_limits.h anchors \A...\z: `$` used to let "room\n" through (DISAGREEMENTS.md R2).
        SurfaceModel m;
        auto with=[&](QString key,QJsonValue value){auto r=room();r[key]=value;return r;};
        {SurfaceTransport t(&m);roomSeed(t);QVERIFY(t.ready);roomFrame(t,{with("id","room\n")},sceneRows());QVERIFY(!t.ready);}
        {SurfaceTransport t(&m);roomSeed(t);roomFrame(t,{room()},{QJsonObject{{"id","morning\n"},{"available",true},{"active",false}}});QVERIFY(!t.ready);}
        {SurfaceTransport t(&m);roomSeed(t);roomFrame(t,{with("tones",QJsonArray{"warm\n"})},sceneRows());QVERIFY(!t.ready);}
        {SurfaceTransport t(&m);tvSeed(t);tvReply(t,event+"\n","sent");QVERIFY(!t.ready);}
        QJsonObject out;QString error;
        QVERIFY(SurfaceModel::validate(R"({"version":1,"title":"T","controls":[{"id":"lamp","type":"button","label":"L"}]})",out,error));
        QVERIFY(!SurfaceModel::validate(R"({"version":1,"title":"T","controls":[{"id":"lamp\n","type":"button","label":"L"}]})",out,error));
    }
    void oneRequestAtATimeAcrossSwitchesAndRoom() {
        SurfaceModel m;SurfaceTransport t(&m);roomSeed(t);
        roomWait(t,"level","level:room",30);
        QVERIFY(group(t).value("pending").toBool());QVERIFY(!group(t).value("enabled").toBool());QCOMPARE(group(t).value("outcome").toString(),"sending");
        QVERIFY(!group(t).value("tonePending").toBool());
        QVERIFY(!t.lights().first().toMap().value("enabled").toBool());QVERIFY(!scene(t,"morning").value("enabled").toBool());
        // Nothing else can be asked for while it is outstanding.
        t.setLight("left",false);t.setGroupTone("room","blue");t.setScene("morning");t.setGroupLevel("room",80);
        QCOMPARE(t.pending.size(),1);QCOMPARE(t.groupKind,"level");QVERIFY(t.lightRequests.isEmpty());
        // And a room request cannot start while a switch is outstanding.
        SurfaceTransport busy(&m);roomSeed(busy);seed(busy);busy.setGroupLevel("room",30);busy.setScene("morning");
        QVERIFY(busy.groupEvent.isEmpty());QVERIFY(!group(busy).value("enabled").toBool());
        // A live snapshot while only a room request is outstanding is not a protocol error.
        t.message({{"v",1},{"type","snapshot"},{"interface",QJsonObject{{"version",1},{"title","t"},{"controls",QJsonArray{QJsonObject{{"id","a"},{"type","text"},{"label","x"}}}}}}});
        QCOMPARE(t.groupEvent,event);
    }
    // ---- room power (light-room-v1) --------------------------------------------------------
    QJsonObject roomSwitch(bool anyOn=true,bool allOn=false,bool switchable=true,bool available=true) {
        const QJsonValue none=QJsonValue::Null;
        auto r=room(anyOn?QJsonValue(70):none,anyOn,anyOn?QJsonValue("warm"):none,false,available);r["switchable"]=switchable;r["all_on"]=allOn;return r;
    }
    void roomPowerExistsOnlyWhereTheGatewaySendsItsFields() {
        SurfaceModel m;SurfaceTransport t(&m);roomSeed(t);
        // Eight fields: no room power, and asking for it sends nothing.
        QVERIFY(!group(t).contains("switchEnabled"));QVERIFY(!group(t).contains("powerPending"));
        t.setGroupPower("room",false);QVERIFY(t.groupEvent.isEmpty());QVERIFY(t.pending.isEmpty());
        roomFrame(t,{roomSwitch()},sceneRows());QVERIFY(t.ready);
        QVERIFY(group(t).value("switchEnabled").toBool());QCOMPARE(group(t).value("powerOutcome").toString(),"idle");
        QVERIFY(!group(t).value("powerPending").toBool());QVERIFY(!group(t).value("all_on").toBool());
        // A dark room has no level to set but can be switched on.
        roomFrame(t,{roomSwitch(false)},sceneRows());QVERIFY(group(t).value("switchEnabled").toBool());QVERIFY(!group(t).value("enabled").toBool());
        // Not switchable, another room, or a switch outstanding: nothing is sent.
        t.setGroupPower("other",true);QVERIFY(t.groupEvent.isEmpty());
        roomFrame(t,{roomSwitch(true,true,false)},sceneRows());QVERIFY(!group(t).value("switchEnabled").toBool());t.setGroupPower("room",false);QVERIFY(t.groupEvent.isEmpty());
        SurfaceTransport busy(&m);roomSeed(busy);roomFrame(busy,{roomSwitch()},sceneRows());seed(busy);
        QVERIFY(!group(busy).value("switchEnabled").toBool());busy.setGroupPower("room",false);QVERIFY(busy.groupEvent.isEmpty());
        // Rows that contradict themselves, or carry a ninth field that is not the pair, end the session.
        auto nine=room();nine["switchable"]=true;
        auto eleven=roomSwitch();eleven["entity_id"]="light.x";
        auto word=roomSwitch();word["switchable"]="yes";
        auto count=roomSwitch();count["all_on"]=1;
        for (const auto &row : {nine,eleven,word,count,roomSwitch(false,true),roomSwitch(false,false,true,false)}) {
            SurfaceTransport b(&m);roomSeed(b);roomFrame(b,{row},sceneRows());
            QVERIFY2(!b.ready,QJsonDocument(row).toJson(QJsonDocument::Compact));
        }
    }
    void roomPowerIsReceivedThenConfirmedOrUnknown() {
        SurfaceModel m;SurfaceTransport t(&m);roomSeed(t);roomFrame(t,{roomSwitch()},sceneRows());
        roomWait(t,"power","power:room",false);
        QVERIFY(group(t).value("powerPending").toBool());QVERIFY(!group(t).value("switchEnabled").toBool());QVERIFY(!group(t).value("enabled").toBool());
        QVERIFY(!group(t).value("powerRequested").toBool());                // off was asked for
        QCOMPARE(group(t).value("powerOutcome").toString(),"sending");QVERIFY(!group(t).value("pending").toBool());QVERIFY(!group(t).value("tonePending").toBool());
        ack(t);QCOMPARE(group(t).value("powerOutcome").toString(),"received");
        roomResult(t,"state-confirmed");
        QCOMPARE(group(t).value("powerOutcome").toString(),"confirmed");QVERIFY(!group(t).value("powerPending").toBool());
        // Shown dark at once: no lamp on, no level, no tone, until the gateway's next report.
        QVERIFY(!group(t).value("any_on").toBool());QVERIFY(!group(t).value("all_on").toBool());
        QVERIFY(group(t).value("level").isNull());QVERIFY(group(t).value("tone").isNull());QVERIFY(group(t).value("switchEnabled").toBool());
        SurfaceTransport on(&m);roomSeed(on);roomFrame(on,{roomSwitch(false)},sceneRows());roomWait(on,"power","power:room",true);QVERIFY(group(on).value("powerRequested").toBool());ack(on);roomResult(on,"state-confirmed");QVERIFY(!group(on).value("powerRequested").toBool());
        QVERIFY(group(on).value("any_on").toBool());QVERIFY(group(on).value("all_on").toBool());
        for (const auto &execution : {"unknown","not-sent"}) {
            SurfaceTransport u(&m);roomSeed(u);roomFrame(u,{roomSwitch()},sceneRows());roomWait(u,"power","power:room",false);ack(u);roomResult(u,execution);
            QCOMPARE(group(u).value("powerOutcome").toString(),"unknown");QVERIFY(group(u).value("any_on").toBool());QVERIFY(!group(u).value("powerPending").toBool());
        }
        SurfaceTransport lost(&m);roomSeed(lost);roomFrame(lost,{roomSwitch()},sceneRows());roomWait(lost,"power","power:room",false);lost.retry();
        QCOMPARE(lost.groupOutcomes.value("power:room"),"unknown");QVERIFY(lost.groupEvent.isEmpty());
    }
    void roomRequestsThatCannotBeMadeSendNothing() {
        SurfaceModel m;SurfaceTransport t(&m);roomSeed(t);
        t.setGroupLevel("room",0);t.setGroupLevel("room",101);t.setGroupLevel("other",50);t.setGroupTone("room","amber");t.setGroupTone("other","warm");t.setScene("party");
        QVERIFY(t.groupEvent.isEmpty());QVERIFY(t.pending.isEmpty());QVERIFY(t.ready);
        roomFrame(t,{room(QJsonValue::Null,false,QJsonValue::Null)},sceneRows());t.setGroupLevel("room",50);t.setGroupTone("room","warm");QVERIFY(t.groupEvent.isEmpty());
        SurfaceTransport offline(&m);roomSeed(offline);offline.ready=false;offline.setScene("morning");QVERIFY(offline.groupEvent.isEmpty());
        SurfaceTransport disabled(&m);roomSeed(disabled);disabled.groupsEnabled=false;disabled.setScene("morning");QVERIFY(disabled.groupEvent.isEmpty());
    }
    // A room with its ceiling has two group rows. A request is for one of them: it goes out
    // with that row's id, only that row shows it pending, and only that row takes the result.
    void aSecondGroupIsAddressedByItsOwnId() {
        SurfaceModel m;SurfaceTransport t(&m);roomSeed(t);
        QJsonObject ceiling{{"id","ceiling"},{"available",true},{"dimmable",true},{"any_on",true},{"level",50},{"mixed",false},{"tone",QJsonValue::Null},{"tones",QJsonArray{}}};
        roomFrame(t,{room(),ceiling},sceneRows());
        QCOMPARE(t.lightGroups().toList().size(),2);
        t.setGroupLevel("ceiling",40);QCOMPARE(t.groupTarget,QString("ceiling"));
        SurfaceTransport u(&m);roomSeed(u);roomFrame(u,{room(),ceiling},sceneRows());
        roomWait(u,"level","level:ceiling",40,"ceiling");
        auto rows=u.lightGroups().toList();
        QVERIFY(!rows.value(0).toMap().value("pending").toBool());QVERIFY(rows.value(1).toMap().value("pending").toBool());
        ack(u);roomResult(u,"state-confirmed");
        rows=u.lightGroups().toList();
        QCOMPARE(rows.value(0).toMap().value("level").toInt(),70);QCOMPARE(rows.value(1).toMap().value("level").toInt(),40);
        QCOMPARE(rows.value(1).toMap().value("outcome").toString(),QString("confirmed"));
        QCOMPARE(rows.value(0).toMap().value("outcome").toString(),QString("idle"));
        // A scene is the room's: it goes with the first row's id.
        SurfaceTransport v(&m);roomSeed(v);roomFrame(v,{room(),ceiling},sceneRows());
        v.setScene("morning");QCOMPARE(v.groupTarget,QString("room"));
    }
    void roomResultIsOnlyEverTheGatewaysAnswerToThatRequest() {
        SurfaceModel m;SurfaceTransport t(&m);roomSeed(t);roomWait(t,"level","level:room",30);
        roomResult(t,"state-confirmed");QVERIFY(!t.ready);                                    // a result before its receipt
        SurfaceTransport c(&m);roomSeed(c);roomWait(c,"level","level:room",30);ack(c);
        QCOMPARE(group(c).value("outcome").toString(),"received");
        // The room reporting the requested level by itself does not confirm the request.
        roomFrame(c,{room(30)},sceneRows());QCOMPARE(group(c).value("outcome").toString(),"received");QVERIFY(group(c).value("pending").toBool());
        roomResult(c,"state-confirmed");
        QCOMPARE(group(c).value("outcome").toString(),"confirmed");QVERIFY(!group(c).value("pending").toBool());QCOMPARE(group(c).value("level"),QVariant(30));
        roomResult(c,"unknown");QCOMPARE(group(c).value("outcome").toString(),"confirmed");   // a repeat changes nothing
        // Unknown and not-sent both leave the reported state as it was and are never a success.
        for (const auto &execution : {"unknown","not-sent"}) {
            SurfaceTransport u(&m);roomSeed(u);roomWait(u,"tone","tone:room","blue");ack(u);QVERIFY(group(u).value("tonePending").toBool());roomResult(u,execution);
            QCOMPARE(group(u).value("toneOutcome").toString(),"unknown");QCOMPARE(group(u).value("tone").toString(),"warm");QVERIFY(u.ready);
        }
        // A later report from outside (someone used another app) never turns unknown into confirmed.
        SurfaceTransport o(&m);roomSeed(o);roomWait(o,"scene","scene:morning","morning");ack(o);QVERIFY(scene(o,"morning").value("pending").toBool());roomResult(o,"unknown");
        roomFrame(o,{room(30)},sceneRows("morning"));
        QCOMPARE(scene(o,"morning").value("outcome").toString(),"unknown");QVERIFY(scene(o,"morning").value("active").toBool());
        // Confirmed scene: that one is active, the others are not.
        SurfaceTransport s(&m);roomSeed(s);roomFrame(s,{room()},sceneRows("morning"));roomWait(s,"scene","scene:all_off","all_off");ack(s);roomResult(s,"state-confirmed");
        QVERIFY(scene(s,"all_off").value("active").toBool());QVERIFY(!scene(s,"morning").value("active").toBool());
        // Timeout and a lost session: unknown, once, nothing kept waiting.
        SurfaceTransport late(&m);roomSeed(late);roomWait(late,"level","level:room",30);late.pending[event]=-6000;
        QMetaObject::invokeMethod(&late.watchdog,"timeout",Qt::DirectConnection);
        QCOMPARE(late.groupOutcomes.value("level:room"),"unknown");QVERIFY(late.groupEvent.isEmpty());
        SurfaceTransport lost(&m);roomSeed(lost);roomWait(lost,"level","level:room",30);lost.retry();
        QCOMPARE(lost.groupOutcomes.value("level:room"),"unknown");QVERIFY(lost.groupEvent.isEmpty());
        for (const auto &bad : {QJsonObject{{"v",1},{"type","light_set_result"},{"event_id","x"},{"execution","unknown"}},
                                QJsonObject{{"v",1},{"type","light_set_result"},{"event_id",event},{"execution","done"}}}) {
            SurfaceTransport b(&m);roomSeed(b);b.message(bad);QVERIFY(!b.ready);
        }
    }
    // ---- battery --------------------------------------------------------------------------

    // ---- several independent lights (room-lights-v1) ---------------------------------------
    QJsonObject lamp(QString id,bool on=true,QJsonValue level=70,QJsonValue mode=QJsonValue::Null,bool available=true) {
        const bool modal=id=="kitchen", toned=id=="corner_lamp";
        return {{"id",id},{"label",id=="kitchen"?"Kitchen":"Light"},{"area","Kitchen"},{"available",available},
                {"on",available?QJsonValue(on):QJsonValue::Null},{"level",available&&on?level:QJsonValue::Null},
                {"tone",available&&on&&toned?QJsonValue("warm"):QJsonValue::Null},{"tones",toned?QJsonArray{"warm","daylight"}:QJsonArray{}},
                {"mode",available&&modal?(mode.isNull()?QJsonValue("bright"):mode):QJsonValue::Null},{"modes",modal?QJsonArray{"bright","evening"}:QJsonArray{}}};
    }
    QJsonArray lampRows() {return {lamp("kitchen"),lamp("counter",false),lamp("corner_lamp")};}
    QJsonArray roomScenes(QString active="",QJsonArray adjusted={}) {
        QJsonArray rows; for (const auto &id : {"morning","cooking"}) rows.append(QJsonObject{{"id",id},{"label","Scene"},{"available",true},{"active",QString(id)==active&&adjusted.isEmpty()},{"adjusted",QString(id)==active?adjusted:QJsonArray{}}}); return rows;
    }
    void lightsFrame(SurfaceTransport &t,QJsonArray lights,QJsonArray scenes,QJsonObject room={{"available",true},{"any_on",true},{"all_on",false}}) {
        t.message({{"v",1},{"type","room_lights"},{"lights",lights},{"scenes",scenes},{"room",room}});
    }
    void lightsSeed(SurfaceTransport &t) {t.ready=true;t.roomEnabled=true;t.lastReceive.start();lightsFrame(t,lampRows(),roomScenes());}
    // What roomLightSet() leaves behind after a successful send (there is no socket here).
    void lightsWait(SurfaceTransport &t,QString target,QString kind,QJsonValue value) {
        t.pending[event]=t.uptime.elapsed();t.roomEvent=event;t.roomTarget=target;t.roomKind=kind;t.roomValue=value;
        t.roomOutcome=QVariantMap{{"target",target},{"kind",kind},{"value",value.toVariant()},{"result","sending"}};
    }
    QVariantMap roomLight(SurfaceTransport &t,QString id) {for (const auto &e : t.roomLights().toMap().value("lights").toList()) if (e.toMap().value("id").toString()==id) return e.toMap(); return {};}
    QVariantMap roomScene(SurfaceTransport &t,QString id) {for (const auto &e : t.roomLights().toMap().value("scenes").toList()) if (e.toMap().value("id").toString()==id) return e.toMap(); return {};}
    void roomLightsAreAbsentUntilReported() {
        SurfaceModel m;SurfaceTransport t(&m);t.ready=true;t.roomEnabled=true;t.lastReceive.start();
        QVERIFY(!t.roomLights().isValid());QVERIFY(!t.roomLightSet("room","power",false));
        lightsFrame(t,lampRows(),roomScenes("cooking",{"counter"}));
        const auto room=t.roomLights().toMap();
        QVERIFY(room.value("enabled").toBool());QVERIFY(room.value("pending").isNull());QVERIFY(room.value("outcome").isNull());
        QCOMPARE(roomLight(t,"kitchen").value("mode").toString(),"bright");QCOMPARE(roomLight(t,"kitchen").value("level"),QVariant(70));
        QVERIFY(roomLight(t,"counter").value("level").isNull());QVERIFY(roomLight(t,"counter").value("enabled").toBool());
        QCOMPARE(roomScene(t,"cooking").value("adjusted").toStringList(),QStringList{"counter"});QVERIFY(roomScene(t,"cooking").value("active").toBool()==false);
        QVERIFY(room.value("room").toMap().value("any_on").toBool());
        t.retry();QVERIFY(!t.roomLights().isValid());
    }
    void roomLightsFramesAreValidatedStrictly() {
        SurfaceModel m;
        auto with=[&](QString key,QJsonValue value){auto r=lamp("kitchen");r[key]=value;return r;};
        const QList<QJsonObject> bad{with("level",0),with("level",101),with("level",5.5),with("id","Kitchen"),with("id","a-b"),with("label",""),
            with("label",QString(25,'x')),with("area",QString(17,'x')),with("label","Kit\nchen"),with("mode","party"),with("modes",QJsonArray{"bright"}),
            with("modes",QJsonArray{"a","b","c","d","e"}),with("tone","warm"),with("on","yes"),with("entity","light.x"),
            [&]{auto r=lamp("counter",false);r["level"]=70;return r;}(),lamp("kitchen",true,70,"bright",false).isEmpty()?QJsonObject{}:[&]{auto r=lamp("kitchen",true,70,QJsonValue::Null,false);r["mode"]="bright";return r;}()};
        for (const auto &row : bad) {
            SurfaceTransport t(&m);lightsSeed(t);lightsFrame(t,{row},roomScenes());
            QVERIFY2(!t.ready,QJsonDocument(row).toJson(QJsonDocument::Compact));QVERIFY(!t.roomLights().isValid());
        }
        // Two lights with one id, no lights, thirteen lights (twelve since 2026-12-20, the kitchen's nine and room to grow).
        QJsonArray nine; for (int i=0;i<13;++i) nine.append(lamp(QString("l%1").arg(i)));
        for (const auto &rows : QList<QJsonArray>{{lamp("kitchen"),lamp("kitchen")},{},nine}) {SurfaceTransport t(&m);lightsSeed(t);lightsFrame(t,rows,roomScenes());QVERIFY(!t.ready);}
        // A scene adjusted by a light the room does not have; active while unavailable; nine scenes.
        QJsonArray nineScenes; for (int i=0;i<9;++i) nineScenes.append(QJsonObject{{"id",QString("s%1").arg(i)},{"label","S"},{"available",true},{"active",false},{"adjusted",QJsonArray{}}});
        const QList<QJsonArray> badScenes{roomScenes("cooking",{"garage"}),roomScenes("cooking",{"counter","counter"}),
            {QJsonObject{{"id","morning"},{"label","M"},{"available",false},{"active",true},{"adjusted",QJsonArray{}}}},nineScenes};
        for (const auto &rows : badScenes) {SurfaceTransport t(&m);lightsSeed(t);lightsFrame(t,lampRows(),rows);QVERIFY(!t.ready);}
        // all_on without any_on.
        SurfaceTransport r(&m);lightsSeed(r);lightsFrame(r,lampRows(),roomScenes(),{{"available",true},{"any_on",false},{"all_on",true}});QVERIFY(!r.ready);
        // Never asked for.
        SurfaceTransport off(&m);off.ready=true;off.lastReceive.start();lightsFrame(off,lampRows(),roomScenes());QVERIFY(!off.ready);
    }
    void roomLightRequestsThatCannotBeMadeSendNothing() {
        SurfaceModel m;SurfaceTransport t(&m);lightsSeed(t);QVERIFY(t.ready);QVERIFY(t.roomLights().isValid());
        for (const auto &[target,kind,value] : QList<std::tuple<QString,QString,QVariant>>{{"garage","power",true},{"room","scene","party"},{"room","level",50},
                {"kitchen","level",0},{"kitchen","level",101},{"kitchen","level",50.5},{"kitchen","tone","warm"},{"counter","tone","warm"},{"corner_lamp","tone","purple"},
                {"kitchen","mode","party"},{"counter","mode","bright"},{"counter","mode_is","bright"},{"kitchen","power","on"},{"room","power",1}})
            QVERIFY2(!t.roomLightSet(target,kind,value) && t.ready,qPrintable(target+" "+kind+" "+value.toString()));
        QVERIFY(!t.roomLightSet("garage","power",true));QVERIFY(!t.roomLightSet("room","scene","party"));QVERIFY(!t.roomLightSet("room","level",50));
        QVERIFY(!t.roomLightSet("kitchen","level",0));QVERIFY(!t.roomLightSet("kitchen","level",101));QVERIFY(!t.roomLightSet("kitchen","level",50.5));
        QVERIFY(!t.roomLightSet("kitchen","tone","warm"));QVERIFY(!t.roomLightSet("counter","tone","warm"));        // no tones; not on
        QVERIFY(!t.roomLightSet("corner_lamp","tone","purple"));QVERIFY(!t.roomLightSet("kitchen","mode","party"));
        QVERIFY(!t.roomLightSet("counter","mode","bright"));QVERIFY(!t.roomLightSet("counter","mode_is","bright"));
        QVERIFY(!t.roomLightSet("kitchen","power","on"));QVERIFY(!t.roomLightSet("room","power",1));
        QVERIFY(t.pending.isEmpty());QVERIFY(t.roomEvent.isEmpty());QVERIFY(t.ready);
    }
    void roomLightRequestIsReceivedThenConfirmed() {
        SurfaceModel m;SurfaceTransport t(&m);lightsSeed(t);
        lightsWait(t,"counter","level",40);
        QVERIFY(!t.roomLights().toMap().value("enabled").toBool());QVERIFY(roomLight(t,"counter").value("pending").toBool());
        QVERIFY(!roomLight(t,"kitchen").value("enabled").toBool());QVERIFY(!roomScene(t,"morning").value("enabled").toBool());
        QCOMPARE(t.roomLights().toMap().value("pending").toMap().value("kind").toString(),"level");
        // One at a time, here and across the other light contracts.
        QVERIFY(!t.roomLightSet("room","scene","morning"));QCOMPARE(t.pending.size(),1);
        // A result before its receipt ends the session; so a fresh one for the right order.
        ack(t);QCOMPARE(t.roomLights().toMap().value("outcome").toMap().value("result").toString(),"received");
        t.message({{"v",1},{"type","room_light_result"},{"event_id",event},{"execution","state-confirmed"}});
        QVERIFY(t.ready);QVERIFY(t.roomEvent.isEmpty());QVERIFY(t.pending.isEmpty());
        QCOMPARE(t.roomLights().toMap().value("outcome").toMap().value("result").toString(),"confirmed");
        QVERIFY(roomLight(t,"counter").value("on").toBool());QCOMPARE(roomLight(t,"counter").value("level"),QVariant(40));
        QVERIFY(t.roomLights().toMap().value("enabled").toBool());
        // A scene confirmed is the active one, with nothing adjusted.
        lightsFrame(t,lampRows(),roomScenes("cooking",{"counter"}));
        lightsWait(t,"room","scene","morning");ack(t);
        t.message({{"v",1},{"type","room_light_result"},{"event_id",event},{"execution","state-confirmed"}});
        QVERIFY(roomScene(t,"morning").value("active").toBool());QVERIFY(!roomScene(t,"cooking").value("active").toBool());
        QVERIFY(roomScene(t,"cooking").value("adjusted").toList().isEmpty());
        // Not sent and unknown are shown as such, and nothing is resent.
        lightsWait(t,"corner_lamp","tone","daylight");ack(t);
        t.message({{"v",1},{"type","room_light_result"},{"event_id",event},{"execution","not-sent"}});
        QCOMPARE(t.roomLights().toMap().value("outcome").toMap().value("result").toString(),"not-sent");QVERIFY(t.pending.isEmpty());
    }
    void roomLightResultBeforeReceiptOrUnaskedEndsOrIsIgnored() {
        SurfaceModel m;SurfaceTransport early(&m);lightsSeed(early);lightsWait(early,"kitchen","power",false);
        early.message({{"v",1},{"type","room_light_result"},{"event_id",event},{"execution","state-confirmed"}});QVERIFY(!early.ready);
        SurfaceTransport stray(&m);lightsSeed(stray);
        stray.message({{"v",1},{"type","room_light_result"},{"event_id",event},{"execution","state-confirmed"}});
        QVERIFY(stray.ready);QVERIFY(stray.roomLights().toMap().value("outcome").isNull());
        SurfaceTransport odd(&m);lightsSeed(odd);lightsWait(odd,"kitchen","power",false);ack(odd);
        odd.message({{"v",1},{"type","room_light_result"},{"event_id",event},{"execution","done"}});QVERIFY(!odd.ready);
    }
    void roomLightRequestLostToADisconnectIsUnknownAndNotResent() {
        SurfaceModel m;SurfaceTransport t(&m);lightsSeed(t);lightsWait(t,"room","scene","cooking");ack(t);
        t.roomLost();QCOMPARE(t.roomOutcome.value("result").toString(),"unknown");QVERIFY(t.roomEvent.isEmpty());
        SurfaceTransport gone(&m);lightsSeed(gone);lightsWait(gone,"room","power",false);
        gone.retry();QVERIFY(!gone.roomLights().isValid());QVERIFY(gone.roomEvent.isEmpty());QVERIFY(gone.pending.isEmpty());
    }
    // ---- the doorbell (doorbell-v1) ----------------------------------------------------------
    QJsonObject bellRow(QJsonObject over={}) {
        QJsonObject d{{"id","front_door"},{"label","Front door"},{"available",true}};
        for (auto it=over.constBegin();it!=over.constEnd();++it) d[it.key()]=it.value();
        return d;
    }
    void bellFrame(SurfaceTransport &t,QJsonObject d) {t.message({{"v",1},{"type","doorbell"},{"doorbell",d}});}
    // A synchronized session that asked for the doorbell, with no socket: what it sends is kept in `sent`.
    void bellSeed(SurfaceTransport &t,QList<QJsonObject> &sent,const QString &dir=QString()) {
        t.ready=true;t.doorbellEnabled=true;t.lastReceive.start();t.clipDirectory=dir;
        t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
        bellFrame(t,bellRow());
    }
    QJsonObject bellEvent(QString id,QString kind="ring",bool clip=false,QJsonValue at="2026-12-09T22:41:07Z") {
        return {{"id",id},{"kind",kind},{"at",at},{"clip",clip}};
    }
    void bell(SurfaceTransport &t,QJsonObject e) {t.message({{"v",1},{"type","doorbell_event"},{"event",e}});}
    void clipPart(SurfaceTransport &t,QString id,int part,int parts,const QByteArray &bytes) {
        t.message({{"v",1},{"type","doorbell_clip"},{"id",id},{"part",part},{"parts",parts},{"data",QString::fromLatin1(bytes.toBase64())}});
    }
    QVariantMap latest(SurfaceTransport &t) {return t.doorbell().toMap().value("latest").toMap();}
    int asks(const QList<QJsonObject> &sent,QString id=QString()) {
        int n=0; for (const auto &o : sent) if (o.value("type")==QJsonValue("doorbell_clip_get") && (id.isEmpty() || o.value("id").toString()==id)) ++n; return n;
    }
    QByteArray gif(int size) {QByteArray b("GIF89a");while (b.size()<size) b.append(char('a'+b.size()%26));return b;}
    void doorbellIsAbsentUntilReportedAndAdvertisedLast() {
        SurfaceModel m;QList<QJsonObject> sent;
        // Advertised only when asked for, and then last of all.
        const QJsonObject snapshot{{"v",1},{"type","snapshot"},{"interface",QJsonObject{{"version",1},{"title","t"},{"controls",QJsonArray{QJsonObject{{"id","a"},{"type","text"},{"label","x"}}}}}}};
        for (const bool on : {false,true}) {
            sent.clear();SurfaceTransport t(&m);t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
            t.tvEnabled=t.groupsEnabled=t.roomEnabled=true;t.doorbellEnabled=on;t.message(snapshot);
            QVERIFY(t.ready);QCOMPARE(sent.value(0).value("type").toString(),"capabilities");
            const auto actions=sent.value(0).value("actions").toArray();
            // Saving a scene (scene-save-v1, 2026-12-20) comes with the lights, after the doorbell.
            QCOMPARE(actions.last().toString(),QString("recipes-v1"));QCOMPARE(actions.at(actions.size()-2).toString(),QString("scene-save-v1"));
            QCOMPARE(actions.at(actions.size()-3).toString(),QString(on ? "doorbell-v1" : "room-lights-v1"));
            QCOMPARE(actions.contains("doorbell-v1"),on);
            QCOMPARE(t.lineMost(),on ? 70000 : 65535);
        }
        SurfaceTransport t(&m);t.ready=true;t.doorbellEnabled=true;t.lastReceive.start();
        QVERIFY(!t.doorbell().isValid());
        bellFrame(t,bellRow());QVERIFY(t.ready);
        auto d=t.doorbell().toMap();
        QCOMPARE(d.value("id").toString(),"front_door");QCOMPARE(d.value("label").toString(),"Front door");
        QVERIFY(d.value("available").toBool());QVERIFY(d.value("latest").isNull());
        bellFrame(t,bellRow({{"available",false}}));QVERIFY(!t.doorbell().toMap().value("available").toBool());
        // A lost session forgets the doorbell until it is reported again.
        t.retry();QVERIFY(!t.doorbell().isValid());
    }
    void doorbellFramesAreValidatedStrictly() {
        SurfaceModel m;
        const QList<QJsonObject> badRows{bellRow({{"id","Front"}}),bellRow({{"id","front-door"}}),bellRow({{"id",QString(25,'a')}}),bellRow({{"label",""}}),
            bellRow({{"label",QString(25,'x')}}),bellRow({{"label","Front\ndoor"}}),bellRow({{"label",7}}),bellRow({{"available","yes"}}),
            bellRow({{"device_id","abc"}}),[&]{auto r=bellRow();r.remove("available");return r;}()};
        for (const auto &row : badRows) {
            QList<QJsonObject> sent;SurfaceTransport t(&m);bellSeed(t,sent);bellFrame(t,row);
            QVERIFY2(!t.ready,QJsonDocument(row).toJson(QJsonDocument::Compact));QVERIFY(!t.doorbell().isValid());
        }
        const QList<QJsonObject> badEvents{bellEvent(""),bellEvent(QString(65,'a')),bellEvent("a b"),bellEvent("a/b"),bellEvent("abc","motion"),bellEvent("abc","Ring"),
            bellEvent("abc","ring",false,"yesterday"),bellEvent("abc","ring",false,"2026-12-09T22:41:07"),bellEvent("abc","ring",false,"2026-12-09T22:41:07+01:00"),
            bellEvent("abc","ring",false,"2026-13-09T22:41:07Z"),bellEvent("abc","ring",false,7),
            [&]{auto e=bellEvent("abc");e["clip"]="yes";return e;}(),[&]{auto e=bellEvent("abc");e["nest_event_id"]="x";return e;}(),
            [&]{auto e=bellEvent("abc");e.remove("clip");return e;}()};
        for (const auto &e : badEvents) {
            QList<QJsonObject> sent;SurfaceTransport t(&m);bellSeed(t,sent);bell(t,e);
            QVERIFY2(!t.ready,QJsonDocument(e).toJson(QJsonDocument::Compact));
        }
        // Accepted forms of the time.
        for (const auto &at : {"2026-12-09T22:41:07Z","2026-12-09T22:41:07.123Z","2026-12-09T22:41:07.123456+00:00"}) {
            QList<QJsonObject> sent;SurfaceTransport t(&m);bellSeed(t,sent);bell(t,bellEvent("abc","ring",false,at));QVERIFY2(t.ready,at);
        }
        // An event before the doorbell itself, or to a runtime that never asked: a protocol error.
        SurfaceTransport early(&m);early.ready=true;early.doorbellEnabled=true;early.lastReceive.start();bell(early,bellEvent("abc"));QVERIFY(!early.ready);
        SurfaceTransport off(&m);off.ready=true;off.lastReceive.start();bellFrame(off,bellRow());QVERIFY(!off.ready);
        SurfaceTransport off2(&m);off2.ready=true;off2.lastReceive.start();clipPart(off2,"abc",0,1,gif(10));QVERIFY(!off2.ready);
    }
    void aNewEventSignalsOnceAndARepeatIsOnlyAnUpdate() {
        SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);bellSeed(t,sent);
        QSignalSpy events(&t,&SurfaceTransport::doorbellEvent);
        bell(t,bellEvent("e1"));
        QCOMPARE(events.size(),1);QCOMPARE(events.at(0),QVariantList({"e1","ring"}));
        auto l=latest(t);QCOMPARE(l.value("id").toString(),"e1");QCOMPARE(l.value("kind").toString(),"ring");QCOMPARE(l.value("at").toString(),"2026-12-09T22:41:07Z");
        QVERIFY(!l.value("clip").toBool());QCOMPARE(l.value("clipUrl").toString(),"");QCOMPARE(l.value("clipState").toString(),"waiting");
        QCOMPARE(asks(sent),0);                                             // nothing to ask for yet
        // The same id again: an update. No signal; the clip is now asked for, once.
        bell(t,bellEvent("e1","ring",true,"2026-12-09T22:41:09Z"));
        QCOMPARE(events.size(),1);QVERIFY(latest(t).value("clip").toBool());QCOMPARE(latest(t).value("clipState").toString(),"loading");
        QCOMPARE(latest(t).value("at").toString(),"2026-12-09T22:41:07Z");   // still the ring's own time
        QCOMPARE(asks(sent,"e1"),1);
        bell(t,bellEvent("e1","ring",true));bell(t,bellEvent("e1","ring",false));
        QCOMPARE(events.size(),1);QCOMPARE(asks(sent,"e1"),1);QVERIFY(t.ready);
        // A person: its own event, signalled as such.
        bell(t,bellEvent("e2","person"));QCOMPARE(events.size(),2);QCOMPARE(events.at(1),QVariantList({"e2","person"}));
        QCOMPARE(latest(t).value("id").toString(),"e2");
        // An older id repeated changes nothing shown.
        bell(t,bellEvent("e1","ring",true));QCOMPARE(latest(t).value("id").toString(),"e2");QCOMPARE(events.size(),2);
        // The same id as another kind ends the session.
        bell(t,bellEvent("e1","person"));QVERIFY(!t.ready);
        // The next session: a repeat of an id already seen is still an update, never a second ring.
        t.ready=true;t.lastReceive.start();bellFrame(t,bellRow());
        QCOMPARE(latest(t).value("id").toString(),"e2");                     // the newest event is kept
        bell(t,bellEvent("e2","person"));bell(t,bellEvent("e1","ring"));QCOMPARE(events.size(),2);
        bell(t,bellEvent("e3"));QCOMPARE(events.size(),3);
    }
    void aClipIsAssembledInOrderWithinItsBounds() {
        QTemporaryDir dir;SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);bellSeed(t,sent,dir.path());
        bell(t,bellEvent("e1","ring",true));QCOMPARE(asks(sent,"e1"),1);
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","doorbell_clip_get"},{"id","e1"}}));
        const auto bytes=gif(48*1024*2+100);
        clipPart(t,"e1",0,3,bytes.mid(0,48*1024));QCOMPARE(latest(t).value("clipState").toString(),"loading");QCOMPARE(latest(t).value("clipUrl").toString(),"");
        clipPart(t,"e1",1,3,bytes.mid(48*1024,48*1024));
        clipPart(t,"e1",2,3,bytes.mid(96*1024));
        QVERIFY(t.ready);QCOMPARE(latest(t).value("clipState").toString(),"ready");
        const QUrl url(latest(t).value("clipUrl").toString());QVERIFY(url.isLocalFile());
        QCOMPARE(QFileInfo(url.toLocalFile()).absolutePath(),QFileInfo(dir.path()).absoluteFilePath());
        QFile f(url.toLocalFile());QVERIFY(f.open(QIODevice::ReadOnly));QCOMPARE(f.readAll(),bytes);
        QCOMPARE(QFileInfo(f).permissions()&(QFile::ReadGroup|QFile::ReadOther),QFile::Permissions());
        // Anything out of shape ends the session.
        struct Bad { const char *why; std::function<void(SurfaceTransport &)> act; };
        const QList<Bad> bad{
            {"not asked for",[&](SurfaceTransport &s){clipPart(s,"other",0,1,gif(100));}},
            {"out of order",[&](SurfaceTransport &s){clipPart(s,"e1",1,2,gif(100));}},
            {"count changes",[&](SurfaceTransport &s){clipPart(s,"e1",0,2,gif(100));clipPart(s,"e1",1,3,gif(100));}},
            {"part past the end",[&](SurfaceTransport &s){clipPart(s,"e1",0,1,gif(100));clipPart(s,"e1",1,1,gif(100));}},
            {"too many parts",[&](SurfaceTransport &s){clipPart(s,"e1",0,44,gif(100));}},
            {"part over 48 KiB",[&](SurfaceTransport &s){clipPart(s,"e1",0,2,gif(48*1024+1));}},
            {"empty part",[&](SurfaceTransport &s){clipPart(s,"e1",0,2,QByteArray());}},
            {"over 2 MiB",[&](SurfaceTransport &s){for (int i=0;i<43 && s.ready;++i) clipPart(s,"e1",i,43,gif(48*1024));}},
            {"bad base64",[&](SurfaceTransport &s){s.message({{"v",1},{"type","doorbell_clip"},{"id","e1"},{"part",0},{"parts",1},{"data","R0lG*ODlh"}});}},
            {"base64 with a newline",[&](SurfaceTransport &s){s.message({{"v",1},{"type","doorbell_clip"},{"id","e1"},{"part",0},{"parts",1},{"data","R0lGODlh\nYWJj"}});}},
            {"fractional part",[&](SurfaceTransport &s){s.message({{"v",1},{"type","doorbell_clip"},{"id","e1"},{"part",0.5},{"parts",1},{"data","R0lGODlh"}});}},
            {"no data",[&](SurfaceTransport &s){s.message({{"v",1},{"type","doorbell_clip"},{"id","e1"},{"part",0},{"parts",1},{"bytes","R0lGODlh"}});}},
            {"parts 0 with data",[&](SurfaceTransport &s){clipPart(s,"e1",0,0,gif(10));}}};
        for (const auto &b : bad) {
            QList<QJsonObject> out;SurfaceTransport s(&m);bellSeed(s,out,dir.path());bell(s,bellEvent("e1","ring",true));
            b.act(s);QVERIFY2(!s.ready,b.why);
        }
        // Unknown or expired at the gateway: no clip, and nothing asked again.
        QList<QJsonObject> out;SurfaceTransport none(&m);bellSeed(none,out,dir.path());bell(none,bellEvent("e1","ring",true));
        none.message({{"v",1},{"type","doorbell_clip"},{"id","e1"},{"part",0},{"parts",0},{"data",""}});
        QVERIFY(none.ready);QCOMPARE(latest(none).value("clipState").toString(),"none");QCOMPARE(latest(none).value("clipUrl").toString(),"");
        bell(none,bellEvent("e1","ring",true));QCOMPARE(asks(out,"e1"),1);
        // Whole, but not a GIF: no clip; the session goes on.
        QList<QJsonObject> out2;SurfaceTransport png(&m);bellSeed(png,out2,dir.path());bell(png,bellEvent("e1","ring",true));
        clipPart(png,"e1",0,1,QByteArray("\x89PNG\r\n\x1a\n0000",12));QVERIFY(png.ready);QCOMPARE(latest(png).value("clipState").toString(),"none");
        // Nowhere to write it: no clip.
        QList<QJsonObject> out3;SurfaceTransport nowhere(&m);bellSeed(nowhere,out3,dir.filePath("missing/dir"));bell(nowhere,bellEvent("e1","ring",true));
        clipPart(nowhere,"e1",0,1,gif(100));QVERIFY(nowhere.ready);QCOMPARE(latest(nowhere).value("clipState").toString(),"none");
    }
    void oneClipAtATimeEachAskedForOnceEver() {
        QTemporaryDir dir;SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);bellSeed(t,sent,dir.path());
        bell(t,bellEvent("e1","ring",true));bell(t,bellEvent("e2","person",true));bell(t,bellEvent("e3","person",true));
        QCOMPARE(asks(sent),1);QCOMPARE(t.clipId,QString("e1"));               // e2 and e3 wait their turn
        clipPart(t,"e1",0,1,gif(100));
        QCOMPARE(asks(sent),2);QCOMPARE(asks(sent,"e2"),1);QCOMPARE(asks(sent,"e3"),0);
        clipPart(t,"e2",0,1,gif(100));QCOMPARE(asks(sent,"e3"),1);
        QCOMPARE(latest(t).value("id").toString(),"e3");QCOMPARE(latest(t).value("clipState").toString(),"loading");
        clipPart(t,"e3",0,1,gif(100));QCOMPARE(latest(t).value("clipState").toString(),"ready");
        // Every one of them has its own clip, kept per event in `recent`, newest first.
        const auto recent=t.doorbell().toMap().value("recent").toList();
        QCOMPARE(recent.size(),3);QCOMPARE(recent.value(2).toMap().value("id").toString(),"e1");
        for (const auto &r : recent) QCOMPARE(r.toMap().value("clipState").toString(),"ready");
        // A ring and a person together, each clip arriving later in either order: the ring's is
        // still fetched although the person is now the newest event.
        QList<QJsonObject> both;SurfaceTransport pair(&m);bellSeed(pair,both,dir.path());
        bell(pair,bellEvent("r1","ring"));bell(pair,bellEvent("p1","person"));
        bell(pair,bellEvent("p1","person",true));bell(pair,bellEvent("r1","ring",true));
        QCOMPARE(asks(both,"p1"),1);clipPart(pair,"p1",0,1,gif(80));QCOMPARE(asks(both,"r1"),1);clipPart(pair,"r1",0,1,gif(90));
        const auto rows=pair.doorbell().toMap().value("recent").toList();
        QCOMPARE(rows.value(1).toMap().value("id").toString(),"r1");QCOMPARE(rows.value(1).toMap().value("clipState").toString(),"ready");
        QVERIFY(rows.value(1).toMap().value("clipUrl").toString().endsWith("doorbell-clip-r1.gif"));
        // No answer in time: given up, never asked again, and its late parts are dropped.
        bell(t,bellEvent("e4","ring",true));QCOMPARE(asks(sent,"e4"),1);
        t.clipSince=t.uptime.elapsed()-31000;
        QMetaObject::invokeMethod(&t.watchdog,"timeout",Qt::DirectConnection);
        QCOMPARE(latest(t).value("clipState").toString(),"none");QVERIFY(t.clipId.isEmpty());
        t.ready=true;t.lastReceive.start();                                    // (the watchdog's ping has no socket here)
        clipPart(t,"e4",0,2,gif(100));clipPart(t,"e4",1,2,gif(100));QVERIFY(t.ready);QCOMPARE(latest(t).value("clipState").toString(),"none");
        clipPart(t,"e4",0,1,gif(100));QVERIFY(!t.ready);                       // after its last part, e4 is not expected at all
        // A clip lost with the session is not asked for again in the next one.
        QList<QJsonObject> out;SurfaceTransport lost(&m);bellSeed(lost,out,dir.path());bell(lost,bellEvent("e5","ring",true));
        QCOMPARE(asks(out,"e5"),1);lost.retry();QVERIFY(!lost.doorbell().isValid());QCOMPARE(lost.doorbellEvents.value(0).toMap().value("clipState").toString(),"none");
        lost.ready=true;lost.lastReceive.start();bellFrame(lost,bellRow());bell(lost,bellEvent("e5","ring",true));QCOMPARE(asks(out,"e5"),1);
        // Old clip files are removed as new ones arrive: at most eight are kept.
        QList<QJsonObject> out2;SurfaceTransport many(&m);bellSeed(many,out2,dir.path());
        for (int i=0;i<10;++i) {const auto id=QString("m%1").arg(i);bell(many,bellEvent(id,"person",true));clipPart(many,id,0,1,gif(64));}
        QCOMPARE(QDir(dir.path()).entryList({"doorbell-clip-m*.gif"},QDir::Files).size(),8);
        QVERIFY(!QFile::exists(dir.filePath("doorbell-clip-m0.gif")));QVERIFY(QFile::exists(dir.filePath("doorbell-clip-m9.gif")));
    }
    void theTvHoldIsOneWordInItsMailboxSaidOncePerChange() {
        QTemporaryDir dir;TvHold h;h.path=dir.filePath("hold-request");h.marker=dir.filePath("tv-held");QList<QJsonObject> out;
        QObject::connect(&h,&TvHold::diagnostic,[&](const QJsonObject &e){out.append(e);});
        auto word=[&]{QFile f(h.path);const auto b=f.open(QIODevice::ReadOnly)?f.readAll():QByteArray();f.close();QFile::remove(h.path);return b;};
        h.keep();QCOMPARE(word(),QByteArray("tv-hold"));h.keep();QCOMPARE(word(),QByteArray("tv-hold"));QCOMPARE(out.size(),1);
        h.done();QCOMPARE(word(),QByteArray("tv-done"));QCOMPARE(out.size(),2);QCOMPARE(out.last().value("state").toString(),QString("off"));
        // A new interface takes a hold up again only from a marker a live hold left moments ago.
        auto next=[&]{TvHold n;n.marker=h.marker;return n.resumed();};
        QVERIFY(!next());h.keep();QVERIFY(next());word();
        QFile held(h.marker);QVERIFY(held.open(QIODevice::ReadWrite));held.setFileTime(QDateTime::currentDateTime().addSecs(-200),QFileDevice::FileModificationTime);held.close();QVERIFY(!next());
        h.keep();QVERIFY(next());h.done();QVERIFY(!next());out.resize(2);
        h.path=dir.filePath("gone/hold-request");h.keep();h.keep();QCOMPARE(out.size(),3);QCOMPARE(out.last().value("result").toString(),QString("failed"));
    }
    void theTabletsVolumeStopsAtTheMostItsLoudspeakerMayBeGiven() {
        QTemporaryDir dir;
        auto script=[&](const char *name,const QByteArray &body){QFile f(dir.filePath(name));if(!f.open(QIODevice::WriteOnly))return QString();
            f.write("#!/bin/sh\ncd \""+dir.path().toUtf8()+"\"\n"+body);f.close();f.setPermissions(QFile::ReadOwner|QFile::WriteOwner|QFile::ExeOwner);return f.fileName();};
        auto put=[&](const char *name,const QByteArray &b){QFile f(dir.filePath(name));if(f.open(QIODevice::WriteOnly))f.write(b);};
        auto get=[&](const char *name){QFile f(dir.filePath(name));return f.open(QIODevice::ReadOnly)?f.readAll():QByteArray();};
        // The sound service's tool: keeps the level in a file, notes every change.
        const auto pactl=script("pactl.sh","[ -e gone ] && exit 1\nif [ \"$1\" = set-sink-volume ]; then echo \"$3\" >> sets; [ -e deaf ] || echo \"$3\" > level; exit 0; fi\n"
            "v=$(cat level); echo \"Volume: mono: $v /  50% / -18.06 dB\"; echo '        balance 0.00'\n");
        const auto paplay=script("paplay.sh","wc -c | tr -d ' ' >> tones\n");
        put("level","32768\n");
        SpeakerVolume v;v.program=pactl;v.player=paplay;v.setModel("Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)");
        v.setPercent(50);QCOMPARE(get("sets"),QByteArray());                                    // nothing before the level is known
        v.refresh();QTRY_VERIFY(v.available());QCOMPARE(v.percent(),71);QCOMPARE(v.writeState(),QString("idle"));
        v.setPercent(100);QCOMPARE(v.writeState(),QString("pending"));QTRY_COMPARE(v.writeState(),QString("applied"));
        QCOMPARE(v.percent(),100);QCOMPARE(get("sets"),QByteArray("45875\n"));                  // 70 % of the sound service's 100 %
        QTRY_COMPARE(get("tones"),QByteArray("24000\n"));
        v.setPercent(101);v.setPercent(-1);QCOMPARE(v.writeState(),QString("applied"));
        // Quick changes: the last one wins, the ones between are dropped.
        QTRY_COMPARE(v.sample.state(),QProcess::NotRunning);
        v.setPercent(20);v.setPercent(30);v.setPercent(0);QTRY_COMPARE(v.writeState(),QString("applied"));
        QCOMPARE(v.percent(),0);QCOMPARE(get("sets"),QByteArray("45875\n9175\n0\n"));QCOMPARE(get("tones"),QByteArray("24000\n")); // silent at 0
        // A level that does not take says so, and the slider goes back to what is true.
        put("deaf","");v.setPercent(60);QTRY_COMPARE(v.writeState(),QString("failed"));QCOMPARE(v.percent(),0);
        put("gone","");v.refresh();QTRY_VERIFY(!v.available());
        // Louder than the slider's top (a unit never set up) reads as its top.
        QFile::remove(dir.filePath("gone"));put("level","65536\n");v.refresh();QTRY_VERIFY(v.available());QCOMPARE(v.percent(),100);
        SpeakerVolume o;o.setModel("Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)");QCOMPARE(o.raw(100),65536);
        o.setModel("");QCOMPARE(o.raw(100),45875);
        o.program=dir.filePath("none");o.refresh();QTRY_COMPARE(o.step,SpeakerVolume::Idle);QVERIFY(!o.available());
    }
    void aRingWakesAndChimesOncePerIdNeverOverItself() {
        QTemporaryDir dir;
        QFile wav(dir.filePath("source.wav"));QVERIFY(wav.open(QIODevice::WriteOnly));wav.write("RIFF....WAVE");wav.close();
        QFile player(dir.filePath("player.sh"));QVERIFY(player.open(QIODevice::WriteOnly));
        player.write("#!/bin/sh\necho \"$1\" >> \"$(dirname \"$1\")/played\"\nsleep 1\n");player.close();
        player.setPermissions(QFile::ReadOwner|QFile::WriteOwner|QFile::ExeOwner);
        DoorbellAlert a;a.directory=dir.path();a.wakePath=dir.filePath("wake-request");a.program=player.fileName();
        QList<QJsonObject> said;connect(&a,&DoorbellAlert::diagnostic,[&](const QJsonObject &e){said.append(e);});
        QVERIFY(!a.prepare(dir.filePath("missing.wav")));
        QVERIFY(a.prepare(wav.fileName()));
        const auto chime=dir.filePath("rupert-doorbell-chime.wav");
        QVERIFY(QFile::exists(chime));QCOMPARE(QFileInfo(chime).permissions()&(QFile::ReadGroup|QFile::ReadOther),QFile::Permissions());
        auto wake=[&]{QFile f(a.wakePath);return f.open(QIODevice::ReadOnly)?f.readAll():QByteArray();};
        a.event("p1","person");QVERIFY(!QFile::exists(a.wakePath));QCOMPARE(a.player.state(),QProcess::NotRunning);   // a person: nothing
        a.event("r1","ring");QCOMPARE(wake(),QByteArray("ring"));QVERIFY(a.player.state()!=QProcess::NotRunning);
        QFile::remove(a.wakePath);
        a.event("r1","ring");QVERIFY(!QFile::exists(a.wakePath));                                                    // the same id: nothing
        a.event("r2","ring");QCOMPARE(wake(),QByteArray("ring"));                                                     // a new ring wakes...
        QCOMPARE(said.last().value("result").toString(),"already-playing");                                          // ...but does not chime over the last
        QVERIFY(a.player.waitForFinished(5000));
        QFile played(dir.filePath("played"));QVERIFY(played.open(QIODevice::ReadOnly));QCOMPARE(played.readAll(),(chime+"\n").toUtf8());
        played.close();
        a.event("r3","ring");QVERIFY(a.player.waitForFinished(5000));
        QVERIFY(played.open(QIODevice::ReadOnly));QCOMPARE(played.readAll().count('\n'),2);
        // Without a chime, a ring still wakes the screen.
        DoorbellAlert quiet;quiet.directory=dir.path();quiet.wakePath=dir.filePath("wake-2");quiet.event("r1","ring");
        QVERIFY(QFile::exists(quiet.wakePath));QCOMPARE(quiet.player.state(),QProcess::NotRunning);
    }
    // ---- the doorbell call (doorbell-call-v1) -------------------------------------------------
    // A session with the doorbell and its call, the gateway's ready frame received.
    void callSeed(SurfaceTransport &t,QList<QJsonObject> &sent,const QString &dir=QString(),bool answerable=true) {
        bellSeed(t,sent,dir);t.callEnabled=true;
        t.message({{"v",1},{"type","doorbell_call_ready"},{"answerable",answerable}});
    }
    QVariantMap callOf(SurfaceTransport &t) {return t.doorbellCall().toMap();}
    void callState(SurfaceTransport &t,QString call,QString state,QString reason="") {
        t.message({{"v",1},{"type","doorbell_call"},{"call",call},{"state",state},{"reason",reason}});
    }
    QByteArray jpeg(int size=300) {QByteArray b("\xff\xd8\xff\xe0",4);while (b.size()<size) b.append(char(b.size()%251));return b;}
    QByteArray pcm(qint16 amplitude,int samples=1600) {
        QByteArray b;for (int i=0;i<samples;++i) {const qint16 v=qToLittleEndian<qint16>(i%2 ? amplitude : qint16(-amplitude));b.append(reinterpret_cast<const char *>(&v),2);}return b;
    }
    void picture(SurfaceTransport &t,QString call,int seq,const QByteArray &bytes) {
        t.message({{"v",1},{"type","doorbell_call_video"},{"call",call},{"seq",seq},{"jpeg",QString::fromLatin1(bytes.toBase64())}});
    }
    void sound(SurfaceTransport &t,QString call,int seq,const QByteArray &bytes) {
        t.message({{"v",1},{"type","doorbell_call_audio"},{"call",call},{"seq",seq},{"pcm",QString::fromLatin1(bytes.toBase64())}});
    }
    QString live(SurfaceTransport &t,QList<QJsonObject> &sent) {
        if (!t.doorbellAnswer()) return {};
        const auto call=sent.last().value("call").toString();
        callState(t,call,"connecting");callState(t,call,"live");
        return call;
    }
    void callIsAbsentUntilReadyAndAdvertisedAfterTheDoorbell() {
        SurfaceModel m;QList<QJsonObject> sent;
        const QJsonObject snapshot{{"v",1},{"type","snapshot"},{"interface",QJsonObject{{"version",1},{"title","t"},{"controls",QJsonArray{QJsonObject{{"id","a"},{"type","text"},{"label","x"}}}}}}};
        for (const auto &[bell,call] : QList<std::pair<bool,bool>>{{true,true},{false,true},{true,false}}) {
            sent.clear();SurfaceTransport t(&m);t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
            t.roomEnabled=true;t.doorbellEnabled=bell;t.callEnabled=call;t.message(snapshot);
            const auto actions=sent.value(0).value("actions").toArray();
            QCOMPARE(actions.contains("doorbell-call-v1"),bell && call);
            if (bell && call) QCOMPARE(actions.at(actions.size()-4).toString(),"doorbell-v1");
            if (bell && call) QCOMPARE(actions.at(actions.size()-2).toString(),"recipes-v1");
            if (bell && call) QCOMPARE(actions.last().toString(),"doorbell-call-v1");
        }
        SurfaceTransport t(&m);bellSeed(t,sent);t.callEnabled=true;
        QVERIFY(!t.doorbellCall().isValid());QVERIFY(!t.doorbellAnswer());
        t.message({{"v",1},{"type","doorbell_call_ready"},{"answerable",true}});QVERIFY(t.ready);
        auto c=callOf(t);QVERIFY(c.value("answerable").toBool());QCOMPARE(c.value("state").toString(),"idle");QCOMPARE(c.value("call").toString(),"");
        // Answer is offered only while the doorbell is available.
        bellFrame(t,bellRow({{"available",false}}));QVERIFY(!callOf(t).value("answerable").toBool());QVERIFY(!t.doorbellAnswer());
        bellFrame(t,bellRow());QVERIFY(callOf(t).value("answerable").toBool());
        // A gateway with no camera: never answerable.
        QList<QJsonObject> out;SurfaceTransport none(&m);callSeed(none,out,QString(),false);QVERIFY(!callOf(none).value("answerable").toBool());QVERIFY(!none.doorbellAnswer());
        QVERIFY(out.isEmpty());
        // Ready before the doorbell, to a runtime that did not ask, or malformed: a protocol error.
        SurfaceTransport early(&m);early.ready=true;early.doorbellEnabled=early.callEnabled=true;early.lastReceive.start();
        early.message({{"v",1},{"type","doorbell_call_ready"},{"answerable",true}});QVERIFY(!early.ready);
        QList<QJsonObject> o2;SurfaceTransport off(&m);bellSeed(off,o2);off.message({{"v",1},{"type","doorbell_call_ready"},{"answerable",true}});QVERIFY(!off.ready);
        QList<QJsonObject> o3;SurfaceTransport odd(&m);bellSeed(odd,o3);odd.callEnabled=true;odd.message({{"v",1},{"type","doorbell_call_ready"},{"answerable","yes"}});QVERIFY(!odd.ready);
        // A lost session forgets it until the gateway says so again.
        t.retry();QVERIFY(!t.doorbellCall().isValid());
    }
    void answerStartsOneCallItsPicturesAndSoundArriveAndHangUpEndsIt() {
        QTemporaryDir dir;SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);callSeed(t,sent,dir.path());
        QSignalSpy lives(&t,&SurfaceTransport::doorbellCallLive),audio(&t,&SurfaceTransport::doorbellCallAudio),frames(&t,&SurfaceTransport::doorbellCallFrameChanged),status(&t,&SurfaceTransport::statusChanged);
        QVERIFY(t.doorbellAnswer());
        const auto start=sent.last();QCOMPARE(start.value("type").toString(),"doorbell_call_start");QCOMPARE(start.size(),3);
        const auto call=start.value("call").toString();
        QVERIFY(QRegularExpression("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$").match(call).hasMatch());
        QCOMPARE(callOf(t).value("state").toString(),"connecting");QCOMPARE(callOf(t).value("call").toString(),call);
        QVERIFY(!callOf(t).value("answerable").toBool());QVERIFY(!t.doorbellAnswer());QCOMPARE(sent.size(),1);    // one at a time
        callState(t,call,"connecting");QVERIFY(t.ready);QCOMPARE(lives.size(),0);
        callState(t,call,"live");QCOMPARE(callOf(t).value("state").toString(),"live");QCOMPARE(lives.size(),1);QVERIFY(lives.at(0).at(0).toBool());
        const int before=status.size();
        // Pictures: each written whole, three names in turn, owner-only.
        QStringList urls;
        for (int i=1;i<=4;++i) {picture(t,call,i,jpeg(300+i));QVERIFY(t.ready);urls<<t.doorbellCallFrame();}
        QCOMPARE(frames.size(),4);QCOMPARE(urls.value(3),urls.value(0));QVERIFY(urls.value(0)!=urls.value(1));
        QFile f(QUrl(urls.last()).toLocalFile());QVERIFY(f.open(QIODevice::ReadOnly));QCOMPARE(f.readAll(),jpeg(304));
        QCOMPARE(QFileInfo(f).permissions()&(QFile::ReadGroup|QFile::ReadOther),QFile::Permissions());
        QCOMPARE(QFileInfo(f).absolutePath(),QFileInfo(dir.path()).absoluteFilePath());
        picture(t,call,9,jpeg());QVERIFY(t.ready);                           // a gap: pictures skipped at the gateway
        // Sound: handed on in order, and its loudness.
        sound(t,call,1,pcm(0));QCOMPARE(audio.size(),1);QCOMPARE(audio.at(0).at(0).toByteArray(),pcm(0));QCOMPARE(t.doorbellCallLevel(),0.0);
        sound(t,call,2,pcm(16384));QVERIFY(t.doorbellCallLevel()>0.85);QVERIFY(t.doorbellCallLevel()<=1.0);
        sound(t,call,3,pcm(33));QVERIFY(t.doorbellCallLevel()<0.1);
        QCOMPARE(status.size(),before);                                     // nothing else was re-evaluated
        // Hang up: one end for this call, ended here at once.
        t.doorbellHangUp();
        QCOMPARE(sent.last(),QJsonObject({{"v",1},{"type","doorbell_call_end"},{"call",call}}));
        QCOMPARE(callOf(t).value("state").toString(),"ended");QCOMPARE(callOf(t).value("reason").toString(),"hangup");
        QCOMPARE(lives.size(),2);QVERIFY(!lives.at(1).at(0).toBool());QCOMPARE(t.doorbellCallFrame(),"");QCOMPARE(t.doorbellCallLevel(),0.0);
        QCOMPARE(QDir(dir.path()).entryList({"doorbell-call-*.jpg"},QDir::Files).size(),0);           // the pictures are gone
        t.doorbellHangUp();QCOMPARE(sent.size(),2);                          // nothing more to end
        // What was still on its way for it is dropped, and Answer waits for the gateway's word.
        picture(t,call,10,jpeg());sound(t,call,4,pcm(100));callState(t,call,"live");QVERIFY(t.ready);QCOMPARE(audio.size(),3);
        QVERIFY(!callOf(t).value("answerable").toBool());
        callState(t,call,"ended","hangup");QVERIFY(t.ready);QVERIFY(callOf(t).value("answerable").toBool());
        QCOMPARE(callOf(t).value("state").toString(),"ended");
        // The next call has a new id; its pictures count from 1 again.
        QVERIFY(t.doorbellAnswer());const auto next=sent.last().value("call").toString();QVERIFY(next!=call);
        callState(t,next,"live");picture(t,next,1,jpeg());QVERIFY(t.ready);
    }
    void theGatewayEndsOrFailsTheCall() {
        QTemporaryDir dir;SurfaceModel m;
        for (const auto &[state,reason] : QList<std::pair<QString,QString>>{{"failed","busy"},{"failed","unavailable"},{"failed","refused"},{"failed","timeout"},{"failed","error"},
                                                                               {"ended","limit"},{"ended","stream"},{"ended","gateway"},{"ended","hangup"}}) {
            QList<QJsonObject> sent;SurfaceTransport t(&m);callSeed(t,sent,dir.path());QSignalSpy lives(&t,&SurfaceTransport::doorbellCallLive);
            const auto call=live(t,sent);picture(t,call,1,jpeg());
            callState(t,call,state,reason);QVERIFY(t.ready);
            QCOMPARE(callOf(t).value("state").toString(),state);QCOMPARE(callOf(t).value("reason").toString(),reason);
            QCOMPARE(lives.size(),2);QCOMPARE(t.doorbellCallFrame(),"");QVERIFY(callOf(t).value("answerable").toBool());
            QCOMPARE(sent.size(),1);                                         // nothing sent back: no end, no new start
        }
        // Failed while still connecting.
        QList<QJsonObject> sent;SurfaceTransport t(&m);callSeed(t,sent,dir.path());QVERIFY(t.doorbellAnswer());const auto call=sent.last().value("call").toString();
        callState(t,call,"failed","busy");QVERIFY(t.ready);QCOMPARE(callOf(t).value("state").toString(),"failed");
    }
    void callFramesAreValidatedStrictly() {
        QTemporaryDir dir;SurfaceModel m;
        struct Bad { const char *why; std::function<void(SurfaceTransport &,const QString &)> act; };
        const QString other="0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
        const QList<Bad> bad{
            {"another call's picture",[&](SurfaceTransport &s,const QString &){picture(s,other,1,jpeg());}},
            {"another call's state",[&](SurfaceTransport &s,const QString &){callState(s,other,"ended","limit");}},
            {"not a uuid",[&](SurfaceTransport &s,const QString &){picture(s,"abc",1,jpeg());}},
            {"upper-case id",[&](SurfaceTransport &s,const QString &c){picture(s,c.toUpper(),1,jpeg());}},
            {"seq repeated",[&](SurfaceTransport &s,const QString &c){picture(s,c,1,jpeg());picture(s,c,1,jpeg());}},
            {"seq zero",[&](SurfaceTransport &s,const QString &c){sound(s,c,0,pcm(1));}},
            {"seq fractional",[&](SurfaceTransport &s,const QString &c){s.message({{"v",1},{"type","doorbell_call_video"},{"call",c},{"seq",1.5},{"jpeg",QString::fromLatin1(jpeg().toBase64())}});}},
            {"not a jpeg",[&](SurfaceTransport &s,const QString &c){picture(s,c,1,gif(300));}},
            {"picture too large",[&](SurfaceTransport &s,const QString &c){picture(s,c,1,jpeg(47105));}},
            {"empty picture",[&](SurfaceTransport &s,const QString &c){s.message({{"v",1},{"type","doorbell_call_video"},{"call",c},{"seq",1},{"jpeg",""}});}},
            {"bad base64",[&](SurfaceTransport &s,const QString &c){s.message({{"v",1},{"type","doorbell_call_video"},{"call",c},{"seq",1},{"jpeg","/9j/*AAA"}});}},
            {"odd pcm",[&](SurfaceTransport &s,const QString &c){sound(s,c,1,QByteArray(3,'\0'));}},
            {"pcm too long",[&](SurfaceTransport &s,const QString &c){sound(s,c,1,QByteArray(12802,'\0'));}},
            {"extra field",[&](SurfaceTransport &s,const QString &c){s.message({{"v",1},{"type","doorbell_call_audio"},{"call",c},{"seq",1},{"pcm","AAAA"},{"rate",16000}});}},
            {"unknown reason",[&](SurfaceTransport &s,const QString &c){callState(s,c,"ended","bored");}},
            {"a reason for live",[&](SurfaceTransport &s,const QString &c){callState(s,c,"live","now");}},
            {"live twice",[&](SurfaceTransport &s,const QString &c){callState(s,c,"live");}},
            {"connecting when live",[&](SurfaceTransport &s,const QString &c){callState(s,c,"connecting");}},
            {"unknown state",[&](SurfaceTransport &s,const QString &c){callState(s,c,"talking");}},
            {"unknown frame",[&](SurfaceTransport &s,const QString &c){s.message({{"v",1},{"type","doorbell_call_talk"},{"call",c}});}}};
        for (const auto &b : bad) {
            QList<QJsonObject> sent;SurfaceTransport s(&m);callSeed(s,sent,dir.path());const auto call=live(s,sent);QVERIFY(s.ready);
            b.act(s,call);QVERIFY2(!s.ready,b.why);
        }
        // Frames of a call before it is live, or with no call at all.
        QList<QJsonObject> sent;SurfaceTransport early(&m);callSeed(early,sent,dir.path());QVERIFY(early.doorbellAnswer());
        picture(early,sent.last().value("call").toString(),1,jpeg());QVERIFY(!early.ready);
        QList<QJsonObject> s2;SurfaceTransport idle(&m);callSeed(idle,s2,dir.path());callState(idle,other,"live");QVERIFY(!idle.ready);
    }
    void aLostSessionEndsTheCallAndNothingIsResent() {
        QTemporaryDir dir;SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);callSeed(t,sent,dir.path());
        QSignalSpy lives(&t,&SurfaceTransport::doorbellCallLive);
        const auto call=live(t,sent);picture(t,call,1,jpeg());
        t.retry();
        QVERIFY(!t.doorbellCall().isValid());QCOMPARE(t.callState,QString("ended"));QCOMPARE(t.callReason,QString("stream"));
        QCOMPARE(lives.size(),2);QCOMPARE(t.doorbellCallFrame(),"");QCOMPARE(sent.size(),1);
        // The next session: nothing of it, and the gateway's ready frame offers Answer again.
        t.ready=true;t.lastReceive.start();bellFrame(t,bellRow());t.message({{"v",1},{"type","doorbell_call_ready"},{"answerable",true}});
        QVERIFY(callOf(t).value("answerable").toBool());QCOMPARE(sent.size(),1);
    }
    void aCallThatGoesOnTooLongIsEndedHere() {
        QTemporaryDir dir;SurfaceModel m;QList<QJsonObject> sent;SurfaceTransport t(&m);callSeed(t,sent,dir.path());
        const auto call=live(t,sent);t.callSince=t.uptime.elapsed()-331000;
        QMetaObject::invokeMethod(&t.watchdog,"timeout",Qt::DirectConnection);
        QCOMPARE(sent.at(1),QJsonObject({{"v",1},{"type","doorbell_call_end"},{"call",call}}));QCOMPARE(t.callState,QString("ended"));
        QList<QJsonObject> s2;SurfaceTransport slow(&m);callSeed(slow,s2,dir.path());QVERIFY(slow.doorbellAnswer());slow.callSince=slow.uptime.elapsed()-91000;
        QMetaObject::invokeMethod(&slow.watchdog,"timeout",Qt::DirectConnection);
        QCOMPARE(s2.at(1).value("type").toString(),"doorbell_call_end");QCOMPARE(slow.callState,QString("failed"));QCOMPARE(slow.callReason,QString("timeout"));
    }
    void theCallsSoundPlaysAndKeepsTheScreenAwake() {
        QTemporaryDir dir;
        QFile player(dir.filePath("player.sh"));QVERIFY(player.open(QIODevice::WriteOnly));
        player.write("#!/bin/sh\necho \"$@\" > \"$(dirname \"$0\")/args\"\ncat > \"$(dirname \"$0\")/heard\"\n");player.close();
        player.setPermissions(QFile::ReadOwner|QFile::WriteOwner|QFile::ExeOwner);
        DoorbellCallSound s;s.program=player.fileName();s.wakePath=dir.filePath("wake-request");
        QList<QJsonObject> said;connect(&s,&DoorbellCallSound::diagnostic,[&](const QJsonObject &e){said.append(e);});
        auto wake=[&]{QFile f(s.wakePath);return f.open(QIODevice::ReadOnly)?f.readAll():QByteArray();};
        s.play(pcm(5));QCOMPARE(s.player.state(),QProcess::NotRunning);QVERIFY(!QFile::exists(s.wakePath));   // not live: nothing
        s.setLive(true);QCOMPARE(wake(),QByteArray("ring"));QVERIFY(s.keepAwake.isActive());QCOMPARE(s.keepAwake.interval(),60000);
        QFile::remove(s.wakePath);QMetaObject::invokeMethod(&s.keepAwake,"timeout",Qt::DirectConnection);QCOMPARE(wake(),QByteArray("ring"));
        s.play(pcm(100));s.play(pcm(200));
        QVERIFY(s.player.waitForStarted(5000));
        s.setLive(false);QVERIFY(!s.keepAwake.isActive());
        QVERIFY(s.player.waitForFinished(5000));
        QFile heard(dir.filePath("heard"));QVERIFY(heard.open(QIODevice::ReadOnly));QCOMPARE(heard.readAll(),pcm(100)+pcm(200));
        QFile args(dir.filePath("args"));QVERIFY(args.open(QIODevice::ReadOnly));
        QCOMPARE(args.readAll().trimmed(),QByteArray("--raw --format=s16le --rate=16000 --channels=1 --latency-msec=200"));
        // A player that falls behind loses the newest sound, not time.
        QFile::remove(dir.filePath("heard"));
        DoorbellCallSound behind;behind.program=player.fileName();behind.wakePath=dir.filePath("wake-2");behind.behindMost=3199;
        behind.setLive(true);behind.play(pcm(7));behind.play(pcm(8));QCOMPARE(behind.dropped,1);
        behind.setLive(false);QVERIFY(behind.player.waitForFinished(5000));
        QFile h2(dir.filePath("heard"));QVERIFY(h2.open(QIODevice::ReadOnly));QCOMPARE(h2.readAll(),pcm(7));
        // No player at all: the call goes on, silent.
        DoorbellCallSound missing;missing.program=dir.filePath("absent");missing.wakePath=dir.filePath("wake-3");
        missing.setLive(true);missing.play(pcm(1));QTRY_VERIFY(missing.failedStart);missing.play(pcm(1));missing.setLive(false);
        QVERIFY(QFile::exists(missing.wakePath));
    }
    void aPlayerThatKeepsStoppingIsStartedOnceMoreThenLeftSilent() {
        // A player that starts and exits at once (no sound server yet) was started
        // again for every 100 ms chunk, about 3,300 times in a call.
        QTemporaryDir dir;
        QFile player(dir.filePath("player.sh"));QVERIFY(player.open(QIODevice::WriteOnly));
        player.write("#!/bin/sh\necho x >> \"$(dirname \"$0\")/runs\"\nexit 1\n");player.close();
        player.setPermissions(QFile::ReadOwner|QFile::WriteOwner|QFile::ExeOwner);
        DoorbellCallSound s;s.program=player.fileName();s.wakePath=dir.filePath("wake-request");
        QStringList results;connect(&s,&DoorbellCallSound::diagnostic,[&](const QJsonObject &e){results.append(e.value("result").toString());});
        auto runs=[&]{QFile f(dir.filePath("runs"));return f.open(QIODevice::ReadOnly)?int(f.readAll().count('x')):0;};
        s.setLive(true);
        for (int i=0;i<20;++i) {
            s.play(pcm(100+i));
            if (s.player.state()!=QProcess::NotRunning) QVERIFY(s.player.waitForFinished(5000));
            QCoreApplication::processEvents();
        }
        QCOMPARE(s.starts,2);QCOMPARE(runs(),2);QCOMPARE(results.count("started"),2);QCOMPARE(results.count("gave-up"),1);
        // The next call tries again.
        s.setLive(false);s.setLive(true);s.play(pcm(1));QCOMPARE(s.starts,1);
        QVERIFY(s.player.waitForFinished(5000));QCoreApplication::processEvents();
        QCOMPARE(runs(),3);
    }
    void batteryLevelIsReadOnlyAndUndefinedWhenUnknown() {
        QTemporaryDir dir;
        auto supply=[&](QString name,QByteArray type,QByteArray capacity) {
            QDir().mkpath(dir.filePath(name));
            QFile t(dir.filePath(name+"/type"));QVERIFY(t.open(QIODevice::WriteOnly));t.write(type);t.close();
            QFile c(dir.filePath(name+"/capacity"));
            if (capacity.isNull()) c.remove(); else {QVERIFY(c.open(QIODevice::WriteOnly|QIODevice::Truncate));c.write(capacity);c.close();}
        };
        BatteryLevel b;b.root=dir.path();int changes=0;connect(&b,&BatteryLevel::changed,[&]{++changes;});
        b.refresh();QVERIFY(!b.percent().isValid());                                  // no supplies at all
        supply("a-charger","USB\n","100\n");b.refresh();QVERIFY(!b.percent().isValid());    // a charger is not a battery
        supply("battery","Battery\n","82\n");b.refresh();QCOMPARE(b.percent(),QVariant(82));QCOMPARE(changes,1);
        b.refresh();QCOMPARE(changes,1);                                              // unchanged: no signal
        supply("battery","Battery\n","0\n");b.refresh();QCOMPARE(b.percent(),QVariant(0));
        supply("battery","Battery\n","100");b.refresh();QCOMPARE(b.percent(),QVariant(100));
        for (const QByteArray &bad : {QByteArray("101\n"),QByteArray("-1\n"),QByteArray("full\n"),QByteArray(""),QByteArray("8 2\n"),QByteArray()}) {
            supply("battery","Battery\n",bad);b.refresh();QVERIFY2(!b.percent().isValid(),bad.constData());
        }
        b.root=dir.filePath("missing");b.refresh();QVERIFY(!b.percent().isValid());
    }
    void chargingIsOnlyCurrentFlowingIntoTheBattery() {
        QTemporaryDir dir;
        auto put=[&](QString name,QString file,QByteArray text) {
            QDir().mkpath(dir.filePath(name));QFile f(dir.filePath(name+"/"+file));
            if (text.isNull()) {f.remove();return;}
            QVERIFY(f.open(QIODevice::WriteOnly|QIODevice::Truncate));f.write(text);f.close();
        };
        BatteryLevel b;b.root=dir.path();
        put("battery","type","Battery\n");put("battery","capacity","60\n");
        b.refresh();QCOMPARE(b.percent(),QVariant(60));QVERIFY(!b.charging().isValid());        // no status, no current: unknown
        put("battery","status","Charging\n");b.refresh();QVERIFY(!b.charging().isValid());      // a status alone is not enough
        put("battery","current_now","300781\n");b.refresh();QCOMPARE(b.charging(),QVariant(true));
        // The readings taken from the tablets on 2026-12-08: full on its charger, and on battery.
        put("battery","status","Full\n");put("battery","current_now","-3906\n");b.refresh();QCOMPARE(b.charging(),QVariant(false));
        put("battery","status","Discharging\n");put("battery","current_now","-250000\n");b.refresh();QCOMPARE(b.charging(),QVariant(false));
        // The gauge says charging but measures nothing going in, or current the wrong way.
        put("battery","status","Charging\n");put("battery","current_now","0\n");b.refresh();QCOMPARE(b.charging(),QVariant(false));
        put("battery","current_now","-1200\n");b.refresh();QCOMPARE(b.charging(),QVariant(false));
        put("battery","status","Not charging\n");put("battery","current_now","5000\n");b.refresh();QCOMPARE(b.charging(),QVariant(false));
        // A charger that is online says nothing, and its fields are never borrowed.
        put("a-charger","type","USB\n");put("a-charger","online","1\n");put("a-charger","status","Charging\n");put("a-charger","current_now","900000\n");
        put("battery","status","Discharging\n");put("battery","current_now","-90000\n");b.refresh();QCOMPARE(b.charging(),QVariant(false));
        put("battery","status",QByteArray());b.refresh();QVERIFY(!b.charging().isValid());
        for (const QByteArray &bad : {QByteArray("Unknown\n"),QByteArray("charging\n"),QByteArray(""),QByteArray(40,'C')}) {
            put("battery","status",bad);put("battery","current_now","300000\n");b.refresh();QVERIFY2(!b.charging().isValid(),bad.constData());
        }
        put("battery","status","Charging\n");
        for (const QByteArray &bad : {QByteArray("lots\n"),QByteArray(""),QByteArray("3e5\n")}) {
            put("battery","current_now",bad);b.refresh();QVERIFY2(!b.charging().isValid(),bad.constData());
        }
        // No level, no charging mark either.
        put("battery","current_now","300000\n");put("battery","capacity","101\n");b.refresh();QVERIFY(!b.percent().isValid());QVERIFY(!b.charging().isValid());
    }
    // ---- the network under the session ---------------------------------------------------
    // ---- one change signal per contract ----------------------------------------
    void eachContractNotifiesItsOwnProperties() {
        SurfaceModel m;SurfaceTransport t(&m);
        const auto notify=[&](const char *name){const auto *meta=t.metaObject();return QString(meta->property(meta->indexOfProperty(name)).notifySignal().name());};
        QCOMPARE(notify("lights"),"lightsChanged");QCOMPARE(notify("lightGroups"),"lightGroupsChanged");QCOMPARE(notify("scenes"),"lightGroupsChanged");
        QCOMPARE(notify("roomLights"),"roomLightsChanged");QCOMPARE(notify("tvs"),"tvsChanged");QCOMPARE(notify("tvApps"),"tvAppsChanged");
        QCOMPARE(notify("doorbell"),"doorbellChanged");QCOMPARE(notify("status"),"statusChanged");QCOMPARE(notify("connectionPhase"),"statusChanged");
        QList<QJsonObject> sent;
        t.ready=true;t.lastReceive.start();t.tvEnabled=t.groupsEnabled=t.roomEnabled=t.doorbellEnabled=true;
        t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
        QSignalSpy lights(&t,&SurfaceTransport::lightsChanged),groups(&t,&SurfaceTransport::lightGroupsChanged),rooms(&t,&SurfaceTransport::roomLightsChanged),
            tvs(&t,&SurfaceTransport::tvsChanged),apps(&t,&SurfaceTransport::tvAppsChanged),bells(&t,&SurfaceTransport::doorbellChanged),status(&t,&SurfaceTransport::statusChanged);
        // lights, groups, room, tvs, apps, doorbell, status
        const auto counts=[&]{return QList<int>{int(lights.size()),int(groups.size()),int(rooms.size()),int(tvs.size()),int(apps.size()),int(bells.size()),int(status.size())};};
        tvFrame(t,{tvRow()});QCOMPARE(counts(),(QList<int>{0,0,0,1,0,0,1}));
        appsFrame(t);QCOMPARE(counts(),(QList<int>{0,0,0,1,1,0,2}));
        bellFrame(t,bellRow());QCOMPARE(counts(),(QList<int>{0,0,0,1,1,1,3}));
        t.message({{"v",1},{"type","lighting"},{"lights",QJsonArray{QJsonObject{{"id","left"},{"label","Left"},{"available",true},{"on",false}}}}});
        QCOMPARE(counts(),(QList<int>{1,0,0,1,1,1,4}));
        roomFrame(t,{room()},sceneRows());QCOMPARE(counts(),(QList<int>{1,1,0,1,1,1,5}));
        lightsFrame(t,lampRows(),roomScenes());QCOMPARE(counts(),(QList<int>{1,1,1,1,1,1,6}));
        QVERIFY(t.ready);
        // A light request on any of the three: every light row's enabled changes, so all three.
        t.setScene("morning");QCOMPARE(sent.size(),1);QCOMPARE(counts(),(QList<int>{2,2,2,1,1,1,7}));
        // A TV key touches the TV rows only.
        QVERIFY(t.tvKey("tv","up"));QCOMPARE(counts(),(QList<int>{2,2,2,2,1,1,8}));
        // The session ending changes everything.
        const auto before=counts();t.retry();const auto after=counts();
        for (int i=0;i<before.size();++i) QVERIFY2(after[i]>before[i],qPrintable(QString::number(i)));
    }
    void sessionEndsWithTheAddressAndReconnectsWhenItReturns() {
        SurfaceModel m;SurfaceTransport t(&m);int state=SurfaceTransport::Usable;t.linkProbe=[&]{return state;};
        t.configured=true;t.host="127.0.0.1";t.peer="gateway.invalid";t.port=9;
        seed(t);t.phase="synchronized";
        t.linkChanged();QVERIFY(t.synchronized());                                   // nothing changed, nothing done
        // A roam: the address is kept. The session is left to the socket.
        state=SurfaceTransport::CarrierLost;t.linkChanged();QVERIFY(t.synchronized());QCOMPARE(outcome(t),"sending");QVERIFY(!t.reconnect.isActive());
        state=SurfaceTransport::Usable;t.linkChanged();QVERIFY(t.synchronized());QVERIFY(!t.reconnect.isActive());
        // Suspend: the address is gone. Offline at once, the outstanding tap unknown, not resent.
        state=SurfaceTransport::NoAddress;t.linkChanged();
        QCOMPARE(t.connectionPhase(),"offline");QVERIFY(!t.synchronized());QCOMPARE(outcome(t),"unknown");
        QVERIFY(t.pending.isEmpty());QVERIFY(t.lightRequests.isEmpty());
        QVERIFY(t.reconnect.isActive());QVERIFY(t.reconnect.interval()>=1000);          // ordinary back-off while there is no network
        // Attempts made with no network push the back-off up, as before.
        t.reconnect.stop();t.retry();QVERIFY(t.reconnect.interval()>=2000);
        t.reconnect.stop();t.retry();QVERIFY(t.reconnect.interval()>=4000);
        // The address returns: connect now, not when the back-off runs out.
        state=SurfaceTransport::Usable;t.linkChanged();
        QVERIFY(t.reconnect.isActive());QCOMPARE(t.reconnect.interval(),0);QCOMPARE(t.attempts,0);
        // Up to three failures straight after retry quickly, then the ordinary back-off returns.
        for (int i=0;i<3;++i) {t.reconnect.stop();t.retry();QVERIFY(t.reconnect.interval()>=300);QVERIFY(t.reconnect.interval()<1000);}
        t.reconnect.stop();t.retry();QVERIFY(t.reconnect.interval()>=1000);
        t.reconnect.stop();t.retry();QVERIFY(t.reconnect.interval()>=2000);
    }
    void linkWatchReadsThisMachineAndChangesNothingByItself() {
        SurfaceModel m;SurfaceTransport t(&m);
        const int seen=t.scanLink();QVERIFY(seen>=SurfaceTransport::NoAddress&&seen<=SurfaceTransport::Usable);
        t.watchLink();                                                             // the real probe, on this machine
        QVERIFY(t.linkNotifier||t.linkPoll.isActive());                            // a doorbell, or the half-second look
#ifdef Q_OS_LINUX
        QVERIFY(t.linkFd>=0);QVERIFY(!t.linkPoll.isActive());                      // on Linux nothing polls
#endif
        QCOMPARE(t.link,seen);
        t.linkChanged();QCOMPARE(t.connectionPhase(),"offline");QVERIFY(!t.reconnect.isActive());
        t.watchLink();                                                             // a second call adds nothing
    }
    void aNetworkThatNeverLeftShortensNothing() {
        SurfaceModel m;
        // Gateway down, network fine: the back-off is untouched by link reports.
        SurfaceTransport down(&m);int state=SurfaceTransport::Usable;down.linkProbe=[&]{return state;};
        down.configured=true;down.host="127.0.0.1";down.peer="gateway.invalid";down.port=9;
        down.retry();down.reconnect.stop();down.retry();const int wait=down.reconnect.interval();QVERIFY(wait>=2000);
        down.linkChanged();QCOMPARE(down.reconnect.interval(),wait);QCOMPARE(down.attempts,2);
        // A session that is live when a network appears is not disturbed.
        SurfaceTransport live(&m);int other=SurfaceTransport::CarrierLost;live.linkProbe=[&]{return other;};live.link=SurfaceTransport::CarrierLost;
        live.configured=true;seed(live);live.phase="synchronized";
        other=SurfaceTransport::Usable;live.linkChanged();QVERIFY(live.synchronized());QCOMPARE(outcome(live),"sending");QVERIFY(!live.reconnect.isActive());
        // Nor is an attempt that is already being answered.
        SurfaceTransport mid(&m);int third=SurfaceTransport::NoAddress;mid.linkProbe=[&]{return third;};mid.link=SurfaceTransport::NoAddress;
        mid.configured=true;mid.phase="authenticating";
        third=SurfaceTransport::Usable;mid.linkChanged();QCOMPARE(mid.connectionPhase(),"authenticating");QVERIFY(!mid.reconnect.isActive());
        // An unconfigured transport (local-only) never acts on the link.
        SurfaceTransport local(&m);int fourth=SurfaceTransport::NoAddress;local.linkProbe=[&]{return fourth;};
        local.linkChanged();QVERIFY(!local.reconnect.isActive());QCOMPARE(local.connectionPhase(),"offline");
    }
    // ---- the capability registry (capabilities.h) -------------------------------------------
    // The capabilities message exactly as the runtime built it before the registry (4aec9fb):
    // the gateway is live and reads it, so it must not change by a byte.
    // `text` (tv-text-v1, 2026-12-10) is not part of that message: with it off, the message is
    // the one before; with it on (and the TV), its word goes after doorbell-v1 and before
    // doorbell-call-v1 (constants.json capability_optional_order). `titles` (tv-titles-v1,
    // 2026-12-10) the same: off, the message is the one before; on (and the TV), its word goes
    // after tv-text-v1 and before doorbell-call-v1. Since 2026-12-20 a tablet with the lights (a group or
    // room lights) adds scene-save-v1 before doorbell-call-v1: the gateway is updated first (update-all.py).
    static QByteArray legacyCapabilities(bool groups,bool tv,bool room,bool doorbell,bool call,bool text=false,bool titles=false) {
        QJsonArray actions{"light-state-v1"};
        if (groups) { actions.append("light-group-v1"); actions.append("light-room-v1"); }
        if (tv) { actions.append("tv-key-v1"); actions.append("tv-app-v1"); }
        if (room) actions.append("room-lights-v1");
        if (doorbell) actions.append("doorbell-v1");
        if (tv && text) actions.append("tv-text-v1");
        if (tv && titles) actions.append("tv-titles-v1");
        if (groups || room) actions.append("scene-save-v1");
        if (room) actions.append("recipes-v1");
        if (doorbell && call) actions.append("doorbell-call-v1");
        QJsonArray controls; for (const auto *k : rupert_protocol::control_kinds) controls.append(QString::fromLatin1(k));
        return QJsonDocument(QJsonObject{{"v",1},{"type","capabilities"},{"runtime",rupert_protocol::runtime_name},
            {"schema_versions",QJsonArray{rupert_protocol::schema_versions[0]}},{"controls",controls},{"actions",actions}}).toJson(QJsonDocument::Compact);
    }
    void theRegistryHasEveryCapabilityByNameInWireOrder() {
        SurfaceModel m;SurfaceTransport t(&m);auto *r=t.capabilities();
        QCOMPARE(r->names(),QStringList({"lights","light-groups","tv","room-lights","doorbell","tv-text","tv-titles","comms","home-data","groceries","house","scene-save","recipes","room-names","doorbell-call","rupertlife","system"}));
        for (const auto &name : r->names()) {
            QObject *o=r->capability(name);QVERIFY(o);QCOMPARE(o->property("name").toString(),name);QCOMPARE(o->parent(),r);
        }
        QVERIFY(!r->capability("garage"));QVERIFY(!r->capability(""));
        // The names QML reads on each model are the transport's own for that contract.
        const QHash<QString,QStringList> properties{{"lights",{"lights","lightStatus"}},{"light-groups",{"lightGroups","scenes"}},
            {"tv",{"tvs","tvApps"}},{"room-lights",{"roomLights"}},{"doorbell",{"doorbell"}},{"tv-text",{"tvText"}},{"tv-titles",{"tvTitles","tvTitleThumbs"}},{"comms",{"comms","chats","media"}},{"home-data",{"weather"}},{"groceries",{"plan","list","cart","away","waiting","found","pictures"}},{"house",{"rooms","request"}},{"scene-save",{"saves","request"}},{"recipes",{"recipes","sent","full","missing","page"}},
            {"doorbell-call",{"doorbellCall","doorbellCallFrame","doorbellCallLevel"}},
            {"rupertlife",{"title","controls","feedback","delivery"}},{"system",{"status","synchronized","connectionPhase","brightness","battery","window"}}};
        for (auto it=properties.constBegin();it!=properties.constEnd();++it) for (const auto &p : it.value())
            QVERIFY2(r->capability(it.key())->metaObject()->indexOfProperty(qPrintable(p))>=0,qPrintable(it.key()+"."+p));
        const QHash<QString,QStringList> methods{{"lights",{"setLight(QString,bool)"}},
            {"light-groups",{"setGroupLevel(QString,int)","setGroupTone(QString,QString)","setGroupPower(QString,bool)","setScene(QString)"}},
            {"tv",{"tvKey(QString,QString)","tvRecentRemove(QString,QString)","tvResult(QString,QString,QString)"}},
            {"room-lights",{"roomLightSet(QString,QString,QVariant)"}},{"doorbell",{"doorbellEvent(QString,QString)"}},{"scene-save",{"save(QString,QString,QString)"}},{"recipes",{"fetch(QString)","remove(QString)"}},
            {"doorbell-call",{"doorbellAnswer()","doorbellHangUp()"}},{"rupertlife",{"interact(QString,QVariant)"}},
            {"tv-text",{"tvKeyboard(QString,bool)","tvTextSend(QString,QString)","tvTextEnd(QString)","tvTextResult(QString,QString)"}},
            {"tv-titles",{"tvTitleSearch(QString,QString)","tvTitleOpen(QString,QString)","tvTitleRemove(QString,QString)","tvTitleKeep(QString,QString,bool)",
                          "tvTitleThumb(QString,QString)","tvTitleResults(QString,QString,QVariantList)","tvTitleResult(QString,QString,QString)","thumbsChanged()"}}};
        for (auto it=methods.constBegin();it!=methods.constEnd();++it) for (const auto &s : it.value())
            QVERIFY2(r->capability(it.key())->metaObject()->indexOfMethod(qPrintable(s))>=0,qPrintable(it.key()+"."+s));
        // Every feature the runtime takes (main.cpp, unit.py) is a capability that can be switched.
        QVERIFY(!r->enable("recipes",true));QVERIFY(!r->enable("scene-save",true));QVERIFY(!r->find("scene-save")->advertised());      // never on its own: with the lights
        for (const auto *f : {"tv","light-groups","room-lights","doorbell","doorbell-call","tv-text","tv-titles","comms","home-data","groceries","house","room-names"}) {
            QVERIFY(r->enable(f,true));QVERIFY(r->find(f)->enabled());QVERIFY(r->enable(f,false));QVERIFY(!r->find(f)->enabled());
        }
        QVERIFY(!r->enable("garage",true));QVERIFY(!r->enable("lights",false));QVERIFY(r->find("lights")->advertised());
        QVERIFY(!r->enable("system",true));QVERIFY(!r->find("system")->advertised());QVERIFY(!r->find("rupertlife")->advertised());
        // A name is registered once, and a frame type has one decoder.
        QVERIFY(!r->add(new SystemCapability(&t)));
        QVERIFY(!t.route(r->find("tv"),{"lighting"},[](const QString &,const QJsonObject &){}));
        QVERIFY(!t.route(r->find("tv"),{"snapshot"},[](const QString &,const QJsonObject &){}));
    }
    void theCapabilitiesMessageIsByteIdenticalToBeforeTheRegistry() {
        SurfaceModel m;
        const QJsonObject snapshot{{"v",1},{"type","snapshot"},{"interface",QJsonObject{{"version",1},{"title","t"},{"controls",QJsonArray{QJsonObject{{"id","a"},{"type","text"},{"label","x"}}}}}}};
        // Every combination of the five features with tv-text and tv-titles off (as each tablet
        // runs today, and as switched off explicitly), and with each on.
        for (int bits=0;bits<128;++bits) {
            const bool groups=bits&1,tv=bits&2,room=bits&4,doorbell=bits&8,call=bits&16,text=bits&32,titles=bits&64;
            for (const int how : {0,1,2}) {           // old setters, the registry, the registry with tv-text and tv-titles switched off then on
                QList<QJsonObject> sent;SurfaceTransport t(&m);t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
                if (how) {
                    auto *r=t.capabilities();r->enable("light-groups",groups);r->enable("tv",tv);r->enable("room-lights",room);
                    r->enable("doorbell",doorbell);r->enable("doorbell-call",call);
                    if (how==2) { r->enable("tv-text",!text);r->enable("tv-titles",!titles); }
                    r->enable("tv-text",text);r->enable("tv-titles",titles);
                } else { t.setLightGroupsEnabled(groups);t.setTvEnabled(tv);t.setRoomLightsEnabled(room);t.setDoorbellEnabled(doorbell);t.setDoorbellCallEnabled(call);t.setTvTextEnabled(text);t.setTvTitlesEnabled(titles); }
                t.message(snapshot);QVERIFY(t.ready);
                const auto bytes=QJsonDocument(sent.value(0)).toJson(QJsonDocument::Compact);
                QCOMPARE(bytes,legacyCapabilities(groups,tv,room,doorbell,call,text,titles));
                // With tv-titles off the message is, byte for byte, the one a runtime without it sends.
                if (!titles || !tv) QCOMPARE(bytes,legacyCapabilities(groups,tv,room,doorbell,call,text));
                if ((!text && !titles) || !tv) QCOMPARE(bytes,legacyCapabilities(groups,tv,room,doorbell,call));
                QCOMPARE(t.capabilities()->find("tv-text")->advertised(),tv && text);
                QCOMPARE(t.capabilities()->find("tv-titles")->advertised(),tv && titles);
            }
        }
        // With tv-text on, spelled out: bedroom and family room; kitchen.
        QCOMPARE(legacyCapabilities(true,true,false,false,false,true),QByteArray(R"({"actions":["light-state-v1","light-group-v1","light-room-v1","tv-key-v1","tv-app-v1","tv-text-v1","scene-save-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
        QCOMPARE(legacyCapabilities(false,true,true,true,true,true),QByteArray(R"({"actions":["light-state-v1","tv-key-v1","tv-app-v1","room-lights-v1","doorbell-v1","tv-text-v1","scene-save-v1","recipes-v1","doorbell-call-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
        // With tv-titles on, spelled out: the bedroom with its keyboard, and without.
        QCOMPARE(legacyCapabilities(true,true,false,false,false,true,true),QByteArray(R"({"actions":["light-state-v1","light-group-v1","light-room-v1","tv-key-v1","tv-app-v1","tv-text-v1","tv-titles-v1","scene-save-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
        QCOMPARE(legacyCapabilities(true,true,false,false,false,false,true),QByteArray(R"({"actions":["light-state-v1","light-group-v1","light-room-v1","tv-key-v1","tv-app-v1","tv-titles-v1","scene-save-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
        QCOMPARE(legacyCapabilities(false,true,true,true,true,true,true),QByteArray(R"({"actions":["light-state-v1","tv-key-v1","tv-app-v1","room-lights-v1","doorbell-v1","tv-text-v1","tv-titles-v1","scene-save-v1","recipes-v1","doorbell-call-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
        // What the tablets send today, spelled out: bedroom and family room; kitchen (unit C and the SM-T385).
        QCOMPARE(legacyCapabilities(true,true,false,false,false),QByteArray(R"({"actions":["light-state-v1","light-group-v1","light-room-v1","tv-key-v1","tv-app-v1","scene-save-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
        QCOMPARE(legacyCapabilities(false,true,true,true,true),QByteArray(R"({"actions":["light-state-v1","tv-key-v1","tv-app-v1","room-lights-v1","doorbell-v1","scene-save-v1","recipes-v1","doorbell-call-v1"],"controls":["text","button","toggle","slider"],"runtime":"rupert-surface/0.1-dev","schema_versions":[1],"type":"capabilities","v":1})"));
    }
    // ---- the room's own names (room-names-v1) ---------------------------------------------------
    void theRoomsNamesComeOnlyWhenAskedForAndAreChecked_data() {
        QTest::addColumn<QString>("type");QTest::addColumn<QByteArray>("extra");QTest::addColumn<bool>("good");
        const auto row=[](const char *name,const char *type,const char *extra,bool good) { QTest::newRow(name) << QString(type) << QByteArray(extra) << good; };
        row("two lights","group",R"({"lights":["left","right"]})",true);row("no light","group",R"({"lights":[]})",false);
        row("a light twice","group",R"({"lights":["left","left"]})",false);row("four lights","group",R"({"lights":["a","b","c","d"]})",false);
        row("a light that is no id","group",R"({"lights":["Left lamp"]})",false);row("a group's label","group",R"({"label":"Lamps"})",false);
        row("words, season and levels","scene",R"({"label":"First snow","season":"winter","levels":[100,0]})",true);row("one level","scene",R"({"levels":[0]})",true);
        row("an empty label","scene",R"({"label":""})",false);row("a label too long","scene",R"({"label":"Reading by the big window"})",false);
        row("three levels","scene",R"({"levels":[1,2,3]})",false);row("a level of 101","scene",R"({"levels":[101]})",false);row("half a level","scene",R"({"levels":[0.5]})",false);
        row("a season that is no id","scene",R"({"season":"The Winter"})",false);row("a scene's lights","scene",R"({"lights":["left"]})",false);
        row("a TV's name","tv",R"({"name":"Projector"})",true);row("a TV's name that is a number","tv",R"({"name":3})",false);row("a TV's label","tv",R"({"label":"Projector"})",false);
    }
    void theRoomsNamesComeOnlyWhenAskedForAndAreChecked() {
        QFETCH(QString,type);QFETCH(QByteArray,extra);QFETCH(bool,good);
        const auto added=QJsonDocument::fromJson(extra).object();QVERIFY(!added.isEmpty());
        QJsonObject group{{"id","den"},{"available",true},{"dimmable",true},{"any_on",false},{"level",QJsonValue::Null},{"mixed",false},{"tone",QJsonValue::Null},{"tones",QJsonArray{}}};
        QJsonObject scene{{"id","quiet"},{"available",true},{"active",false}},tv{{"id","den_tv"},{"available",true},{"power",true},{"muted",QJsonValue::Null},{"keys",QJsonArray{"ok"}}};
        auto &row=type=="group" ? group : type=="scene" ? scene : tv;
        for (auto it=added.begin();it!=added.end();++it) row.insert(it.key(),it.value());
        const QJsonObject frame=type=="tv" ? QJsonObject{{"v",1},{"type","tv"},{"tvs",QJsonArray{tv}}} : QJsonObject{{"v",1},{"type","light_groups"},{"groups",QJsonArray{group}},{"scenes",QJsonArray{scene}}};
        for (const bool asked : {false,true}) {
            SurfaceModel m;SurfaceTransport t(&m);t.groupsEnabled=t.tvEnabled=true;QVERIFY(t.capabilities()->enable("room-names",asked));
            QCOMPARE(t.capabilities()->advertisedActions().contains("room-names-v1"),asked);
            t.ready=true;t.lastReceive.start();t.phase="synchronized";t.message(frame);
            QCOMPARE(t.ready,asked && good);
            if (!t.ready) continue;
            const auto shown=(type=="group" ? t.lightGroups() : type=="scene" ? t.scenes() : t.tvs()).toList().first().toMap();
            for (auto it=added.begin();it!=added.end();++it) QCOMPARE(QJsonValue::fromVariant(shown.value(it.key())),it.value());
        }
    }
    // ---- the weather (home-data-v1) --------------------------------------------------------------
    static QJsonObject weatherFrame(QString state="fresh") {
        return {{"v",1},{"type","home_data"},{"topic","weather"},{"state",state},{"fetched_at","2026-12-09T22:30:00Z"},
            {"data",QJsonObject{{"units","F"},{"current",QJsonObject{{"temp",41},{"condition","clear"},{"high",47},{"low",QJsonValue::Null}}},
                                {"daily",QJsonArray{QJsonObject{{"date","2026-12-10"},{"high",44},{"low",31},{"condition","snow"}}}}}}};
    }
    void theWeatherIsAdvertisedOnlyWhenAskedForAndComesBeforeTheCall() {
        SurfaceModel m;SurfaceTransport t(&m);auto *r=t.capabilities();
        QVERIFY(!r->advertisedActions().contains("home-data-v1"));
        for (const auto *f : {"room-lights","doorbell","doorbell-call","home-data"}) r->enable(f,true);
        QCOMPARE(r->advertisedActions(),QStringList({"light-state-v1","room-lights-v1","doorbell-v1","home-data-v1","scene-save-v1","recipes-v1","doorbell-call-v1"}));
    }
    void theWeatherIsShownAsSentAndForgottenWithTheSession() {
        SurfaceModel m;SurfaceTransport t(&m);t.homeDataEnabled=true;t.ready=true;t.lastReceive.start();t.phase="synchronized";
        QObject *c=t.capabilities()->capability("home-data");QVERIFY(!c->property("weather").isValid());
        QSignalSpy told(&t,&SurfaceTransport::weatherChanged),lights(&t,&SurfaceTransport::lightsChanged);
        t.message(weatherFrame());QVERIFY(t.ready);QCOMPARE(told.count(),1);QCOMPARE(lights.count(),0);
        auto w=c->property("weather").toMap();
        QCOMPARE(w.value("state").toString(),"fresh");QCOMPARE(w.value("fetchedAt").toString(),"2026-12-09T22:30:00Z");
        QCOMPARE(w.value("current").toMap().value("temp").toInt(),41);QVERIFY(w.value("current").toMap().value("low").isNull());
        QCOMPARE(w.value("daily").toList().first().toMap().value("date").toString(),"2026-12-10");
        t.message(weatherFrame("stale"));QCOMPARE(c->property("weather").toMap().value("state").toString(),"stale");
        t.retry();QVERIFY(!c->property("weather").isValid());
    }
    void weatherNobodyAskedForEndsTheSession() {
        SurfaceModel m;SurfaceTransport t(&m);t.ready=true;t.lastReceive.start();t.phase="synchronized";
        t.message(weatherFrame());QVERIFY(!t.ready);QVERIFY(!t.weather().isValid());
    }
    void eachFrameReachesItsCapabilityAndOnlyItsSignalFires() {
        SurfaceModel m;SurfaceTransport t(&m);auto *r=t.capabilities();
        QCOMPARE(r->find("lights")->frames(),QStringList({"lighting","action_result"}));
        QCOMPARE(r->find("light-groups")->frames(),QStringList({"light_groups","light_set_result"}));
        QCOMPARE(r->find("tv")->frames(),QStringList({"tv","tv_apps","tv_result"}));
        QCOMPARE(r->find("room-lights")->frames(),QStringList({"room_lights","room_light_result"}));
        QCOMPARE(r->find("doorbell")->frames(),QStringList({"doorbell","doorbell_event","doorbell_clip"}));
        QCOMPARE(r->find("doorbell-call")->frames(),QStringList({"doorbell_call_ready","doorbell_call","doorbell_call_video","doorbell_call_audio"}));
        QCOMPARE(r->find("tv-text")->frames(),QStringList({"tv_text_state","tv_text_result"}));
        QCOMPARE(r->find("tv-titles")->frames(),QStringList({"tv_titles","tv_title_results","tv_title_result","tv_title_thumb"}));
        QVERIFY(r->find("system")->frames().isEmpty());QVERIFY(r->find("rupertlife")->frames().isEmpty());
        t.ready=true;t.lastReceive.start();t.phase="synchronized";t.tvEnabled=true;
        QHash<QString,QSignalSpy*> spies;
        for (auto *c : r->all()) spies.insert(c->name(),new QSignalSpy(c,&Capability::changed));
        QSignalSpy apps(r->find("tv"),SIGNAL(appsChanged()));
        t.message({{"v",1},{"type","tv"},{"tvs",QJsonArray{QJsonObject{{"id","bedroom_tv"},{"available",true},{"power",true},{"muted",false},{"keys",QJsonArray{"power_off"}}}}}});
        QVERIFY(t.ready);
        QCOMPARE(spies["tv"]->count(),1);QCOMPARE(apps.count(),0);
        for (const auto &name : {"lights","light-groups","room-lights","doorbell","doorbell-call","rupertlife","tv-text","tv-titles","home-data"}) QCOMPARE(spies[name]->count(),0);
        QCOMPARE(spies["system"]->count(),1);                        // statusChanged follows every change, as before
        // The model reads what the transport decoded.
        QCOMPARE(r->capability("tv")->property("tvs"),t.tvs());
        QCOMPARE(r->capability("tv")->property("tvs").toList().first().toMap().value("id").toString(),"bedroom_tv");
        // A light report reaches the lights model only.
        for (auto *s : std::as_const(spies)) s->clear();
        t.message({{"v",1},{"type","lighting"},{"lights",QJsonArray{QJsonObject{{"id","left"},{"label","Left"},{"available",true},{"on",true}}}}});
        QCOMPARE(spies["lights"]->count(),1);QCOMPARE(spies["tv"]->count(),0);
        QCOMPARE(r->capability("lights")->property("lights"),QVariant(t.lights()));
        // The model's actions are the transport's: a key pressed through the tv model is sent once.
        QList<QJsonObject> sent;t.sendProbe=[&sent](const QJsonObject &o){sent.append(o);return true;};
        bool pressed=false;QVERIFY(QMetaObject::invokeMethod(r->capability("tv"),"tvKey",Q_RETURN_ARG(bool,pressed),Q_ARG(QString,"bedroom_tv"),Q_ARG(QString,"power_off")));
        QVERIFY(pressed);QCOMPARE(sent.size(),1);QCOMPARE(sent.first().value("type").toString(),"tv_key");
        // The keyboard's state reaches the tv-text model only, and its action goes through the session.
        t.tvTextEnabled=true;
        for (auto *s : std::as_const(spies)) s->clear();
        t.message({{"v",1},{"type","tv_text_state"},{"tv","bedroom_tv"},{"link","open"},{"field",true}});
        QVERIFY(t.ready);QCOMPARE(spies["tv-text"]->count(),1);QCOMPARE(spies["tv"]->count(),0);
        QCOMPARE(r->capability("tv-text")->property("tvText").toMap().value("link").toString(),"open");
        QSignalSpy textResults(r->find("tv-text"),SIGNAL(tvTextResult(QString,QString)));
        bool typed=false;QVERIFY(QMetaObject::invokeMethod(r->capability("tv-text"),"tvTextSend",Q_RETURN_ARG(bool,typed),Q_ARG(QString,"bedroom_tv"),Q_ARG(QString,"news")));
        QVERIFY(typed);QCOMPARE(sent.last().value("type").toString(),"tv_text");
        t.message({{"v",1},{"type","tv_text_result"},{"action_id",sent.last().value("action_id")},{"outcome","sent"}});
        QCOMPARE(textResults.count(),1);QCOMPARE(textResults.first().at(1).toString(),"sent");
        // The TV's titles reach the tv-titles model only; a picture has its own signal; a search
        // made through the model goes through the session and its answer comes back on the model.
        t.tvTitlesEnabled=true;
        for (auto *s : std::as_const(spies)) s->clear();
        QSignalSpy pictures(r->find("tv-titles"),SIGNAL(thumbsChanged()));
        t.message({{"v",1},{"type","tv_titles"},{"tv","bedroom_tv"},{"services",QJsonArray{"app_hulu"}},{"opened",QJsonValue::Null},
                   {"recent",QJsonArray{QJsonObject{{"ref",refA},{"title","Harbor Nine"},{"year",2024},{"kind","series"},{"service","app_hulu"},{"at","2026-12-10T20:41:00Z"},{"keep",false},{"thumb",thumbA}}}}});
        QVERIFY(t.ready);QCOMPARE(spies["tv-titles"]->count(),1);QCOMPARE(spies["tv"]->count(),0);QCOMPARE(spies["tv-text"]->count(),0);
        QCOMPARE(r->capability("tv-titles")->property("tvTitles").toMap().value("recent").toList().size(),1);
        QSignalSpy answers(r->find("tv-titles"),SIGNAL(tvTitleResults(QString,QString,QVariantList)));
        bool asked=false;QVERIFY(QMetaObject::invokeMethod(r->capability("tv-titles"),"tvTitleSearch",Q_RETURN_ARG(bool,asked),Q_ARG(QString,"bedroom_tv"),Q_ARG(QString,"harbor")));
        QVERIFY(asked);QCOMPARE(sent.last().value("type").toString(),"tv_title_search");
        t.message({{"v",1},{"type","tv_title_results"},{"search_id",sent.last().value("search_id")},{"state","none"},{"titles",QJsonArray{}}});
        QCOMPARE(answers.count(),1);QCOMPARE(answers.first().at(1).toString(),"none");
        bool wanted=false;QVERIFY(QMetaObject::invokeMethod(r->capability("tv-titles"),"tvTitleThumb",Q_RETURN_ARG(bool,wanted),Q_ARG(QString,"bedroom_tv"),Q_ARG(QString,thumbA)));
        QVERIFY(wanted);QCOMPARE(sent.last().value("type").toString(),"tv_title_thumb_get");
        for (auto *s : std::as_const(spies)) s->clear();
        t.message({{"v",1},{"type","tv_title_thumb"},{"tv","bedroom_tv"},{"thumb",thumbA},{"data",""}});
        QCOMPARE(pictures.count(),1);QCOMPARE(spies["tv-titles"]->count(),0);QCOMPARE(spies["system"]->count(),0);   // a picture re-evaluates nothing else
        QVERIFY(r->capability("tv-titles")->property("tvTitleThumbs").toMap().contains(thumbA));
        // A frame type no capability takes ends the session, as before.
        t.message({{"v",1},{"type","garage"}});QVERIFY(!t.ready);
        // The system model follows the session.
        QCOMPARE(r->capability("system")->property("connectionPhase").toString(),"offline");
        QCOMPARE(r->capability("system")->property("synchronized").toBool(),false);
        qDeleteAll(spies);
    }
    void anUnknownDoorbellCallFrameStillEndsTheSession() {
        // doorbell_call* types used to reach the call's decoder by prefix; now each is routed by
        // name, and one no capability takes ends the session just as the decoder ended it.
        SurfaceModel m;SurfaceTransport t(&m);t.ready=true;t.lastReceive.start();t.doorbellEnabled=t.callEnabled=true;
        t.message({{"v",1},{"type","doorbell_call_other"},{"call","11111111-1111-1111-1111-111111111111"}});QVERIFY(!t.ready);
    }
private:
    // ---- the family's messages (comms-v1) ----------------------------------------------------------
    static QJsonObject commsThreads(bool online=true,int unseen=0,QJsonArray can={"text","voice","photo"},bool quiet=false) {
        const QJsonArray people{QJsonObject{{"id","robin"},{"name","Robin"}},QJsonObject{{"id","alex"},{"name","Alex"}}};
        return {{"v",1},{"type","comms"},{"online",online},{"me","robin"},{"quiet",quiet},{"threads",online?QJsonArray{QJsonObject{{"id","family"},{"title","Family"},{"people",people},{"can",can},{"unseen",unseen}}}:QJsonArray{}}};
    }
    static QJsonObject commsOne(const QString &id,int seq,const QString &state="received",const QString &text="hi",const QString &kind="text",bool seen=false,const QString &reason={}) {
        return {{"id",id},{"thread","family"},{"from",state=="received"?"alex":"robin"},{"at",1797176460},{"kind",kind},{"state",state},{"text",text},{"seconds",kind=="voice"?3:0},{"reason",reason},{"seen",seen},{"seq",seq}};
    }
    static QString commsId(int n) {return QString("7d444840-9dc0-41d1-b245-5ffdce74%1").arg(n,4,16,QChar('0'));}
    struct Family {
        SurfaceModel m;SurfaceTransport t{&m};QList<QJsonObject> sent;QTemporaryDir dir;CommsCapability *c=t.messages();bool taken=true;
        Family() {t.sendProbe=[this](const QJsonObject &o){if(taken)sent.append(o);return taken;};t.capabilities()->enable("comms",true);c->setDirectory(dir.path());online();}
        void online() {t.reconnect.stop();t.ready=true;t.phase="synchronized";t.lastReceive.start();t.message(commsThreads());}
        void page(QJsonArray list,bool more=false) {t.message({{"v",1},{"type","comms_messages"},{"thread","family"},{"messages",list},{"more",more}});}
        void says(const QJsonObject &one) {t.message({{"v",1},{"type","comms_message"},{"message",one}});}
        QVariantList chat() {return c->chats().value("family").toMap().value("messages").toList();}
        QVariantMap last() {return chat().isEmpty()?QVariantMap():chat().last().toMap();}
        QList<QJsonObject> of(const char *type) {QList<QJsonObject> out;for(const auto &o:sent)if(o.value("type")==QLatin1String(type))out.append(o);return out;}
    };
private slots:
    void aConversationIsAskedForOnceAndKeptInOrder() {
        Family f;QCOMPARE(f.of("comms_page").size(),1);QVERIFY(!f.sent.first().contains("before"));
        QSignalSpy arrived(f.c,&CommsCapability::arrived);
        f.t.message(commsThreads());QCOMPARE(f.of("comms_page").size(),1);                        // told again: not asked again
        f.page({commsOne(commsId(5),5),commsOne(commsId(6),6,"sent")},true);QVERIFY(f.t.ready);
        QCOMPARE(f.chat().size(),2);QCOMPARE(arrived.count(),0);                                   // a page is not news
        f.says(commsOne(commsId(8),8));f.says(commsOne(commsId(7),7,"received","seven"));
        QCOMPARE(f.chat().at(2).toMap().value("text").toString(),QString("seven"));QCOMPARE(arrived.count(),2);QCOMPARE(arrived.first().at(2).toBool(),false);
        f.says(commsOne(commsId(8),8,"received","hi","text",true));QCOMPARE(arrived.count(),2);QCOMPARE(f.chat().size(),4);
        QVERIFY(f.c->older("family"));QVERIFY(!f.c->older("family"));QCOMPARE(f.sent.last().value("before").toInt(),5);
        f.page({commsOne(commsId(3),3),commsOne(commsId(4),4)});QCOMPARE(f.chat().size(),6);QVERIFY(!f.c->older("family"));
        QCOMPARE(f.chat().first().toMap().value("seq").toInt(),3);
        QVERIFY(f.c->seen("family",commsId(7)));QVERIFY(!f.c->seen("family",commsId(7)));QCOMPARE(f.sent.last().value("type").toString(),QString("comms_seen"));
        // Away and back: what was read stays on the screen, and the newest page replaces it.
        f.t.retry();QCOMPARE(f.chat().size(),6);QVERIFY(!f.c->comms().toMap().value("online").toBool());
        f.online();QCOMPARE(f.of("comms_page").size(),3);f.page({commsOne(commsId(9),9)});QCOMPARE(f.chat().size(),1);
        f.t.message(commsThreads(false));QCOMPARE(f.c->comms().toMap().value("threads").toList().size(),1);QCOMPARE(f.chat().size(),1);
    }
    void aMessageStaysHereUntilItIsAnsweredForAndOnlyATapSendsItAgain() {
        Family f;f.page({});
        QCOMPARE(f.c->sendText("family","  "),QString());QCOMPARE(f.c->sendText("nobody","x"),QString());QCOMPARE(f.c->sendText("family",QString(1001,'x')),QString());
        const auto id=f.c->sendText("family"," pizza ");QCOMPARE(f.last().value("state").toString(),QString("sending"));QVERIFY(f.last().value("waiting").toBool());
        QCOMPARE(f.sent.last(),(QJsonObject{{"v",1},{"type","comms_send"},{"id",id},{"thread","family"},{"kind","text"},{"text","pizza"}}));
        f.says(commsOne(id,1,"sending","pizza"));f.says(commsOne(id,1,"sent","pizza"));QCOMPARE(f.chat().size(),1);QCOMPARE(f.last().value("state").toString(),QString("sent"));QVERIFY(!f.last().value("waiting").toBool());
        // Refused by the gateway: it is here, and goes when they tap, under the same id.
        const auto two=f.c->sendText("family","two");f.t.message({{"v",1},{"type","comms_refused"},{"id",two},{"reason","offline"}});
        QCOMPARE(f.last().value("state").toString(),QString("failed"));QCOMPARE(f.last().value("reason").toString(),QString("offline"));
        const auto before=f.sent.size();QTest::qWait(60);QCOMPARE(f.sent.size(),before);
        QVERIFY(f.c->again(two));QVERIFY(!f.c->again(two));QVERIFY(!f.c->drop(two));QCOMPARE(f.sent.last().value("id").toString(),two);
        // The link goes while it is on its way: not known, and the next page settles it.
        f.t.retry();QCOMPARE(f.last().value("reason").toString(),QString("unconfirmed"));QTest::qWait(60);
        f.online();f.page({commsOne(id,1,"sent"),commsOne(two,2,"sent","two")});QCOMPARE(f.chat().size(),2);QCOMPARE(f.last().value("state").toString(),QString("sent"));
        QCOMPARE(f.of("comms_send").size(),3);
        // Written with no link: kept, said to be not sent; thrown away when they say so.
        f.t.retry();const auto three=f.c->sendText("family","three");QVERIFY(!three.isEmpty());QCOMPARE(f.last().value("reason").toString(),QString("offline"));
        QVERIFY(f.c->drop(three));QCOMPARE(f.chat().size(),2);
        // One the Pi could not send on: asked for there.
        f.online();f.page({commsOne(two,2,"failed","two","text",true,"offline")});QVERIFY(f.c->again(two));QCOMPARE(f.sent.last(),(QJsonObject{{"v",1},{"type","comms_again"},{"id",two}}));
        // No answer at all in a hundred seconds.
        const auto four=f.c->sendText("family","four");f.c->waiting[f.c->waitingAt(four)].since=-200000;f.c->tick();QCOMPARE(f.last().value("reason").toString(),QString("unconfirmed"));
        for (int i=0;i<7;++i) QVERIFY(!f.c->sendText("family","more").isEmpty());QCOMPARE(f.c->sendText("family","too many"),QString());
        // What a thread cannot carry is not begun.
        f.t.message(commsThreads(true,0,{"text"}));QCOMPARE(f.c->sendVoice("family",QByteArray(40000,'a')),QString());
    }
    void aRecordingGoesInPartsOneMessageAtATime() {
        Family f;f.page({});QByteArray pcm(100001,'\0');for (int i=0;i<pcm.size();++i) pcm[i]=char(i*7);
        QCOMPARE(f.c->sendVoice("family",QByteArray(1000,'a')),QString());
        const auto one=f.c->sendVoice("family",pcm),two=f.c->sendPhoto("family",jpegBytes);QVERIFY(!two.isEmpty());
        QCOMPARE(f.chat().first().toMap().value("seconds").toInt(),3);
        QTRY_COMPARE(f.of("comms_part").size(),3);QTest::qWait(80);
        QCOMPARE(f.of("comms_send").size(),1);QCOMPARE(f.of("comms_send").first().value("bytes").toInt(),100000);
        QByteArray got;for (const auto &p:f.of("comms_part")) {QCOMPARE(p.value("id").toString(),one);got+=QByteArray::fromBase64(p.value("data").toString().toLatin1());}
        QCOMPARE(got,pcm.left(100000));
        f.says(commsOne(one,1,"sending","","voice"));QTRY_COMPARE(f.of("comms_send").size(),2);QTRY_COMPARE(f.of("comms_part").size(),4);
        QCOMPARE(f.of("comms_send").last().value("id").toString(),two);QCOMPARE(f.of("comms_send").last().value("kind").toString(),QString("photo"));
        // Lost half way: everything is still here for another try, from the start.
        f.says(commsOne(two,2,"sent","","photo"));const auto three=f.c->sendVoice("family",pcm);QTRY_COMPARE(f.of("comms_send").size(),3);f.t.retry();f.sent.clear();
        f.online();f.page({});QVERIFY(f.c->again(three));QTRY_COMPARE(f.of("comms_part").size(),3);QCOMPARE(f.of("comms_part").first().value("part").toInt(),0);
        QCOMPARE(f.c->sendPhoto("family","not a picture"),QString());
    }
    void aRecordingOrPictureArrivesAsAFileOfThisSession() {
        Family f;f.page({commsOne(commsId(1),1,"received","","voice")});QSignalSpy ready(f.c,&CommsCapability::mediaChanged);
        auto part=[&](const QString &id,int p,int n,const QByteArray &b,const char *v="full"){f.t.message({{"v",1},{"type","comms_media"},{"id",id},{"variant",v},{"part",p},{"parts",n},{"data",QString::fromLatin1(b.toBase64())}});};
        QVERIFY(f.c->fetch(commsId(1),"full"));QVERIFY(f.c->fetch(commsId(2),"thumb"));QVERIFY(!f.c->fetch(commsId(2),"raw"));QCOMPARE(f.of("comms_media_get").size(),1);   // one at a time
        part(commsId(1),0,2,"OggSfirst ");part(commsId(1),1,2,"second");QCOMPARE(ready.count(),1);QCOMPARE(f.of("comms_media_get").size(),2);
        QFile voice(QUrl(f.c->media().value(commsId(1)+"/full").toString()).toLocalFile());QVERIFY(voice.open(QIODevice::ReadOnly));QCOMPARE(voice.readAll(),QByteArray("OggSfirst second"));
        QCOMPARE(voice.permissions()&(QFile::ReadGroup|QFile::ReadOther),QFile::Permissions());
        part(commsId(2),0,0,{},"thumb");QCOMPARE(f.c->media().value(commsId(2)+"/thumb").toString(),QString());QVERIFY(f.c->media().contains(commsId(2)+"/thumb"));
        part(commsId(3),0,1,jpegBytes);QVERIFY(f.t.ready);QCOMPARE(ready.count(),2);                 // nobody asked: dropped
        QVERIFY(f.c->fetch(commsId(4),"full"));part(commsId(4),0,1,"<script>");QCOMPARE(f.c->media().value(commsId(4)+"/full").toString(),QString());
        for (int i=10;i<40;++i) {f.c->fetch(commsId(i),"full");part(commsId(i),0,1,jpegBytes);}
        QCOMPARE(QDir(f.dir.path()).entryList(QDir::Files).size(),24);QVERIFY(!voice.exists());
    }
    void framesOutsideTheContractEndTheSessionAndWithoutTheFeatureSoDoAll() {
        auto broken=[&](std::function<void(QJsonObject &)> change,QJsonObject frame){Family f;change(frame);f.t.message(frame);return !f.t.ready;};
        const QJsonObject said{{"v",1},{"type","comms_message"},{"message",commsOne(commsId(1),1)}};
        QVERIFY(!broken([](QJsonObject &){},said));
        auto inside=[](const char *key,QJsonValue v){return [=](QJsonObject &f){auto m=f.value("message").toObject();m[key]=v;f["message"]=m;};};
        for (const auto &c : {inside("state","read"),inside("kind","call"),inside("id","x"),inside("seq",0),inside("at",1.5),inside("seconds",601),inside("reason","offline"),inside("text",QString(1001,'x')),inside("extra",1)}) QVERIFY(broken(c,said));
        QVERIFY(broken([](QJsonObject &f){f["threads"]=QJsonValue::Null;},commsThreads()));QVERIFY(broken([](QJsonObject &f){f["me"]="";},commsThreads()));
        SurfaceModel m;SurfaceTransport off(&m);off.sendProbe=[](const QJsonObject &){return true;};off.ready=true;off.lastReceive.start();off.message(commsThreads());QVERIFY(!off.ready);
        QVERIFY(!off.capabilities()->advertisedActions().contains("comms-v1"));
        SurfaceTransport on(&m);on.capabilities()->enable("comms",true);on.capabilities()->enable("doorbell",true);on.capabilities()->enable("doorbell-call",true);
        QCOMPARE(on.capabilities()->advertisedActions(),QStringList({"light-state-v1","doorbell-v1","comms-v1","doorbell-call-v1"}));
    }
    void aVoiceIsRecordedHeardAndHandedOverAndNeverLongerThanAMinute() {
        QTemporaryDir dir;
        auto script=[&](const char *name,const QByteArray &body){QFile f(dir.filePath(name));if(!f.open(QIODevice::WriteOnly))return QString();
            f.write("#!/bin/sh\ncd \""+dir.path().toUtf8()+"\"\n"+body);f.close();f.setPermissions(QFile::ReadOwner|QFile::WriteOwner|QFile::ExeOwner);return f.fileName();};
        auto get=[&](const char *name){QFile f(dir.filePath(name));return f.open(QIODevice::ReadOnly)?f.readAll():QByteArray();};
        // A microphone that gives a second of sound at once and a clean end when told to stop.
        const auto mic=script("mic.sh","trap 'echo closed >> closed; exit 0' TERM\nhead -c 32000 /dev/zero | tr '\\0' 'A'\nwhile :; do sleep 0.05; done\n");
        const auto speaker=script("speaker.sh","echo \"$*\" >> played\ncase \"$1\" in --raw) wc -c | tr -d ' ' >> bytes ;; esac\n");
        QList<QPair<QString,QByteArray>> handed;QString answer="id-1";
        VoiceNote v;v.program=mic;v.arguments={};v.playerProgram=speaker;v.setSender([&](const QString &t,const QByteArray &b){handed.append({t,b});return answer;});
        QVERIFY(!v.hear());QCOMPARE(v.send("family"),QString());
        QVERIFY(v.record());QCOMPARE(v.state(),QString("starting"));QVERIFY(!v.record());QTRY_COMPARE(v.state(),QString("recording"));QTRY_COMPARE(v.seconds(),1);QVERIFY(v.level()>0);
        QVERIFY(!v.play("m1",QUrl::fromLocalFile(dir.filePath("a.ogg")).toString()));                 // not while recording
        v.stop();QTRY_COMPARE(v.state(),QString("recorded"));QCOMPARE(get("closed"),QByteArray("closed\n"));
        QVERIFY(v.hear());QCOMPARE(v.playing(),QString("preview"));QTRY_COMPARE(v.playing(),QString());QCOMPARE(get("bytes"),QByteArray("32000\n"));
        answer="";QCOMPARE(v.send("family"),QString());QCOMPARE(v.state(),QString("recorded"));          // not taken: still theirs
        answer="id-1";QCOMPARE(v.send("family"),QString("id-1"));QCOMPARE(v.state(),QString("idle"));QCOMPARE(handed.last().second.size(),32000);QVERIFY(v.recording().isEmpty());
        QVERIFY(v.record());QTRY_COMPARE(v.state(),QString("recording"));v.cancel();QCOMPARE(v.state(),QString("idle"));QTRY_COMPARE(v.recorder.state(),QProcess::NotRunning);QCOMPARE(v.seconds(),0);QCOMPARE(v.state(),QString("idle"));
        QSignalSpy done(&v,&VoiceNote::finished);
        QVERIFY(v.play("m1",QUrl::fromLocalFile(dir.filePath("a.ogg")).toString()));QTRY_COMPARE(done.count(),1);QVERIFY(get("played").endsWith("/a.ogg\n"));QVERIFY(!v.play("m1","https://example.com/a.ogg"));
        // A minute is the end of it; a microphone that never opens says so.
        v.program=script("long.sh","head -c 3000000 /dev/zero\nexec sleep 30\n");QVERIFY(v.record());QTRY_COMPARE(v.state(),QString("recorded"));QCOMPARE(v.recording().size(),1920000);QCOMPARE(v.seconds(),60);v.cancel();
        v.program=dir.filePath("none");QVERIFY(v.record());QTRY_COMPARE(v.state(),QString("failed"));
        v.program=script("short.sh","head -c 3000 /dev/zero\n");QVERIFY(v.record());QTRY_COMPARE(v.state(),QString("idle"));
    }
    void aMessageChimesAndWakesUnlessItIsQuietOrHeIsTalking() {
        QTemporaryDir dir;QFile player(dir.filePath("p.sh"));QVERIFY(player.open(QIODevice::WriteOnly));player.write("#!/bin/sh\nexit 0\n");player.close();player.setPermissions(QFile::ReadOwner|QFile::WriteOwner|QFile::ExeOwner);
        QFile wav(dir.filePath("s.wav"));QVERIFY(wav.open(QIODevice::WriteOnly));wav.write("RIFF....WAVE");wav.close();
        MessageAlert a;a.alert.directory=dir.path();a.alert.wakePath=dir.filePath("wake");a.alert.program=player.fileName();QVERIFY(a.alert.prepare(wav.fileName(),"m.wav"));
        QList<QJsonObject> out;QObject::connect(&a,&MessageAlert::diagnostic,[&](const QJsonObject &e){out.append(e);});bool busy=true;a.setBusy([&]{return busy;});
        a.arrived("family","1",true);a.arrived("family","2",false);QVERIFY(out.isEmpty());QVERIFY(!QFile::exists(dir.filePath("wake")));
        busy=false;a.arrived("family","3",false);QVERIFY(QFile::exists(dir.filePath("wake")));QTRY_COMPARE(out.size(),2);QCOMPARE(out.last().value("event").toString(),QString("message_chime"));
    }
private:
    // ---- the household's tablet (house-v1, groceries-v1) ---------------------------------------------
    static QJsonObject houseLight(const QString &id,bool on=true) {
        return {{"id",id},{"label",id},{"area","Here"},{"available",true},{"on",on},{"level",on?QJsonValue(40):QJsonValue()},{"tone",QJsonValue()},{"tones",QJsonArray{"warm"}},{"mode",QJsonValue()},{"modes",QJsonArray{}}};
    }
    static QJsonObject houseRoom(const QString &id,QJsonValue tv,bool on=true) {
        return {{"id",id},{"label",id},{"lights",QJsonArray{houseLight("lamp",on)}},{"scenes",QJsonArray{QJsonObject{{"id","relax"},{"label","Relax"},{"available",true},{"active",false},{"adjusted",QJsonArray{}}}}},
                {"room",QJsonObject{{"available",true},{"any_on",on},{"all_on",on}}},{"tv",tv}};
    }
    static QJsonObject houseFrame(bool on=true) {
        return {{"v",1},{"type","house"},{"rooms",QJsonArray{houseRoom("kitchen",QJsonObject{{"on",true}},on),houseRoom("bedroom",QJsonValue(),on)}}};
    }
    struct House {
        SurfaceModel m;SurfaceTransport t{&m};HouseCapability *c=static_cast<HouseCapability *>(t.capabilities()->find("house"));QList<QJsonObject> sent;
        House() {t.sendProbe=[this](const QJsonObject &o){sent.append(o);return true;};t.capabilities()->enable("house",true);online();}
        void online() {t.reconnect.stop();t.ready=true;t.phase="synchronized";t.lastReceive.start();t.message(houseFrame());}
        QVariantMap room(int i) {return c->rooms().toList().value(i).toMap();}
        QString result() {return c->request().toMap().value("result").toString();}
        QString id() {return sent.last().value("event_id").toString();}
        void ack() {t.message({{"v",1},{"type","ack"},{"event_id",id()},{"outcome","received"},{"execution","pending"}});}
        void done(const QString &how) {t.message({{"v",1},{"type","house_result"},{"event_id",id()},{"execution",how}});}
    };
    // ---- saving a scene (scene-save-v1) -------------------------------------------------------------------
    static QJsonObject savesFrame(bool undo=false) {
        const auto light=[](const QString &id,int level,QJsonValue tone){return QJsonObject{{"id",id},{"level",level},{"tone",tone}};};
        const auto scene=[&](const QString &id,bool fixed){return QJsonObject{{"id",id},{"fixed",fixed},{"undo",undo && !fixed},{"lights",QJsonArray{light("lamps",30,"warm"),light("ceiling",0,QJsonValue())}}};};
        return {{"v",1},{"type","scene_saves"},{"rooms",QJsonArray{QJsonObject{{"id","room"},{"scenes",QJsonArray{scene("dinner",false),scene("all_off",true)}}}}}};
    }
    struct Saving {
        SurfaceModel m;SurfaceTransport t{&m};SceneSaveCapability *c=static_cast<SceneSaveCapability *>(t.capabilities()->find("scene-save"));QList<QJsonObject> sent;
        Saving(bool room=true) {t.sendProbe=[this](const QJsonObject &o){sent.append(o);return true;};if (room) t.setRoomLightsEnabled(true);t.reconnect.stop();t.ready=true;t.phase="synchronized";t.lastReceive.start();t.message(savesFrame());}
        QString result() {return c->request().toMap().value("result").toString();}
        QString id() {return sent.last().value("event_id").toString();}
        void ack() {t.message({{"v",1},{"type","ack"},{"event_id",id()},{"outcome","received"},{"execution","pending"}});}
        void done(const QString &how) {t.message({{"v",1},{"type","scene_save_result"},{"event_id",id()},{"outcome",how}});}
    };
private slots:
    void aSceneIsSavedOneRequestAtATimeAndNeverAFixedOne() {
        Saving s;QVERIFY(s.t.ready);QVERIFY(s.c->advertised());QVERIFY(s.c->free());
        const auto dinner=s.c->saves().toMap().value("room").toMap().value("dinner").toMap();
        QCOMPARE(dinner.value("lights").toList().first().toMap().value("tone").toString(),QString("warm"));QVERIFY(dinner.value("lights").toList().last().toMap().value("tone").isNull());
        QVERIFY(!s.c->save("room","all_off","save"));QVERIFY(!s.c->save("room","party","save"));QVERIFY(!s.c->save("attic","dinner","save"));QVERIFY(!s.c->save("room","dinner","apply"));
        QVERIFY(s.c->save("room","dinner","save"));
        QCOMPARE(s.sent.last(),(QJsonObject{{"v",1},{"type","scene_save"},{"event_id",s.id()},{"room","room"},{"scene","dinner"},{"kind","save"}}));
        QVERIFY(s.t.lightBusy());QVERIFY(!s.c->save("room","dinner","undo"));QCOMPARE(s.sent.size(),1);          // one at a time, with the lights
        s.ack();QCOMPARE(s.result(),QString("received"));s.t.message(savesFrame(true));s.done("saved");QCOMPARE(s.result(),QString("saved"));QVERIFY(!s.t.lightBusy());
        QVERIFY(s.c->saves().toMap().value("room").toMap().value("dinner").toMap().value("undo").toBool());
        QVERIFY(s.c->save("room","dinner","undo"));s.ack();s.done("undone");QCOMPARE(s.result(),QString("undone"));QVERIFY(s.t.ready);
        QVERIFY(s.c->save("room","dinner","undo"));s.ack();s.done("refused");QCOMPARE(s.result(),QString("refused"));
    }
    void aSaveWithoutAnAnswerIsUnknownAndAFrameOutsideTheContractEndsTheSession() {
        Saving s;QVERIFY(s.c->save("room","dinner","save"));
        s.c->since=-11000;QMetaObject::invokeMethod(&s.c->ticking,"timeout",Qt::DirectConnection);
        QCOMPARE(s.result(),QString("unknown"));QVERIFY(s.c->free());s.ack();QVERIFY(s.t.ready);
        QVERIFY(s.c->save("room","dinner","save"));s.t.retry();QCOMPARE(s.result(),QString("unknown"));QVERIFY(!s.c->saves().isValid());QVERIFY(!s.c->save("room","dinner","save"));
        Saving bad;auto frame=savesFrame();auto rooms=frame["rooms"].toArray();auto room=rooms[0].toObject();auto scenes=room["scenes"].toArray();
        auto one=scenes[0].toObject();auto lights=one["lights"].toArray();auto l=lights[0].toObject();l["level"]=101;lights[0]=l;one["lights"]=lights;scenes[0]=one;room["scenes"]=scenes;rooms[0]=room;frame["rooms"]=rooms;
        bad.t.message(frame);QVERIFY(!bad.t.ready);
        Saving off(false);QVERIFY(!off.c->advertised());QVERIFY(!off.t.ready);                                     // no light contract: nothing to save
    }

    // ---- the recipes sent to the kitchen (recipes-v1) ---------------------------------------------------------
    void aRecipeIsListedFetchedAndStaysReadableWithTheLinkDown() {
        const QString a="r00000000000000a1",b="r00000000000000b2";
        const auto row=[](const QString &id){return QJsonObject{{"id",id},{"rev",1},{"name","Pancakes"},{"serves",""},{"time","20 min"},{"ingredients",2},{"steps",1},{"shown","2026-12-22T21:10:00Z"}};};
        const auto list=[&](QJsonArray rows){return QJsonObject{{"v",1},{"type","recipes"},{"recipes",rows},{"sent",QJsonObject{{"id",a},{"n",4},{"ago",2}}}};};
        const QJsonObject full{{"v",1},{"type","recipe"},{"id",a},{"rev",1},{"name","Pancakes"},{"serves",""},{"time","20 min"},{"ingredients",QJsonArray{"2 cups flour","2 eggs"}},{"steps",QJsonArray{"Mix and fry."}}};
        struct Kitchen {
            SurfaceModel m;SurfaceTransport t{&m};RecipesCapability *c=static_cast<RecipesCapability *>(t.capabilities()->find("recipes"));QList<QJsonObject> sent;
            Kitchen(bool room=true) {t.sendProbe=[this](const QJsonObject &o){sent.append(o);return true;};if (room) t.setRoomLightsEnabled(true);online();}
            void online() {t.reconnect.stop();t.ready=true;t.phase="synchronized";t.lastReceive.start();}
        } k;
        QVERIFY(k.c->advertised());QVERIFY(!k.c->recipes().isValid());QVERIFY(!k.c->fetch(a));
        for (const auto &[at,page] : QList<QPair<QString,QString>>{{"gateway.local","gateway.local:9459"},{"192.0.2.7","192.0.2.7:9459"},{"127.0.0.1",""},{"localhost",""},{"",""}}) {
            k.t.host=at;QCOMPARE(k.c->page(),page);
        }
        k.t.message(list({row(a),row(b)}));QVERIFY(k.c->ready());QCOMPARE(k.c->recipes().toList().size(),2);QCOMPARE(k.c->sent().value("n").toInt(),4);
        QVERIFY(!k.c->fetch("r00000000000000c3"));QVERIFY(k.c->fetch(a));QCOMPARE(k.sent.last(),(QJsonObject{{"v",1},{"type","recipe_get"},{"id",a}}));
        k.t.message(full);QCOMPARE(k.c->full().value(a).toMap().value("ingredients").toStringList(),QStringList({"2 cups flour","2 eggs"}));
        k.t.message({{"v",1},{"type","recipe_none"},{"id",b}});QCOMPARE(k.c->missing(),b);
        k.t.retry();QVERIFY(!k.c->ready());QVERIFY(k.c->recipes().isValid());QVERIFY(k.c->full().contains(a));QVERIFY(!k.c->remove(a));   // still readable
        k.online();k.t.message(list({row(a),row(b)}));QVERIFY(k.c->remove(a));k.t.message({{"v",1},{"type","recipes"},{"recipes",QJsonArray{row(b)}}});
        QVERIFY(!k.c->full().contains(a));QVERIFY(k.c->sent().isEmpty());QVERIFY(k.t.ready);
        auto twice=list({row(b),row(b)});k.t.message(twice);QVERIFY(!k.t.ready);
        Kitchen early;early.t.message(full);QVERIFY(!early.t.ready);                                             // before the list
        Kitchen off(false);QVERIFY(!off.c->advertised());off.t.message(list({row(a)}));QVERIFY(!off.t.ready);    // a tablet without room lights
    }

    void theLookIsKeptOverARestartAndDarkWithoutOne() {
        QTemporaryDir dir;const auto path=dir.filePath("appearance");
        {Appearance a(path);QCOMPARE(a.mode(),QString("dark"));QSignalSpy told(&a,&Appearance::modeChanged);QVERIFY(a.setMode("light"));QCOMPARE(told.count(),1);QVERIFY(!a.setMode("pink"));QCOMPARE(a.mode(),QString("light"));}
        {Appearance a(path);QCOMPARE(a.mode(),QString("light"));QVERIFY(a.setMode("dark"));}
        QCOMPARE(Appearance(path).mode(),QString("dark"));
        QFile junk(path);QVERIFY(junk.open(QIODevice::WriteOnly));junk.write("light and more of it, far too long");junk.close();QCOMPARE(Appearance(path).mode(),QString("dark"));
        Appearance none;QVERIFY(!none.setMode("light"));QCOMPARE(none.mode(),QString("light"));                          // shown, not kept, and says so
        Appearance nowhere(dir.filePath("no/such/place"));QVERIFY(!nowhere.setMode("light"));
    }
    void everyRoomIsOneRequestAtATime() {
        House h;QVERIFY(h.t.ready);QCOMPARE(h.c->rooms().toList().size(),2);QVERIFY(h.c->free());
        QVERIFY(h.c->set("bedroom","lamp","level",20));
        QCOMPARE(h.sent.last(),(QJsonObject{{"v",1},{"type","house_set"},{"event_id",h.id()},{"room","bedroom"},{"target","lamp"},{"kind","level"},{"value",20}}));
        QVERIFY(h.room(1).value("pending").toBool());QVERIFY(!h.room(0).value("pending").toBool());QVERIFY(h.room(1).value("lights").toList().first().toMap().value("pending").toBool());
        QVERIFY(!h.room(0).value("lights").toList().first().toMap().value("enabled").toBool());
        QVERIFY(!h.c->set("kitchen","room","power",false));QCOMPARE(h.sent.size(),1);                // one at a time
        h.ack();QCOMPARE(h.result(),QString("received"));h.done("state-confirmed");QCOMPARE(h.result(),QString("confirmed"));QVERIFY(h.c->free());
        // A TV only goes off, and only where there is one; the house only goes off.
        QVERIFY(!h.c->set("bedroom","tv","power",false));QVERIFY(!h.c->set("kitchen","tv","power",true));QVERIFY(!h.c->set("house","room","power",true));
        QVERIFY(!h.c->set("house","room","scene","relax"));QVERIFY(!h.c->set("attic","room","power",false));QVERIFY(!h.c->set("kitchen","lamp","level",0));
        QVERIFY(h.c->set("kitchen","tv","power",false));QVERIFY(h.room(0).value("tvPending").toBool());h.ack();h.done("not-sent");QCOMPARE(h.result(),QString("not-sent"));
        QVERIFY(h.c->set("house","tv","power",false));h.ack();h.done("unknown");QCOMPARE(h.result(),QString("unknown"));
        QVERIFY(h.c->set("house","room","power",false));QVERIFY(h.room(0).value("pending").toBool()&&h.room(1).value("pending").toBool());h.ack();
        h.t.message(houseFrame(false));QVERIFY(!h.room(0).value("room").toMap().value("any_on").toBool());h.done("state-confirmed");
        QVERIFY(h.c->set("kitchen","room","scene","relax"));QVERIFY(h.t.ready);
    }
    void aHouseRequestWithoutAnAnswerIsUnknownAndNotSentAgain() {
        House h;QVERIFY(h.c->set("house","room","power",false));const auto old=h.id();
        h.c->since=-11000;QMetaObject::invokeMethod(&h.c->ticking,"timeout",Qt::DirectConnection);
        QCOMPARE(h.result(),QString("unknown"));QVERIFY(h.c->free());h.ack();QVERIFY(h.t.ready);                          // a late receipt is dropped
        QVERIFY(h.c->set("kitchen","room","power",false));const auto n=h.sent.size();h.t.retry();
        QVERIFY(h.c->request().isNull());QVERIFY(!h.c->rooms().isValid());QVERIFY(!h.c->set("kitchen","room","power",false));
        h.online();QCOMPARE(h.sent.size(),n);QVERIFY(h.c->free());
        auto bad=houseFrame();auto rooms=bad["rooms"].toArray();rooms[1]=rooms[0];bad["rooms"]=rooms;h.t.message(bad);QVERIFY(!h.t.ready);
        House off;off.t.capabilities()->enable("house",false);off.t.message(houseFrame());QVERIFY(!off.t.ready);
    }
private:
    static QJsonObject groceryItem(const QString &id,const QString &name) {
        return {{"id",id},{"product","p"+id},{"name",name},{"size","11.8 oz"},{"section","check"},{"in",true},{"quantity",1},{"unit","each"},{"cents",489},{"usual",489},{"best",459},{"regular",QJsonValue()},{"sale_ends",QJsonValue()},{"dated",false},{"new",false},
                {"picture","AAAAAAAAAAAAAAAA"},{"why",QJsonValue()},{"keeps_days",QJsonValue()},{"swap",QJsonValue()},{"weeks",QJsonValue()},{"bought",9},{"of",14},{"kin",QJsonArray{}}};
    }
    struct Shop {
        QTemporaryDir dir;SurfaceModel m;SurfaceTransport t{&m};GroceriesCapability *c=static_cast<GroceriesCapability *>(t.capabilities()->find("groceries"));QList<QJsonObject> sent;
        Shop() {t.sendProbe=[this](const QJsonObject &o){sent.append(o);return true;};t.capabilities()->enable("groceries",true);c->setDirectory(dir.path());online();}
        void online() {t.reconnect.stop();t.ready=true;t.phase="synchronized";t.lastReceive.start();plan();list();}
        void plan() {t.message({{"v",1},{"type","groceries"},{"state","live"},{"fetched_at","2026-12-13T23:10:00Z"},{"waiting",0},
            {"plan",QJsonObject{{"day","2026-12-19"},{"state","ready"},{"headline","Soon."},{"listed",false},{"items",QJsonArray{groceryItem("iaaa","Crackers"),groceryItem("ibbb","Apples")}}}}});}
        void list() {t.message({{"v",1},{"type","groceries_list"},{"lines",QJsonArray{QJsonObject{{"id","laaa"},{"product",QJsonValue()},{"name","Candles"},{"size",QJsonValue()},{"quantity",1},{"unit","each"},{"cents",QJsonValue()},{"regular",QJsonValue()},{"sale_ends",QJsonValue()},{"dated",false},{"picture",QJsonValue()},{"added_at","2026-12-13T20:05:00Z"},{"waiting",false}}}}});}
        QVariantMap item(int i) {return c->plan().toMap().value("items").toList().value(i).toMap();}
        void picture(const QString &of,int part,int parts,const QByteArray &b) {t.message({{"v",1},{"type","groceries_picture"},{"picture",of},{"part",part},{"parts",parts},{"data",QString::fromLatin1(b.toBase64())}});}
    };
private slots:
    void aGroceryChangeShowsAtOnceAndARefusalPutsItBack() {
        Shop s;QVERIFY(s.t.ready);QVERIFY(s.c->ready());QCOMPARE(s.item(0).value("name").toString(),QString("Crackers"));QSignalSpy no(s.c,&GroceriesCapability::refused);
        QVERIFY(s.c->setItem("iaaa",false,2));QVERIFY(!s.item(0).value("in").toBool());QCOMPARE(s.item(0).value("quantity").toDouble(),2.0);
        QCOMPARE(s.sent.last().value("do").toString(),QString("set"));QCOMPARE(s.sent.last().size(),7);
        s.t.message({{"v",1},{"type","groceries_refused"},{"id",s.sent.last().value("id")},{"reason","gone"}});QCOMPARE(no.count(),1);QVERIFY(s.item(0).value("in").toBool());
        QVERIFY(!s.c->setItem("izzz",true,1));QVERIFY(!s.c->setItem("iaaa",true,0));QVERIFY(!s.c->want("","   ",1));QVERIFY(!s.c->setLine("lzzz",1));
        QVERIFY(s.c->want(""," Paper   towels ",2));QCOMPARE(s.sent.last().value("name").toString(),QString("Paper towels"));QVERIFY(s.sent.last().value("product").isNull());
        QVERIFY(s.c->setLine("laaa",0));QVERIFY(s.c->list().isEmpty());QVERIFY(s.c->toList());QVERIFY(s.c->plan().toMap().value("listed").toBool());
        // With the link down it stays readable, as the gateway last said it, and nothing changes.
        s.t.retry();QCOMPARE(s.item(0).value("name").toString(),QString("Crackers"));QCOMPARE(s.c->list().size(),1);QVERIFY(!s.c->ready());const auto n=s.sent.size();
        QVERIFY(!s.c->setItem("iaaa",false,1));QVERIFY(!s.c->toList());QCOMPARE(s.sent.size(),n);s.online();QVERIFY(s.c->ready());
    }
    void theShopMovesAtOnceAndAPastOrderIsTheOneAskedFor() {
        Shop s;const auto shops=[&](const QJsonValue &suggest){return QJsonObject{{"v",1},{"type","groceries_shops"},{"suggest",suggest},{"later",QJsonArray{}},{"when",QJsonArray{QJsonObject{{"id","iaaa"},{"by","2026-12-17"},{"wait",false},{"why",QJsonValue()}}}},
            {"orders",QJsonArray{QJsonObject{{"id","o1209"},{"day","2026-12-09"},{"store","Greengrocer"},{"count",1},{"cents",99},{"unpriced",0},{"pictures",QJsonArray{}}}}}};};
        QVERIFY(s.c->shops().isEmpty());s.t.message(shops(QJsonObject{{"day","2026-12-17"},{"why","Milk."}}));QCOMPARE(s.c->shops().value("suggest").toMap().value("day").toString(),QString("2026-12-17"));
        const auto day=[&]{return s.c->plan().toMap().value("day").toString();};
        QVERIFY(!s.c->setDay("2026-02-30"));QVERIFY(!s.c->setDay("soon"));QVERIFY(s.c->setDay("2026-12-17"));QCOMPARE(s.sent.last().value("type").toString(),QString("groceries_day"));QCOMPARE(s.sent.last().size(),4);
        QCOMPARE(day(),QString("2026-12-17"));QCOMPARE(s.c->plan().toMap().value("state").toString(),QString("making"));QVERIFY(s.c->shops().value("suggest").isNull());
        s.t.message({{"v",1},{"type","groceries_refused"},{"id",s.sent.last().value("id")},{"reason","invalid"}});QCOMPARE(day(),QString("2026-12-19"));QVERIFY(!s.c->shops().value("suggest").isNull());
        QVERIFY(s.c->setDay("2026-12-19"));QCOMPARE(s.c->plan().toMap().value("state").toString(),QString("ready"));                  // kept
        const auto order=[&](const QString &id){s.t.message({{"v",1},{"type","groceries_order"},{"id",id},{"items",QJsonArray{QJsonObject{{"product",QJsonValue()},{"name","Envelope"},{"size",QJsonValue()},{"quantity",1},{"unit","each"},{"paid",99},{"picture",QJsonValue()}}}}});};
        QVERIFY(!s.c->openOrder("../x"));QVERIFY(s.c->openOrder("o1209"));order("o1205");QVERIFY(s.c->order().isEmpty());order("o1209");QCOMPARE(s.c->order().value("items").toList().size(),1);
        s.c->closeOrder();QVERIFY(s.c->order().isEmpty());order("o1209");QVERIFY(s.c->order().isEmpty());QVERIFY(s.t.ready);
        auto bad=shops(QJsonValue());bad["orders"]=QJsonArray{QJsonObject{{"id","o1209"}}};s.t.message(bad);QVERIFY(!s.t.ready);QCOMPARE(s.c->shops().value("orders").toList().size(),1);
    }
    void theCartShowsAChangeAtOnceAndARefusalPutsItBack() {
        Shop s;const auto row=[](const QString &id,const QJsonValue &cart,double quantity,double held){return QJsonObject{{"id",id},{"row",cart},{"product","pcrackers"},{"name","Crackers"},{"size",QJsonValue()},{"quantity",quantity},{"held",held},{"unit","each"},
            {"cents",489},{"regular",QJsonValue()},{"sale_ends",QJsonValue()},{"dated",false},{"picture",QJsonValue()},{"keeps_days",QJsonValue()},{"item","iaaa"},{"line",QJsonValue()},{"going",QJsonValue()},{"why",QJsonValue()}};};
        QVERIFY(s.c->cart().isEmpty());QVERIFY(!s.c->setCart({QVariantMap{{"row",""},{"product",""},{"name","Milk"},{"quantity",1},{"unit","each"}}}));          // no cart yet: nothing goes
        s.t.message({{"v",1},{"type","groceries_cart"},{"state","read"},{"read_at","2026-12-20T16:12:00Z"},{"rows",QJsonArray{row("ccrackers","ccrackers",2,2)}},{"as_listed",QJsonArray{"o1219"}}});
        QCOMPARE(s.c->cart().value("state").toString(),QString("read"));QCOMPARE(s.c->cart().value("asListed").toList().size(),1);const auto rows=[&]{return s.c->cart().value("rows").toList();};
        QVERIFY(s.c->setCart({QVariantMap{{"row","ccrackers"},{"product","pcrackers"},{"name","Crackers"},{"quantity",0},{"unit","each"}},QVariantMap{{"row",""},{"product",""},{"name"," Birthday  candles "},{"quantity",1},{"unit","each"}}}));
        QCOMPARE(s.sent.last().value("type").toString(),QString("groceries_cart_set"));const auto changes=s.sent.last().value("changes").toArray();QCOMPARE(changes.size(),2);
        QVERIFY(changes[1].toObject().value("row").isNull());QCOMPARE(changes[1].toObject().value("name").toString(),QString("Birthday candles"));
        QCOMPARE(rows().size(),2);QCOMPARE(rows()[0].toMap().value("quantity").toDouble(),0.0);QCOMPARE(rows()[0].toMap().value("going").toString(),QString("going"));QCOMPARE(rows()[1].toMap().value("held").toDouble(),0.0);
        s.t.message({{"v",1},{"type","groceries_refused"},{"id",changes[1].toObject().value("id")},{"reason","invalid"}});QCOMPARE(rows().size(),1);QCOMPARE(rows()[0].toMap().value("quantity").toDouble(),2.0);
        QVERIFY(!s.c->setCart({QVariantMap{{"row","../x"},{"product",""},{"name","x"},{"quantity",1},{"unit","each"}}}));QVERIFY(!s.c->setCart({QVariantMap{{"row",""},{"product",""},{"name","x"},{"quantity",1},{"unit","oz"}}}));
        QVERIFY(!s.c->setCart({}));
        auto bad=row("ccrackers","ccrackers",1,1);bad["going"]="ordered";
        s.t.message({{"v",1},{"type","groceries_cart"},{"state","read"},{"read_at","2026-12-20T16:12:00Z"},{"rows",QJsonArray{bad}},{"as_listed",QJsonArray{}}});QVERIFY(!s.t.ready);QCOMPARE(rows().size(),1);
    }
    void aFindIsForTheNewestWordsOnly() {
        Shop s;QVERIFY(!s.c->find(" a ",false));QVERIFY(s.c->find("ap",false));QVERIFY(s.c->find("apple",true));
        const auto tell=[&](const QString &w,const QString &state){s.t.message({{"v",1},{"type","groceries_found"},{"text",w},{"state",state},{"products",QJsonArray{}}});};
        tell("ap","known");QVERIFY(s.c->found().isEmpty());tell("apple","looking");QCOMPARE(s.c->found().value("state").toString(),QString("looking"));
        s.t.retry();QCOMPARE(s.c->found().value("state").toString(),QString("failed"));s.c->forget();QVERIFY(s.c->found().isEmpty());
    }
    void groceryPhotosComeFourAtATimeIntoFiles() {
        Shop s;const auto id=[](int i){return QString("Picture%1").arg(i,9,10,QChar('0'));};
        for (int i=0;i<6;++i) QVERIFY(s.c->fetch(id(i)));QVERIFY(s.c->fetch(id(0)));QVERIFY(!s.c->fetch("../etc"));
        QTRY_COMPARE(s.sent.size(),4);const QByteArray jpeg=QByteArray("\xff\xd8\xff")+QByteArray(50000,'x');
        s.picture(id(0),0,2,jpeg.left(45000));QVERIFY(!s.c->pictures().contains(id(0)));s.picture(id(0),1,2,jpeg.mid(45000));
        const auto url=s.c->pictures().value(id(0)).toString();QFile f(QUrl(url).toLocalFile());QVERIFY(f.open(QIODevice::ReadOnly));QCOMPARE(f.readAll(),jpeg);QCOMPARE(s.sent.size(),5);
        s.picture(id(1),0,0,{});QVERIFY(s.c->pictures().contains(id(1)));QCOMPARE(s.c->pictures().value(id(1)).toString(),QString());
        s.picture(id(2),0,1,"<html>");QCOMPARE(s.c->pictures().value(id(2)).toString(),QString());                       // not a picture
        s.t.retry();QVERIFY(s.c->pictures().contains(id(0)));QVERIFY(!s.c->pictures().contains(id(1)));                  // asked for again next time
        s.online();s.picture(id(3),0,1,QByteArray(45001,'x'));QVERIFY(!s.t.ready);
    }
};
QTEST_GUILESS_MAIN(SurfaceBindingTests)
#include "binding_test.moc"
