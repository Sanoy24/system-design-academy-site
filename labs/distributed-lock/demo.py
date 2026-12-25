"""Three short stories about your lock. Time is moved by hand.

python demo.py                your locks.py
python demo.py --solution     the solution
"""
from loader import load

locks = load()


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


def show(grant):
    return f"token {grant.token}" if grant else "refused"


def crashed_holder():
    print("1. A takes the lock for 10 s and crashes")
    clock = Clock()
    service = locks.LockService(clock=clock)
    print("   A:", show(service.acquire("stock", "A", 10)))
    print("   B, at once:", show(service.acquire("stock", "B", 10)))
    clock.now = 11
    print("   B, after 11 s:", show(service.acquire("stock", "B", 10)))


def late_release():
    print("2. A is slow, and releases after its time")
    clock = Clock()
    service = locks.LockService(clock=clock)
    service.acquire("stock", "A", 10)
    clock.now = 11
    print("   B:", show(service.acquire("stock", "B", 10)))
    print("   A releases:", service.release("stock", "A"))
    print("   C, while B works:",
          show(service.acquire("stock", "C", 10)))


def paused_holder():
    print("3. Stock is 100. A adds 10, B adds 20. A freezes")
    clock = Clock()
    service = locks.LockService(clock=clock)
    store = locks.Store()
    first = service.acquire("stock", "A", 10)
    store.write("stock", 100, first.token)
    seen_by_a = store.read("stock", first.token)
    print(f"   A has {show(first)}, reads {seen_by_a}, freezes")

    clock.now = 11
    second = service.acquire("stock", "B", 10)
    if second is None:
        print("   B: refused. The lock never expires\n")
        return
    value = store.read("stock", second.token) + 20
    store.write("stock", value, second.token)
    print(f"   B has {show(second)}, writes {value}")

    try:
        store.write("stock", seen_by_a + 10, first.token)
        print(f"   A wakes up, writes {seen_by_a + 10}")
    except locks.StaleToken as error:
        print(f"   A wakes up, write refused: {error}")
    end = store.values["stock"]
    verdict = "B's work is lost" if end == 110 else "B's work is safe"
    print(f"   stock is {end}: {verdict}")


crashed_holder()
late_release()
paused_holder()
