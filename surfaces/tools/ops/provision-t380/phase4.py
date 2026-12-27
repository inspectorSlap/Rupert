"""Phase 4: first start over the USB cable, read-only. About 3 minutes (most of it the speaker
start level waiting for the sound card); hands: none.

Key login (the host key is recorded now, into this unit's own known_hosts), then: model
string, chip id 307, the host name the image was built with, the charge guard is the charger
module with its profile, the storage grew, every fix in hardware/sm-t380/fixes/fixes.json is
installed with the reviewed bytes, the speaker start-level unit ran, the staged surface
verifies and is not active, no failed services."""
import hashlib

import t380lib as L


def evaluate(facts, host, serial):
    """The checks that must pass, as (name, passed, shown) tuples."""
    line = facts.get('guard_line', '')
    # The speaker's own service, when it failed, is told once: as the speaker, not as "services" too.
    speaker = facts.get('speaker_level_done') == 'yes'
    others = [n for n in facts.get('failed_names', '').split() if speaker or n != 'rupert-speaker-level.service']
    told = facts.get('failed_units') == '0' or (not speaker and facts.get('failed_names') is not None and not others
                                                and facts.get('failed_units') == '1')
    checks = [
        ('model', facts.get('model') == L.DT_MODEL, facts.get('model')),
        ('compatible', facts.get('compatible') == L.DT_COMPATIBLE, facts.get('compatible')),
        ('chip id', facts.get('soc_id') == L.SOC_ID, facts.get('soc_id')),
        ('host name', facts.get('hostname') == host and facts.get('hostname_expected') == 'yes',
         facts.get('hostname')),
        ('charge guard module', facts.get('guard_srcversion') == L.GUARD_SRCVERSION,
         facts.get('guard_srcversion')),
        ('charge guard profile', facts.get('guard_profile_in_tree') == L.GUARD_PROFILE
         and f'profile={L.GUARD_PROFILE}' in line, facts.get('guard_profile_in_tree')),
        ('no guard complaints in the kernel log', facts.get('guard_kernel_complaints') == '0',
         facts.get('guard_kernel_complaints')),
        ('storage grew', facts.get('grow_root_done') == 'yes'
         and int(facts.get('root_size_kb') or 0) > L.ROOT_GROWN_KB,
         f'{int(facts.get("root_size_kb") or 0) // 1024:,} MiB'),
        ('fleet fixes present', facts.get('fixes_missing') == '0' and facts.get('fixes_checked') not in (None, '0'),
         f'{facts.get("fixes_checked")} checked, {facts.get("fixes_missing")} missing'),
        ('speaker start level set once', facts.get('speaker_level_done') == 'yes',
         facts.get('speaker_level_unit')),
        ('surface staged, verifies, not active', facts.get('stage_verifies') == 'yes'
         and facts.get('surface_active') == 'no', facts.get('stage_verifies')),
        ('display connected', facts.get('display') == 'connected', facts.get('display')),
        ('touch controller', facts.get('touch_controller') == '1', facts.get('touch_controller')),
        ('no other failed services' if told and facts.get('failed_units') != '0' else 'no failed services', told,
         ' '.join(others) or facts.get('system_state')),
    ]
    digest = facts.get('serialno_sha256', 'absent')
    if digest != 'absent':
        wanted = {hashlib.sha256(part.encode()).hexdigest() for part in L.serial_prefixes(serial)}
        checks.append(('same unit as phase 0 (serial)', digest in wanted, 'matches' if digest in wanted else 'DIFFERS'))
    return checks


def run(ctx):
    if ctx.status(3) != 'done':
        raise L.Stop('phase 3 (USERDATA) has not passed for this unit')
    host = ctx.args.host or L.parse_kv(ctx.manifest.read_text()).get('hostname')
    first = not ctx.store.exists('known_hosts')
    ctx.say('waiting for the key login over the USB link' + (' (recording the host key)' if first else ''))
    if not ctx.wait_ssh('usb', 180, first_contact=first):
        raise L.NeedsHands('the tablet does not answer on the USB link after 3 minutes. Look at what '
                           'the screen shows (a login screen is expected). A Mac may ask "Allow accessory to connect?": '
                           'allow it. Otherwise unplug the cable, plug it in again, and run the same command')
    fixes = [f'{f["path"]} {f["sha256"]} {f["mode"]}' for f in L.load_fixes()]
    r = ctx.tablet('first-start.sh', [host] + fixes, via='usb', timeout=420)
    ctx.store.write('first-start.txt', r.out)
    facts = L.parse_kv(r.out)
    if facts.get('first_start_checks') != 'done':
        raise L.Stop(f'the first-start checks did not finish (exit {r.rc})')
    failed = []
    for name, passed, shown in evaluate(facts, host, ctx.serial or ''):
        ctx.say(f'  {"pass" if passed else "FAIL"}  {name}: {shown}')
        if not passed:
            failed.append(name)
    temp = facts.get('battery_temp_decic', 'na')
    warm = temp.lstrip('-').isdigit() and int(temp) > 350
    temp = f'{int(temp) / 10:.1f} C' if temp.lstrip('-').isdigit() else 'temperature unread'
    ctx.say(f'  battery {facts.get("battery_capacity")} %, {temp} '
            '(a guarded unit does not charge from the Mac\'s port; that is by design)')
    if warm:
        ctx.say('  above 35 C: usual after the write and the first start, and it should fall within minutes. Keep it off '
                'the wall charger until it is below 35 C; if it keeps rising, unplug it and hold Power until it is off')
    if facts.get('serialno_sha256', 'absent') == 'absent':
        ctx.say('  not checked: the serial number, which this tablet does not give to Linux. It is the tablet on this cable, '
                'and from now on it is known by its own login key')
    if failed == ['speaker start level set once']:
        blank = 'The login screen never started, so the screen is blank and the speaker could not be set. ' \
            if facts.get('greeter') == 'no' else ''
        raise L.Stop(f'first start: everything passed but the speaker\'s start level. {blank}It is set at the next start: restart '
                     'the tablet once ("If a check fails" in step 8 of docs/build/3-tablet.md has the command), wait a minute, and run '
                     'the same command again. Nothing is written twice. If it fails a second time, stop and report it')
    if failed:
        raise L.Stop('first start: ' + ', '.join(failed) + '. Keep the tablet off its wall charger and go no further. You may '
                     'restart it once and run the same command again, which only reads. If it fails the same way, see '
                     '"If a check fails" in step 8 of docs/build/3-tablet.md')
