"""A small in-process cache: capacity, TTL, FIFO, LRU, LFU, statistics.

One possible answer to the lab.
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
        node.prev = self.end
        node.next = self.end.next
        node.prev.next = node
        node.next.prev = node

    def remove(self, node):
        node.prev.next = node.next
        node.next.prev = node.prev
        node.prev = node.next = None

    def back(self):
        """The oldest node, or None if the list is empty."""
        node = self.end.prev
        return None if node is self.end else node

    def empty(self):
        return self.end.next is self.end


class FIFO:
    """Evict what arrived first."""

    def __init__(self):
        self.order = LinkedList()

    def added(self, node):
        self.order.push_front(node)

    def used(self, node):
        pass

    def removed(self, node):
        self.order.remove(node)

    def victim(self):
        return self.order.back()


class LRU(FIFO):
    """Evict what was used longest ago."""

    def used(self, node):
        self.order.remove(node)
        self.order.push_front(node)


class LFU:
    """Evict what was used least often; among equals, the oldest use."""

    def __init__(self):
        self.lists = {}             # number of uses -> LinkedList
        self.lowest = 1

    def added(self, node):
        node.uses = 1
        self.lowest = 1
        self._push(node)

    def used(self, node):
        emptied = self._pop(node)
        if emptied and self.lowest == node.uses:
            self.lowest += 1
        node.uses += 1
        self._push(node)

    def removed(self, node):
        self._pop(node)

    def victim(self):
        # Only asked when the cache is full. The cache became full by
        # adding a node, which set lowest to 1, and used() has kept it
        # right since then.
        return self.lists[self.lowest].back()

    def _push(self, node):
        if node.uses not in self.lists:
            self.lists[node.uses] = LinkedList()
        self.lists[node.uses].push_front(node)

    def _pop(self, node):
        """Takes node out. True if its list is now empty."""
        row = self.lists[node.uses]
        row.remove(node)
        if row.empty():
            del self.lists[node.uses]
            return True
        return False


POLICIES = {"fifo": FIFO, "lru": LRU, "lfu": LFU}


class Cache:
    def __init__(self, capacity, policy="lru", clock=time.monotonic):
        if capacity < 1:
            raise ValueError("capacity must be at least 1")
        self.capacity = capacity
        self.policy = POLICIES[policy]()
        self.clock = clock
        self.data = {}              # key -> Node
        self.lock = threading.Lock()
        self.hits = self.misses = 0
        self.evictions = self.expirations = 0

    def get(self, key, default=None):
        with self.lock:
            node = self.data.get(key)
            if node is not None and self._expired(node):
                self._remove(node)
                self.expirations += 1
                node = None
            if node is None:
                self.misses += 1
                return default
            self.hits += 1
            self.policy.used(node)
            return node.value

    def set(self, key, value, ttl=None):
        if ttl is not None and ttl <= 0:
            raise ValueError("ttl must be positive")
        with self.lock:
            expires_at = None if ttl is None else self.clock() + ttl
            node = self.data.get(key)
            if node is None:
                if len(self.data) >= self.capacity:
                    self._remove(self.policy.victim())
                    self.evictions += 1
                node = Node(key, value)
                self.data[key] = node
                self.policy.added(node)
            else:
                node.value = value
                self.policy.used(node)
            node.expires_at = expires_at

    def delete(self, key):
        """Removes key. True if it was there and not expired."""
        with self.lock:
            node = self.data.get(key)
            if node is None:
                return False
            self._remove(node)
            if self._expired(node):
                self.expirations += 1
                return False
            return True

    def __len__(self):
        return len(self.data)

    def hit_ratio(self):
        total = self.hits + self.misses
        return self.hits / total if total else 0.0

    def _expired(self, node):
        return (node.expires_at is not None
                and self.clock() >= node.expires_at)

    def _remove(self, node):
        del self.data[node.key]
        self.policy.removed(node)


def replay(cache, trace):
    """Uses the cache for every key in trace. Returns the hit ratio."""
    missing = object()
    hits = total = 0
    for key in trace:
        total += 1
        if cache.get(key, missing) is missing:
            cache.set(key, key)     # as if loaded from the database
        else:
            hits += 1
    return hits / total if total else 0.0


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
