# Samsung adapter and cable baseline

Single operator-authorized SM-T385. Both adapter and cable changed together; this cannot isolate either component. Adapter output label is pending. No charging register settings change.

Stage start.sh, observe.py and restore.sh under /var/tmp/rupert-samsung-power/ and invoke start.sh as root. This distinct run refuses existing evidence, preserves configuration and brightness, arms independent 20-minute restoration and an 18-minute service cap. Normal power daemon handles brightness; watchdog remains enabled.

Two-minute stages at 30% and 100%, sampled every 15 seconds after five seconds settling. Same thermal, heartbeat, external-power, battery-reserve, process and actual-brightness guards as ../always-on/. Three consecutive battery readings below -50 mA abort and restore. Restore is unconditional on service exit. Verify byte-for-byte configuration restoration and service health, then disarm the fallback timer.

High state of charge limits interpretation of positive charge current. These gauge readings are net battery current, not USB input power or maximum adapter capacity. This short comparison does not qualify permanent always-on operation, future UI workloads or the fleet.

The first trial was manually interrupted by the operator unplugging to read the cable. The retained retry/ variant uses /var/tmp/rupert-samsung-retry/ and distinct rupert-samsung-retry units/result directory, preserving the first attempt. Same settings, stages and guards.
