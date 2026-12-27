#!/usr/bin/env python3
"""The house shutdown: one Home Assistant script that turns the lights off, and a nightly routine that runs it.

Home Assistant runs the routine. This builds the script from what Home Assistant itself lists, installs it through
Home Assistant's own configuration API (no file is edited and nothing restarts), and removes it the same way.

    sudo python3 house_shutdown.py targets      # work out the lights, save them privately
    sudo python3 house_shutdown.py compare      # where the live script differs from a fresh one
    sudo python3 house_shutdown.py install      # add or replace the script
    sudo python3 house_shutdown.py restore      # put back the script the last install replaced
    sudo python3 house_shutdown.py schedule     # add the nightly routine
    sudo python3 house_shutdown.py unschedule   # remove the routine, keep the script
    sudo python3 house_shutdown.py remove       # remove both
    sudo python3 house_shutdown.py status

Which house it is comes from a settings file (`--settings FILE`; default /etc/rupert-gateway/house-shutdown-settings.json,
and without that file house-shutdown.home.json beside this script). It holds paths and words, never an entity id or a
token; house-shutdown.example.json is an invented one:

    admin     a private file with Home Assistant's address and an admin token, as {base_url, token}: its configuration
              API takes admin tokens only
    targets   where `targets` saves the lights it worked out (root-only)
    time      when the routine runs, "HH:MM", local
    keep      the room whose lamps stay on: {"lights": its gateway's lights file, "service": that gateway's unit,
              "words": what the description calls them}; the service may be absent
    skip      a room left alone while its TV is on, or absent: {"lights", "room": its room.json, "tv": its tv.json,
              "service", "words"}. When room.json is absent, instance.env beside it is read; a gateway running on
              --light-group-members is asked instead
    together, one_at_a_time, groups   the Home Assistant integrations whose lights go off in one command, one after
              another, and never; default Lutron, Cync, and the groups made from Cync lights

What the script does, in order:
  0. While the skipped room's TV is on, playing, paused or idle, that room's ceiling and lamps are left out of every
     light list below.
  1. One command for every light of `together` that is on (Lutron: local, no cloud).
  2. Each light of `one_at_a_time` that is on: off, wait for it to report off, then a short pause before the next.
     Never two of these commands at once.
  3. A light still reporting on gets exactly one second attempt. Never a third.
  4. A line in Home Assistant's log with the counts, and a notice naming any light that is still on or could not be
     reached.

The kept room's lamps, and any group light, are left out; the kept room's ceiling is not. A light Home Assistant
reports as unavailable is not commanded; it is reported. Entity ids and names stay on the gateway's computer: the
targets file is root-only and nothing here prints one.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

SCRIPT_ID = 'rupert_house_shutdown'
ROUTINE_ID = 'rupert_house_shutdown_2300'     # the id it was first installed under; the time is a setting
SETTINGS = '/etc/rupert-gateway/house-shutdown-settings.json'
HOME = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'house-shutdown.home.json')
PLATFORM_WORDS = {'lutron_caseta': 'Lutron', 'cync': 'Cync'}
PLATFORMS = {'together': ['lutron_caseta'], 'one_at_a_time': ['cync'], 'groups': ['rupert_cync_groups']}
ENTITY = re.compile(r'light\.[a-z0-9_]{1,80}')
PLAYER = re.compile(r'media_player\.[a-z0-9_]{1,128}')
CONTROL = re.compile(r'[a-z][a-z0-9_-]{0,31}')
PLATFORM = re.compile(r'[a-z][a-z0-9_]{0,63}')
UNIT = re.compile(r'[a-z][a-z0-9@._-]{0,63}')
WORDS = re.compile(r"[A-Za-z][A-Za-z0-9 ',.-]{0,79}")
CLOCK = re.compile(r'([01][0-9]|2[0-3]):([0-5][0-9])')
TV_ON = ['on', 'playing', 'paused', 'idle']   # the TV's states in which the skipped room is left alone
WAIT_SECONDS = 8     # how long a Cync light gets to report off
GAP_SECONDS = 2      # pause between Cync lights
SETTLE_SECONDS = 5   # after the Lutron second attempt
REPORT_SECONDS = 20  # how long reports get to agree before the count; a light can report on again briefly


def check_settings(data, path):
    """The settings file, checked and with what it may leave out filled in."""
    def bad(what):
        raise ValueError('%s: %s' % (path, what))
    unknown = set(data) - {'version', 'admin', 'targets', 'time', 'keep', 'skip'} - set(PLATFORMS)
    if unknown or data.get('version') != 1:
        bad('version 1 with admin, targets, time, keep and optionally skip, together, one_at_a_time, groups')
    for name in ('admin', 'targets'):
        if not isinstance(data.get(name), str) or not data[name].startswith('/'):
            bad('%s is an absolute path' % name)
    if not isinstance(data.get('time'), str) or not CLOCK.fullmatch(data['time']):
        bad('time is HH:MM')
    for name, files in (('keep', ('lights',)), ('skip', ('lights', 'room', 'tv'))):
        room = data.get(name)
        if room is None and name == 'skip':
            continue
        if not isinstance(room, dict) or set(room) - {'service'} != set(files) | {'words'}:
            bad('%s has %s, words and optionally service' % (name, ', '.join(files)))
        if not all(isinstance(room[f], str) and room[f].startswith('/') for f in files):
            bad('the files of %s are absolute paths' % name)
        if not isinstance(room['words'], str) or not WORDS.fullmatch(room['words']):
            bad('the words of %s are plain, 80 characters at most' % name)
        if 'service' in room and not (isinstance(room['service'], str) and UNIT.fullmatch(room['service'])):
            bad('the service of %s is a unit name' % name)
    settings = dict(PLATFORMS, skip=None)
    settings.update((k, v) for k, v in data.items() if k != 'version')
    for name in PLATFORMS:
        if not isinstance(settings[name], list) or not all(isinstance(i, str) and PLATFORM.fullmatch(i) for i in settings[name]):
            bad('%s is a list of Home Assistant integrations' % name)
    named = [i for name in PLATFORMS for i in settings[name]]
    if len(set(named)) != len(named):
        bad('an integration is named twice')
    return settings


def read_settings(path=None):
    if path is None:
        path = next((p for p in (SETTINGS, HOME) if os.path.exists(p)), SETTINGS)
    return check_settings(_private(path, 'the settings; house-shutdown.example.json shows them'), path)


def check_targets(targets):
    """Refuse anything but plainly named lights, disjoint lists, and no excluded light."""
    lutron, cync, excluded = (list(targets.get(k, [])) for k in ('lutron', 'cync', 'excluded'))
    for ids in (lutron, cync, excluded):
        if not all(isinstance(i, str) and ENTITY.fullmatch(i) for i in ids):
            raise ValueError('a target is not a plainly named light')
        if len(set(ids)) != len(ids):
            raise ValueError('a light is listed twice')
    if set(lutron) & set(cync):
        raise ValueError('a light is in both lists')
    if (set(lutron) | set(cync)) & set(excluded):
        raise ValueError('an excluded light is among the targets')
    if not lutron and not cync:
        raise ValueError('nothing to turn off')
    return lutron, cync, excluded


def targets_from_registry(entities, bindings, platforms=PLATFORMS):
    """Every light of the named integrations that Home Assistant lists, less the kept room's lamps. The two lists keep
    the names of the integrations they were first made for: a targets file already saved is read as it is."""
    kept = set(bindings.values())
    lutron, cync, excluded = [], [], []
    for entry in entities:
        entity_id, platform = entry.get('entity_id', ''), entry.get('platform')
        if not entity_id.startswith('light.') or entry.get('disabled_by'):
            continue
        if platform in platforms['groups'] or entity_id in kept:
            excluded.append(entity_id)
        elif platform in platforms['together']:
            lutron.append(entity_id)
        elif platform in platforms['one_at_a_time']:
            cync.append(entity_id)
    if kept - set(excluded):
        raise ValueError('a lamp the gateway controls is not in Home Assistant')
    targets = {'lutron': sorted(lutron), 'cync': sorted(cync), 'excluded': sorted(excluded)}
    check_targets(targets)
    return targets


def _private(path, what):
    """One private JSON file as a dict. A refusal names the file, never what is in it."""
    try:
        with open(path) as handle:
            data = json.load(handle)
    except FileNotFoundError:
        raise ValueError('%s is missing (%s)' % (path, what)) from None
    except (OSError, ValueError):
        raise ValueError('%s could not be read as JSON (%s)' % (path, what)) from None
    if not isinstance(data, dict):
        raise ValueError('%s is not a JSON object (%s)' % (path, what))
    return data


def started_with(unit, option):
    """The value a running gateway was given for one option, or None. A gateway that starts from options does not read
    the room.json beside it, which may be old, so what it was started with comes first."""
    try:
        shown = subprocess.run(['systemctl', 'show', unit, '-p', 'ExecStart', '--value'], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    found = re.search(r'\s%s[ =]([^\s;]+)' % re.escape(option), shown)
    return found.group(1) if found else None


def lamp_members(room_path, service=None):
    """The control ids of the skipped room's lamp group: room.json's light-groups members, or,
    for an instance installed before room.json, LIGHT_GROUP_MEMBERS in instance.env beside it.
    A gateway running on options says them itself (--light-group-members)."""
    env_path = os.path.join(os.path.dirname(room_path), 'instance.env')
    started = started_with(service, '--light-group-members') if service else None
    if started:
        members = started.split(',')
    elif os.path.exists(room_path) or not os.path.exists(env_path):
        group = _private(room_path, 'the skipped room\'s lamp group').get('capabilities', {})
        group = group.get('light-groups') if isinstance(group, dict) else None
        members = group.get('members') if isinstance(group, dict) else None
        if not isinstance(members, list):
            raise ValueError('%s names no lamp group members (capabilities.light-groups.members)' % room_path)
    else:
        with open(env_path) as handle:
            lines = [l for l in handle.read().split('\n') if l.startswith('LIGHT_GROUP_MEMBERS=')]
        if len(lines) != 1:
            raise ValueError('%s names no LIGHT_GROUP_MEMBERS' % env_path)
        members = lines[0].split('=', 1)[1].split(',')
    if not members or not all(isinstance(m, str) and CONTROL.fullmatch(m) for m in members) \
            or len(set(members)) != len(members):
        raise ValueError('the skipped room\'s lamp group members are not control ids, one or more, none twice')
    return members


def skipped_room(lights_path, room_path, tv_path, service=None):
    """What the skip step needs, from that room's gateway's own private files: its ceiling
    (the one bound light outside the lamp group, as light_groups.ceiling_light has it), then its
    lamps in the configuration's order, and its TV's media player."""
    bindings = _private(lights_path, 'the skipped room\'s lights').get('bindings')
    if not isinstance(bindings, dict) or not all(
            isinstance(c, str) and isinstance(e, str) and ENTITY.fullmatch(e) for c, e in bindings.items()):
        raise ValueError('%s has no bindings of plainly named lights' % lights_path)
    members = lamp_members(room_path, service)
    if any(m not in bindings for m in members):
        raise ValueError('a skipped room\'s lamp group member is not a light of %s' % lights_path)
    others = [c for c in bindings if c not in members]
    if len(others) != 1:
        raise ValueError('%s binds %d lights outside the lamp group; the ceiling is exactly one' % (lights_path, len(others)))
    tv = _private(tv_path, 'the skipped room\'s TV').get('tv')
    player = tv.get('media_player') if isinstance(tv, dict) else None
    if not isinstance(player, str) or not PLAYER.fullmatch(player):
        raise ValueError('%s names no TV media player (tv.media_player)' % tv_path)
    return {'lights': [bindings[others[0]]] + [bindings[c] for c in bindings if c in members], 'tv': player}


def check_skip(skipped, targets):
    """The skip step's lights are plainly named, distinct, and lights the shutdown turns off."""
    lights, player = skipped.get('lights'), skipped.get('tv')
    if not isinstance(lights, list) or not lights or not all(isinstance(i, str) and ENTITY.fullmatch(i) for i in lights):
        raise ValueError('a skipped room\'s light is not a plainly named light')
    if len(set(lights)) != len(lights):
        raise ValueError('a skipped room\'s light is listed twice')
    if not isinstance(player, str) or not PLAYER.fullmatch(player):
        raise ValueError('the skipped room\'s TV is not a plainly named media player')
    lutron, cync, _ = check_targets(targets)
    if set(lights) - set(lutron) - set(cync):
        raise ValueError('a skipped room\'s light is not among the shutdown\'s targets; work the targets out again')
    return lights, player


def _skip(skipped, targets):
    if skipped is None:
        return '{{ [] }}'
    lights, player = check_skip(skipped, targets)
    return "{{ %s if states('%s') in %s else [] }}" % (json.dumps(lights), player, TV_ON)


def _not_skipped(ids):
    return "%s | reject('in', skip)" % json.dumps(ids)


def _on(ids):
    return "{{ %s | select('is_state', 'on') | list }}" % _not_skipped(ids)


def _any(name):
    return [{'condition': 'template', 'value_template': '{{ %s | count > 0 }}' % name}]


def _off(target):
    return {'action': 'light.turn_off', 'target': {'entity_id': target}}


def described(settings):
    """The script's own description in Home Assistant, in the settings' words."""
    skip = settings['skip']
    return ('Every %s light off except %s%s. %s second attempt; never a third.' % (
        ' and '.join(PLATFORM_WORDS.get(p, p) for p in settings['together'] + settings['one_at_a_time']), settings['keep']['words'],
        ', and %s while its TV is on' % skip['words'] if skip else '',
        '%s one at a time; one' % ' and '.join(PLATFORM_WORDS.get(p, p) for p in settings['one_at_a_time']) if settings['one_at_a_time'] else 'One'))


def script_config(targets, skipped, description=''):
    """The script. `skipped` is skipped_room()'s answer, the lights left on while that TV is on, or None for no such room."""
    lutron, cync, _ = check_targets(targets)
    everything = lutron + cync
    item_on = [{'condition': 'template', 'value_template': "{{ is_state(repeat.item, 'on') }}"}]
    wait = {'wait_template': "{{ is_state(repeat.item, 'off') }}",
            'timeout': {'seconds': WAIT_SECONDS}, 'continue_on_timeout': True}
    one_cync_light = [{'if': item_on, 'then': [
        _off('{{ repeat.item }}'), wait,
        {'if': item_on, 'then': [_off('{{ repeat.item }}'), wait]},
        {'delay': {'seconds': GAP_SECONDS}}]}]
    sequence = [
        {'variables': {'skip': _skip(skipped, targets)}},
        {'variables': {'lutron_first': _on(lutron)}},
        {'if': _any('lutron_first'), 'then': [_off('{{ lutron_first }}')]},
    ]
    if cync:
        sequence.append({'repeat': {'for_each': '{{ %s | list }}' % _not_skipped(cync),
                                    'sequence': one_cync_light}})
    sequence += [
        {'variables': {'lutron_second': _on(lutron)}},
        {'if': _any('lutron_second'),
         'then': [_off('{{ lutron_second }}'), {'delay': {'seconds': SETTLE_SECONDS}}]},
        {'delay': {'seconds': SETTLE_SECONDS}},
        {'wait_template': '{{ %s | count == 0 }}' % _on(everything)[3:-3],
         'timeout': {'seconds': REPORT_SECONDS}, 'continue_on_timeout': True},
        {'variables': {
            'still_on': _on(everything),
            'unreachable': "{{ %s | reject('is_state', 'on') | reject('is_state', 'off') | list }}"
                           % _not_skipped(everything)}},
        {'action': 'system_log.write', 'data': {
            'level': 'warning', 'logger': 'rupert.house_shutdown',
            'message': 'house shutdown finished: lights=%d skipped={{ skip | count }} '
                       'still_on={{ still_on | count }} unreachable={{ unreachable | count }}'
                       % len(everything)}},
        {'if': [{'condition': 'template',
                 'value_template': '{{ (still_on + unreachable) | count > 0 }}'}],
         'then': [{'action': 'persistent_notification.create', 'data': {
             'notification_id': SCRIPT_ID, 'title': 'House shutdown',
             'message': "Still on: {{ still_on | map('state_attr', 'friendly_name') | join(', ') "
                        "or 'none' }}. Not reachable: {{ unreachable | map('state_attr', "
                        "'friendly_name') | join(', ') or 'none' }}."}}],
         'else': [{'action': 'persistent_notification.dismiss',
                   'data': {'notification_id': SCRIPT_ID}}]},
    ]
    return {
        'alias': 'Rupert house shutdown',
        'description': description,
        'icon': 'mdi:home-lightbulb-outline',
        'mode': 'single',
        'sequence': sequence,
    }


def routine_config(at):
    hour, minute = (int(part) for part in at.split(':'))
    spoken = '%d%s %s' % (hour % 12 or 12, ':%02d' % minute if minute else '', 'pm' if hour >= 12 else 'am')
    return {
        'alias': 'Rupert house shutdown at ' + spoken,
        'description': 'Runs the house shutdown script once at %s local time.' % at,
        'triggers': [{'trigger': 'time', 'at': at + ':00'}],
        'conditions': [],
        'actions': [{'action': 'script.' + SCRIPT_ID}],
        'mode': 'single',
    }


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None     # never carry the token to another address


def admin_settings(path):
    """Home Assistant's address and an admin token. Its configuration API refuses other tokens;
    the gateways' own tokens are not admin (host lockdown, 2026-12-10). Never printed."""
    settings = _private(path, 'the admin token')
    base, token = settings.get('base_url'), settings.get('token')
    if not isinstance(base, str) or not re.fullmatch(r'https?://[^/\s]+/?', base):
        raise ValueError('%s has no base_url of the form http(s)://host[:port]' % path)
    if not isinstance(token, str) or not token or not token.isprintable() or ' ' in token:
        raise ValueError('%s has no usable token' % path)
    return base.rstrip('/'), token


def kept_bindings(path, service=None):
    """The lamps the kept room's gateway controls: they, and their group light, stay on. Its ceiling is no lamp: where
    the gateway names its lamp group, only those are kept."""
    bindings = _private(path, 'the kept room\'s lamps').get('bindings')
    if not isinstance(bindings, dict) or not bindings or not all(isinstance(e, str) for e in bindings.values()):
        raise ValueError('%s has no bindings' % path)
    members = started_with(service, '--light-group-members') if service else None
    if members:
        if any(m not in bindings for m in members.split(',')):
            raise ValueError('a kept lamp is not a light of %s' % path)
        return {m: bindings[m] for m in members.split(',')}
    return bindings


class HomeAssistant:
    def __init__(self, admin_path):
        self.base, self.token = admin_settings(admin_path)
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)

    def call(self, method, path, body=None):
        """(HTTP status, JSON body); status 0 when Home Assistant did not answer."""
        request = urllib.request.Request(
            self.base + path, method=method,
            headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'},
            data=None if body is None else json.dumps(body).encode())
        try:
            with self.opener.open(request, timeout=30) as reply:
                text = reply.read()
                return reply.status, json.loads(text) if text else None
        except urllib.error.HTTPError as error:
            return error.code, None
        except (urllib.error.URLError, OSError, ValueError):
            return 0, None

    def state(self, entity_id):
        status, body = self.call('GET', '/api/states/' + entity_id)
        return body.get('state') if status == 200 and isinstance(body, dict) else None

    def appears(self, entity_id, seconds=20):
        """Home Assistant reloads after taking a configuration; the entity follows shortly."""
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if self.state(entity_id) is not None:
                return True
            time.sleep(1)
        return False


def differences(live, fresh, path='script'):
    """Where two configurations differ, as paths only: no value is ever printed."""
    if isinstance(live, dict) and isinstance(fresh, dict):
        found = []
        for key in sorted(set(live) | set(fresh), key=str):
            where = '%s.%s' % (path, key)
            if key not in live or key not in fresh:
                found.append(where + (' (only in the fresh one)' if key not in live else ' (only in the live one)'))
            else:
                found += differences(live[key], fresh[key], where)
        return found
    if isinstance(live, list) and isinstance(fresh, list):
        found = []
        for index in range(max(len(live), len(fresh))):
            where = '%s[%d]' % (path, index)
            if index >= len(live) or index >= len(fresh):
                found.append(where + (' (only in the fresh one)' if index >= len(live) else ' (only in the live one)'))
            else:
                found += differences(live[index], fresh[index], where)
        return found
    return [] if live == fresh else [path]


def config_dir():
    import subprocess
    fmt = '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}'
    return subprocess.run(['docker', 'inspect', '-f', fmt, 'rupert-home-assistant'],
                          check=True, capture_output=True, text=True).stdout.strip()


def write_private(path, data):
    handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(handle, 0o600)    # root-only even when the file was already there
    with os.fdopen(handle, 'w') as out:
        json.dump(data, out, indent=1)


def counts(targets):
    return 'lutron=%d cync=%d excluded=%d' % tuple(len(targets[k]) for k in ('lutron', 'cync', 'excluded'))


COMMANDS = ('targets', 'compare', 'install', 'restore', 'schedule', 'unschedule', 'remove', 'status')


def options(argv):
    parser = argparse.ArgumentParser(prog='house_shutdown.py', description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('command', nargs='?', default='status', choices=COMMANDS)
    parser.add_argument('--settings', help='the house; see above')
    return parser.parse_args(argv[1:])


def fresh_script(house):
    targets, skip = _private(house['targets'], 'the targets; run `targets` first'), house['skip']
    skipped = skipped_room(skip['lights'], skip['room'], skip['tv'], skip.get('service')) if skip else None
    return script_config(targets, skipped, described(house))


def run(args):
    command, house = args.command, read_settings(args.settings)
    previous = os.path.join(os.path.dirname(house['targets']), 'house-shutdown-previous.json')
    if command == 'targets':
        bindings = kept_bindings(house['keep']['lights'], house['keep'].get('service'))
        with open(os.path.join(config_dir(), '.storage/core.entity_registry')) as handle:
            registry = json.load(handle)
        targets = targets_from_registry(registry['data']['entities'], bindings, house)
        write_private(house['targets'], targets)
        print(counts(targets))
        return
    if command in ('compare', 'install'):
        fresh = fresh_script(house)     # every file is read and checked before Home Assistant is asked
    ha = HomeAssistant(house['admin'])
    if command == 'compare':
        status, live = ha.call('GET', '/api/config/script/config/' + SCRIPT_ID)
        if status != 200 or not isinstance(live, dict):
            raise SystemExit('no live script to compare (HTTP %s)' % status)
        found = differences(live, fresh)
        print('the live script equals a fresh one' if not found else
              'differs at %d places (paths only):\n  %s' % (len(found), '\n  '.join(found)))
    elif command == 'install':
        status, live = ha.call('GET', '/api/config/script/config/' + SCRIPT_ID)
        if status == 200 and isinstance(live, dict):
            write_private(previous, live)   # the undo: `restore` puts it back
        elif status not in (404,):
            raise SystemExit('could not read the live script first (HTTP %s); nothing changed' % status)
        status, _ = ha.call('POST', '/api/config/script/config/' + SCRIPT_ID, fresh)
        if status != 200 or not ha.appears('script.' + SCRIPT_ID):
            if isinstance(live, dict):
                back, _ = ha.call('POST', '/api/config/script/config/' + SCRIPT_ID, live)
                raise SystemExit('Home Assistant did not take the script (HTTP %s); the previous one put back (HTTP %s)'
                                 % (status, back))
            ha.call('DELETE', '/api/config/script/config/' + SCRIPT_ID)
            raise SystemExit('Home Assistant did not take the script (HTTP %s); removed' % status)
        print('script installed' + ('; the previous one kept for `restore`' if isinstance(live, dict) else ''))
    elif command == 'restore':
        if not os.path.exists(previous):
            raise SystemExit('no previous script kept')
        status, _ = ha.call('POST', '/api/config/script/config/' + SCRIPT_ID, _private(previous, 'the previous script'))
        if status != 200:
            raise SystemExit('Home Assistant did not take the previous script (HTTP %s)' % status)
        print('previous script restored')
    elif command == 'schedule':
        if ha.state('script.' + SCRIPT_ID) is None:
            raise SystemExit('install the script first')
        status, _ = ha.call('POST', '/api/config/automation/config/' + ROUTINE_ID, routine_config(house['time']))
        if status != 200:
            raise SystemExit('Home Assistant did not take the routine (HTTP %s)' % status)
        print('routine installed')
    elif command == 'unschedule':
        print('routine removed, HTTP %s' % ha.call('DELETE', '/api/config/automation/config/' + ROUTINE_ID)[0])
    elif command == 'remove':
        print('routine removed, HTTP %s' % ha.call('DELETE', '/api/config/automation/config/' + ROUTINE_ID)[0])
        print('script removed, HTTP %s' % ha.call('DELETE', '/api/config/script/config/' + SCRIPT_ID)[0])
    elif command == 'status':
        targets = _private(house['targets'], 'the targets') if os.path.exists(house['targets']) else None
        print('targets: %s' % (counts(targets) if targets else 'not worked out'))
        print('script: %s' % (ha.state('script.' + SCRIPT_ID) or 'absent'))
        routines = [s for s in (ha.call('GET', '/api/states')[1] or [])
                    if s['entity_id'].startswith('automation.') and s['attributes'].get('id') == ROUTINE_ID]
        print('routine: %s' % (routines[0]['state'] if routines else 'absent'))


def main(argv):
    try:
        run(options(argv))
    except ValueError as error:     # every refusal is one line and names no private value
        raise SystemExit('refusing: %s' % error) from None


if __name__ == '__main__':
    main(sys.argv)
