/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef RUPERT_SM_T380_POLICY_H
#define RUPERT_SM_T380_POLICY_H
#ifdef __KERNEL__
#include <linux/types.h>
typedef u64 rs_time_t;
#else
#include <stdbool.h>
#include <stdint.h>
typedef uint64_t rs_time_t;
#endif

enum rs_reason { RS_START, RS_SOURCE, RS_SENSOR, RS_HOT, RS_COLD,
 RS_VOLTAGE, RS_AICL, RS_STABILIZING, RS_READY, RS_IO, RS_SUSPEND };
struct rs_sample {
 rs_time_t now_ms;
 int pack_dc, gauge_dc;
 bool sensors_valid, dcp, vbus_ok, voltage_fault, aicl, config_ok;
};
struct rs_policy {
 int ceiling_ma;
 bool attached, hot, cold, stable, enable;
 rs_time_t stable_since;
 enum rs_reason reason;
};
/* SM5703 CHGCNTL2 (0x0f): bits 5:0 are the fast-charge current, 100 mA +
 * N * 50 mA; the stock driver writes bits 7:6 as zero. The boot stage leaves
 * what it chose for the source it found: 0x26 (2 A) seen after a start on a
 * wall charger, 0x07 (450 mA) on a computer's USB port, 0x08 (500 mA) with no
 * charger. Nothing in Linux writes the register. Accept 2 A or any lower
 * setting, never a higher one and never unknown upper bits. */
#define RS_FASTCHG_MASK 0x3fu
#define RS_FASTCHG_MAX 0x26u
static inline bool rs_fastchg_ok(unsigned int reg)
{
 return !(reg & ~RS_FASTCHG_MASK) && (reg & RS_FASTCHG_MASK) <= RS_FASTCHG_MAX;
}
static inline void rs_stop(struct rs_policy *p, enum rs_reason reason)
{
 p->enable = false; p->stable = false; p->reason = reason;
}
static inline void rs_step(struct rs_policy *p, const struct rs_sample *s)
{
 p->enable = false;
 if (!s->dcp) { p->attached = false; p->ceiling_ma = 100; rs_stop(p, RS_SOURCE); return; }
 if (!p->attached) { p->attached = true; p->ceiling_ma = 1500; p->stable = false; }
 if (!s->vbus_ok || s->voltage_fault) { p->ceiling_ma = 100; rs_stop(p, RS_VOLTAGE); return; }
 if (!s->config_ok) { rs_stop(p, RS_IO); return; }
 if (!s->sensors_valid || s->pack_dc < -200 || s->pack_dc > 900 ||
     s->gauge_dc < -200 || s->gauge_dc > 900) { rs_stop(p, RS_SENSOR); return; }
 if (s->pack_dc >= 400 || s->gauge_dc >= 400) p->hot = true;
 if (s->pack_dc <= 50) p->cold = true;
 if (p->hot && s->pack_dc <= 350 && s->gauge_dc <= 350) p->hot = false;
 if (p->cold && s->pack_dc >= 100) p->cold = false;
 if (p->hot) { rs_stop(p, RS_HOT); return; }
 if (p->cold) { rs_stop(p, RS_COLD); return; }
 if (s->aicl) {
  p->ceiling_ma = p->ceiling_ma > 100 ? p->ceiling_ma - 100 : 100;
  rs_stop(p, RS_AICL); return;
 }
 if (!p->stable || s->now_ms < p->stable_since) {
  p->stable = true; p->stable_since = s->now_ms;
 }
 if (s->now_ms - p->stable_since < 5000) { p->reason = RS_STABILIZING; return; }
 p->enable = true; p->reason = RS_READY;
}
#endif
