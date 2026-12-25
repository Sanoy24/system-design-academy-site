"""Send one command to a node and print the reply.

python client.py 7400 set name Ada
python client.py 7401 get name
python client.py 7401 get name --min 3     not older than position 3
python client.py 7400 status
python client.py 7401 promote
python client.py 7400 follow 127.0.0.1:7401
Add --epoch 2 to tell the node the newest epoch you have heard of.
"""
import argparse
import json

import wire


def main():
    parser = argparse.ArgumentParser(description="Talk to one node.")
    parser.add_argument("port", type=int)
    parser.add_argument("command", choices=[
        "set", "get", "status", "promote", "follow"])
    parser.add_argument("args", nargs="*")
    parser.add_argument("--min", type=int, default=0)
    parser.add_argument("--epoch", type=int, default=0)
    options = parser.parse_args()
    names = {"set": ["key", "value"], "get": ["key"],
             "follow": ["primary"]}.get(options.command, [])
    if len(options.args) != len(names):
        parser.error(f"{options.command} needs: {' '.join(names) or '-'}")
    message = {"cmd": options.command, "epoch": options.epoch,
               **dict(zip(names, options.args))}
    if options.min:
        message["min_position"] = options.min
    try:
        reply = wire.call(f"127.0.0.1:{options.port}", message, 10)
    except OSError as error:
        raise SystemExit(f"no reply: {error}")
    print(json.dumps(reply))


if __name__ == "__main__":
    main()
