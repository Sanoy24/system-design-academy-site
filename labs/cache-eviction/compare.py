"""Hit ratio of each policy on each trace, with room for 100 entries.

python compare.py              your cache.py
python compare.py --solution   the solution
"""
import importlib.util
import sys
from pathlib import Path

from traces import TRACES

HERE = Path(__file__).parent
FILE = HERE / "cache.py"
if "--solution" in sys.argv:
    FILE = HERE / "solution" / "cache.py"
spec = importlib.util.spec_from_file_location("cache", FILE)
cache = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cache)

POLICIES = ["fifo", "lru", "lfu"]
print(f"{'trace':<10}" + "".join(f"{p:>8}" for p in POLICIES))
for name, make in TRACES.items():
    trace = make()
    row = [cache.replay(cache.Cache(100, p), trace) for p in POLICIES]
    print(f"{name:<10}" + "".join(f"{ratio:>8.1%}" for ratio in row))
