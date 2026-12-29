from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from .session import WhoopLink
from .uuids import DEFAULT_ADDRESS

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / "docs" / "data" / "live.json"


def main() -> None:
    parser = argparse.ArgumentParser(description="WHOOP unbonded-first link framework")
    parser.add_argument("--address", default=DEFAULT_ADDRESS)
    parser.add_argument("--duration", type=float, default=20)
    parser.add_argument("--bond", action="store_true", help="Try optional BlueZ bond")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    async def run():
        link = WhoopLink(address=args.address)
        result = await link.session(duration=args.duration, try_bond=args.bond)
        payload = result.to_payload()
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(payload, indent=2))
        print(json.dumps({"mode": payload["link"]["mode"], "battery": payload["device"].get("battery"), "samples": len(payload["samples"]), "out": str(args.out)}, indent=2))

    asyncio.run(run())


if __name__ == "__main__":
    main()
