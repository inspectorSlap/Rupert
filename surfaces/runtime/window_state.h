#pragma once
#include <QObject>
#include <QEvent>
#include <QWindow>

// Whether the compositor is showing the interface's window on an output right now. A surface
// pack uses it to keep touches away from controls nobody can see: on 2026-12-06 the panel
// went dark with the power phase still "awake" and touches kept reaching the lamps. Read-only,
// carries no content, and knows nothing about why the window is not shown.
class WindowState : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool exposed READ exposed NOTIFY exposedChanged)
public:
    using QObject::QObject;
    bool exposed() const { return shown; }
    void attach(QWindow *target) { window = target; target->installEventFilter(this); refresh(); }
signals:
    void exposedChanged();
protected:
    bool eventFilter(QObject *object, QEvent *event) override {
        if (object == window && (event->type() == QEvent::Expose || event->type() == QEvent::Show || event->type() == QEvent::Hide)) refresh();
        return false;
    }
private:
    void refresh() {
        const bool now = window && window->isExposed();
        if (now == shown) return;
        shown = now; emit exposedChanged();
    }
    QWindow *window = nullptr;
    bool shown = true;      // until a window is attached nothing is claimed to be hidden
};
