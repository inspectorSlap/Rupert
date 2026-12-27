#!/usr/bin/env python3
"""The thermistor table in thermistor.h against Samsung's own SM-T380 data.

The two lists below were read from the stock device tree of SM-T380 unit A
("Samsung GTA2SWIFI PROJECT Rev05", battery node, battery,temp_table_adc and
battery,temp_table_data). The same tree names GPIO 0x81 (129) as
battery,chg_gpio_en and battery,mux_channel 4, the PMIC input the guard reads
as ADC channel 0x13. This checks what the guard was built with, not the board.
"""
import re
from pathlib import Path

STOCK_ADC = """0x658d 0x665a 0x674f 0x6882 0x69e1 0x6b81 0x6d82 0x6fbd 0x724f 0x7536 0x785f
 0x7c2b 0x7fe7 0x83e7 0x8832 0x8c57 0x906e 0x9421 0x979f 0x9a92 0x9d3f 0x9f76 0xa13a"""
STOCK_DECIC = """0x384 0x352 0x320 0x2ee 0x2bc 0x28a 0x258 0x226 0x1f4 0x1c2 0x190 0x15e 0x12c 0xfa
 0xc8 0x96 0x64 0x32 0x00 0xffffffce 0xffffff9c 0xffffff6a 0xffffff38"""

adc = [int(v, 16) for v in STOCK_ADC.split()]
decic = [int(v, 16) - (1 << 32 if int(v, 16) >> 31 else 0) for v in STOCK_DECIC.split()]
text = (Path(__file__).resolve().parent / "thermistor.h").read_text()
built = [int(v) for v in re.search(r"rs_adc\[\] = \{([0-9,]+)\}", text).group(1).split(",")]
assert len(adc) == len(decic) == 23
assert built == adc, "thermistor.h does not carry the SM-T380 stock table"
assert decic == [900 - 50 * i for i in range(23)], "stock temperatures are not 90C..-20C in 5C steps"
assert adc == sorted(adc) and len(set(adc)) == 23
print("thermistor.h carries the 23 SM-T380 stock points, 90.0C to -20.0C")
