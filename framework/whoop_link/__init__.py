"""Unbonded-first WHOOP 5 link framework.

OS pairing is optional. Standard heart-rate, battery, and device-info
GATT stay available even when BlueZ reports AuthenticationFailed.
"""

from .session import LinkResult, WhoopLink

__all__ = ["WhoopLink", "LinkResult"]
