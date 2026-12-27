"""Phase 5: Wi-Fi. About 3 minutes; hands: none.

5a. The three Wi-Fi files from this unit's OWN stock SYSTEM partition (read-only, no journal
    replay), compared with the reference unit's, then one Linux restart so the radio loads them.
5b. The home Wi-Fi setting (or, for a first tablet, the file wifi.setting_file names) piped from an existing unit to this one, never displayed and never
    stored on the Mac; join; the router answers; the clock synchronises; the gateway's name
    resolves and its port answers, when the settings name a gateway; the key login works over Wi-Fi. The unit's Wi-Fi address goes
    to the private store only."""
from pathlib import Path

import t380lib as L


def reference_hashes(ctx):
    """The reference unit's Wi-Fi file hashes (read-only on that unit), or None."""
    source = ctx.config.get('wifi', {}).get('source_unit')
    try:
        fleet = ctx.fleet()
        unit = fleet['units'][source]
        address = L.tablet_ssh.choose(fleet, unit, run=ctx.capture)
    except (L.tablet_ssh.FleetError, KeyError, TypeError):
        return None
    r = ctx.runner.run(L.tablet_ssh.ssh_command(unit, address, 'sha256sum /lib/firmware/wlan/prima/*', stdin=False),
                       timeout=30)
    if not r.ok:
        return None
    return sorted(line.split()[0] for line in r.out.splitlines() if len(line.split()) == 2)


def firmware(ctx):
    r = ctx.tablet('wifi-firmware.sh', via='usb', timeout=120)
    ctx.store.write('wifi-firmware.txt', r.out)
    facts = L.parse_kv(r.out)
    state = facts.get('wifi_firmware')
    if state not in ('copied', 'already-present') or facts.get('files') != '3':
        raise L.Stop(f'Wi-Fi files: {state or "no answer"} (exit {r.rc}); SYSTEM is only ever mounted '
                     'read-only, so nothing there changed')
    mine = sorted(facts[f'file.{i}'].split()[1] for i in (1, 2, 3))
    ref = reference_hashes(ctx)
    if ref is None:
        ctx.say('  Wi-Fi files: 3 from this unit\'s own SYSTEM; the reference unit was not reachable to compare')
    elif ref != mine:
        raise L.Stop('the Wi-Fi files differ from the reference unit\'s: per-unit data, not Samsung\'s '
                     'per-model files. Stop and review before joining')
    else:
        ctx.say('  Wi-Fi files: 3 from this unit\'s own SYSTEM, the same three hashes as the reference unit')
    if state == 'copied':
        ctx.say('  restarting Linux once so the radio loads them')
        ctx.runner.run(ctx.ssh_argv('usb', 'sudo -n systemctl reboot', stdin=False), timeout=30)
        ctx.runner.sleep(20)
        if not ctx.wait_ssh('usb', 180):
            raise L.NeedsHands('the tablet did not come back on the USB link 3 minutes after the restart; '
                               'look at what the screen shows')


def own_setting(name):
    """The Wi-Fi setting of someone with no tablet set up yet: a NetworkManager file they wrote on
    this computer. Only its owner may read it, and nothing here shows, logs or copies it."""
    path = Path(name).expanduser()
    try:
        if path.stat().st_mode & 0o077:
            raise L.Stop('wifi.setting_file can be read by others: chmod 600 it first')
        text = path.read_text()
    except OSError:
        raise L.Stop('wifi.setting_file cannot be read') from None
    if 'YOUR-' in text:
        raise L.Stop('wifi.setting_file still has its placeholders: put in your network\'s name and password')
    return text


def join(ctx):
    gw = ctx.config.get('gateway_check')        # left out: there is no gateway yet, only the network is checked
    if gw is not None and not (gw.get('host') and gw.get('port')):
        raise L.Stop('configuration: gateway_check needs host and port, or leave it out until you have a gateway')
    wifi = ctx.config.get('wifi', {})
    setting = wifi.get('setting_path', '/etc/NetworkManager/system-connections/home-wifi.nmconnection')
    dst = ctx.tablet_with_stdin('wifi-join.sh', [gw['host'], gw['port']] if gw else [], via='usb')
    src, typed = None, ''
    if ctx.store.read('wifi-joined') == 'yes':
        pass
    elif wifi.get('setting_file'):
        typed = own_setting(wifi['setting_file'])
    else:
        fleet = ctx.fleet()
        unit = fleet['units'].get(wifi.get('source_unit'))
        if not unit:
            raise L.Stop('configuration: wifi.source_unit is not a unit in the fleet file')
        address = L.tablet_ssh.choose(fleet, unit, run=ctx.capture)
        src = L.tablet_ssh.ssh_command(unit, address, f'sudo -n cat {L.shlex.quote(setting)}', stdin=False)
    if src:
        rc_src, rc, out = ctx.runner.pipe(src, dst)
        if rc_src != 0:
            raise L.Stop('the setting could not be read on the source unit; nothing was installed')
    else:
        r = ctx.runner.run(dst, data=typed, timeout=180)
        rc, out = r.rc, r.out
    facts = L.parse_kv(out)
    address = facts.pop('wifi_address', 'none')
    ctx.store.write('wifi-join.txt', '\n'.join(f'{k}={v}' for k, v in facts.items()) + '\n')
    if facts.get('wifi_join') != 'done':
        raise L.Stop(f'Wi-Fi: {facts.get("wifi_setting", "no answer")} (exit {rc}). Undo: remove '
                     'home-wifi.nmconnection on the unit and reload NetworkManager')
    if address == 'none' or not facts.get('wlan0_state', '').startswith('100'):
        raise L.Stop('the unit did not join the home Wi-Fi')
    ctx.store.write('wifi-address.txt', address + '\n')
    ctx.store.write('wifi-joined', 'yes\n')
    ctx.mask.add(address, '<wifi-address>')
    for key in ('wifi_setting', 'wifi_setting_mode', 'wlan0_state', 'router_answers', 'clock_synchronised',
                'gateway_name_resolves', 'gateway_port_answers'):
        if gw or not key.startswith('gateway'):
            ctx.say(f'  {key.replace("_", " ")}: {facts.get(key)}')
    if gw is None:
        ctx.say('  no gateway in the settings: not looked for')
    elif facts.get('gateway_port_answers') != 'yes':
        raise L.Stop('the gateway\'s port does not answer from the unit')
    if not ctx.wait_ssh('wifi', 30):
        raise L.Stop('the key login does not work over Wi-Fi')
    ctx.say('  key login over Wi-Fi: yes (host key checked)')


def run(ctx):
    if ctx.status(4) != 'done':
        raise L.Stop('phase 4 (first start) has not passed for this unit')
    firmware(ctx)
    join(ctx)
