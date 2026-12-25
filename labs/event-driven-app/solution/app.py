"""The services of a small shop. One possible answer."""


def make_event(kind, order, cause=None, **data):
    """A new event. `cause` is the event that led to it."""
    return {"type": kind, "order": order,
            "correlation": cause["correlation"] if cause else order,
            "causation": cause["id"] if cause else None, **data}


class Service:
    """Calls on_<EventType> for each event. A handler returns a list
    of new events, or nothing."""
    name = "service"

    def __init__(self):
        self.seen = set()

    def receive(self, event):
        if event["id"] in self.seen:
            return []
        self.seen.add(event["id"])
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

    def on_PaymentTaken(self, event):
        row = self.rows[event["order"]]
        row["status"] = "confirmed"
        return [make_event("OrderConfirmed", event["order"], event,
                           customer=row["customer"],
                           cents=row["cents"])]

    def on_StockRejected(self, event):
        return self.cancel(event, "sold out")

    def on_StockReleased(self, event):
        return self.cancel(event, "payment declined")

    def cancel(self, event, reason):
        row = self.rows[event["order"]]
        row["status"] = "cancelled"
        return [make_event("OrderCancelled", event["order"], event,
                           customer=row["customer"], reason=reason)]


class Stock(Service):
    name = "stock"

    def __init__(self, items):
        super().__init__()
        self.items = dict(items)
        self.reserved = {}          # order -> (item, quantity)

    def on_OrderPlaced(self, event):
        order, item = event["order"], event["item"]
        quantity = event["quantity"]
        if self.items.get(item, 0) < quantity:
            return [make_event("StockRejected", order, event)]
        self.items[item] -= quantity
        self.reserved[order] = (item, quantity)
        return [make_event("StockReserved", order, event)]

    def on_PaymentDeclined(self, event):
        item, quantity = self.reserved.pop(event["order"])
        self.items[item] += quantity
        return [make_event("StockReleased", event["order"], event)]


class Payment(Service):
    name = "payment"

    def __init__(self, declined=()):
        super().__init__()
        self.declined = set(declined)   # customers with a bad card
        self.bills = {}                 # order -> (customer, cents)
        self.charged = []               # every charge ever made

    def on_OrderPlaced(self, event):
        # Its own copy, so it need not ask the order service later.
        self.bills[event["order"]] = (event["customer"],
                                      event["cents"])

    def on_StockReserved(self, event):
        order = event["order"]
        customer, cents = self.bills[order]
        if customer in self.declined:
            return [make_event("PaymentDeclined", order, event)]
        self.charged.append((order, cents))
        return [make_event("PaymentTaken", order, event,
                           cents=cents)]


class Notification(Service):
    """Sends email: an effect outside the system."""
    name = "notification"

    def __init__(self):
        super().__init__()
        self.sent = []

    def on_OrderConfirmed(self, event):
        self.sent.append((event["customer"],
                          f"Order {event['order']} is confirmed"))

    def on_OrderCancelled(self, event):
        self.sent.append((event["customer"],
                          f"Order {event['order']} is cancelled: "
                          f"{event['reason']}"))


class Sales(Service):
    """A report: money from confirmed orders."""
    name = "sales"

    def __init__(self):
        super().__init__()
        self.total = 0

    def on_OrderConfirmed(self, event):
        self.total += event["cents"]


class Monitor(Service):
    """Finds orders that started and did not finish."""
    name = "monitor"

    def __init__(self, deadline=15):
        super().__init__()
        self.deadline = deadline
        self.open = {}              # order -> time it was placed
        self.last = {}              # order -> its latest event type

    def receive(self, event):
        order, kind = event["order"], event["type"]
        self.last[order] = kind
        if kind == "OrderPlaced":
            self.open[order] = event["at"]
        elif kind in ("OrderConfirmed", "OrderCancelled"):
            self.open.pop(order, None)

    def stuck(self, now):
        """A list of (order, minutes open, last event type)."""
        return [(order, now - since, self.last[order])
                for order, since in self.open.items()
                if now - since > self.deadline]


def causes(log, event):
    """The chain from this event back to the first one, as types."""
    chain = []
    while event:
        chain.append(event["type"])
        cause = event["causation"]
        event = log.events[cause - 1] if cause else None
    return chain


def join(log, service):
    """Add a service to a system that is already running."""
    old = service.name == "notification"    # emails are not replayed
    log.subscribe(service, len(log.events) if old else 0)
