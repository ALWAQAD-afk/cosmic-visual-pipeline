#!/usr/bin/env python3
"""
Procedural non-musical SFX generator for Cosmic Visual Pipeline.
Generates pure physical/atmospheric sound effects (sub-bass rumble, whooshes,
digital/quantum clicks) synchronized to scenes/cosmic_journey.json.
Zero external dependencies (Python stdlib only).
"""
import argparse
import json
import math
import os
import random
import struct
import wave


def clamp(x, lo=-1.0, hi=1.0):
    return lo if x < lo else (hi if x > hi else x)


def smoothstep(edge0, edge1, x):
    t = clamp((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def generate_sfx(duration: float, out_path: str, sample_rate: int = 48000):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    n_samples = int(duration * sample_rate)
    rng = random.Random(42)

    lp1_l = lp1_r = 0.0
    lp2_l = lp2_r = 0.0
    bp_l = bp_r = 0.0

    clicks = []
    t_cur = 7.6
    while t_cur < 14.9:
        clicks.append((t_cur, 0.14, rng.uniform(-0.6, 0.6)))
        t_cur += rng.uniform(0.06, 0.22)
    t_cur = 24.8
    while t_cur < 31.5:
        clicks.append((t_cur, 0.18, rng.uniform(-0.8, 0.8)))
        t_cur += rng.uniform(0.09, 0.35)

    click_idx = 0
    click_env = 0.0
    click_pan = 0.0
    whooshes = [7.5, 15.0, 24.5]

    frames = bytearray()
    for i in range(n_samples):
        t = i / sample_rate
        n_l = rng.uniform(-1.0, 1.0)
        n_r = rng.uniform(-1.0, 1.0)

        alpha_sub = 0.0045
        lp1_l += alpha_sub * (n_l - lp1_l)
        lp1_r += alpha_sub * (n_r - lp1_r)

        bh_weight = smoothstep(13.5, 16.5, t) * (1.0 - smoothstep(23.5, 25.5, t))
        neb_weight = (1.0 - smoothstep(6.5, 8.5, t)) * 0.35
        rumble_gain = 10.0 * (0.25 + neb_weight + bh_weight * 1.65)
        rumble_l = lp1_l * rumble_gain
        rumble_r = lp1_r * rumble_gain

        whoosh_l = whoosh_r = 0.0
        w_env = 0.0
        for wt in whooshes:
            dist = abs(t - wt)
            if dist < 1.2:
                w_env = max(w_env, math.exp(-(dist * dist) / 0.22))
        if w_env > 0.001:
            alpha_w = 0.02 + 0.14 * w_env
            lp2_l += alpha_w * (n_l - lp2_l)
            lp2_r += alpha_w * (n_r - lp2_r)
            whoosh_l = lp2_l * w_env * 1.4
            whoosh_r = lp2_r * w_env * 1.4

        while click_idx < len(clicks) and t >= clicks[click_idx][0]:
            _, amp, pan = clicks[click_idx]
            click_env = amp
            click_pan = pan
            click_idx += 1

        c_sig = n_l * click_env
        click_env *= 0.94
        bp_l = c_sig * (1.0 - max(0.0, click_pan))
        bp_r = c_sig * (1.0 + min(0.0, click_pan))

        fade_in = smoothstep(0.0, 1.0, t)
        fade_out = 1.0 - smoothstep(duration - 1.5, duration, t)
        master = fade_in * fade_out * 0.85

        out_l = math.tanh((rumble_l + whoosh_l + bp_l) * master)
        out_r = math.tanh((rumble_r + whoosh_r + bp_r) * master)

        s_l = int(clamp(out_l, -0.99, 0.99) * 32767)
        s_r = int(clamp(out_r, -0.99, 0.99) * 32767)
        frames.extend(struct.pack("<hh", s_l, s_r))

    with wave.open(out_path, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))

    print(f"Generated non-musical SFX: {out_path} ({duration:.1f}s @ {sample_rate}Hz)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--scene", default="scenes/cosmic_journey.json")
    parser.add_argument("--out", default="dist/sfx.wav")
    args = parser.parse_args()

    with open(args.scene, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    generate_sfx(float(cfg.get("duration", 32.0)), args.out)
