#!/usr/bin/env python3
"""Write a gateway instance's private file of one of RupertHome's channels on the Pi: homedata.json (home-data-v1), or
with --channel groceries, groceries.json (groceries-v1). With --channel recipes it is the recipe service's, whose
account is rupert-recipes: /etc/rupert-recipes/home.json (recipes/home.py).

    MAC$ ssh PI 'sudo -n python3 /tmp/make-homedata.py --owner ACCOUNT --base-url URL /etc/rupert-gateway-ROOM/homedata.json' < home-data.token

Standard input is the credential RupertHome issued (`npm run mint:house ... --out FILE` there), so it
is never an argument, never in a shell's history and never printed. OUT is written
{"base_url", "token"}, mode 600, owned by OWNER (the gateway's account, which reads it), once the
installed gateway's own code (--gateway) takes it. The gateway reads it at its start. Undo: rm OUT.
"""
import argparse, json, os, pwd, sys


def main(argv=None, stdin=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--owner', required=True, help='the gateway account that reads the file')
    p.add_argument('--base-url', required=True, help="RupertHome's house endpoint, https://...cloudfunctions.net/house")
    p.add_argument('--channel', default='home-data', choices=('home-data', 'groceries', 'recipes'))
    p.add_argument('--gateway', default='/opt/rupert-gateway')
    p.add_argument('out')
    a = p.parse_args(argv)
    try:
        sys.dont_write_bytecode = True
        sys.path.insert(0, a.gateway)
        import home_data
        config = {'base_url': a.base_url, 'token': (stdin or sys.stdin).read(200).strip()}
        home_data.parse_config(config)
        if a.channel == 'groceries':
            import groceries  # noqa: F401  a gateway without it would refuse to start with --groceries
        owner = pwd.getpwnam(a.owner)
        tmp = a.out + '.new'
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
            json.dump(config, f)
            f.write('\n')
        if os.geteuid() == 0:
            os.chown(tmp, owner.pw_uid, owner.pw_gid)
        os.replace(tmp, a.out)
    except (OSError, ValueError, KeyError, ImportError) as error:
        print('refused: %s' % (error if isinstance(error, ValueError) else type(error).__name__), file=sys.stderr)
        return 1
    print('wrote %s (owner-only; the credential is not printed)' % a.out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
