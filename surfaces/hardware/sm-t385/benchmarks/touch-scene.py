#!/usr/bin/env python3
"""Portrait-safe, bounded GTK4 visual/touch probe; no external actions."""
import gi,json,time
gi.require_version('Gtk','4.0')
from gi.repository import Gtk,GLib

def emit(**data): print(json.dumps(data),flush=True)

class Probe(Gtk.Application):
    def do_activate(self):
        self.taps=0
        w=Gtk.ApplicationWindow(application=self,title='Rupert touch check')
        w.set_default_size(320,600)
        box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=16)
        for side in ('top','bottom','start','end'): getattr(box,'set_margin_'+side)(16)
        title=Gtk.Label(label='Touch check');box.append(title)
        feedback=Gtk.Label();feedback.set_markup('<span size="24000" weight="bold">Taps: 0</span>');box.append(feedback)
        instruction=Gtk.Label(label='Tap each button once. The counter should reach 3.')
        instruction.set_wrap(True);instruction.set_max_width_chars(24);box.append(instruction)
        progress=Gtk.ProgressBar();box.append(progress)
        buttons=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=12)
        def tapped(button):
            self.taps+=1
            feedback.set_markup(f'<span size="24000" weight="bold">Taps: {self.taps}</span>')
            button.set_label('Tapped')
            emit(event='tap',count=self.taps)
        for label in ('Button A','Button B','Button C'):
            button=Gtk.Button(label=label);button.set_size_request(-1,64)
            button.connect('clicked',tapped);buttons.append(button)
        scroll=Gtk.ScrolledWindow();scroll.set_policy(Gtk.PolicyType.NEVER,Gtk.PolicyType.AUTOMATIC)
        scroll.set_vexpand(True);scroll.set_child(buttons);box.append(scroll)
        note=Gtk.Label(label='Login screen returns automatically.')
        note.set_wrap(True);note.set_max_width_chars(24);box.append(note)
        w.set_child(box)
        gesture=Gtk.GestureClick();gesture.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        gesture.connect('pressed',lambda *args:emit(event='pointer_press'))
        w.add_controller(gesture)
        w.fullscreen();w.present()
        start=time.monotonic()
        w.add_tick_callback(lambda *args:(progress.set_fraction((time.monotonic()-start)%4/4) or True))
        def layout():
            emit(event='layout',width=w.get_width(),height=w.get_height(),counter_width=feedback.get_width(),instruction_width=instruction.get_width())
            return False
        GLib.timeout_add_seconds(2,layout)
        emit(event='present_requested',layout='portrait-safe-v2')
Probe(application_id='org.rupert.TouchCheck').run()
