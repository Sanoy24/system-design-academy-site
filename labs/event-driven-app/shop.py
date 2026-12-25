"""Plays one story and prints the event log. Ready made.

python shop.py STORY [--solution]"""
import sys

from eventlog import EventLog
from loader import load_app

app = load_app()


class Shop:
    def __init__(self, late=()):
        self.log = EventLog()
        self.orders = app.Orders()
        self.stock = app.Stock({"mug": 5, "lamp": 1})
        self.payment = app.Payment(declined={"eve"})
        self.notification = app.Notification()
        self.sales = app.Sales()
        self.monitor = app.Monitor(deadline=15)
        for service in (self.orders, self.stock, self.payment,
                        self.notification, self.sales, self.monitor):
            if service.name not in late:
                self.log.subscribe(service)

    def buy(self, order, customer, item="mug", quantity=1, cents=900):
        self.log.append(self.orders.place(
            order, customer, item, quantity, cents))
        self.log.run()

    def show(self):
        print(" id  min  order  event            caused by")
        for e in self.log.events:
            cause = f"#{e['causation']}" if e["causation"] else "-"
            print(f"{'#' + str(e['id']):>3} {e['at']:>4}  "
                  f"{e['order']:<5}  {e['type']:<15}  {cause}")
        for order, row in self.orders.rows.items():
            print(f"order {order}: {row['status']}")
        print("stock:", self.stock.items)
        print("charges:", self.payment.charged)
        print("emails:", len(self.notification.sent))
        for customer, text in self.notification.sent:
            print(f"  to {customer}: {text}")
        print("sales:", self.sales.total)
        print("stuck:", self.monitor.stuck(self.log.clock()))


def happy(shop):
    shop.buy("o1", "ann")


def soldout(shop):
    shop.buy("o1", "ann", "lamp", 1, 4000)
    shop.buy("o2", "bob", "lamp", 1, 4000)


def declined(shop):
    shop.buy("o1", "eve", "mug", 2, 1800)


def twice(shop):
    """Payment dies after publishing, before saving its position."""
    shop.log.crash("payment", "StockReserved", "after")
    shop.buy("o1", "ann")
    shop.log.start("payment")
    shop.log.run()


def outage(shop):
    """Payment is down for 20 minutes."""
    shop.log.stop("payment")
    shop.buy("o1", "ann")
    shop.log.clock.advance(20)
    print("during the outage")
    shop.show()
    shop.log.start("payment")
    shop.log.run()
    print("\nafter the outage")


def late(shop):
    """Two services join when two orders are already finished."""
    shop.buy("o1", "ann")
    shop.buy("o2", "bob", "mug", 2, 1800)
    app.join(shop.log, shop.notification)
    app.join(shop.log, shop.sales)
    shop.log.run()
    shop.buy("o3", "cat")


def gap(shop):
    """Payment saves the charge and dies before publishing."""
    shop.log.crash("payment", "StockReserved", "before")
    shop.buy("o1", "ann")
    shop.log.start("payment")
    shop.log.run()
    shop.log.clock.advance(20)


STORIES = {f.__name__: f for f in (happy, soldout, declined, twice,
                                   outage, late, gap)}

if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in STORIES:
        sys.exit("usage: python shop.py " + "|".join(STORIES)
                 + " [--solution]")
    story = STORIES[sys.argv[1]]
    joining = ("notification", "sales") if story is late else ()
    shop = Shop(late=joining)
    story(shop)
    shop.show()
