#!/usr/bin/env python3
"""Collect live WHOOP 5 standard-GATT data for the local dashboard.

Reads Device Information, battery, and Heart Rate Measurement (0x2A37).
Does not send destructive vendor commands. Pairing is attempted only with --pair.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import statistics
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner

HR_MEAS = "00002a37-0000-1000-8000-00805f9b34fb"
BATTERY = "00002a19-0000-1000-8000-00805f9b34fb"
DIS = {
    "manufacturer": "00002a29-0000-1000-8000-00805f9b34fb",
    "model": "00002a24-0000-1000-8000-00805f9b34fb",
    "serial": "00002a25-0000-1000-8000-00805f9b34fb",
    "firmware": "00002a26-0000-1000-8000-00805f9b34fb",
    "hardware": "00002a27-0000-1000-8000-00805f9b34fb",
}
WHOOP_SERVICE = "fd4b0001-cce1-4033-93ce-002d5875f58a"
ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = ROOT / "docs" / "data" / "live.json"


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


def summarize(samples: list[dict]) -> dict:
    hrs = [s["hr"] for s in samples if s.get("hr")]
    rr = [v for s in samples for v in s.get("rr_ms") or []]
    return {
        "hr": hrs[-1] if hrs else None,
        "hr_min": min(hrs) if hrs else None,
        "hr_max": max(hrs) if hrs else None,
        "hr_avg": round(statistics.mean(hrs), 1) if hrs else None,
        "hrv_rmssd": rmssd(rr),
        "battery": None,
    }


async def find_whoop(address: str | None, timeout: float):
    if address:
        device = await BleakScanner.find_device_by_address(address, timeout=timeout)
        if device:
            return device
    devices = await BleakScanner.discover(timeout=timeout)
    for device in devices:
        name = (device.name or "").upper()
        uuids = [u.lower() for u in (device.metadata.get("uuids") or [])]
        if "WHOOP" in name or WHOOP_SERVICE in uuids:
            return device
    return None


async def collect(args: argparse.Namespace) -> dict:
    device = await find_whoop(args.address, args.scan_timeout)
    if not device:
        raise SystemExit("WHOOP strap not found. Wake it and keep it nearby.")

    samples: list[dict] = []
    payload = {
        "source": "linux-ble-collector",
        "captured_at": utc_now(),
        "device": {
            "name": device.name,
            "address": device.address,
            "rssi": getattr(device, "rssi", None),
        },
        "link": {"connected": False, "paired": False, "bonded": False, "notes": []},
        "samples": samples,
        "metrics": {},
    }

    def on_hr(_sender, data: bytearray):
        sample = parse_hr(bytes(data))
        if not sample:
            return
        samples.append(sample)
        print(f"HR {sample['hr']} bpm  rr={sample['rr_ms']}")

    async with BleakClient(device, timeout=20.0) as client:
        payload["link"]["connected"] = client.is_connected
        if args.pair:
            try:
                await client.pair()
                payload["link"]["paired"] = True
                payload["link"]["bonded"] = True
            except Exception as exc:
                payload["link"]["pair_error"] = str(exc)
                payload["link"]["notes"].append(f"Pair failed: {exc}")

        for key, uuid in DIS.items():
            try:
                payload["device"][key] = bytes(await client.read_gatt_char(uuid)).decode(
                    "utf-8", "replace"
                ).strip("\x00")
            except Exception as exc:
                payload["link"]["notes"].append(f"DIS {key}: {exc}")

        try:
            payload["device"]["battery"] = int((await client.read_gatt_char(BATTERY))[0])
        except Exception as exc:
            payload["link"]["notes"].append(f"Battery: {exc}")

        await client.start_notify(HR_MEAS, on_hr)
        print(f"Listening for {args.duration:.0f}s ... wear the strap for live BPM.")
        await asyncio.sleep(args.duration)
        try:
            await client.stop_notify(HR_MEAS)
        except Exception:
            pass

    metrics = summarize(samples)
    metrics["battery"] = payload["device"].get("battery")
    payload["metrics"] = metrics
    payload["captured_at"] = utc_now()
    payload["samples"] = samples[-600:]
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Collect WHOOP BLE data")
    parser.add_argument("--address", default="C3:03:36:42:B9:0D")
    parser.add_argument("--duration", type=float, default=30)
    parser.add_argument("--scan-timeout", type=float, default=12)
    parser.add_argument("--pair", action="store_true")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--loop", action="store_true", help="Keep collecting forever")
    args = parser.parse_args()

    async def run_once():
        payload = await collect(args)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(payload, indent=2))
        print(f"Wrote {args.out}")

    if args.loop:
        while True:
            try:
                asyncio.run(run_once())
            except Exception as exc:
                print("collect error:", exc)
            time.sleep(2)
    else:
        asyncio.run(run_once())


if __name__ == "__main__":
    main()
