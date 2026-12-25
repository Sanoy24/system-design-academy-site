"""The services of a small shop. All your work is here.

It runs as given: an order is placed, and nobody reacts. Follow the
steps in README.md. The TODO comments mark the places."""


def make_event(kind, order, cause=None, **data):
    """A new event. `cause` is the event that led to it."""
    # TODO step 3: fill in the correlation and the causation.
    return {"type": kind, "order": order,
            "correlation": None, "causation": None, **data}


class Service:
    """Calls on_<EventType> for each event. A handler returns a list
    of new events, or nothing."""
    name = "service"

    def __init__(self):
        self.seen = set()

    def receive(self, event):
        # TODO step 4: the same event can arrive twice.
        handler = getattr(self, "on_" + event["type"], None)
        return handler(event) if handler else []


class Orders(Service):
    name = "orders"

    def __init__(self):
        super().__init__()
        self.rows = {}

    def place(self, order, customer, item, quantity, cents):
        """Called by the web page. Returns the first event."""
        self.rows[order] = {"customer": customer, "cents": cents,
                            "status": "placed"}
        return make_event("OrderPlaced", order, customer=customer,
                          item=item, quantity=quantity, cents=cents)

    # TODO step 1: on_PaymentTaken and on_StockRejected.
    # TODO step 2: on_StockReleased.


class Stock(Service):
    name = "stock"

    def __init__(self, items):
        super().__init__()
        self.items = dict(items)
        self.reserved = {}          # order -> (item, quantity)

    # TODO step 1: on_OrderPlaced.
    # TODO step 2: on_PaymentDeclined.


class Payment(Service):
    name = "payment"

    def __init__(self, declined=()):
        super().__init__()
        self.declined = set(declined)   # customers with a bad card
        self.bills = {}                 # order -> (customer, cents)
        self.charged = []               # every charge ever made

    # TODO step 1: on_OrderPlaced and on_StockReserved.
    # TODO step 2: refuse the customers in self.declined.


class Notification(Service):
    """Sends email: an effect outside the system."""
    name = "notification"

    def __init__(self):
        super().__init__()
        self.sent = []

    # TODO step 5: on_OrderConfirmed and on_OrderCancelled.


class Sales(Service):
    """A report: money from confirmed orders."""
    name = "sales"

    def __init__(self):
        super().__init__()
        self.total = 0

    # TODO step 5: on_OrderConfirmed.


class Monitor(Service):
    """Finds orders that started and did not finish."""
    name = "monitor"

    def __init__(self, deadline=15):
        super().__init__()
        self.deadline = deadline
        self.open = {}              # order -> time it was placed
        self.last = {}              # order -> its latest event type

    def receive(self, event):
        # TODO step 6: note when an order starts, what happened to it
        #      last, and when it ends.
        pass

    def stuck(self, now):
        """A list of (order, minutes open, last event type)."""
        # TODO step 6
        return []


def causes(log, event):
    """The chain from this event back to the first one, as types."""
    # TODO step 3: follow the causation. log.events[0] has id 1.
    return [event["type"]]


def join(log, service):
    """Add a service to a system that is already running."""
    # TODO step 5: should this service read the old events?
    log.subscribe(service, 0)
