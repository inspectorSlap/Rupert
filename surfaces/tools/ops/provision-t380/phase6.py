"""Phase 6: the quick physical check by hand, about 5 minutes, over Wi-Fi.

For each check: say the action and how long, wait for "ready", start the
listener, announce START (on the terminal and with one beep from the tablet), only the
planned action, END (two beeps), then ask. The tablet is at its normal login screen; the
surface is not on. Results are what the tablet sensed plus the person's words; nothing about
picture or sound quality is claimed.

  touch    30 s   drag one finger along all four edges and both diagonals
  keys     20 s   press Home, Power (short), Volume Up, Volume Down, once each
  sound    ~10 s  at the beep say a few words for 3 s; the recording is played back once
  charger  45 s   unplug the USB cable from the Mac; at START plug in the wall charger
  cameras  ~10 s  hold the tablet up, both cameras free: frames arrive from both and are not black
"""
import t380lib as L

CHECKS = [
    ('touch', 'hw-touch.sh', [30], 'Touch check, 30 seconds: at the beep, drag one finger slowly along all '
     'four edges of the screen and both diagonals, until the two beeps.',
     'Did the screen feel normal to touch everywhere you dragged?'),
    ('keys', 'hw-keys.sh', [20], 'Key check, 20 seconds: at the beep, press each key once: Home, Power '
     '(short press; the screen may go dark, that is fine), Volume Up, Volume Down. Stop at the two beeps.',
     'Did you press all four keys after the first beep?'),
    ('sound', 'hw-sound.sh', [3], 'Sound check, about 10 seconds: at the beep, say a few words for 3 seconds; '
     'two beeps end the recording and it is played back to you once.',
     'Did you hear the beeps, and your words played back clearly?'),
    ('charger', 'hw-charger.sh', [45], 'Charger check, 45 seconds: first unplug the USB cable from the Mac '
     '(the tablet stays on Wi-Fi). Then, at the beep, plug in the wall charger and leave it in.',
     'Is the wall charger in, and is the tablet cool to the touch?'),
]


def judge(name, f):
    """What the tablet sensed: (passed, summary)."""
    if name == 'touch':
        grid = int(f.get('touch_grid', '0'))
        return (grid >= 12 and f.get('touch_edges') == '4',
                f'{f.get("touch_contacts", 0)} contacts, {f.get("touch_samples", 0)} samples, '
                f'{f.get("touch_edges", 0)} of 4 edges, {grid} of 16 grid areas')
    if name == 'keys':
        return (f.get('keys_missing') == 'none',
                f'down and up: {f.get("keys_down_and_up")}; missing: {f.get("keys_missing")}')
    if name == 'sound':
        rec = float(f.get('recorded_seconds', '0') or 0)
        return (rec >= 2.5 and f.get('clipped', '1') == '0' and f.get('replay_exit') == '0',
                f'speaker level {f.get("speaker_level")}, recorded {rec:.1f} s, clipped {f.get("clipped")}, '
                f'quiet floor {f.get("quiet_floor")}, loudest {f.get("loudest")}')
    if name == 'charger':
        return (f.get('guard_enabled_at_s', 'never') != 'never' and f.get('hot_stop') == 'no'
                and f.get('guard_profile') == L.GUARD_PROFILE,
                f'supply seen at {f.get("supply_seen_at_s")} s, guard enabled at {f.get("guard_enabled_at_s")} s, '
                f'reasons {f.get("guard_reasons")}, {f.get("battery_ma_while_enabled")} mA into the battery, '
                f'pack {f.get("pack_decic")} gauge {f.get("gauge_decic")} (0.1 C), hot stop {f.get("hot_stop")}')
    if name == 'cameras':
        ok = all(f.get(f'camera_{c}_picture', '').startswith('present') for c in ('back', 'front'))
        return (ok, f'back: {f.get("camera_back_frames")} frames, {f.get("camera_back_picture")}; '
                    f'front: {f.get("camera_front_frames")} frames, {f.get("camera_front_picture")}')
    raise KeyError(name)


def attended(ctx, name, script, args, instruction):
    ctx.operator.ready(name, instruction)
    seen = {'start': False, 'end': False}

    def on_line(line):
        if line == 'LISTENING' and not seen['start']:
            seen['start'] = True
            ctx.say(f'START ({name}) — the tablet is listening; one beep')
        elif line == 'WINDOW-END' and not seen['end']:
            seen['end'] = True
            ctx.say(f'END ({name}) — two beeps')
        elif line == 'REPLAY':
            ctx.say('  playing the recording back')

    r = ctx.tablet_stream(script, args, 'wifi', on_line)
    ctx.store.write(f'hw-{name}.txt', r.out)
    if not seen['start']:
        raise L.Stop(f'{name}: the listener did not start (exit {r.rc}); nothing was sensed')
    passed, summary = judge(name, L.parse_kv(r.out))
    ctx.say(f'  tablet sensed: {summary}')
    return passed, summary


def run(ctx):
    if ctx.status(5) != 'done':
        raise L.Stop('phase 5 (Wi-Fi) has not passed for this unit')
    state = ctx.store.state()
    done = state.setdefault('physical', {})
    for rec in done.values():           # an older record kept the person's word under another name
        for old in set(rec) - {'sensed_pass', 'sensed', 'person'}:
            rec['person'] = rec.pop(old)
    for name, script, args, instruction, question in CHECKS:
        rec = done.get(name)
        answering = rec is not None and rec['person'] is None and name in ctx.operator.results
        if rec is not None and (name not in ctx.args.redo or answering):
            if rec['person'] is None:
                # sensed already; only the person's word is missing (the answer never re-runs the listener)
                rec['person'] = ctx.operator.result(name, question)
                ctx.store.save_state(state)
            ctx.say(f'{name}: recorded (tablet {"pass" if rec["sensed_pass"] else "FAIL"}; you: {rec["person"]})')
            continue
        passed, summary = attended(ctx, name, script, args, instruction)
        done[name] = {'sensed_pass': passed, 'sensed': summary, 'person': None}
        ctx.store.save_state(state)
        done[name]['person'] = ctx.operator.result(name, question)
        ctx.store.save_state(state)
    if 'cameras' not in done or 'cameras' in ctx.args.redo:
        ctx.operator.ready('cameras', 'Camera check, about 10 seconds: pick the tablet up, in a lit room, so that '
                           'nothing covers the camera on its back or the one above the screen. Hold it until the result shows.')
        r = ctx.tablet('hw-cameras.sh', via='wifi', timeout=120)
        ctx.store.write('hw-cameras.txt', r.out)
        passed, summary = judge('cameras', L.parse_kv(r.out))
        ctx.say(f'  tablet sensed: {summary}')
        done['cameras'] = {'sensed_pass': passed, 'sensed': summary, 'person': '(held up)'}
        ctx.store.save_state(state)
    failed = [n for n, v in done.items() if not v['sensed_pass']]
    said_no = [n for n, v in done.items() if (v['person'] or '').strip().lower().startswith(('no', 'fail'))]
    if failed or said_no:
        again = sorted(set(failed + said_no))
        raise L.Stop(f'the checks are finished, and {len(again)} of {len(done)} did not pass. The tablet is fine to leave as it is.\n'
                     + ''.join(f'  {n}: the tablet sensed {done[n]["sensed"]}; you said: {done[n]["person"]}\n' for n in again)
                     + 'Do only these again by adding this to the same command:\n  '
                     + ' '.join(f'--redo {n}' for n in again)
                     + '\nThe panel can be turned on once each has passed.')
