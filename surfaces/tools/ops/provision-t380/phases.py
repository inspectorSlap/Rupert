"""The nine phases, by number. Each module's docstring says how long it takes, what the person does
and what stops it; docs/ops/provision-t380.md has the same in one table."""
import phase0
import phase1
import phase2
import phase3
import phase4
import phase5
import phase6
import phase7
import phase8

PHASE = {0: phase0.run, 1: phase1.run, 2: phase2.run, 3: phase3.run, 4: phase4.run,
         5: phase5.run, 6: phase6.run, 7: phase7.run, 8: phase8.run}
