# whoop_link

Unbonded-first Bluetooth framework for a WHOOP 5 strap.

BlueZ pairing on this machine returns `AuthenticationFailed`. That no longer blocks the app. The session:

1. Scans and connects without bonding
2. Reads Device Information, battery, and Heart Rate Measurement
3. Optionally tries a bond
4. If the bond is refused, reconnects unbonded and keeps going
5. Opens the custom `fd4b` channels only after a successful bond

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install bleak
PYTHONPATH=framework python -m whoop_link --duration 20
PYTHONPATH=framework python -m whoop_link --duration 20 --bond
```
