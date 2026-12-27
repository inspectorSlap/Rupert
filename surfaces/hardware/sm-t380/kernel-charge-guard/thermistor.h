/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef RUPERT_THERMISTOR_H
#define RUPERT_THERMISTOR_H
#ifdef __KERNEL__
#include <linux/errno.h>
#else
#include <errno.h>
#endif
static const int rs_adc[] = {25997,26202,26447,26754,27105,27521,28034,28605,29263,30006,30815,31787,32743,33767,34866,35927,36974,37921,38815,39570,40255,40822,41274};

/* Pinned Samsung table, 90C to -20C in 5C steps. Samsung's stock trees give the
 * same 23 values for GTA2SLTE (SM-T385) and GTA2SWIFI (SM-T380) revision 05.
 * Reject open/short/out-of-table input; never clamp to a safe temperature.
 */
static int rs_temperature(int raw, int *dc)
{
 unsigned int i;
 if (raw < rs_adc[0] || raw > rs_adc[(sizeof(rs_adc)/sizeof(rs_adc[0]))-1])
  return -ERANGE;
 for (i = 1; i < (sizeof(rs_adc)/sizeof(rs_adc[0])); i++) {
  if (raw <= rs_adc[i]) {
   *dc = 900 - (i-1)*50 - (raw-rs_adc[i-1])*50/(rs_adc[i]-rs_adc[i-1]);
   return 0;
  }
 }
 return -ERANGE;
}

#endif
