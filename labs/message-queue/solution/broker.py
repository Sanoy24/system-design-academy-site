"""A small message broker: the solution of the lab.

server.py puts it on the network and calls one method at a time,
so nothing here needs a lock.
"""
import bisect
import json
import os


class Message:
    def __init__(self, number, body, redelivered=False):
        self.number = number            # publish order, never reused
        self.body = body
        self.redelivered = redelivered  # may have been seen before


class Consumer:
    def __init__(self, queue, deliver, prefetch, auto_ack):
        self.queue = queue
        self.deliver = deliver      # deliver(tag, body, redelivered)
        self.prefetch = prefetch    # 0 means no limit
        self.auto_ack = auto_ack
        self.unacked = {}           # delivery tag -> Message
        self.last_tag = 0

    def has_room(self):
        return (self.auto_ack or self.prefetch == 0
                or len(self.unacked) < self.prefetch)


class Queue:
    def __init__(self, name):
        self.name = name
        self.ready = []             # oldest first
        self.consumers = []         # next in turn first


def sync_directory(path):
    """Flushes the directory entry, so that a new file is found
    after a power cut. Windows cannot open a directory this way."""
    if os.name != "nt":
        folder = os.path.dirname(os.path.abspath(path))
        fd = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


class Broker:
    def __init__(self, path=None):
        self.queues = {}            # name -> Queue
        self.exchanges = {}         # name -> set of queue names
        self.last_number = 0
        self.log = None             # stays None while recovering
        if path is not None:
            self.recover(path)
            self.log = open(path, "ab")
            sync_directory(path)

    def declare(self, name):
        if name not in self.queues:
            self.write({"op": "declare", "queue": name})
            self.queues[name] = Queue(name)
        return self.queues[name]

    def bind(self, exchange, name):
        self.declare(name)
        if name not in self.exchanges.get(exchange, ()):
            self.write({"op": "bind", "exchange": exchange,
                        "queue": name})
            self.exchanges.setdefault(exchange, set()).add(name)

    def publish(self, name, body):
        """Returning is the confirm."""
        self.declare(name)
        self.store([name], body)

    def publish_fanout(self, exchange, body):
        """One copy for each bound queue. Returns their names."""
        names = sorted(self.exchanges.get(exchange, ()))
        if names:
            self.store(names, body)
        return names

    def store(self, names, body):
        number = self.last_number + 1
        # One record for all copies: after a crash, all or none.
        self.write({"op": "publish", "queues": names,
                    "number": number, "body": body})
        self.last_number = number
        for name in names:
            queue = self.queues[name]
            queue.ready.append(Message(number, body))
            self.dispatch(queue)

    def consume(self, name, deliver, prefetch=0, auto_ack=False):
        queue = self.declare(name)
        consumer = Consumer(queue, deliver, prefetch, auto_ack)
        queue.consumers.append(consumer)
        self.dispatch(queue)
        return consumer

    def ack(self, consumer, tag):
        """False if this consumer holds no message with this tag."""
        message = consumer.unacked.get(tag)
        if message is None:
            return False
        self.write_ack(consumer.queue, message)
        del consumer.unacked[tag]
        self.dispatch(consumer.queue)
        return True

    def cancel(self, consumer):
        """The consumer is gone: what it held goes back."""
        queue = consumer.queue
        if consumer not in queue.consumers:
            return
        queue.consumers.remove(consumer)
        for message in consumer.unacked.values():
            message.redelivered = True
            bisect.insort(queue.ready, message,
                          key=lambda m: m.number)
        consumer.unacked.clear()
        self.dispatch(queue)

    def dispatch(self, queue):
        while queue.ready:
            consumer = self.next_consumer(queue)
            if consumer is None:
                return
            message = queue.ready.pop(0)
            consumer.last_tag += 1
            if consumer.auto_ack:       # settled as soon as sent
                self.write_ack(queue, message)
            else:
                consumer.unacked[consumer.last_tag] = message
            consumer.deliver(consumer.last_tag, message.body,
                             message.redelivered)

    def next_consumer(self, queue):
        for consumer in queue.consumers:
            if consumer.has_room():
                queue.consumers.remove(consumer)
                queue.consumers.append(consumer)    # to the back
                return consumer
        return None

    def write_ack(self, queue, message):
        self.write({"op": "ack", "queue": queue.name,
                    "number": message.number})

    def write(self, record):
        """Appends one line and waits until it is on the disk."""
        if self.log is None:
            return
        self.log.write(json.dumps(record).encode() + b"\n")
        self.log.flush()                # Python -> operating system
        os.fsync(self.log.fileno())     # operating system -> disk

    def recover(self, path):
        """Rebuilds the queues from the log, if there is one."""
        try:
            with open(path, "rb") as file:
                data = file.read()
        except FileNotFoundError:
            return
        end = data.rfind(b"\n") + 1
        if end < len(data):             # a half-written last line
            os.truncate(path, end)
        stored = {}                     # (queue, number) -> body
        for line in data[:end].split(b"\n")[:-1]:
            record = json.loads(line)   # damage here stops the start
            if record["op"] == "declare":
                self.declare(record["queue"])
            elif record["op"] == "bind":
                self.bind(record["exchange"], record["queue"])
            elif record["op"] == "publish":
                self.last_number = record["number"]
                for name in record["queues"]:
                    stored[name, record["number"]] = record["body"]
            else:
                del stored[record["queue"], record["number"]]
        for (name, number), body in stored.items():
            # Perhaps delivered before the stop: say so.
            message = Message(number, body, redelivered=True)
            self.queues[name].ready.append(message)

    def counts(self, name):
        queue = self.queues[name]
        return {"ready": len(queue.ready),
                "unacked": sum(len(c.unacked)
                               for c in queue.consumers),
                "consumers": len(queue.consumers)}

    def close(self):
        if self.log is not None:
            self.log.close()
