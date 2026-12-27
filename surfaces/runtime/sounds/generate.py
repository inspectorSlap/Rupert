"""Generate the doorbell chime the runtime bundles (doorbell-chime.wav).

The doorbell's: two tones, E5 (659.25 Hz) and then C5 (523.25 Hz) starting 0.6 s later, each with
its second and third harmonics at 0.35 and 0.15, decaying exponentially at 3.2 per second; 2 s in
all, peak 0.7 of full scale, 44.1 kHz mono 16-bit.

A message's chime (message-chime.wav, for the messages): three soft rising notes,
G5, C6 and E6, 0.11 s apart, peak 0.4; 0.9 s in all. Quieter, shorter and going up, so it is never
taken for the door.

    python3 generate.py            # standard library only

Output is deterministic: run it again and the WAV is byte-identical.
"""
import math
import struct
import wave
from pathlib import Path

RATE = 44100
HARMONICS = ((1, 1.0), (2, 0.35), (3, 0.15))
ATTACK = 0.005                               # seconds: no click at each strike
RELEASE = 0.05                               # seconds: no click at the end
# file: (seconds, peak, decay per second, ((Hz, start in seconds), ...))
CHIMES = {
    'doorbell-chime.wav': (2.0, 0.7, 3.2, ((659.25, 0.0), (523.25, 0.6))),
    'message-chime.wav': (0.9, 0.4, 7.0, ((783.99, 0.0), (1046.50, 0.11), (1318.51, 0.22))),
}


def samples(seconds, peak, decay, notes):
    n = int(RATE * seconds)
    out = []
    for i in range(n):
        t = i / RATE
        v = 0.0
        for freq, start in notes:
            age = t - start
            if age < 0:
                continue
            envelope = math.exp(-decay * age) * min(1.0, age / ATTACK)
            v += envelope * sum(a * math.sin(2 * math.pi * freq * k * t) for k, a in HARMONICS)
        v *= min(1.0, (seconds - t) / RELEASE)
        out.append(v)
    top = max(abs(v) for v in out)
    return [v * peak / top for v in out]


def main():
    for name, chime in CHIMES.items():
        path = Path(__file__).parent / name
        frames = b''.join(struct.pack('<h', int(round(v * 32767))) for v in samples(*chime))
        with wave.open(str(path), 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(frames)
        print('wrote', path, len(frames) // 2, 'samples')


if __name__ == '__main__':
    main()
