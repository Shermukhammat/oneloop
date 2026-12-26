"""Puts the office's part into a JSON file of Claude Code, takes it out, or
only checks that it can."""
import json
import os
import sys

MARK = ".claude/office/"


def ours(item, part):
    return item in part or MARK in json.dumps(item)


def take_out(whole, part):
    for key, value in part.items():
        if key == "office":
            whole.pop(key, None)
        elif isinstance(value, dict) and isinstance(whole.get(key), dict):
            take_out(whole[key], value)
        elif isinstance(value, list) and isinstance(whole.get(key), list):
            whole[key] = [item for item in whole[key] if not ours(item, value)]
        if whole.get(key) in ({}, []):
            del whole[key]


def put_in(whole, part):
    for key, value in part.items():
        if isinstance(value, dict) and key != "office":
            put_in(whole.setdefault(key, {}), value)
        elif isinstance(value, list):
            whole.setdefault(key, []).extend(value)
        else:
            whole[key] = value


def main(action, path, part_path):
    with open(part_path, encoding="utf-8") as file:
        part = json.load(file)
    text = ""
    if os.path.exists(path):
        with open(path, encoding="utf-8-sig") as file:
            text = file.read()
    try:
        whole = json.loads(text) if text.strip() else {}
        take_out(whole, part)
        if action != "remove":
            put_in(whole, part)
    except (ValueError, AttributeError):
        sys.exit(path + " is not a JSON file that Claude Code would read. Mend it first.")
    if action == "check":
        return
    if whole:
        text = json.dumps(whole, indent=2, ensure_ascii=False) + "\n"
        with open(path, "w", encoding="utf-8", newline="\n") as file:
            file.write(text)
    elif os.path.exists(path):
        os.remove(path)


main(*sys.argv[1:])
