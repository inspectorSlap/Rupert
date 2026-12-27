#!/usr/bin/env python3
"""Give one gateway instance its own Home Assistant token.

Run as root on the Pi, the tokens as JSON on stdin ({"bedroom": ..., "familyroom": ...,
"kitchen": ..., "doorbell": ...}; tools/deploy/collect-ha-tokens.sh collects them on the Mac):

    sudo python3 switch_ha_token.py bedroom|familyroom|kitchen

Order, so that nothing is removed before its replacement is known to work (the lesson of the
kitchen outage): every Home Assistant entity the instance's files name is read with the new token
first; only then are the files backed up (root-only), replaced atomically with the same owner and
mode, and the instance restarted. It is then watched: it must stay active, log no 401/403, and
show a successful Home Assistant read (lamp reads for bedroom and family room, the doorbell's
subscriptions for the kitchen). Any failure puts the old files back and restarts it again.
A file that already holds the new token is left alone, so a second run changes nothing.
No token is printed.
"""
import json, os, re, shutil, subprocess, sys, time, urllib.error, urllib.request

INSTANCES = {'bedroom': ('/etc/rupert-gateway', 'rupert-gateway'),
             'familyroom': ('/etc/rupert-gateway-familyroom', 'rupert-gateway-familyroom'),
             'kitchen': ('/etc/rupert-gateway-kitchen', 'rupert-gateway-kitchen')}
ENTITY = re.compile(r'^(light|media_player|remote|camera|event|input_select|script|scene|switch)\.[a-z0-9_]+$')
BACKUP = '/var/backups/rupert-ha-token-switch-20261210'


def entities(value):
    if isinstance(value, str):
        return {value} if ENTITY.match(value) else set()
    if isinstance(value, dict):
        return set().union(*(entities(v) for v in value.values())) if value else set()
    if isinstance(value, list):
        return set().union(*(entities(v) for v in value)) if value else set()
    return set()


def read(base, token, entity):
    req = urllib.request.Request(base + '/api/states/' + entity, headers={'Authorization': 'Bearer ' + token})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def journal(unit, since):
    return subprocess.run(['journalctl', '-u', unit, '--since', since, '--no-pager', '-o', 'cat'],
                          capture_output=True, text=True).stdout


def main():
    name = sys.argv[1]
    etc, unit = INSTANCES[name]
    tokens = json.loads(sys.stdin.read())
    plan = {'lights.json': tokens[name], 'tv.json': tokens[name]}
    if os.path.exists(etc + '/doorbell.json'):
        plan['doorbell.json'] = tokens['doorbell']
    new_tokens = {tokens[k] for k in ('bedroom', 'familyroom', 'kitchen', 'doorbell')}

    changes = {}
    for file, token in plan.items():
        path = etc + '/' + file
        config = json.load(open(path))
        if config['token'] == token:
            print(f'{name}/{file}: already on its own token')
            continue
        if config['token'] in new_tokens:
            sys.exit(f'{name}/{file}: holds another gateway\'s new token; refusing')
        base = config['base_url'].rstrip('/')
        names = sorted(entities(config))
        bad = [(e.split('.')[0], s) for e in names for s in [read(base, token, e)] if s != 200]
        if not names or bad:
            sys.exit(f'{name}/{file}: new token cannot read what this file names ({len(names)} entities; failures by domain: {bad}); nothing changed')
        print(f'{name}/{file}: new token reads all {len(names)} entities it names')
        config['token'] = token
        changes[path] = config
    if not changes:
        return

    os.makedirs(BACKUP + '/' + name, mode=0o700, exist_ok=True)
    os.chmod(BACKUP, 0o700)
    for path in changes:
        shutil.copy2(path, BACKUP + '/' + name + '/' + os.path.basename(path))

    def swap(contents):
        for path, data in contents.items():
            st = os.stat(path)
            tmp = path + '.new'
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, st.st_mode & 0o777)
            with os.fdopen(fd, 'w') as out:
                out.write(data if isinstance(data, str) else json.dumps(data, indent=2) + '\n')
            os.chown(tmp, st.st_uid, st.st_gid)
            os.chmod(tmp, st.st_mode & 0o777)
            os.replace(tmp, path)

    def restart_and_check():
        since = time.strftime('%Y-%m-%d %H:%M:%S')
        subprocess.run(['systemctl', 'restart', unit], check=True)
        time.sleep(25)
        active = subprocess.run(['systemctl', 'is-active', unit], capture_output=True, text=True).stdout.strip()
        log = journal(unit, since)
        refused = len(re.findall(r'"http_status": ?40[13]', log))
        if name == 'kitchen':
            ok = '"stage":"available"' in log.replace(' ', '') and '"available":true' in log.replace(' ', '')
            what = 'doorbell subscriptions accepted'
        else:
            ok = bool(re.search(r'"ha_state_read".*"available": ?true|"available": ?true.*"ha_state_read"', log))
            what = 'lamp state read'
        return active, refused, ok, what

    swap(changes)
    active, refused, ok, what = restart_and_check()
    print(f'{name}: {unit} {active}; 401/403 responses: {refused}; {what}: {"yes" if ok else "no"}')
    if active == 'active' and refused == 0 and ok:
        print(f'{name}: KEPT (backup in {BACKUP}/{name})')
        return
    swap({p: open(BACKUP + '/' + name + '/' + os.path.basename(p)).read() for p in changes})
    active, refused, ok, what = restart_and_check()
    sys.exit(f'{name}: ROLLED BACK to the previous token; {unit} {active}, {what}: {"yes" if ok else "no"}')


if __name__ == '__main__':
    main()
