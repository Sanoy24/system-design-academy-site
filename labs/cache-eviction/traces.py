"""Three kinds of traffic. A trace is a list of keys, in request order.

The random numbers have fixed seeds, so every run gives the same trace.
"""
import itertools
import random


def popular(rng, count, keys, first=0):
    """count requests in which key n is wanted about 1/n as often."""
    weights = list(itertools.accumulate(
        1 / rank for rank in range(1, keys + 1)))
    names = range(first, first + keys)
    return rng.choices(names, cum_weights=weights, k=count)


def skewed():
    """A few keys are very popular. Popularity never changes."""
    return popular(random.Random(1), 60_000, 1000)


def scan():
    """Popular keys, and at times a job that reads 300 others once."""
    rng = random.Random(2)
    trace, next_cold = [], 10_000
    for _ in range(40):
        trace += popular(rng, 1000, 200)
        trace += range(next_cold, next_cold + 300)
        next_cold += 300
    return trace


def shifting():
    """What is popular changes completely, six times."""
    rng = random.Random(3)
    trace = []
    for phase in range(6):
        trace += popular(rng, 10_000, 500, first=phase * 500)
    return trace


TRACES = {"skewed": skewed, "scan": scan, "shifting": shifting}
