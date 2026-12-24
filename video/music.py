"""The demo video's soundtrack, synthesised from scratch (no samples), at 120 BPM.

One bar is 2 seconds, so every scene in index.html starts on a bar line.
Run: python music.py out.wav   (needs numpy)
"""
import sys
import wave

import numpy as np

SR = 48_000
LENGTH = 66.0
N = int(SR * LENGTH)
rng = np.random.default_rng(7)
dry = np.zeros((N, 2))
wet = np.zeros((N, 2))  # goes through the reverb
duck = np.ones(N)  # sidechain: the kick pushes pads and bass down


def note(name):
    names = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
    return 440.0 * 2 ** ((names[name[0]] + 12 * (int(name[-1]) + 1) - 69) / 12)


def lowpass(x, cutoff):
    """FFT low-pass with a soft slope. Fine for whole one-shot sounds."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(np.fft.rfft(x) / np.sqrt(1 + (f / cutoff) ** 6), len(x))


def highpass(x, cutoff):
    return x - lowpass(x, cutoff)


def put(sound, at, gain=1.0, pan=0.0, send=0.0):
    i = int(at * SR)
    if i >= N:
        return
    sound = sound[: N - i]
    left, right = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    stereo = np.stack([sound * left, sound * right], axis=1) * gain * 1.2
    dry[i : i + len(sound)] += stereo
    wet[i : i + len(sound)] += stereo * send


def t_of(seconds):
    return np.arange(int(seconds * SR)) / SR


def kick(at, gain=0.95, duck_it=True):
    t = t_of(0.42)
    f = 46 + 120 * np.exp(-t * 34)
    s = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 8.5)
    s += 0.25 * highpass(rng.standard_normal(len(t)), 2500) * np.exp(-t * 180)
    put(np.tanh(s * 1.5), at, gain * 0.75)
    if duck_it:
        i = int(at * SR)
        d = 1 - 0.62 * np.exp(-t_of(0.36) * 9)
        d = d[: N - i]
        duck[i : i + len(d)] = np.minimum(duck[i : i + len(d)], d)


def clap(at, gain=0.42):
    t = t_of(0.3)
    env = np.exp(-t * 20)
    for k in (0.0, 0.011, 0.023):
        env += 0.7 * np.where(t >= k, np.exp(-(t - k) * 130), 0)
    put(lowpass(highpass(rng.standard_normal(len(t)), 900), 7500) * env * 0.4, at, gain, send=0.35)


def hat(at, gain=0.13, length=0.05, pan=0.25):
    t = t_of(length * 4)
    put(highpass(rng.standard_normal(len(t)), 8000) * np.exp(-t / length * 2.4), at, gain, pan)


def pluck(freq, at, gain=0.2, pan=0.0, decay=6.0, send=0.5):
    """A soft mallet: a few partials that die at different speeds."""
    t = t_of(1.1)
    s = sum(a * np.sin(2 * np.pi * freq * m * t) * np.exp(-t * decay * d) for m, a, d in [(1, 1, 1), (2, 0.35, 1.7), (3.99, 0.22, 3.4), (6.0, 0.06, 6)])
    s *= np.minimum(1, t / 0.003)
    put(s, at, gain, pan, send)


def pad(freqs, at, length, gain=0.07, cutoff=1400):
    t = t_of(length + 0.6)
    env = np.minimum(1, t / 0.35) * np.minimum(1, np.maximum(0, (length + 0.6 - t) / 0.6))
    for i, f in enumerate(freqs):
        for detune, pan in ((-0.0035, -0.7), (0.0035, 0.7)):
            phase = rng.random()
            saw = 2 * (((f * (1 + detune)) * t + phase) % 1) - 1
            pads.append((lowpass(saw, cutoff) * env * gain, at, pan * (0.4 + 0.2 * i)))


def bass(freq, at, length, gain=0.3):
    t = t_of(length)
    s = np.sin(2 * np.pi * freq * t) + 0.35 * np.tanh(3 * np.sin(2 * np.pi * freq * t)) + 0.15 * np.sin(4 * np.pi * freq * t)
    s *= np.minimum(1, t / 0.006) * np.minimum(1, (length - t) / 0.03)
    pads.append((s, at, 0.0) if gain == 1 else (s * gain, at, 0.0))


def whoosh(at, length=0.6, gain=0.22, up=True):
    """Filtered noise that swells into `at`."""
    t = t_of(length)
    x = t / length
    n = rng.standard_normal(len(t))
    low, high = lowpass(n, 700), highpass(lowpass(n, 6000), 900)
    mix = low * (1 - x) + high * x if up else high * (1 - x) + low * x
    put(mix * (x**2.2 if up else (1 - x) ** 2) * 0.6, at - length if up else at, gain, send=0.4)


def impact(at, gain=0.8):
    t = t_of(2.4)
    boom = np.sin(2 * np.pi * np.cumsum(34 + 60 * np.exp(-t * 9)) / SR) * np.exp(-t * 2.4)
    crash = highpass(rng.standard_normal(len(t)), 3000) * np.exp(-t * 3.2) * 0.12
    put(np.tanh(boom * 1.4) + crash, at, gain * 0.8, send=0.5)


pads = []
CHORDS = [  # A minor, warm: Am9, Fmaj7, C, G
    ("A1", ["A3", "C4", "E4", "B4"]),
    ("F1", ["F3", "A3", "C4", "E4"]),
    ("C2", ["G3", "C4", "E4", "G4"]),
    ("G1", ["G3", "B3", "D4", "A4"]),
]
ARP = [0, 2, 1, 3, 2, 1, 3, 2]


def chord(bar):
    root, notes = CHORDS[bar % 4]
    return note(root), [note(x) for x in notes]


def groove(first, last, full=True):
    """Bars [first, last): the main beat."""
    for bar in range(first, last):
        at = bar * 2.0
        root, notes = chord(bar - first)
        pad(notes, at, 2.0, 0.05, 1900 if full else 1100)
        for beat in range(4):
            b = at + beat * 0.5
            kick(b)
            hat(b + 0.25, 0.2, 0.07)
            if full:
                hat(b + 0.125, 0.07, 0.03, -0.3)
                hat(b + 0.375, 0.07, 0.03, -0.3)
            if beat % 2:
                clap(b)
        for off, length in ((0.0, 0.3), (0.375, 0.12), (0.75, 0.2), (1.25, 0.2), (1.5, 0.12), (1.75, 0.2)):
            bass(root * 2, at + off, length, 0.26)
        for i in range(8):
            pluck(notes[ARP[i]] * 2, at + i * 0.25, 0.12 if i % 2 else 0.17, 0.5 if i % 2 else -0.5)


# 0-6 s, bars 0-2: four names, one hit each, then the claim.
for i in range(4):
    kick(i * 1.0, 1.0)
    clap(i * 1.0, 0.3)
    kick(i * 1.0 + 0.75, 0.5)
    root, notes = chord(i)
    for j, f in enumerate(notes):
        pluck(f * 2, i * 1.0 + j * 0.03, 0.17, -0.6 + 0.4 * j, 4)
    bass(root * 2, i * 1.0, 0.7, 0.28)
impact(0.0, 0.5)
pad(chord(1)[1], 4.0, 2.0, 0.06)
impact(4.0, 0.45)
for i in range(8):
    hat(4 + i * 0.25, 0.05 + i * 0.012)
whoosh(6.0)

# 6-12 s, bars 3-5: how a circle works. Light, on its toes.
for bar in range(3, 6):
    root, notes = chord(bar - 3)
    pad(notes, bar * 2.0, 2.0, 0.045, 1000)
    bass(root * 2, bar * 2.0, 0.9, 0.24)
    bass(root * 2, bar * 2.0 + 1.0, 0.7, 0.2)
    for i in range(8):
        pluck(notes[ARP[i]] * 2, bar * 2.0 + i * 0.25, 0.16, -0.5 + (i % 3) * 0.5)
    for beat in range(4):
        kick(bar * 2.0 + beat * 0.5, 0.6)
        hat(bar * 2.0 + beat * 0.5 + 0.25, 0.12)
for at in (7.0, 9.0):  # coins drop into the pot, the pot lands on a seat
    for i in range(6):
        pluck(note("E6") * (1 + 0.06 * i), at + 0.45 + i * 0.05, 0.06, -0.6 + i * 0.24, 14)
    pluck(note("A5"), at + 1.5, 0.2, 0, 4)
    pluck(note("E6"), at + 1.56, 0.16, 0, 4)

# 12-18 s, bars 6-8: someone walks off with the pot. The beat falls away.
whoosh(13.5, 0.5, 0.25)
impact(13.5, 0.95)
t = t_of(4.4)
drone = sum(np.sin(2 * np.pi * f * t) for f in (55, 58.27, 82.4)) / 3 * np.minimum(1, t / 0.4) * np.minimum(1, (4.4 - t) / 0.5)
put(drone, 13.4, 0.22, send=0.3)
root, notes = chord(0)
pad(notes, 12.0, 1.4, 0.05, 900)
kick(12.0, 0.7)
kick(12.5, 0.7)
kick(13.0, 0.7)
for i, at in enumerate((14.5, 15.0, 15.5, 16.0)):  # a slowing heartbeat
    kick(at, 0.5 - i * 0.06, False)
pluck(note("C5"), 15.0, 0.16, -0.3, 3, 0.9)
pluck(note("B4"), 16.0, 0.16, 0.3, 3, 0.9)
whoosh(17.85, 1.7, 0.6)
for i in range(12):
    clap(16.75 + i * 0.09, 0.03 + i * 0.013)

# 18-36 s, bars 9-17: Turn arrives.
impact(18.0, 1.0)
groove(9, 18)
for at in (22, 30, 36, 46, 52, 58):
    whoosh(at, 0.5, 0.26)
    impact(at, 0.4)

# 36-41 s: the arithmetic, half-time, so the numbers can be read.
for bar in (18, 19):
    root, notes = chord(bar - 18)
    pad(notes, bar * 2.0, 2.0, 0.055, 1000)
    kick(bar * 2.0, 0.8)
    clap(bar * 2.0 + 1.0, 0.35)
    bass(root * 2, bar * 2.0, 1.2, 0.26)
    for i in range(8):
        hat(bar * 2.0 + i * 0.25, 0.06)
        pluck(notes[ARP[i]], bar * 2.0 + i * 0.25, 0.11, 0.4 * (-1) ** i)
for i, at in enumerate((38.0, 38.5, 39.0)):  # deposit, held back, paid now
    pluck([note("C5"), note("E5"), note("G5")][i], at, 0.26, 0, 3.5)
whoosh(40.0, 0.7, 0.3)
impact(40.0, 0.6)
for f in ("C5", "E5", "G5", "C6"):  # 40 = 40
    pluck(note(f), 40.0, 0.17, 0, 2.5, 0.8)
groove(20, 23)

# 46-52 s, bars 23-25: auto-pay on a leash. One tick, three refusals.
groove(23, 26, False)
pluck(note("E6"), 47.5, 0.2, 0.2, 5)
pluck(note("A6"), 47.58, 0.16, 0.2, 5)
for at in (48.0, 48.5, 49.0):
    pluck(note("E3"), at, 0.34, 0.2, 9)
    pluck(note("F3"), at, 0.22, 0.2, 9)

# 52-58 s, bars 26-28: the proof.
groove(26, 29)

# 58-66 s, bars 29-32: your turn, then let it ring.
groove(29, 31)
root, notes = CHORDS[2]
impact(62.0, 0.6)
pad([note(x) for x in notes], 62.0, 3.0, 0.07, 1500)
bass(note(root) * 2, 62.0, 2.5, 0.24)
for i, f in enumerate(("C5", "E5", "G5", "B5", "E6")):
    pluck(note(f), 62.0 + i * 0.125, 0.18, -0.5 + i * 0.25, 2, 0.9)

for sound, at, pan in pads:
    i = int(at * SR)
    if i < N:
        put(sound[: N - i] * duck[i : i + len(sound[: N - i])], at, 1.0, pan, 0.25)

# Reverb: two seconds of decaying noise, a different one for each ear.
size = 1 << int(np.ceil(np.log2(N + 2 * SR)))
t = t_of(2.0)
for ch in range(2):
    ir = lowpass(rng.standard_normal(len(t)), 5000) * np.exp(-t * 3.4)
    ir /= np.sqrt(np.sum(ir**2))
    dry[:, ch] += 0.32 * np.fft.irfft(np.fft.rfft(wet[:, ch], size) * np.fft.rfft(ir, size), size)[:N]

mix = np.tanh(dry * 0.95)
mix *= np.minimum(1, (LENGTH - np.arange(N) / SR) / 1.6)[:, None]
mix *= 0.89 / np.max(np.abs(mix))
with wave.open(sys.argv[1], "wb") as out:
    out.setnchannels(2)
    out.setsampwidth(2)
    out.setframerate(SR)
    out.writeframes((mix * 32767).astype("<i2").tobytes())
