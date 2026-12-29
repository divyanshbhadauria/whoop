# STRAP//LOCAL

Local dashboard for a WHOOP 5.0 strap you own. No WHOOP subscription required.

This repo talks to the strap over Bluetooth Low Energy, stores a snapshot, and hosts a static dashboard on GitHub Pages. Live BPM in the browser uses Web Bluetooth (Chrome or Edge). A Linux collector can also write `docs/data/live.json`.

OS pairing is optional. If BlueZ returns `AuthenticationFailed`, `framework/whoop_link` keeps an unbonded session on the standard Heart Rate, Battery, and Device Information services.

## What this capture found

- Device: `WHOOP 5B00809667`
- Model / firmware / hardware: `5.0` / `50.42.1.0` / `WG50_r45`
- Battery: `100%`
- Standard services: Heart Rate, Battery, Device Information
- OS pairing: refused (`AuthenticationFailed`)
- Custom WHOOP 5 `fd4b` channels: need a bond, so history/HRV store was not offloaded
- Heart Rate notify: started, but no BPM samples arrived in the capture window (strap likely off-wrist or idle)

## Run the collector

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r collector/requirements.txt
python collector/whoop_collect.py --duration 30
```

Wear the strap for live heart-rate samples. `--pair` will attempt a BlueZ bond.

## Unbonded framework

```bash
PYTHONPATH=framework python -m whoop_link --duration 20
PYTHONPATH=framework python -m whoop_link --duration 20 --bond
```

`--bond` tries a BlueZ pair, then falls back to unbonded if the strap refuses.

## Dashboards

- `docs/index.html` — overview board. Last-session BPM is labeled as history, not live.
- `docs/live.html` — unbonded Web Bluetooth live view
- `docs/lab.html` — pairing vs unbonded strategy lab
- `docs/device.html` — identity and battery

Open any of those locally, or use the GitHub Pages site. Click **Connect live BLE** and pick the WHOOP.

Hosted dashboard: https://divyanshbhadauria.github.io/whoop/

Not affiliated with WHOOP. Not a medical device.
