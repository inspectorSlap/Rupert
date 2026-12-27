"""Phase 0: preflight over ADB, read-only. About 1 minute; hands: none (the tablet is
on Android, set up without accounts, USB debugging and OEM unlocking switched on, on the cable).

Exactly one SM-T380 on USB, selected by its serial; model, device, firmware, chip, unlock
allowed, the partition table as on the project's tablets (BOOT 23 of 32 MiB, USERDATA 48, 48 named
partitions), battery; the BOOT file and the unit image with their hashes and manifest. The
unit's identifiers go to the private store; the console shows none of them."""
import re

import t380lib as L


def adb_devices(ctx):
    """[[SERIAL, STATE], ...] of what is on USB. adb names whatever answers on ports 5555 to 5585 of this
    computer `emulator-PORT`, an audio driver included; every later command names the tablet's serial."""
    r = ctx.runner.run(['adb', 'devices'], timeout=20)
    return [l.split() for l in r.out.splitlines()[1:]
            if l.strip() and not l.startswith(('*', 'emulator-'))]


def adb_one(ctx):
    lines = adb_devices(ctx)
    if len(lines) != 1:
        raise L.Stop(f'need exactly one device on ADB, found {len(lines)}; '
                     + ('unplug every other tablet and phone' if lines else 'is USB debugging on, and is it a data cable?'))
    serial, state = lines[0][0], lines[0][1] if len(lines[0]) > 1 else '?'
    if state != 'device':
        raise L.NeedsHands(f'the tablet is on ADB as "{state}": on the tablet, accept the USB '
                           'debugging prompt (tick "always allow"), then run this phase again')
    return serial


def fastboot_none(ctx):
    r = ctx.runner.run(['fastboot', 'devices'], timeout=20)
    if r.out.strip():
        raise L.Stop('a fastboot device is connected as well; only the one tablet may be on USB')


def shell(ctx, serial, command):
    return ctx.runner.run(['adb', '-s', serial, 'shell', command], timeout=20).out.replace('\r', '').strip()


def partitions(by_name, proc_partitions):
    """{NAME: (number, kib)} from `ls -l by-name` and /proc/partitions."""
    sizes = {}
    for line in proc_partitions.splitlines():
        f = line.split()
        if len(f) == 4 and f[3].startswith('mmcblk0p'):
            sizes[int(f[3][len('mmcblk0p'):])] = int(f[2])
    table = {}
    for line in by_name.splitlines():
        m = re.search(r'(\S+) -> .*mmcblk0p(\d+)$', line.strip())
        if m:
            n = int(m.group(2))
            table[m.group(1).upper()] = (n, sizes.get(n))
    return table


def check_images(ctx):
    """The BOOT file and the unit image: present, hashes, manifest. Returns facts."""
    facts = {}
    if not ctx.boot_image.is_file():
        raise L.Stop(f'the BOOT file {ctx.boot_image.name} is not in the images directory')
    boot = L.sha256_file(ctx.boot_image)
    if boot != L.BOOT_SHA256 or ctx.boot_image.stat().st_size != L.BOOT_BYTES:
        raise L.Stop('the BOOT file is not the tested one, which every SM-T380 of the project runs')
    facts['boot_sha256'] = boot
    if not ctx.userdata_image.is_file() or not ctx.manifest.is_file():
        raise L.Stop(f'the unit image or its manifest for {ctx.unit} is missing: build it with '
                     'hardware/sm-t380/image/make_unit_image.sh first')
    manifest = L.parse_kv(ctx.manifest.read_text())
    image = L.sha256_file(ctx.userdata_image)
    if manifest.get('image_sha256') != image:
        raise L.Stop('the unit image does not match its manifest')
    if ctx.args.image_sha256 and ctx.args.image_sha256 != image:
        raise L.Stop('the unit image is not the one named by --image-sha256')
    if 'gta2swifi' not in manifest.get('etc_deviceinfo', '') or manifest.get('t385_top_level_dtb_present') != 'no':
        raise L.Stop('the manifest does not describe an SM-T380 image')
    if 'gta2swifi' not in manifest.get('fdt_line', '') or 'gta2slte' in manifest.get('fdt_line', ''):
        raise L.Stop('the image does not start the SM-T380 tree')
    if ctx.args.host and manifest.get('hostname') != ctx.args.host:
        raise L.Stop(f'the image is for host {manifest.get("hostname")}, not {ctx.args.host}')
    if manifest.get('credential_in_image') not in ('0', None) or manifest.get('surface_active') == 'yes':
        raise L.Stop('the image carries a credential or an active surface')
    # The charging guard, as the image's own module names itself: known before Android is erased.
    if manifest.get('charger_module_srcversion') != L.GUARD_SRCVERSION:
        raise L.Stop('the charging guard in this image is ' + (manifest.get('charger_module_srcversion') or 'not named in its manifest')
                     + f', not {L.GUARD_SRCVERSION}: make the image again with the current scripts, and write nothing')
    text = ctx.manifest.read_text()
    missing = [f['id'] for f in L.load_fixes() if f['sha256'] not in text]
    if missing:
        raise L.Stop(f'the image predates fleet fix(es) {", ".join(missing)}: rebuild it '
                     '(hardware/sm-t380/image/README.md)')
    if int(manifest.get('image_bytes', '0')) != ctx.userdata_image.stat().st_size:
        raise L.Stop('the image size differs from its manifest')
    facts.update(image_sha256=image, image_bytes=ctx.userdata_image.stat().st_size,
                 host=manifest.get('hostname'))
    return facts


def run(ctx):
    facts = check_images(ctx)
    ctx.say(f'BOOT file: SHA-256 {facts["boot_sha256"]} (the tested file)')
    ctx.say(f'charging guard in the image: {L.GUARD_SRCVERSION}, the tested one')
    ctx.say(f'unit image: SHA-256 {facts["image_sha256"]}, {facts["image_bytes"]:,} bytes, host {facts["host"]}')
    fastboot_none(ctx)
    serial = adb_one(ctx)
    saved = ctx.serial
    if saved and saved != serial:
        raise L.Stop(f'this is not the tablet identified earlier as {ctx.unit}')
    ctx.store.write('serial.txt', serial + '\n')
    ctx.mask.add(serial)
    for part in L.serial_prefixes(serial):ctx.mask.add(part)
    p = {k: shell(ctx, serial, f'getprop {k}') for k in (
        'ro.product.model', 'ro.product.device', 'ro.bootloader', 'ro.build.version.release',
        'ro.boot.verifiedbootstate', 'ro.boot.flash.locked', 'sys.oem_unlock_allowed',
        'ro.boot.warranty_bit', 'ro.revision')}
    model, device = p['ro.product.model'], p['ro.product.device']
    if any(m in (model + device) for m in L.T385_MARKERS):
        raise L.Stop('this is an SM-T385. Nothing here is for it: never its bootloader, tree, image '
                     'or charge profile')
    if model != L.MODEL or device != L.DEVICE:
        raise L.Stop(f'not an SM-T380/gta2swifi: {model}/{device}')
    untested = ctx.config.get('untested_firmware')
    if p['ro.bootloader'] not in (L.FIRMWARE, untested):
        raise L.Stop(f'firmware {p["ro.bootloader"]} is not {L.FIRMWARE}, the one the BOOT file was '
                     'tested on: a separate review is needed')
    if p['ro.bootloader'] != L.FIRMWARE:
        ctx.say(f'NOTE: firmware {untested} is allowed by untested_firmware in the configuration. The BOOT '
                f'file has only ever been started on {L.FIRMWARE}: this tablet may not start afterwards')
    soc = shell(ctx, serial, 'cat /sys/devices/soc0/soc_id')
    if soc != L.SOC_ID:
        raise L.Stop(f'chip id {soc} is not {L.SOC_ID}')
    if p['ro.revision'] not in ('', '5'):
        # Samsung made this model in six board revisions (its firmware has a tree for each). The charging
        # guard starts on revision 5 only, so any other would be a panel that charges unguarded.
        raise L.Stop(f'board revision {p["ro.revision"]} is not 5: the charging guard does not start on it, '
                     'so this tablet must not become a panel. Nothing was written')
    if p['sys.oem_unlock_allowed'] != '1':
        raise L.NeedsHands('OEM unlocking is not on: in Developer options, switch on OEM unlocking, '
                           'then run this phase again')
    table = partitions(shell(ctx, serial, 'ls -l /dev/block/bootdevice/by-name'),
                       shell(ctx, serial, 'cat /proc/partitions'))
    if table.get('BOOT') != (L.BOOT_NUMBER, L.BOOT_KIB):
        raise L.Stop('BOOT is not partition 23 of 32 MiB')
    if table.get('USERDATA', (None,))[0] != L.USERDATA_NUMBER:
        raise L.Stop('USERDATA is not partition 48')
    if len(table) != L.PARTITION_COUNT:
        raise L.Stop(f'{len(table)} named partitions, not {L.PARTITION_COUNT}')
    userdata_bytes = (table['USERDATA'][1] or 0) * 1024
    if userdata_bytes < facts['image_bytes']:
        raise L.Stop('the image is larger than USERDATA')
    battery = shell(ctx, serial, 'dumpsys battery')
    m = re.search(r'level: (\d+)', battery)
    level = int(m.group(1)) if m else 0
    if level < L.MIN_BATTERY:
        raise L.NeedsHands(f'battery {level} %: charge it on Android to {L.MIN_BATTERY} % or more first '
                           '(after the image it will not charge from the Mac)')
    accounts = shell(ctx, serial, 'dumpsys account').count('Account {')
    raw = '\n'.join([f'{k}={v}' for k, v in p.items()] + [f'soc_id={soc}', f'battery_level={level}',
                     f'accounts={accounts}'] + [f'partition.{k}={v[0]} {v[1]}' for k, v in sorted(table.items())])
    ctx.store.write('adb-preflight.txt', raw + '\n')
    ctx.say(f'one {L.MODEL} ({L.DEVICE}) on USB, selected by serial (kept privately)')
    ctx.say(f'firmware {p["ro.bootloader"]}, Android {p["ro.build.version.release"]}, chip {soc}, '
            f'board revision {p["ro.revision"] or "?"}')
    ctx.say(f'verified boot {p["ro.boot.verifiedbootstate"]}, flash lock {p["ro.boot.flash.locked"]}, '
            f'OEM unlock allowed, warranty bit {p["ro.boot.warranty_bit"]}, accounts {accounts}')
    ctx.say(f'partitions: {len(table)} named; BOOT 23 (32 MiB); USERDATA 48 ({userdata_bytes:,} bytes)')
    ctx.say(f'battery {level} %')
    if ctx.args.image_sha256 is None:
        ctx.say('note: --image-sha256 not given; the image hash above is what the write proposal must name')
