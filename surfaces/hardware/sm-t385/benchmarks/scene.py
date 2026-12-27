#!/usr/bin/env python3
"""Bounded GTK4 rendering probe; no devices, network or filesystem actions."""
import gi,json,time,statistics
gi.require_version('Gtk','4.0')
from gi.repository import Gtk,GLib
start=time.monotonic(); frames=[]
class Probe(Gtk.Application):
    def do_activate(self):
        w=Gtk.ApplicationWindow(application=self,title='Rupert graphical benchmark')
        box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=24)
        for side in ('top','bottom','start','end'):getattr(box,'set_margin_'+side)(32)
        box.append(Gtk.Label(label='Rupert — graphical benchmark'))
        box.append(Gtk.Label(label='Temporary test. The normal login screen will return automatically.'))
        progress=Gtk.ProgressBar();box.append(progress)
        for label in ('Room controls','Connection status','Battery status'):
            b=Gtk.Button(label=label);box.append(b)
        w.set_child(box);w.fullscreen();w.present()
        print(json.dumps({'event':'present_requested','seconds':time.monotonic()-start}),flush=True)
        def tick(widget,clock):
            t=time.monotonic();frames.append(t);progress.set_fraction((t-start)%4/4)
            return True
        w.add_tick_callback(tick)
        GLib.timeout_add_seconds(40,self.finish)
    def finish(self):
        gaps=[(b-a)*1000 for a,b in zip(frames,frames[1:])]
        print(json.dumps({'event':'frame_callbacks','frames':len(frames),'elapsed_seconds':frames[-1]-frames[0] if frames else 0,'median_interval_ms':statistics.median(gaps) if gaps else None,'p95_interval_ms':sorted(gaps)[int(.95*(len(gaps)-1))] if gaps else None,'first_callback_seconds':frames[0]-start if frames else None,'note':'GTK frame callbacks, not measured scanout or touch latency'}),flush=True)
        return False
Probe(application_id='org.rupert.Benchmark').run()
