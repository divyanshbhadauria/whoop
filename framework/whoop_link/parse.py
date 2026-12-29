from __future__ import annotations

import math
import statistics
import time
from datetime import datetime, timezone


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_hr(data: bytes) -> dict | None:
    if not data or len(data) < 2:
        return None
    flags = data[0]
    i = 1
    if flags & 0x01:
        if len(data) < 3:
            return None
        hr = int.from_bytes(data[i : i + 2], "little")
        i += 2
    else:
        hr = data[i]
        i += 1
    if not hr:
        return None
    energy = None
    if flags & 0x08 and i + 1 < len(data):
        energy = int.from_bytes(data[i : i + 2], "little")
        i += 2
    rr_ms = []
    if flags & 0x10:
        while i + 1 < len(data):
            raw = int.from_bytes(data[i : i + 2], "little")
            rr_ms.append(round(raw * 1000 / 1024))
            i += 2
    return {
        "t": time.time(),
        "iso": utc_now(),
        "hr": hr,
        "rr_ms": rr_ms,
        "energy": energy,
        "flags": flags,
        "hex": data.hex(),
    }


def rmssd(rr_ms: list[int]) -> float | None:
    if len(rr_ms) < 2:
        return None
    diffs = [rr_ms[i] - rr_ms[i - 1] for i in range(1, len(rr_ms))]
    return round(math.sqrt(sum(d * d for d in diffs) / len(diffs)), 1)


def summarize(samples: list[dict], battery: int | None = None) -> dict:
    hrs = [s["hr"] for s in samples if s.get("hr")]
    rr = [v for s in samples for v in s.get("rr_ms") or []]
    return {
        "hr": hrs[-1] if hrs else None,
        "hr_min": min(hrs) if hrs else None,
        "hr_max": max(hrs) if hrs else None,
        "hr_avg": round(statistics.mean(hrs), 1) if hrs else None,
        "hrv_rmssd": rmssd(rr),
        "battery": battery,
    }
