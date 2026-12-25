"""The event log. Ready made: read it, but do not change it.

One list of events in memory. Each subscriber has its own position in
the list, as a consumer group has in Kafka. Delivery is at least once:
the position moves only after a service has finished."""


class Clock:
    """Time that moves only when somebody moves it. In minutes."""

    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, minutes):
        self.now += minutes


class Subscription:
    def __init__(self, service, position):
        self.service = service
        self.position = position    # index of the next event to read
        self.up = True
        self.crash_on = None        # event type that will kill it
        self.crash_when = None      # "before" or "after" publishing


class EventLog:
    def __init__(self, clock=None):
        self.clock = clock or Clock()
        self.events = []
        self.subscriptions = {}

    def append(self, event):
        """Give the event an id and a time, and keep it for ever."""
        event["id"] = len(self.events) + 1
        event["at"] = self.clock()
        self.events.append(event)
        return event

    def subscribe(self, service, position=0):
        """position 0 reads all of history. len(log.events) reads
        only what is still to come."""
        self.subscriptions[service.name] = Subscription(
            service, position)

    def stop(self, name):
        self.subscriptions[name].up = False

    def start(self, name):
        self.subscriptions[name].up = True

    def crash(self, name, on, when="after"):
        """Let a service die once, while it handles event type `on`.
        "after": it dies after publishing its new events. "before":
        it has saved its own data, but published nothing. In both
        cases its position is not saved: it gets the event again."""
        self.subscriptions[name].crash_on = on
        self.subscriptions[name].crash_when = when

    def lag(self, name):
        return len(self.events) - self.subscriptions[name].position

    def run(self, limit=1000):
        """Deliver until every running service has read everything."""
        busy = True
        while busy:
            busy = False
            for sub in list(self.subscriptions.values()):
                if sub.up and sub.position < len(self.events):
                    busy = True
                    limit -= 1
                    if limit < 0:
                        raise RuntimeError("the events never stop")
                    self._deliver(sub)

    def _deliver(self, sub):
        event = self.events[sub.position]
        # A copy, so that no service can change history.
        new = sub.service.receive(dict(event)) or []
        dies = sub.crash_on == event["type"]
        if dies:
            sub.crash_on, sub.up = None, False
            if sub.crash_when == "before":
                return              # `new` is lost
        for item in new:
            self.append(item)
        if not dies:
            sub.position += 1
