"""A small message broker: the starting point of the lab.

server.py puts it on the network and calls one method at a time,
so nothing here needs a lock.

It already runs, but it has no queue: a message goes straight to
one consumer, or nowhere. Work through the TODO comments, one step
at a time.
"""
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
        # TODO step 4: False when the consumer holds prefetch
        #   messages. 0 means no limit, and auto_ack has no limit.
        return True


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
        self.log = None
        # TODO step 5: if path is given, rebuild from the log, then
        #   open it for appending ("ab") and call sync_directory.

    def declare(self, name):
        if name not in self.queues:
            # TODO step 5: write a record.
            self.queues[name] = Queue(name)
        return self.queues[name]

    def bind(self, exchange, name):
        self.declare(name)
        # TODO step 6: remember that the queue is bound to the
        #   exchange, and write a record.

    def publish(self, name, body):
        """Returning is the confirm."""
        queue = self.declare(name)
        self.last_number += 1
        message = Message(self.last_number, body)
        # TODO step 5: write a record before anything else.
        # TODO step 1: put the message in queue.ready and call
        #   dispatch. Then delete the four lines below.
        if queue.consumers:
            consumer = queue.consumers[0]
            consumer.last_tag += 1
            consumer.deliver(consumer.last_tag, message.body, False)

    def publish_fanout(self, exchange, body):
        """One copy for each bound queue. Returns their names."""
        # TODO step 6
        return []

    def consume(self, name, deliver, prefetch=0, auto_ack=False):
        queue = self.declare(name)
        consumer = Consumer(queue, deliver, prefetch, auto_ack)
        queue.consumers.append(consumer)
        # TODO step 1: messages may be waiting. Dispatch them.
        return consumer

    def ack(self, consumer, tag):
        """False if this consumer holds no message with this tag."""
        # TODO step 2: take the message out of consumer.unacked, or
        #   return False. TODO step 4: there is room now: dispatch.
        # TODO step 5: write a record.
        return True

    def cancel(self, consumer):
        """The consumer is gone: what it held goes back."""
        queue = consumer.queue
        if consumer not in queue.consumers:
            return
        queue.consumers.remove(consumer)
        # TODO step 3: put every unacked message back in queue.ready,
        #   in number order, marked redelivered. Then dispatch.

    def dispatch(self, queue):
        """Sends ready messages while someone can take one."""
        # TODO step 1: while there is a ready message and a consumer,
        #   give the oldest message to the next consumer in turn.
        #   Add 1 to consumer.last_tag: that is the delivery tag.
        # TODO step 2: unless auto_ack, keep it in consumer.unacked.
        # TODO step 4: skip consumers that have no room.
        # TODO step 5: with auto_ack, write an ack record.

    def counts(self, name):
        queue = self.queues[name]
        return {"ready": len(queue.ready),
                "unacked": sum(len(c.unacked)
                               for c in queue.consumers),
                "consumers": len(queue.consumers)}

    def close(self):
        if self.log is not None:
            self.log.close()
