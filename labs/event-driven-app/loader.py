"""Loads your app.py, or the solution with --solution. Ready made."""
import importlib.util
import sys
from pathlib import Path


def load_app():
    here = Path(__file__).parent
    file = here / "app.py"
    if "--solution" in sys.argv:
        sys.argv.remove("--solution")
        file = here / "solution" / "app.py"
    spec = importlib.util.spec_from_file_location("app", file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
