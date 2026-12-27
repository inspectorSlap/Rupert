"""Pure conservative development policy. No I/O and no claim of deployed protection.

Thresholds are qualification bounds, not fleet-wide calibrated battery limits.
An executor must own the hardware, verify readback, and handle its own failure.
"""
from dataclasses import dataclass
import math

@dataclass(frozen=True)
class Sample:
    now: float
    sampled_at: float
    pack_c: float | None
    gauge_c: float | None
    source: str  # dcp, sdp, absent, unknown
    source_generation: int
    input_ma: int
    negotiated_ma: int | None = None
    profile_valid: bool = False
    vbus_ok: bool = False
    aicl: bool = False
    voltage_fault: bool = False
    protection_config_ok: bool = False
    suspended: bool = False

@dataclass(frozen=True)
class Decision:
    charge_enabled: bool
    input_ceiling_ma: int
    reason: str

class Policy:
    def __init__(self):
        self.generation = None
        self.ceiling = 100
        self.hot = False
        self.cold = False
        self.healthy_since = None
        self.last_now = None

    @staticmethod
    def number(x):
        return type(x) in (int,float) and math.isfinite(x)

    def step(self, s):
        def stop(reason, ceiling=100):
            self.healthy_since = None
            self.ceiling = min(self.ceiling,ceiling)
            return Decision(False,self.ceiling,reason)
        if not self.number(s.now) or not self.number(s.sampled_at):return stop('invalid-time')
        if self.last_now is not None and s.now < self.last_now:return stop('clock-regressed')
        self.last_now=s.now
        if type(s.source_generation) is not int or s.source_generation<0:return stop('invalid-source-generation')
        if type(s.input_ma) is not int or not 100<=s.input_ma<=1500:return stop('unexpected-input-setting')
        if s.source_generation!=self.generation:
            self.generation=s.source_generation;self.ceiling=s.input_ma;self.healthy_since=None
        # Never raise a limit that hardware or another qualified owner reduced.
        self.ceiling=min(self.ceiling,s.input_ma)
        if not s.profile_valid:return stop('unqualified-profile')
        if not 0<=s.now-s.sampled_at<=2:return stop('stale-or-future-sensor')
        if not self.number(s.pack_c) or not -20<=s.pack_c<=90:return stop('invalid-pack-sensor')
        if not self.number(s.gauge_c) or not -20<=s.gauge_c<=90:return stop('invalid-gauge-sensor')
        if not s.protection_config_ok:return stop('protection-config-changed')
        if s.suspended:return stop('unmonitored-suspend')
        if s.pack_c>=40 or s.gauge_c>=40:self.hot=True
        if s.pack_c<=5:self.cold=True
        if self.hot and s.pack_c<=35 and s.gauge_c<=35:self.hot=False
        if self.cold and s.pack_c>=10:self.cold=False
        if self.hot:return stop('hot',self.ceiling)
        if self.cold:return stop('cold',self.ceiling)
        if s.voltage_fault or not s.vbus_ok:return stop('source-voltage-fault')
        if s.source=='dcp':budget=1500
        elif s.source=='sdp' and type(s.negotiated_ma) is int and 100<=s.negotiated_ma<=500:budget=s.negotiated_ma
        else:return stop('source-unqualified')
        self.ceiling=min(self.ceiling,budget)
        if s.aicl:
            self.ceiling=max(100,self.ceiling-100)
            return stop('aicl-backoff',self.ceiling)
        if self.healthy_since is None:self.healthy_since=s.now
        if s.now-self.healthy_since<5:return Decision(False,self.ceiling,'stabilizing')
        return Decision(True,self.ceiling,'eligible')
