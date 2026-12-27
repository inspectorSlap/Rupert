#include <assert.h>
#include <stdio.h>
#include "policy.h"
static struct rs_sample good(unsigned long t) { return (struct rs_sample){.now_ms=t,.pack_dc=250,.gauge_dc=320,.sensors_valid=true,.dcp=true,.vbus_ok=true,.config_ok=true}; }
int main(void) {
 struct rs_policy p={0}; struct rs_sample s=good(0);
 rs_step(&p,&s); assert(!p.enable && p.ceiling_ma==1500);
 s.now_ms=4999;rs_step(&p,&s);assert(!p.enable);
 s.now_ms=5000;rs_step(&p,&s);assert(p.enable);
 s.pack_dc=400;rs_step(&p,&s);assert(!p.enable && p.reason==RS_HOT);
 s=good(6000);s.pack_dc=370;rs_step(&p,&s);assert(!p.enable && p.reason==RS_HOT);
 s=good(7000);rs_step(&p,&s);assert(!p.enable);
 s.now_ms=12000;rs_step(&p,&s);assert(p.enable);
 s.pack_dc=50;rs_step(&p,&s);assert(!p.enable && p.reason==RS_COLD);
 s.pack_dc=99;rs_step(&p,&s);assert(!p.enable);
 s=good(13000);rs_step(&p,&s);assert(!p.enable);
 s.now_ms=18000;rs_step(&p,&s);assert(p.enable);
 s.gauge_dc=400;rs_step(&p,&s);assert(!p.enable && p.reason==RS_HOT);
 s=good(19000);rs_step(&p,&s);s.now_ms=24000;rs_step(&p,&s);assert(p.enable);
 s.sensors_valid=false;rs_step(&p,&s);assert(!p.enable && p.reason==RS_SENSOR);
 s=good(25000);rs_step(&p,&s);s.now_ms=30000;rs_step(&p,&s);assert(p.enable);
 s.aicl=true;rs_step(&p,&s);assert(!p.enable && p.ceiling_ma==1400);
 s=good(31000);rs_step(&p,&s);s.now_ms=36000;rs_step(&p,&s);assert(p.enable && p.ceiling_ma==1400);
 s.voltage_fault=true;rs_step(&p,&s);assert(!p.enable && p.ceiling_ma==100);
 s=good(37000);rs_step(&p,&s);s.now_ms=42000;rs_step(&p,&s);assert(p.ceiling_ma==100);
 s.dcp=false;rs_step(&p,&s);assert(!p.enable && p.ceiling_ma==100);
 s=good(43000);rs_step(&p,&s);assert(!p.enable && p.ceiling_ma==1500);
 s.config_ok=false;rs_step(&p,&s);assert(!p.enable && p.reason==RS_IO);
 s=good(44000);s.pack_dc=901;rs_step(&p,&s);assert(!p.enable);
 s=good(45000);s.pack_dc=-201;rs_step(&p,&s);assert(!p.enable);
 for(int i=0;i<30;i++){s=good(46000+i);s.aicl=true;rs_step(&p,&s);assert(p.ceiling_ma>=100 && !p.enable);} assert(p.ceiling_ma==100);
 p=(struct rs_policy){0};s=good(0);rs_step(&p,&s);s.now_ms=5000;rs_step(&p,&s);assert(p.enable);
 p.ceiling_ma=1200;rs_stop(&p,RS_SUSPEND);assert(!p.enable && !p.stable);
 s=good(10000);rs_step(&p,&s);assert(!p.enable && p.ceiling_ma==1200);
 s.now_ms=15000;rs_step(&p,&s);assert(p.enable && p.ceiling_ma==1200);
 s.now_ms=1;rs_step(&p,&s);assert(!p.enable);
 /* Fast-charge register: the bootloader's 2 A, the chip's 500 mA default after
  * a replug and anything lower pass; anything higher or with upper bits fails. */
 assert(rs_fastchg_ok(0x26) && rs_fastchg_ok(0x08) && rs_fastchg_ok(0x00) && rs_fastchg_ok(0x25));
 assert(!rs_fastchg_ok(0x27) && !rs_fastchg_ok(0x30) && !rs_fastchg_ok(0x3f));
 assert(!rs_fastchg_ok(0x48) && !rs_fastchg_ok(0x88) && !rs_fastchg_ok(0xc0) && !rs_fastchg_ok(0xff));
 assert(!rs_fastchg_ok(0x126) && !rs_fastchg_ok(~0u));
 for(unsigned v=0;v<=0xff;v++)assert(rs_fastchg_ok(v)==(v<=0x26));
 puts("Kernel policy transition tests passed");return 0;
}
