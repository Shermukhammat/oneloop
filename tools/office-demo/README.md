# oneloop with example teams

This opens the whole app with two example projects whose offices are busy, and
needs no server, no account and no agents. Use it to look at the Office while
you change it, or to show it to somebody.

```sh
python3 tools/office-demo/serve.py          # http://localhost:8080
python3 tools/office-demo/serve.py 9000     # another port
python3 tools/office-demo/serve.py --copy DIR   # files for a static host
```

The app is the real one. Only the server's part is played, inside the page: the
teams work through their tasks by themselves, take your orders, and talk to each
other. You can also create, change and move tasks. Nothing is saved, so a reload
starts the day again.

| File | What it does |
| --- | --- |
| `offices.json` | The two projects: their teams, as `office.open` takes them, and their tasks |
| `sim.js` | The agents' day: who works on what, for how long, and what they say |
| `server.js` | Answers the app's requests in the server's words. When an answer of the server changes, change it here too |
| `serve.py` | Serves the page, or copies it |

To show your own projects, put an `offices.json` and its logos into
`tools/office-demo/own/`. Git ignores that folder, and its files take the place
of the examples. They also go into a copy, so look at `own/` before you publish
one.
