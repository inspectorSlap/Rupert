"""Phase 1: the BOOT write, in Download mode, with samloader. About 2 minutes; hands:
none for the write (the tablet is sent to Download mode over ADB), then one restart into the
bootloader for phase 2.

One attempt, as the first thing in a fresh Download session: no model read and no partition
table read before it (on units A and B either ended the session). Stops if the loader rejects
it; no second image, no retry. Needs --approve-write boot and --boot-sha256 equal to the file.
"""
from pathlib import Path

import t380lib as L
import phase0

SAMSUNG_VENDOR, DOWNLOAD_PRODUCT = 0x04e8, 0x685d


def download_devices_linux(root):
    """The same count on a Linux computer, from the kernel's list of USB devices."""
    count = 0
    for device in root.iterdir():
        try:
            ids = [int((device / name).read_text().strip(), 16) for name in ('idVendor', 'idProduct')]
        except (OSError, ValueError):
            continue
        count += ids == [SAMSUNG_VENDOR, DOWNLOAD_PRODUCT]
    return count


def download_devices(ctx):
    """How many Samsung Download-mode devices this computer sees, from its USB registry. Opens no
    session with the tablet (samloader detect would)."""
    if ctx.config.get('usb_devices'):       # set by provision.main on a Linux computer
        return download_devices_linux(Path(ctx.config['usb_devices']))
    r = ctx.runner.run(['ioreg', '-p', 'IOUSB', '-l', '-w0'], timeout=20)
    blocks, current = [], {}
    for line in r.out.splitlines():
        line = line.strip().lstrip('| ').strip()
        if line.startswith('+-o '):
            blocks.append(current)
            current = {}
        for key in ('idVendor', 'idProduct'):
            if line.startswith(f'"{key}" = '):
                try:
                    current[key] = int(line.split('=', 1)[1].strip())
                except ValueError:
                    pass
    blocks.append(current)
    return sum(1 for b in blocks if b.get('idVendor') == SAMSUNG_VENDOR and b.get('idProduct') == DOWNLOAD_PRODUCT)


def run(ctx):
    if 'boot' not in ctx.args.approve_write:
        raise L.NeedsApproval('the BOOT write needs your approval; '
                              'run with --approve-write boot --boot-sha256 <hash in the proposal>')
    if ctx.args.boot_sha256 != L.BOOT_SHA256:
        raise L.Stop('--boot-sha256 must be the hash of the approved BOOT file')
    if L.sha256_file(ctx.boot_image) != L.BOOT_SHA256:
        raise L.Stop('the BOOT file on disk does not match the approved hash; nothing written')
    if ctx.status(1) in ('attempted', 'failed', 'done'):
        raise L.Stop('the BOOT write was already attempted on this unit; it runs once. See the undo '
                     'in docs/build/3-tablet.md, step 13, before anything else')
    if ctx.status(0) != 'done' or not ctx.serial:
        raise L.Stop('phase 0 has not passed for this unit')
    phase0.fastboot_none(ctx)
    serial = phase0.adb_one(ctx)
    if serial != ctx.serial:
        raise L.Stop(f'the tablet on USB is not {ctx.unit}')
    if phase0.shell(ctx, serial, 'getprop ro.product.model') != L.MODEL:
        raise L.Stop('not an SM-T380')
    if phase0.shell(ctx, serial, 'getprop sys.oem_unlock_allowed') != '1':
        raise L.Stop('OEM unlocking is not allowed on this tablet')
    if download_devices(ctx):
        raise L.Stop('a Download-mode device is already connected; only this tablet may be')
    ctx.say('sending the tablet to Download mode over ADB')
    ctx.runner.run(['adb', '-s', serial, 'reboot', 'download'], timeout=30)
    for _ in range(30):
        ctx.runner.sleep(2)
        if download_devices(ctx):
            break
    found = download_devices(ctx)
    if found != 1:
        raise L.NeedsHands(f'{found} Download-mode devices seen. If the tablet shows Samsung\'s '
                           'Download warning, press Volume Up once to continue, then run this phase again')
    if any(d[1:] == ['device'] for d in phase0.adb_devices(ctx)):
        raise L.Stop('a device is still on ADB beside the Download-mode one')
    # One attempt. It is recorded before it starts, so that nothing can run it twice.
    ctx.mark(1, 'attempted')
    ctx.store.write('boot-write.log', f'image {ctx.boot_image.name} sha256 {L.BOOT_SHA256}\n'
                    'command: samloader flash --wait --no-reboot --partition BOOT <file>\n')
    ctx.say('writing BOOT (one attempt)')
    start = ctx.runner.now()
    r = ctx.runner.run([ctx.config['samloader'], 'flash', '--wait', '--no-reboot', '--partition', 'BOOT',
                        str(ctx.boot_image)], timeout=300)
    ctx.store.write('boot-write.log', r.out + f'\nexit {r.rc} seconds {round(ctx.runner.now() - start)}\n',
                    append=True)
    if not r.ok:
        ctx.mark(1, 'failed', exit=r.rc)
        raise L.Stop(f'samloader exited {r.rc}; the loader did not take the write. No retry. Hold '
                     'Power and Volume Down until the screen goes black to get back to Android; '
                     'nothing else was changed')
    ctx.say(f'BOOT written: exit 0 in {round(ctx.runner.now() - start)} s; no automatic restart')
    ctx.say('Exit 0 says the tablet took the transfer, not that the image starts: phase 2 checks that.')
