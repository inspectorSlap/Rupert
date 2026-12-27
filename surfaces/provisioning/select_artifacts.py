#!/usr/bin/env python3
"""From read-only device facts to "reuse", "rebuild" or "stop" for each artifact.

Runs on the build host. It reads two files and prints a decision. It never talks to a
device, a gateway or the network, and it writes nothing.

    python3 select_artifacts.py FACTS.json [MANIFEST.json]

FACTS.json is what the operator collects from the selected tablet (fields in the README, example in
facts.example.json). It must not contain a serial number or any other unit identifier:
those stay in the private deployment record. With a manifest, the tool also checks that
the bundle covers this board.

Exit status: 0 nothing stops the install; 3 at least one stop; 1 the input was refused.

The rule ids (S1.., C1..) are those of the checks below.
"""
import json
import sys
from pathlib import Path

import manifest as bundle_manifest

FORMAT = 'rupert-surface-facts/1'
MODEL = 'SM-T380'
CODENAME = 'gta2swifi'
SOC_ID = 307              # APQ8017; upstream claim, see the release document
T385_SOC_IDS = (303, 308, 309)   # what the SM-T385 bootloader's embedded device trees cover
MIN_BATTERY_PERCENT = 50
BATTERY_C = (10.0, 40.0)
IDENTIFIER_KEYS = {'serial', 'serialno', 'serial_number', 'imei', 'meid', 'mac', 'wifi_mac',
                   'bt_mac', 'bluetooth_mac', 'android_id', 'device_id', 'token', 'hostname',
                   'ssid', 'ip', 'ip_address'}


class FactsError(ValueError):
    pass


def _identifiers(node, trail=''):
    if isinstance(node, dict):
        for key, value in node.items():
            if str(key).lower() in IDENTIFIER_KEYS:
                yield f'{trail}{key}'
            yield from _identifiers(value, f'{trail}{key}.')
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from _identifiers(value, f'{trail}{index}.')


def load_facts(path):
    path = Path(path)
    if not path.is_file() or path.stat().st_size > 262144:
        raise FactsError(f'{path}: not a readable facts file')
    try:
        facts = json.loads(path.read_text(encoding='utf-8'))
    except (ValueError, UnicodeDecodeError) as error:
        raise FactsError(f'{path}: {error}') from None
    return check_facts(facts)


def check_facts(facts):
    if not isinstance(facts, dict) or facts.get('format') != FORMAT:
        raise FactsError(f'facts format must be {FORMAT}')
    found = sorted(_identifiers(facts))
    if found:
        raise FactsError('unit identifiers do not belong in a facts file: ' + ', '.join(found))
    for section in ('android', 'download_mode', 'battery', 'storage', 'operator'):
        if section in facts and not isinstance(facts[section], dict):
            raise FactsError(f'{section} must be an object')
    return facts


def _get(facts, section, key):
    return facts.get(section, {}).get(key)


def _is_int(value):
    return type(value) is int


def stops(facts):
    """Every reason not to select or install anything. Unknown counts as a stop."""
    out = []

    def stop(rule, text):
        out.append((rule, text))

    android_model = _get(facts, 'android', 'product_model')
    download_model = _get(facts, 'download_mode', 'model')
    if android_model is None or download_model is None:
        stop('S1', 'model not read on both transports (Android property and Download mode)')
    elif android_model != MODEL or download_model != MODEL:
        stop('S1', f'not an {MODEL}: Android reports {android_model!r}, Download mode {download_model!r}')
    device = _get(facts, 'android', 'product_device')
    if device is not None and device != CODENAME:
        stop('S1', f'device name is {device!r}, expected {CODENAME!r}')

    soc = _get(facts, 'android', 'soc_id')
    if not _is_int(soc):
        stop('S2', 'SoC id not read')
    elif soc in T385_SOC_IDS:
        stop('S2', f'SoC id {soc} is what the SM-T385 artifacts cover, on a unit reporting {MODEL}: '
                   'the upstream claim about this model is wrong for this unit; select nothing')
    elif soc != SOC_ID:
        stop('S2', f'SoC id {soc} is covered by no artifact set')

    revision = _get(facts, 'android', 'hardware_revision')
    if not _is_int(revision) or not 0 <= revision <= 255:
        stop('S3', 'board revision not read')

    percent = _get(facts, 'battery', 'percent')
    temperature = _get(facts, 'battery', 'temperature_c')
    health = _get(facts, 'battery', 'health')
    if not _is_int(percent) or percent < MIN_BATTERY_PERCENT:
        stop('S4', f'battery below {MIN_BATTERY_PERCENT}% or not read')
    if not isinstance(temperature, (int, float)) or isinstance(temperature, bool) \
            or not BATTERY_C[0] <= temperature <= BATTERY_C[1]:
        stop('S4', f'battery temperature outside {BATTERY_C[0]:g} to {BATTERY_C[1]:g} C or not read')
    if health != 'good':
        stop('S4', 'battery health not reported good')

    if _get(facts, 'operator', 'oem_unlock_enabled') is not True \
            or _get(facts, 'android', 'oem_unlock_allowed') is not True:
        stop('S5', 'OEM unlocking is not both enabled by the operator and reported allowed by the tablet')
    if _get(facts, 'operator', 'frp_clear') is not True:
        stop('S6', 'no account or factory-reset protection: not confirmed by the operator for this unit')
    if _get(facts, 'operator', 'backup_decision') not in ('waived', 'completed'):
        stop('S7', 'no backup and stock-firmware decision recorded for this unit '
                   '(the first tablet\'s waiver is not inherited)')
    if _get(facts, 'operator', 'knox_trip_acknowledged') is not True:
        stop('S7', 'the permanent warranty-bit change is not acknowledged for this unit')

    pre_eol = _get(facts, 'storage', 'pre_eol')
    life = [_get(facts, 'storage', 'life_a'), _get(facts, 'storage', 'life_b')]
    if (_is_int(pre_eol) and pre_eol >= 2) or any(_is_int(v) and v >= 0x0a for v in life):
        stop('S8', 'eMMC reports heavy wear')

    pit = _get(facts, 'download_mode', 'pit')
    if not isinstance(pit, dict):
        stop('S9', 'partition table not read in Download mode')
    else:
        for name in ('BOOT', 'USERDATA'):
            entry = pit.get(name)
            if not isinstance(entry, dict) or not _is_int(entry.get('id')):
                stop('S9', f'{name} not found in the partition table')
        boot = pit.get('BOOT')
        if isinstance(boot, dict) and not (_is_int(boot.get('bytes')) and boot['bytes'] > 0):
            stop('S9', 'BOOT size not read')
    return out


def unknowns(facts):
    """Facts that are missing but do not by themselves stop anything."""
    out = []
    if _get(facts, 'storage', 'pre_eol') is None:
        out.append('eMMC wear not read')
    if _get(facts, 'android', 'bootloader') is None:
        out.append('stock bootloader version not read: the upstream boot chain was developed on another firmware')
    if _get(facts, 'android', 'warranty_bit') is None:
        out.append('warranty bit not read')
    if _get(facts, 'operator', 'surface') is None:
        out.append('no surface chosen for this tablet')
    return out


# rule id, artifact, decision, reason. Fixed for an SM-T380 that passed every stop: the
# facts decide whether we get here, the upstream differences decide the rest.
COMPONENT_DECISIONS = (
    ('C1', 'bootloader (lk2nd in BOOT)', 'rebuild',
     'the SM-T385 image embeds device trees for SoC ids 303/308/309 only; this board is 307'),
    ('C2', 'kernel image and modules', 'reuse',
     'same SoC family and, per upstream, the same panel, touch and power chips; unproven until first boot'),
    ('C3', 'device tree (DTB)', 'rebuild',
     'SoC id, board revision, boot splash region and the absent modem differ'),
    ('C4', 'base system image', 'rebuild',
     'the existing image holds the first tablet\'s login, access key and host name; never cloned'),
    ('C5', 'Wi-Fi firmware and calibration', 'rebuild',
     'read from this unit\'s own stock SYSTEM partition; never copied from another unit'),
    ('C6', 'charge guard module and profile', 'rebuild',
     'locked to the SM-T385 revision 05 board; refuses to load anywhere else'),
    ('C7', 'battery thermistor table and ADC channel', 'rebuild',
     'pinned from the SM-T385 vendor tree; not established for this board'),
    ('C8', 'runtime binary (rupert-surface)', 'reuse',
     'no board code; needs the same architecture and Qt package revisions on the target'),
    ('C9', 'power daemon and watchdog', 'rebuild',
     'both name the SM-T385 device-tree model or a fixed backlight path'),
    ('C10', 'session, status and login-restore scripts, units', 'reuse', 'no board code'),
    ('C11', 'component installers', 'rebuild', 'each hard-codes the SM-T385 device-tree model'),
    ('C12', 'gateway client and CA certificate', 'reuse',
     'protocol is board independent; the credential is generated on the device'),
)


def coverage(facts, manifest):
    """Reasons the supplied bundle does not fit this board."""
    out = []
    soc = _get(facts, 'android', 'soc_id')
    revision = _get(facts, 'android', 'hardware_revision')
    target = manifest['target']
    if target['product_model'] != _get(facts, 'android', 'product_model'):
        out.append('bundle targets another model')
    if soc not in target['soc_ids']:
        out.append('bundle target does not list this SoC id')
    if target['board_id'][1] != revision:
        out.append(f'bundle was cut for board revision {target["board_id"][1]}, this unit is {revision}')
    boot = manifest['components']['bootloader']
    if boot['state'] == 'ready':
        if soc not in boot['covers']['soc_ids'] or revision not in boot['covers']['board_revisions']:
            out.append('bootloader embeds no device tree for this SoC id and board revision')
        pit = _get(facts, 'download_mode', 'pit') or {}
        size = (pit.get('BOOT') or {}).get('bytes')
        for entry in boot['files']:
            if entry.get('write_target') == 'BOOT' and (not _is_int(size) or entry['bytes'] > size):
                out.append(f'{entry["path"]} does not fit the BOOT partition')
    surface = _get(facts, 'operator', 'surface')
    runtime = manifest['components']['runtime']
    if surface is not None and runtime['state'] == 'ready' and surface not in runtime['surfaces']:
        out.append(f'runtime does not bundle the chosen surface {surface!r}')
    return out


def decide(facts, manifest=None):
    facts = check_facts(facts)
    found = stops(facts)
    result = {'stops': [{'rule': r, 'reason': t} for r, t in found], 'unknown': unknowns(facts),
              'components': [], 'bundle': None}
    if not found:
        result['components'] = [{'rule': r, 'artifact': a, 'decision': d, 'reason': t}
                                for r, a, d, t in COMPONENT_DECISIONS]
        if manifest is not None:
            gaps = coverage(facts, manifest)
            result['bundle'] = {'covers_this_board': not gaps, 'gaps': gaps}
            result['stops'] += [{'rule': 'B1', 'reason': gap} for gap in gaps]
    result['overall'] = 'stop' if result['stops'] else 'proceed'
    return result


def main(argv):
    if len(argv) not in (2, 3):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        facts = load_facts(argv[1])
        manifest = bundle_manifest.load(argv[2]) if len(argv) == 3 else None
        result = decide(facts, manifest)
    except (FactsError, bundle_manifest.ManifestError) as error:
        print(f'refused: {error}', file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 3 if result['overall'] == 'stop' else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
