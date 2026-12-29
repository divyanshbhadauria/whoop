from __future__ import annotations

import asyncio
from dataclasses import dataclass, field

from bleak import BleakClient, BleakScanner
from bleak.backends.device import BLEDevice

from .parse import parse_hr, summarize, utc_now
from .uuids import (
    BATTERY,
    DEFAULT_ADDRESS,
    DIS,
    HR_MEAS,
    WHOOP5_CMD,
    WHOOP5_HELLO,
    WHOOP5_NOTIFY,
    WHOOP5_SERVICE,
)


@dataclass
class LinkResult:
    device: dict
    link: dict
    samples: list = field(default_factory=list)
    services: list = field(default_factory=list)
    metrics: dict = field(default_factory=dict)
    vendor_frames: list = field(default_factory=list)

    def to_payload(self) -> dict:
        return {
            "source": "whoop-link-framework",
            "captured_at": utc_now(),
            "device": self.device,
            "link": self.link,
            "samples": self.samples[-600:],
            "services": self.services,
            "metrics": self.metrics,
            "vendor_frames": self.vendor_frames[-80:],
        }


class WhoopLink:
    """Connect unbonded first. Treat pairing as an optional upgrade."""

    def __init__(self, address: str | None = DEFAULT_ADDRESS, scan_timeout: float = 12.0):
        self.address = address
        self.scan_timeout = scan_timeout

    async def find(self) -> BLEDevice:
        if self.address:
            device = await BleakScanner.find_device_by_address(
                self.address, timeout=self.scan_timeout
            )
            if device:
                return device
        devices = await BleakScanner.discover(timeout=self.scan_timeout)
        for device in devices:
            name = (device.name or "").upper()
            uuids = [u.lower() for u in (device.metadata.get("uuids") or [])]
            if "WHOOP" in name or WHOOP5_SERVICE in uuids:
                return device
        raise RuntimeError("WHOOP strap not found. Wake it and keep it nearby.")

    async def _read_standard(self, client: BleakClient, device: BLEDevice) -> tuple[dict, list]:
        info = {
            "name": device.name,
            "address": device.address,
            "rssi": getattr(device, "rssi", None),
        }
        for key, uuid in DIS.items():
            try:
                info[key] = bytes(await client.read_gatt_char(uuid)).decode(
                    "utf-8", "replace"
                ).strip("\x00")
            except Exception as exc:
                info[f"{key}_error"] = str(exc)
        try:
            info["battery"] = int((await client.read_gatt_char(BATTERY))[0])
        except Exception as exc:
            info["battery_error"] = str(exc)
        services = []
        for service in client.services:
            services.append(
                {
                    "uuid": service.uuid,
                    "name": service.description or service.uuid,
                    "chars": [
                        {"uuid": c.uuid, "props": list(c.properties)}
                        for c in service.characteristics
                    ],
                }
            )
        return info, services

    async def _try_bond(self, client: BleakClient, notes: list[str]) -> bool:
        try:
            await asyncio.wait_for(client.pair(), timeout=12)
            notes.append("BlueZ bond succeeded.")
            return True
        except Exception as exc:
            notes.append(
                "BlueZ bond refused "
                f"({exc}). Continuing unbonded on standard GATT."
            )
            return False

    async def _try_vendor(self, client: BleakClient, frames: list, notes: list[str]) -> bool:
        opened = False

        def on_vendor(sender, data: bytearray):
            frames.append(
                {"uuid": str(sender.uuid), "hex": bytes(data).hex()}
            )

        for uuid in WHOOP5_NOTIFY:
            try:
                await asyncio.wait_for(client.start_notify(uuid, on_vendor), timeout=3)
                opened = True
            except Exception as exc:
                notes.append(f"Vendor notify {uuid[:8]} blocked: {exc}")
                return False
        try:
            await asyncio.wait_for(
                client.write_gatt_char(WHOOP5_CMD, WHOOP5_HELLO, response=True),
                timeout=3,
            )
            notes.append("CLIENT_HELLO accepted.")
        except Exception as exc:
            notes.append(f"CLIENT_HELLO blocked: {exc}")
        return opened

    async def session(
        self,
        duration: float = 20.0,
        try_bond: bool = True,
    ) -> LinkResult:
        notes: list[str] = [
            "Primary path is unbonded standard GATT.",
            "Pairing is optional and never required for live battery or HR.",
        ]
        device = await self.find()
        samples: list[dict] = []
        frames: list[dict] = []
        bonded = False
        vendor_open = False

        async def run_unbonded(prefer_bond: bool) -> tuple[dict, list]:
            nonlocal bonded, vendor_open
            client = BleakClient(device, timeout=20.0)
            await client.connect()
            try:
                info, services = await self._read_standard(client, device)

                def on_hr(_sender, data: bytearray):
                    sample = parse_hr(bytes(data))
                    if sample:
                        samples.append(sample)

                await client.start_notify(HR_MEAS, on_hr)
                notes.append("Heart Rate Measurement notify started without a bond.")

                if prefer_bond:
                    bonded = await self._try_bond(client, notes)
                    if not client.is_connected:
                        notes.append("Pair attempt dropped the link. Reconnecting unbonded.")
                        await client.connect()
                        info, services = await self._read_standard(client, device)
                        await client.start_notify(HR_MEAS, on_hr)
                    if bonded:
                        vendor_open = await self._try_vendor(client, frames, notes)

                await asyncio.sleep(duration)
                try:
                    await client.stop_notify(HR_MEAS)
                except Exception:
                    pass
                return info, services
            finally:
                if client.is_connected:
                    await client.disconnect()

        info, services = await run_unbonded(try_bond)
        if not samples:
            notes.append(
                "No BPM samples arrived. Wear the strap so the Heart Rate service can stream."
            )

        link = {
            "connected": True,
            "paired": bonded,
            "bonded": bonded,
            "mode": "bonded" if bonded else "unbonded",
            "vendor_open": vendor_open,
            "pair_required": False,
            "notes": notes,
        }
        metrics = summarize(samples, info.get("battery"))
        return LinkResult(
            device=info,
            link=link,
            samples=samples,
            services=[{"uuid": s["uuid"], "name": s["name"]} for s in services],
            metrics=metrics,
            vendor_frames=frames,
        )
