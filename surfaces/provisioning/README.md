# Provisioning: install bundle for an additional tablet

Draft.

**State.** The format, the tools and their tests exist. No bundle exists: every component
in `manifest.example.json` is `missing`, with the reason. Nothing here has run on a tablet,
the gateway or the network.

| File | Runs on | Does |
|---|---|---|
| `manifest.py` | host and tablet | Validates a manifest; verifies a bundle's sizes and SHA-256s. Reads only |
| `select_artifacts.py` | host | Device facts in, "reuse / rebuild / stop" out. Reads two files; no device access |
| `provision.py` | tablet | `preflight`, `first-boot`, `assign`, `report`. Dry-run unless `--apply` |
| `inventory.py`, `build-inputs.json` | host | The build inputs a repeatable install needs, each marked, checked against Git |
| `manifest.example.json`, `facts.example.json` | | The two formats. The facts are invented values |

```
python3 -m unittest discover -s provisioning -p 'test_*.py'    # 61 tests, no device needed
python3 provisioning/inventory.py --check
```

## Bundle layout

```
second-tablet-t380-<version>/
  manifest.json
  bootloader/   lk2nd image for this board              host writes it to BOOT
  base/         system image, nothing unit-specific     host writes it to USERDATA
  runtime/      rupert-surface, session.sh, power.py,   installed from inside Linux
                watchdog.py, status.sh, restore-login.sh,
                units, greetd.toml, its installer
  guard/        charge guard module, device tree,       installed from inside Linux;
                profile                                 absent until qualified for this board
  tools/        provision.py, manifest.py               run on the tablet
```

The tablet receives `manifest.json` with `runtime/`, `guard/` and `tools/`. The bootloader
and base image stay on the deployer's host. `manifest.py verify` on the host requires every
file; on the tablet `provision.py` requires the three on-tablet components and still
checks anything else it finds.

A bundle is identical for every unit of one board revision. It never contains a device id,
token, key, certificate, host name, machine id or Wi-Fi calibration; `manifest.py` refuses a
manifest that lists a file with such a name.

## Manifest format (`rupert-surface-bundle/1`)

```
format            "rupert-surface-bundle/1"
bundle, version   name and version of this bundle
status            draft | candidate | released      nothing accepts a draft
source_revision   full commit id the bundle was built from
target            product_model, codename, arch, soc_ids,
                  board_id [platform, revision], dt_model, dt_compatible
components        bootloader, base, runtime, guard, tools; each:
  state           ready | missing | not-applicable   (missing only in a draft; both need a reason)
  version         component version
  board_specific  true for bootloader, base and guard
  files[]         path, sha256, bytes, role
                  write_target   BOOT or USERDATA; bootloader and base only
                  install_path   where the file lives on the tablet; the report compares it
  requires        runtime: packages {name: version}, backlight (sysfs name)
  covers          bootloader: soc_ids and board_revisions its embedded device trees match
  surfaces        runtime: the surface words it bundles
  profile         guard: the charge profile name in the device tree
```

Rules the validator enforces, each with a test:

- Only `SM-T380` is a supported target. The SM-T385 development tablet has its own
  installers and is never provisioned by this tooling.
- `board_id` and `dt_model` must be concrete before a bundle is cut. They come from the
  device and from the device tree built for it; a draft may leave them null.
- Write targets are `BOOT` and `USERDATA`. `SYSTEM` is refused.
- A guard profile beginning `sm-t385` is refused.
- Paths are relative, without `..`; no file is listed twice; no file may be a link.

## Sequence

Each step names who acts. A refusal at any step is a stop, not something to work around.

| # | Step | Who | Writes |
|---|---|---|---|
| 1 | Read-only identification of the selected unit; write `facts.json` | Operator | nothing |
| 2 | `select_artifacts.py facts.json` | Operator | nothing |
| 3 | Build the rebuilds for this SoC id and board revision; cut the bundle | Builder | host only |
| 4 | `manifest.py verify BUNDLE`; `select_artifacts.py facts.json BUNDLE/manifest.json` | Operator | nothing |
| 5 | Concrete write proposal for this unit: exact files, hashes, partition ids; the owner approves | Operator, owner | nothing |
| 6 | Bootloader to BOOT; read back fastboot identity | Operator | BOOT |
| 7 | Base image to USERDATA; first Linux boot over USB | Operator | USERDATA |
| 8 | Read this unit's Wi-Fi calibration from its own stock SYSTEM, read-only, as on the first tablet | Operator | Linux filesystem |
| 9 | `provision.py preflight BUNDLE` | Operator | nothing |
| 10 | Runtime installer, without starting the appliance session | Operator | Linux filesystem |
| 11 | `provision.py first-boot BUNDLE STAGE --surface WORD`, then again with `--apply` | Operator | identity |
| 12 | Add the tablet's credential to the gateway; delete the request on the tablet | Operator | gateway file |
| 13 | Start the appliance session; `provision.py report BUNDLE` | Operator | nothing |
| 14 | Acceptance checklist below; record; stop | Operator, owner | record |

Steps 6 and 7 are the destructive ones. They need concrete verified targets and the owner's
decision for this unit before either; the first tablet's approvals and waivers do not apply.

## First boot: identity generated on the tablet

`provision.py first-boot` checks everything first and refuses, leaving nothing behind, if:

- the machine is not the board in the manifest (see "Model guard");
- the tablet already has an identity (it is never regenerated);
- a `client.json` or credential request exists that this tool did not write, which means
  it came from an image or another unit;
- the staging directory holds anything but `site.json`, `ca.pem` and optionally
  `authorized_keys`, or holds anything that is one unit's identity or secret;
- `ca.pem` or `authorized_keys` contains a private key;
- the surface is not one lower-case word that the runtime bundles;
- a different CA certificate or an access key is already installed.

With `--apply` it then, in this order:

1. generates new SSH host keys (ed25519 and RSA) beside the live ones;
2. generates a device id (`surface-` and ten random hex digits; not derived from a serial
   number or hardware address) and a token (32 random bytes, 43 characters), in the form
   `gateway/server.py` accepts;
3. writes `/etc/rupert-surface/ca.pem`, and `client.json` owner-only for the session account;
4. writes `/var/lib/rupert-provision/credential-request.json`, root-only;
5. installs the operator's public access key, if staged;
6. swaps the new host keys in and removes every other host key, sets `/etc/hostname` to the
   device id, writes `/etc/rupert-surface/surface`;
7. writes `/etc/rupert-surface/identity.json` last. It holds the device id, time, bundle
   version and surface, and no secret.

A failure before step 6 removes everything written. It prints no identifier and no secret.

**The credential request holds the token in clear**, because the gateway today compares
tokens directly. Carry it to the gateway's private credential file over the wired link and
delete it on the tablet; the report is not complete while it remains. Adding a device
means restarting the gateway, which disconnects the tablets already in use for a moment.

**What first boot does not cover.** The machine id and the login password are properties
of the base image: it must ship with no machine id, no host keys, no access key and a
locked password, and the image validator must check that. Those checks are not written yet.

## Surface assignment

`/etc/rupert-surface/surface` holds one lower-case word. `session.sh` reads it strictly and
passes it to the runtime, which shows its default interface for a word it does not bundle.
The word selects an interface. It grants nothing: what a device may do is decided at the
gateway by its device id.

`provision.py assign BUNDLE --surface WORD [--apply]` changes it on a provisioned tablet and
touches no other file. Today the runtime bundles `legacy` and `bedroom` only.

## Post-install report

`provision.py report BUNDLE` prints JSON and exits 0 only when `complete` is true. It
contains no device id, token, key fingerprint, address or household name, so it can be
attached to a qualification record:

```
bundle, bundle_version, source_revision, bundle_verified
board_matches_bundle, mismatches[]
provisioned, provisioned_by_this_bundle
client_config_owner_only, credential_request_pending
surface, surface_bundled
ssh_host_key_types[], ssh_host_keys_private
hostname_is_device_id, machine_id_present
installed_files_match {install_path: true|false}
complete
```

Service health is not in it; `/opt/rupert-surface/status.sh` already reports that.

## Model guard

Every `provision.py` command verifies the bundle and then requires all of:

- a device tree whose model, compatible string, SoC id and board id equal the manifest's;
- the SoC id the kernel reads from the chip (`/sys/devices/soc0/soc_id`) in the manifest's
  list. The device tree only says what was installed; this is the hardware. If the kernel
  does not expose it, that is a refusal;
- the manifest's architecture, Qt package revisions and backlight name;
- the charge profile in the device tree equal to the bundle's guard, or absent if the
  bundle has none.

A device tree that mentions `SM-T385` or `gta2slte` is refused before anything else.

## Rollback and recovery

| After | State | Way back |
|---|---|---|
| Steps 1 to 5 | Tablet untouched | Nothing to undo |
| Step 6, BOOT written | Android no longer boots. Reported as permanent for the warranty bit | Only by writing this unit's stock BOOT from stock firmware of its exact build. That firmware has to be obtained and verified first; whether to do so is the backup decision in the facts (S7). Without it the path is forward only |
| Step 7, USERDATA written | Android user data gone; bootloader still offers fastboot | Write the base image again. Repeatable |
| Step 8 | Calibration files copied into Linux | Delete them; the stock partition was only read |
| Step 10, runtime installed | Appliance files present, session not started | The runtime installer's own backup and timed rollback, as on the first tablet; `restore-login.sh` |
| Step 11 refused or failed | Nothing written | Fix the cause and run again |
| Step 11 applied | Tablet has its own identity | Not regenerated in place. To start over: remove the device from the gateway's credential file, write the base image again, provision again. The old token is then dead |
| Step 12 | Gateway knows the device | Remove its entry and restart the gateway |
| Wrong surface | | `provision.py assign` |
| Appliance misbehaves later | | `sudo /opt/rupert-surface/restore-login.sh`; SSH and USB networking are untouched |

Never part of recovery: a write to SYSTEM, to any radio, calibration or identity partition,
a partition-table write, or anything copied from the first tablet.

## Acceptance checklist

One pass. Record each result as passed, failed or not done, then stop.

1. Facts collected; `select_artifacts.py` reports `proceed` with the bundle's manifest.
2. `manifest.py verify` passes on the host; hashes match the hand-over.
3. BOOT write reported success; fastboot identifies the expected bootloader.
4. USERDATA write reported success; Linux boots; SSH over USB works.
5. `/sys/devices/soc0/soc_id` reads the SoC id in the facts.
6. Wi-Fi calibration read from this unit's SYSTEM; Wi-Fi associates.
7. `provision.py preflight` passes.
8. `first-boot` dry run lists the plan and changes nothing; `--apply` completes.
9. The new SSH host-key fingerprint differs from the first tablet's.
10. Gateway accepts the new device id; the first tablet reconnects; both hold sessions
    at once under different ids.
11. Credential request deleted; `provision.py report` exits 0.
12. A person sees the assigned surface on the panel and a touch registers.
13. Charging: net charge at idle on the chosen supply, pack temperature stable over ten
    minutes. Recorded as supervised charging without a guard, not as qualified.
14. One reboot: the appliance returns without help and the gateway session resumes.

Not in this pass: endurance, suspend and wake, audio, cameras, guard qualification.

## Supported now, and what is missing

Supported, with tests: the manifest format and verification; the artifact decision; the
model guard; identity, token and host-key generation; surface assignment; the report; the
input inventory.

Missing, in the order they block an install:

1. Device facts (step 1). Everything else depends on the SoC id and board revision.
2. An SM-T380 bootloader that can be inspected and pinned. Not available from source today.
3. A `gta2swifi` device tree and device package for our kernel.
4. A base-image build with nothing unit-specific inside, and validator checks for that.
   The untracked build inputs it needs are listed in `build-inputs.json`.
5. `power.py` and `watchdog.py` taking the model and backlight name from configuration.
6. A runtime installer that takes the model from the manifest, installs no credential, and
   starts the session only after `identity.json` exists.
7. Charge guard for this board, only if the tablet is to charge unattended.

Not in scope here: signed bundles and updates (release hardening), and a gateway
enrollment service.
