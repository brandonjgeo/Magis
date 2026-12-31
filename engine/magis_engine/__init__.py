"""Magis geoprocessing engine."""
__version__ = "0.1.0"

import os as _os

# settings from before the rename: GISPRO_* environment variables still work, as their MAGIS_* names
for _k, _v in list(_os.environ.items()):
    if _k.startswith("GISPRO_"):
        _os.environ.setdefault("MAGIS_" + _k[7:], _v)
