"""A small in-process cache: capacity, TTL, FIFO, LRU, LFU, statistics.

Your starting point. Each TODO names a step in README.md.
It runs as it is, but it keeps everything for ever.
"""
import threading
import time


class Node:
    """One entry. It is also a link in a doubly linked list."""

    def __init__(self, key=None, value=None):
        self.key = key
        self.value = value
        self.expires_at = None      # clock time, or None for never
        self.uses = 1               # for LFU
        self.prev = self.next = None


class LinkedList:
    """Newest at the front, oldest at the back. All O(1)."""

    def __init__(self):
        # One empty node closes the ring, so there are no end cases.
        self.end = Node()
        self.end.prev = self.end.next = self.end

    def push_front(self, node):
        # TODO step 1: link node in just after self.end.
        pass

    def remove(self, node):
        # TODO step 1: join the neighbours of node to each other.
        pass

    def back(self):
        """The oldest node, or None if the list is empty."""
        # TODO step 1
        return None

    def empty(self):
        return self.end.next is self.end


class FIFO:
    """Evict what arrived first."""

    def __init__(self):
        self.order = LinkedList()

    def added(self, node):
        # TODO step 2
        pass

    def used(self, node):
        pass                        # arrival order never changes

    def removed(self, node):
        # TODO step 2
        pass

    def victim(self):
        # TODO step 2: which node should go?
        return None


class LRU(FIFO):
    """Evict what was used longest ago."""

    def used(self, node):
        # TODO step 4
        pass


class LFU:
    """Evict what was used least often; among equals, the oldest use."""

    def __init__(self):
        self.lists = {}             # number of uses -> LinkedList
        self.lowest = 1

    def added(self, node):
        # TODO step 5
        pass

    def used(self, node):
        # TODO step 5
        pass

    def removed(self, node):
        # TODO step 5
        pass

    def victim(self):
        # TODO step 5
        return None


POLICIES = {"fifo": FIFO, "lru": LRU, "lfu": LFU}


class Cache:
    def __init__(self, capacity, policy="lru", clock=time.monotonic):
        # TODO step 2: refuse a capacity below 1 with ValueError.
        self.capacity = capacity
        self.policy = POLICIES[policy]()
        self.clock = clock
        self.data = {}              # key -> Node
        self.lock = threading.Lock()    # TODO step 7: use it
        self.hits = self.misses = 0     # TODO step 6: count
        self.evictions = self.expirations = 0

    def get(self, key, default=None):
        # TODO step 3: an expired entry is a miss. Remove it.
        node = self.data.get(key)
        if node is None:
            return default
        self.policy.used(node)
        return node.value

    def set(self, key, value, ttl=None):
        # TODO step 3: remember when this entry expires.
        node = self.data.get(key)
        if node is None:
            # TODO step 2: if the cache is full, remove the victim.
            node = Node(key, value)
            self.data[key] = node
            self.policy.added(node)
        else:
            node.value = value
            self.policy.used(node)

    def delete(self, key):
        """Removes key. True if it was there and not expired."""
        node = self.data.get(key)
        if node is None:
            return False
        self._remove(node)
        return True

    def __len__(self):
        return len(self.data)

    def hit_ratio(self):
        # TODO step 6
        return 0.0

    def _remove(self, node):
        del self.data[node.key]
        self.policy.removed(node)


def replay(cache, trace):
    """Uses the cache for every key in trace. Returns the hit ratio."""
    # TODO step 8
    return 0.0


if __name__ == "__main__":
    cache = Cache(3)
    for name in "abc":
        cache.set(name, name.upper())
    cache.get("a")
    cache.set("d", "D")
    cache.get("b")
    print("entries:", len(cache))
    print("stored:", " ".join(sorted(cache.data)))
    print(f"hit ratio: {cache.hit_ratio():.2f}")
