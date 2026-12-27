"""Diagnostic stock-table interpolation. Not a charge-control implementation."""
import json
from pathlib import Path
TABLE=json.loads(Path(__file__).with_name('stock-calibration.json').read_text())
def candidate_temperature_dc(raw):
    if type(raw) is not int:raise ValueError('raw ADC must be an integer')
    xs,ys=TABLE['raw_adc'],TABLE['temperature_decic']
    if not xs[0]<=raw<=xs[-1]:raise ValueError('outside stock table; do not clamp a possible sensor fault')
    for i in range(1,len(xs)):
        if raw<=xs[i]:
            return ys[i-1]+int((ys[i]-ys[i-1])*(raw-xs[i-1])/(xs[i]-xs[i-1]))
    raise ValueError('unreachable table interval')
