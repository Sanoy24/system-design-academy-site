"""Loads your locks.py, or solution/locks.py with --solution."""
import importlib.util
import sys
from pathlib import Path

HERE = Path(__file__).parent


def load():
    file = HERE / "locks.py"
    if "--solution" in sys.argv:
        sys.argv.remove("--solution")
        file = HERE / "solution" / "locks.py"
    spec = importlib.util.spec_from_file_location("locks", file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
