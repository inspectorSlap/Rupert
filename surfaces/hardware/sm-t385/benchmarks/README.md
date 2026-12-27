# Bounded graphical-session comparison

Development harness for the qualified SM-T385 with systemd/greetd/Phoc and Python GTK4 already installed. This is a measurement prototype, not the Surface runtime or a toolkit selection.

The baseline is the current Phrog login greeter, not a logged-in Phosh desktop. It captures three /proc memory/PSS samples before a temporary minimal Phoc/GTK session and after restoration. The scene includes a continuously changing progress indicator; GTK frame callbacks are not proof of physical scanout, input latency or power efficiency.

The test uses the existing greeter account, not an unlocked personal desktop. It must terminate the old greeter session before starting the minimal session to avoid retaining desktop services. Configuration is a runtime-only systemd drop-in, sorted after the image's existing override.conf. Verify the effective ExecStart before restarting. The persistent greeter config is untouched.

Stage these files under /var/tmp/rupert-graphical-benchmark on the verified development tablet. Files must be readable by greetd; precreate session.log owned by greetd. Run as root only after checking the exact SM-T385 model and active SSH/USB networking. Arm the independent rescue first:

```
systemd-run --unit=rupert-graphical-rescue-2 --on-active=150s /bin/sh /var/tmp/rupert-graphical-benchmark/restore.sh
systemd-run --unit=rupert-graphical-comparison-2 --property=RuntimeMaxSec=120 /bin/sh /var/tmp/rupert-graphical-benchmark/run-comparison.sh
```

These fixed transient unit names must be unused. Do not overlap runs. The controller restores on exit; the independent timer restores if the controller is killed. For manual recovery run restore.sh. Before declaring completion, verify the runtime override is gone, greetd uses /etc/phrog/greetd-config.toml, only one Phoc owns the display, and SSH/touch/display checks pass. Reject measurements if the minimal app did not run or old desktop services contaminated its samples.

The first attempt used a numeric drop-in name that lost precedence to override.conf and therefore reran Phrog. Its minimal-phase readings are invalid and must not be used for comparison. The corrected run uses zz-rupert-benchmark.conf and verifies ExecStart.

## Longer-settling run

run-settled-comparison.sh waits sixty seconds before each phase sampling, uses the portrait-safe touch scene as scene.py, and restores the login greeter. Arm rupert-graphical-rescue-settled for360s, and run the controller as rupert-graphical-comparison-settled with RuntimeMaxSec=300. Its completion check is authoritative: files from previous phases may remain until overwritten. Never interpret stale after.jsonl while the controller is still active.
