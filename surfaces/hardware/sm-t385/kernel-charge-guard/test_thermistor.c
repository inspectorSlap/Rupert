#include <assert.h>
#include <stdio.h>
#include "thermistor.h"
int main(void)
{
 int dc, prev = 901;
 for (unsigned int i=0; i<sizeof(rs_adc)/sizeof(rs_adc[0]); i++) {
  assert(rs_temperature(rs_adc[i], &dc)==0);
  assert(dc==900-(int)i*50);
 }
 for (int raw=25997;raw<=41274;raw++) {
  assert(rs_temperature(raw,&dc)==0);
  assert(dc<=prev && dc>=-200 && dc<=900);
  prev=dc;
 }
 assert(rs_temperature(25996,&dc)==-ERANGE);
 assert(rs_temperature(41275,&dc)==-ERANGE);
 assert(rs_temperature(0,&dc)==-ERANGE);
 puts("Kernel thermistor knots, full-range monotonicity and invalid-input tests passed");
 return 0;
}
