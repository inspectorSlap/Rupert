"""Phase 2: the bootloader starts (lk2nd), read-only. About 1 minute; hands: one
restart out of Download mode into the bootloader.

Pass: one fastboot device, its serial a leading part (at least 8 characters) of this unit's Android serial,
product lk2nd-msm8952, USERDATA large enough for the image. Stop if the menu does not appear."""
import t380lib as L

RESTART = ('Restart the tablet into its new bootloader: hold Power and Volume Down until the screen '
           'goes black, RELEASE BOTH at the black screen, then hold Volume Down alone while the logo '
           'shows, until a text menu (lk2nd) appears. About 30 seconds. (Holding both through the '
           'restart brings Download mode back instead; nothing is harmed, try again.) '
           'A Mac may now ask "Allow accessory to connect?": allow it, the tablet is a new device to it')


def fastboot_devices(ctx):
    r = ctx.runner.run(['fastboot', 'devices'], timeout=20)
    return [l.split()[0] for l in r.out.splitlines() if l.strip()]


def getvar(ctx, serial, name):
    r = ctx.runner.run(['fastboot', '-s', serial, 'getvar', name], timeout=20)
    for line in r.out.splitlines():
        if line.startswith(f'{name}:'):
            return line[len(name) + 1:].strip()
    return ''


def one_lk2nd(ctx):
    """The one fastboot device, checked to be this unit's lk2nd. Returns its serial."""
    found = fastboot_devices(ctx)
    if len(found) != 1:
        raise L.Stop(f'need exactly one fastboot device, found {len(found)}')
    serial = found[0]
    if not L.lk2nd_serial_matches(serial, ctx.serial):
        raise L.Stop(f'the fastboot device is not {ctx.unit} (its serial is not a leading part, '
                     f'at least {L.LK2ND_SERIAL_MIN_CHARS} characters, of the one read in phase 0)')
    product = getvar(ctx, serial, 'product')
    if product != L.LK2ND_PRODUCT:
        raise L.Stop(f'fastboot product is {product!r}, not {L.LK2ND_PRODUCT}')
    return serial


def run(ctx):
    if ctx.status(1) != 'done':
        raise L.Stop('phase 1 (BOOT) has not passed for this unit')
    if not fastboot_devices(ctx):
        ctx.operator.hands('lk2nd', RESTART)
        for _ in range(30):
            if fastboot_devices(ctx):
                break
            ctx.runner.sleep(2)
        if not fastboot_devices(ctx):
            raise L.NeedsHands('no bootloader on USB after a minute. If the lk2nd menu is not on the '
                               'screen, STOP and write nothing more: see step 13 of docs/build/3-tablet.md. If it is: allow the accessory '
                               'on the Mac\'s screen if it asks, or unplug the cable and plug it in again, then '
                               'run the same command with --ready lk2nd added')
    serial = one_lk2nd(ctx)
    r = ctx.runner.run(['fastboot', '-s', serial, 'getvar', 'all'], timeout=30)
    ctx.store.write('fastboot-getvar.txt', r.out)
    size = getvar(ctx, serial, 'partition-size:userdata')
    try:
        userdata = int(size, 16)
    except ValueError:
        raise L.Stop('fastboot does not report the USERDATA size') from None
    if userdata < ctx.userdata_image.stat().st_size:
        raise L.Stop('USERDATA is smaller than the image')
    ctx.say(f'lk2nd answers: product {L.LK2ND_PRODUCT}, serial matches this unit, '
            f'USERDATA {userdata:,} bytes, version {getvar(ctx, serial, "version-bootloader") or "?"}')
