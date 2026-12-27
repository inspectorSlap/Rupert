#!/usr/bin/env python3
"""Make one TV's build copy of the link helper, and package it.

    python3 tv/helper/build.py --new-key KEYFILE
        Write a new helper key (32 random bytes as 64 hex characters, owner-only) for one TV.
        Refuses to overwrite. The same key goes into that TV's gateway file (tvtitles.json).

    python3 tv/helper/build.py --gateway http://ADDRESS:PORT --key-file KEYFILE --family FAMILY --out DIR [--profile NAME]
        Copy index.html, main.js and config.xml into DIR (which must not exist), with
          config.js   this TV's gateway, its key and the launch table's rows enabled for FAMILY
          config.xml  <access origin> narrowed to the gateway
        and, with --profile, package DIR with that Tizen security profile
        (`tizen package -t wgt -s NAME -- DIR`; the profile holds the Samsung certificate, made
        once in Certificate Manager). Without the Tizen CLI on PATH it prints the command instead.

The key and the gateway's address exist only in the key file and in DIR: never in Git, never in
this script's output. DIR must be outside the repository or in a directory Git ignores.
Install the .wgt as tv/helper/README.md describes (`sdb push`, `vd_appinstall`).
"""
import argparse, json, os, re, secrets, shutil, stat, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / 'gateway'))
FILES = ('index.html', 'main.js')
GATEWAY = re.compile(r'http://([0-9]{1,3}(?:\.[0-9]{1,3}){3}):([0-9]{4})')
PORTS = (9443, 9459)


class Refused(Exception):
    pass


def new_key(path):
    path = Path(path)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise Refused('the key file exists: a key is made once per TV') from None
    with os.fdopen(fd, 'w') as f:
        f.write(secrets.token_hex(32) + '\n')


def read_key(path):
    """The key: an owner-only plain file of exactly 64 hex characters. Never echoed."""
    try:
        info = os.lstat(path)
    except OSError:
        raise Refused('no key file') from None
    if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) & 0o077 or info.st_size > 80:
        raise Refused('the key file must be a plain file only its owner can read')
    key = Path(path).read_text().strip()
    if not re.fullmatch('[0-9a-f]{64}', key):
        raise Refused('the key file does not hold 64 hex characters')
    return key


def gateway_origin(text):
    found = GATEWAY.fullmatch(text or '')
    if not found or any(int(part) > 255 for part in found.group(1).split('.')) or not PORTS[0] <= int(found.group(2)) <= PORTS[1]:
        raise Refused('--gateway is http://<IPv4>:<port %d to %d>, the room gateway\'s helper listener' % PORTS)
    return text


def outside_git(directory):
    """Is this directory outside the repository, or ignored by it? This folder may be one part of a larger repository."""
    directory = Path(os.path.realpath(directory))
    found = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', '--show-toplevel'], capture_output=True, text=True)
    top = Path(os.path.realpath(found.stdout.strip() if found.returncode == 0 else ROOT))
    if top != directory and top not in directory.parents:
        return True
    done = subprocess.run(['git', '-C', str(top), 'check-ignore', '-q', str(directory)], capture_output=True)
    return done.returncode == 0


def config_js(gateway, key, carried):
    body = json.dumps({'gateway': gateway, 'key': key, 'table': carried}, indent=1, ensure_ascii=True)
    # The file is a script: nothing in it may end a script element or a string.
    if '</' in body or ' ' in body or ' ' in body:
        raise Refused('the launch table has text a script cannot carry')
    return '// Written by tv/helper/build.py for one TV. Never in Git.\nvar RUPERT_HELPER_CONFIG = %s;\n' % body


def build(gateway, key_file, family, out, table=None):
    """Write the build copy. Returns (the table's tag, the rows it carries)."""
    import tv_launch
    gateway = gateway_origin(gateway)
    key = read_key(key_file)
    table = table or tv_launch.load()
    if family not in table.families:
        raise Refused('not a family of the launch table: ' + ', '.join(table.families))
    carried = table.for_helper(family)
    if not carried['rows']:
        raise Refused('no row of the launch table is enabled for this family')
    out = Path(out)
    if out.exists():
        raise Refused('the build directory exists: a build copy is made fresh')
    if not outside_git(out):
        raise Refused('the build directory is inside the repository and not ignored: the key would be one `git add` from Git')
    out.mkdir(mode=0o700, parents=True)
    for name in FILES:
        shutil.copyfile(HERE / name, out / name)
    manifest = (HERE / 'config.xml').read_text(encoding='utf-8')
    if manifest.count('GATEWAY-ORIGIN') != 1:
        raise Refused('config.xml has no single GATEWAY-ORIGIN to narrow')
    (out / 'config.xml').write_text(manifest.replace('GATEWAY-ORIGIN', gateway), encoding='utf-8')
    path = out / 'config.js'
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(config_js(gateway, key, carried))
    return carried['tag'], sorted(carried['rows'])


def package(out, profile):
    """`tizen package` with a security profile, or the command to run where the CLI is not installed."""
    if not re.fullmatch('[A-Za-z0-9_.-]{1,40}', profile):
        raise Refused('--profile is a Tizen security profile\'s name')
    command = ['tizen', 'package', '-t', 'wgt', '-s', profile, '--', str(out)]
    if shutil.which('tizen') is None:
        print('the Tizen CLI is not on PATH; to package, run:\n  ' + ' '.join(command))
        return None
    done = subprocess.run(command, capture_output=True, text=True)
    if done.returncode != 0:
        raise Refused('tizen package failed (exit %d)' % done.returncode)
    made = sorted(Path(out).glob('*.wgt'))
    return made[-1] if made else None


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--new-key', metavar='KEYFILE')
    p.add_argument('--gateway')
    p.add_argument('--key-file')
    p.add_argument('--family')
    p.add_argument('--out')
    p.add_argument('--profile')
    args = p.parse_args(argv)
    try:
        if args.new_key:
            new_key(args.new_key)
            print('key written (owner-only); it is not shown')
            return 0
        if not (args.gateway and args.key_file and args.family and args.out):
            p.error('--gateway, --key-file, --family and --out go together (or --new-key alone)')
        tag, rows = build(args.gateway, args.key_file, args.family, args.out)
        print('build copy written: launch table %s, rows %s' % (tag, ', '.join(rows)))
        if args.profile:
            made = package(args.out, args.profile)
            if made is not None:
                print('packaged: ' + made.name)
    except Refused as problem:
        print('refused: %s' % problem, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
