#!/usr/bin/env python3
"""Write the build recipe for YOUR OWN tablet image, with the charging guard compiled into the
kernel. File work only.

    prepare.py MODEL TIMEZONE DEST [saved]    MODEL is sm-t380 or sm-t385

The tablets this project runs were built once and corrected afterwards: the charging guard was
compiled by hand against that one kernel, and the panel's packages were added from saved files.
Neither can be repeated by someone starting from nothing, because a module fits only the kernel
it was built with. This writes a copy of hardware/sm-t385/build into DEST in which

  - the kernel package itself compiles the model's charging guard in place of the plain charger
    driver, and carries the model's device tree with the guard's lines;
  - the image is given the panel's own packages (Qt, swayidle, wlopm) while it is made;
  - the time zone is yours.

  - without `saved`, two lines that only the rolling packages of December 2026 needed are gone: the
    kernel is built with the release's own linux-headers instead of a version pinned from Alpine
    3.23, and that extra repository is not used. Nura's v26.12 builds the same kernel (7.1.3-r1)
    that way;
  - without `saved`, the camera library's source is checked by its contents (CAMERA_TAR). Its server
    compresses the same archive differently from one month to the next, so the checksum of the
    download itself stops matching. in-container.sh fetches and unpacks it.

Nothing else differs from hardware/sm-t385/build, which is not changed. The guard's sources are
hardware/MODEL/kernel-charge-guard, unedited: they refuse to run on the other model.

One SM-T380 runs an image made this way since 26 December 2026; no SM-T385 has (docs/build/3-tablet.md).
"""
import hashlib
import re
import shutil
import sys
import tempfile
from pathlib import Path

HARDWARE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARDWARE / 'sm-t380/board'))
import make_linux_dts  # noqa: E402

MODELS = ('sm-t380', 'sm-t385')
PANEL_PACKAGES = ['qt6-qtbase', 'qt6-qtbase-wayland', 'qt6-qtdeclarative', 'qt6-qtsvg', 'qt6-qtwayland',
                  'swayidle', 'wlopm']
KERNEL = 'overlay/kernel'
SOURCES_END = '\t0016-camss-one-csid-per-csiphy.patch\n"\nbuilddir='
MAKEFILE_LINE = '/msm8917-xiaomi-riva.dtb/i dtb-\\$(CONFIG_ARCH_QCOM)\\t+= %s.dtb'


def replace_once(text, old, new, what):
    if text.count(old) != 1:
        raise SystemExit(f'refused: {what} is not as this script knows it')
    return text.replace(old, new)


def guarded_t385_tree(text):
    """The SM-T385 tree with the same guard lines the SM-T380 generator adds, under its own profile."""
    guard = make_linux_dts.GUARD.replace('SM-T380', 'SM-T385').replace('sm-t380-rev05-v1', 'sm-t385-rev05-v1')
    guard = guard.replace('GTA2SWIFI', 'GTA2SLTE')
    if 'sm-t385-rev05-v1' not in guard or 't380' in guard.lower():
        raise SystemExit('refused: the guard block is not as this script knows it')
    if 'muic: ' not in text or 'charge-enable-gpios' in text:
        raise SystemExit('refused: the SM-T385 tree is not as this script knows it')
    return text + guard


def added_files(model, kernel):
    """{name in the kernel package: bytes}: the guard's sources and, for the SM-T380, its tree."""
    guard = HARDWARE / model / 'kernel-charge-guard'
    files = {'rupert-sm5703-charger.c': (guard / 'sm5703-charger.c').read_bytes(),
             f'rupert-{model}-policy.h': (guard / 'policy.h').read_bytes(),
             f'rupert-{model}-thermistor.h': (guard / 'thermistor.h').read_bytes()}
    source = files['rupert-sm5703-charger.c'].decode()
    for name in ('policy', 'thermistor'):
        if f'#include "rupert-{model}-{name}.h"' not in source:
            raise SystemExit(f'refused: the guard does not include rupert-{model}-{name}.h')
    if f'"{model}-rev05-v1"' not in source:
        raise SystemExit('refused: the guard is not this model\'s')
    if model == 'sm-t380':
        with tempfile.TemporaryDirectory() as scratch:
            before = sys.argv
            sys.argv = ['make_linux_dts.py', str(kernel / 'msm8917-samsung-gta2slte.dts'),
                        str(kernel / 'gta2slte_wcnss_pronto.dtsi'), scratch]
            try:
                make_linux_dts.main()
            finally:
                sys.argv = before
            for path in sorted(Path(scratch).iterdir()):
                files[path.name] = path.read_bytes()
    return files


def kernel_recipe(text, model, kernel, added):
    names = sorted(added)
    text = replace_once(text, SOURCES_END, SOURCES_END.replace('"\nbuilddir=', ''.join(f'\t{n}\n' for n in names) + '"\nbuilddir='),
                        'the kernel recipe\'s source list')
    steps = ['', '\t# The charging guard in place of the plain charger driver (hardware/own-build/prepare.py).',
             '\tcp "$srcdir"/rupert-sm5703-charger.c drivers/power/supply/sm5703-charger.c',
             f'\tcp "$srcdir"/rupert-{model}-policy.h "$srcdir"/rupert-{model}-thermistor.h drivers/power/supply/',
             "\tsed -i '/^config CHARGER_SM5703$/,/^config /s/^\\tdepends on I2C$/\\tdepends on I2C \\&\\& IIO \\&\\& EXTCON \\&\\& GPIOLIB/' "
             'drivers/power/supply/Kconfig',
             '\tgrep -q "depends on I2C && IIO && EXTCON && GPIOLIB" drivers/power/supply/Kconfig']
    if model == 'sm-t380':
        steps += ['\tcp "$srcdir"/msm8917-samsung-gta2swifi.dts "$srcdir"/gta2swifi_wcnss_pronto.dtsi arch/arm64/boot/dts/qcom/',
                  '\tsed -i "%s" arch/arm64/boot/dts/qcom/Makefile' % (MAKEFILE_LINE % 'msm8917-samsung-gta2swifi'),
                  '\tgrep -q "msm8917-samsung-gta2swifi.dtb" arch/arm64/boot/dts/qcom/Makefile']
    text = replace_once(text, '\t\t\tarch/arm64/boot/dts/qcom/Makefile\n}\n',
                        '\t\t\tarch/arm64/boot/dts/qcom/Makefile\n' + '\n'.join(steps) + '\n}\n', 'the kernel recipe\'s prepare step')
    # Every file's checksum, for the ones added here and the tree changed here.
    head, sums = text.split('sha512sums="\n')
    lines = []
    for line in sums.rstrip('\n"').splitlines():
        name = line.split('  ', 1)[1]
        path = kernel / name
        lines.append(f'{hashlib.sha512(path.read_bytes()).hexdigest()}  {name}' if path.is_file() else line)
    lines += [f'{hashlib.sha512(added[n]).hexdigest()}  {n}' for n in names]
    return head + 'sha512sums="\n' + '\n'.join(lines) + '\n"\n'


OLD_HEADERS = '\tlinux-headers=6.16.12-r0\n'
OLD_MIRROR = 'pmaports_custom = https://dl-cdn.alpinelinux.org/alpine/v3.23/\n'


# The uncompressed libcamera-v0.7.2 archive: the same in the 2026-12-04 download and in one of 2026-12-24.
CAMERA_TAR = ('940bd4775c0a7be104dd744c2e2205e8e2f4c0e9dbec994c69824ae9ab196e5d'
              'fd76aa33e40f472099c24114ec7dc7ad87bf5d7db0c385c4ca05ca7f3f248c5e')
CAMERA_SOURCE = 'https://gitlab.freedesktop.org/camera/libcamera/-/archive/v$_pkgver/libcamera-v$_pkgver.tar.gz'


def camera_recipe(text):
    text = replace_once(text, 'source="' + CAMERA_SOURCE, 'source="libcamera-v$_pkgver.tar', "the camera library's source")
    lines = [f'{CAMERA_TAR}  libcamera-v0.7.2.tar' if line.endswith('  libcamera-v0.7.2.tar.gz') else line
             for line in text.split('\n')]
    if text.split('\n') == lines:
        raise SystemExit("refused: the camera library's checksum is not as this script knows it")
    return '\n'.join(lines)


def settings(text, timezone):
    found = re.search(r'^extra_packages = (.*)$', text, re.M)
    if not found:
        raise SystemExit('refused: pmbootstrap.cfg has no extra_packages')
    text = text.replace(found.group(0), found.group(0) + ',' + ','.join(PANEL_PACKAGES))
    return re.sub(r'^timezone = .*$', f'timezone = {timezone}', text, flags=re.M)


def prepare(model, timezone, dest, saved=False):
    if model not in MODELS:
        raise SystemExit('refused: the model is sm-t380 or sm-t385')
    if not re.fullmatch(r'[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}', timezone):
        raise SystemExit('refused: the time zone is a name such as Europe/London')
    dest = Path(dest)
    if dest.exists():
        raise SystemExit(f'refused: {dest} exists already')
    shutil.copytree(HARDWARE / 'sm-t385/build', dest, ignore=shutil.ignore_patterns('__pycache__', 'test_*'))
    kernel = dest / KERNEL
    added = added_files(model, kernel)
    if model == 'sm-t385':
        tree = kernel / 'msm8917-samsung-gta2slte.dts'
        tree.write_text(guarded_t385_tree(tree.read_text()))
    for name, data in added.items():
        (kernel / name).write_bytes(data)
    recipe = kernel / 'APKBUILD'
    recipe.write_text(kernel_recipe(recipe.read_text(), model, kernel, added))
    cfg = dest / 'pmbootstrap.cfg'
    cfg.write_text(settings(cfg.read_text(), timezone))
    if not saved:
        recipe.write_text(replace_once(recipe.read_text(), OLD_HEADERS, '\tlinux-headers\n', "the kernel's linux-headers"))
        cfg.write_text(replace_once(cfg.read_text(), OLD_MIRROR, '', 'the extra repository'))
        camera = dest / 'overlay/libcamera/APKBUILD'
        camera.write_text(camera_recipe(camera.read_text()))
        (dest / 'CAMERA_TAR').write_text(CAMERA_TAR + '\n')
    (dest / 'MODEL').write_text(model + '\n')


if __name__ == '__main__':
    if len(sys.argv) not in (4, 5) or sys.argv[4:] not in ([], ['saved']):
        raise SystemExit(__doc__.split('\n\n')[1])
    prepare(*sys.argv[1:4], saved=len(sys.argv) == 5)
    print(f'wrote the {sys.argv[1]} recipe to {sys.argv[3]}')
