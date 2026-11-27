"""Release version and build number, read from package.json (the single source)."""
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent.parent
_package = json.loads((ROOT / 'package.json').read_text())
VERSION: str = _package['version']
BUILD: str = str(_package['build'])
