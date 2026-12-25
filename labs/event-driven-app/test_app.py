"""Tests for the lab, grouped by step.

python test_app.py                  all steps, your app.py
python test_app.py Step1React       one step
python test_app.py --solution       test the solution instead
"""
import unittest

from eventlog import EventLog
from loader import load_app

app = load_app()


class Case(unittest.TestCase):
    def setUp(self):
        self.log = EventLog()
        self.orders = app.Orders()
        self.stock = app.Stock({"mug": 5, "lamp": 1})
        self.payment = app.Payment(declined={"eve"})
        for service in (self.orders, self.stock, self.payment):
            self.log.subscribe(service)

    def buy(self, order="o1", customer="ann", item="mug", quantity=1,
            cents=900):
        self.log.append(self.orders.place(
            order, customer, item, quantity, cents))
        self.log.run()

    def types(self, order="o1"):
        return [e["type"] for e in self.log.events
                if e["order"] == order]

    def status(self, order="o1"):
        return self.orders.rows[order]["status"]


class Step1React(Case):
    def test_an_order_flows_to_confirmed(self):
        self.buy(quantity=2, cents=1800)
        self.assertEqual(self.types(), [
            "OrderPlaced", "StockReserved", "PaymentTaken",
            "OrderConfirmed"])
        self.assertEqual(self.status(), "confirmed")
        self.assertEqual(self.stock.items["mug"], 3)
        self.assertEqual(self.payment.charged, [("o1", 1800)])

    def test_confirmed_event_carries_customer_and_cents(self):
        self.buy()
        event = self.log.events[-1]
        self.assertEqual(event["type"], "OrderConfirmed")
        self.assertEqual((event.get("customer"), event.get("cents")),
                         ("ann", 900))

    def test_sold_out_cancels_and_charges_nobody(self):
        self.buy("o1", item="lamp")
        self.buy("o2", "bob", item="lamp")
        self.assertEqual(self.types("o2"), [
            "OrderPlaced", "StockRejected", "OrderCancelled"])
        self.assertEqual(self.status("o2"), "cancelled")
        self.assertEqual(self.log.events[-1].get("reason"),
                         "sold out")
        self.assertEqual(self.log.events[-1].get("customer"), "bob")
        self.assertEqual(self.stock.items["lamp"], 0)
        self.assertEqual(len(self.payment.charged), 1)

    def test_an_item_the_shop_does_not_sell(self):
        self.buy(item="piano")
        self.assertEqual(self.status(), "cancelled")

    def test_payment_works_without_asking_the_order_service(self):
        self.log.stop("orders")
        self.buy()
        self.assertEqual(self.payment.charged, [("o1", 900)])
        self.assertEqual(self.status(), "placed")


class Step2Undo(Case):
    def test_a_declined_card_gives_the_stock_back(self):
        self.buy(customer="eve", quantity=2)
        self.assertEqual(self.types(), [
            "OrderPlaced", "StockReserved", "PaymentDeclined",
            "StockReleased", "OrderCancelled"])
        self.assertEqual(self.stock.items["mug"], 5)
        self.assertEqual(self.payment.charged, [])
        self.assertEqual(self.status(), "cancelled")
        self.assertEqual(self.log.events[-1].get("reason"),
                         "payment declined")

    def test_the_item_can_be_sold_again(self):
        self.buy("o1", "eve", item="lamp")
        self.buy("o2", "bob", item="lamp")
        self.assertEqual(self.status("o2"), "confirmed")


class Step3Causes(Case):
    def test_every_event_belongs_to_its_order(self):
        self.buy("o1")
        self.buy("o2", "eve")
        for event in self.log.events:
            self.assertEqual(event["correlation"], event["order"])

    def test_causation_is_the_id_of_the_direct_cause(self):
        self.buy("o1")
        self.buy("o2")
        self.assertEqual([e["causation"] for e in self.log.events],
                         [None, 1, 2, 3, None, 5, 6, 7])

    def test_causes_follows_the_chain_back(self):
        self.buy("o1")
        self.buy("o2", "eve")
        self.assertEqual(
            app.causes(self.log, self.log.events[-1]),
            ["OrderCancelled", "StockReleased", "PaymentDeclined",
             "StockReserved", "OrderPlaced"])


class Step4Twice(Case):
    def test_a_repeated_event_charges_once(self):
        self.log.crash("payment", "StockReserved", "after")
        self.buy()
        self.log.start("payment")
        self.log.run()
        self.assertEqual(self.payment.charged, [("o1", 900)])
        self.assertEqual(self.types().count("PaymentTaken"), 1)
        self.assertEqual(self.types().count("OrderConfirmed"), 1)

    def test_a_repeated_event_reserves_once(self):
        self.log.crash("stock", "OrderPlaced", "after")
        self.buy()
        self.log.start("stock")
        self.log.run()
        self.assertEqual(self.stock.items["mug"], 4)

    def test_two_orders_of_one_customer_are_not_duplicates(self):
        self.buy("o1")
        self.buy("o2")
        self.assertEqual(self.payment.charged,
                         [("o1", 900), ("o2", 900)])


class Step5Join(Case):
    def test_emails_for_both_endings(self):
        mail = app.Notification()
        self.log.subscribe(mail)
        self.buy("o1")
        self.buy("o2", "eve")
        self.assertEqual([who for who, _ in mail.sent],
                         ["ann", "eve"])
        self.assertIn("payment declined", mail.sent[1][1])

    def test_a_late_report_reads_all_of_history(self):
        self.buy("o1", cents=900)
        self.buy("o2", cents=1800)
        sales = app.Sales()
        app.join(self.log, sales)
        self.log.run()
        self.assertEqual(sales.total, 2700)

    def test_a_late_mailer_sends_no_old_emails(self):
        self.buy("o1")
        mail = app.Notification()
        app.join(self.log, mail)
        self.log.run()
        self.assertEqual(mail.sent, [])
        self.buy("o2", "bob")
        self.assertEqual([who for who, _ in mail.sent], ["bob"])

    def test_an_order_in_progress_still_gets_its_email(self):
        self.log.stop("payment")
        self.buy("o1")
        mail = app.Notification()
        app.join(self.log, mail)
        self.log.start("payment")
        self.log.run()
        self.assertEqual([who for who, _ in mail.sent], ["ann"])


class Step6Stuck(Case):
    def setUp(self):
        super().setUp()
        self.monitor = app.Monitor(deadline=15)
        self.log.subscribe(self.monitor)

    def stuck(self):
        return self.monitor.stuck(self.log.clock())

    def test_reports_an_order_after_the_deadline(self):
        self.log.stop("payment")
        self.buy("o1")
        self.log.clock.advance(15)
        self.assertEqual(self.stuck(), [])
        self.log.clock.advance(1)
        self.assertEqual(self.stuck(), [("o1", 16, "StockReserved")])

    def test_finished_orders_are_not_stuck(self):
        self.buy("o1")
        self.buy("o2", "eve")
        self.log.clock.advance(60)
        self.assertEqual(self.stuck(), [])

    def test_an_order_that_recovers_is_no_longer_stuck(self):
        self.log.stop("payment")
        self.buy("o1")
        self.log.clock.advance(20)
        self.assertEqual(len(self.stuck()), 1)
        self.log.start("payment")
        self.log.run()
        self.assertEqual(self.stuck(), [])

    def test_finds_an_event_that_was_never_published(self):
        self.log.crash("payment", "StockReserved", "before")
        self.buy("o1")
        self.log.start("payment")
        self.log.run()
        self.log.clock.advance(20)
        self.assertEqual(self.stuck(), [("o1", 20, "StockReserved")])


if __name__ == "__main__":
    unittest.main()
