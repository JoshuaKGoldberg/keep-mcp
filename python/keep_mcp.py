#!/usr/bin/env python
"""Python client for the keep-mcp daemon, for Python callers such as a remote connector (see the README).

Import it from this folder, or from a symlink to this file: client_call, KeepError, warm, tool_list, TOOLS, WRITES and
annotations, all served by the TypeScript daemon over its unix socket. Run as a program, it hands over to the
TypeScript CLI.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
CLI = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "dist", "cli.mjs")
DIR = os.environ.get("KEEP_MCP_DIR") or os.path.join(HOME, ".local/share/keep-mcp")
SOCK = os.path.join(DIR, "run", "keep.sock")
LOG = os.environ.get("KEEP_MCP_LOG") or (
    os.path.join(HOME, "Library/Logs/keep-mcp.log") if sys.platform == "darwin" else os.path.join(DIR, "keep-mcp.log")
)


def _config_node():
    """config.json's "node": the Node to start the daemon with, for callers whose PATH has none (such as launchd's)."""
    try:
        with open(os.path.join(DIR, "config.json")) as f:
            return json.load(f).get("node")
    except (OSError, ValueError, AttributeError):
        return None


# These mirror src/server/protocol.ts (src/server/protocol.test.ts checks they match).
STOP_GRACE_S = 60
CONNECT_PATIENCE_S = STOP_GRACE_S + 15
SPAWN_EVERY_S = 3
CALL_TIMEOUT_S = 120
ABSENT_RETRY_S = 0.05
RETRY_S = 0.1
# this client's own: how long warming up and listing the tools may take
WARM_TIMEOUT_S = 30
LIST_TIMEOUT_S = 15
LIST_TOOLS = "__tools__"
WARM_UP = "__warm__"


def _node():
    node = os.environ.get("KEEP_MCP_NODE") or _config_node()
    return node if node and os.path.exists(node) else (shutil.which("node") or "node")


class KeepError(Exception):
    """A failure Keep or the daemon explains; code is the daemon's (ambiguous, internal, not_found, refused, signed_out,
    unavailable), or None for one this client raises itself."""

    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


def _spawn():
    os.makedirs(os.path.dirname(SOCK), mode=0o700, exist_ok=True)
    with open(LOG, "ab") as log:
        subprocess.Popen([_node(), CLI, "--daemon"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=log,
                         start_new_session=True, close_fds=True)


def _request(req, timeout=CALL_TIMEOUT_S):
    """One request to the daemon (protocol: src/server/protocol.ts), starting it if needed. Sends again only when
    nothing can have run: no daemon, a restart, or a daemon gone before accepting (or mid-way through a read)."""
    start, spawned = time.time(), 0.0
    while time.time() - start < CONNECT_PATIENCE_S:
        conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            conn.connect(SOCK)
        except (FileNotFoundError, ConnectionRefusedError):
            conn.close()
            if time.time() - spawned > SPAWN_EVERY_S:
                _spawn()
                spawned = time.time()
            time.sleep(ABSENT_RETRY_S)
            continue
        accepted = write = False
        try:
            with conn:
                conn.settimeout(timeout)
                conn.sendall(json.dumps(req).encode() + b"\n")
                for line in conn.makefile("rb"):
                    try:
                        frame = json.loads(line)
                    except ValueError:
                        break  # garbled: treated like a dropped connection, as the TypeScript client does
                    if frame.get("restart"):
                        break  # new code: it didn't run the call
                    if frame.get("accepted"):
                        accepted, write = True, bool(frame.get("write"))
                        continue
                    return frame
        except socket.timeout:
            raise KeepError(f"Keep didn't answer in {timeout}s." + (" Don't retry the change: read the note first." if write else ""))
        except (ConnectionResetError, BrokenPipeError):
            pass
        if accepted and write:
            raise KeepError("The Keep daemon stopped mid-call. Don't retry: read the note first (keep_history shows saved changes).")
        time.sleep(RETRY_S)
    raise KeepError(f"The Keep daemon isn't answering; see {LOG}.")


def client_call(name, args, timeout=CALL_TIMEOUT_S, caller="bridge"):
    reply = _request({"name": name, "args": args, "caller": caller}, timeout)
    if not reply.get("ok"):
        raise KeepError(reply.get("error") or "Keep failed.", reply.get("code"))
    return reply["result"]


def warm():
    """Open Keep's tab and sync, so the next call is fast."""
    try:
        _request({"name": WARM_UP}, WARM_TIMEOUT_S)
    except KeepError:
        pass


_tools = None


def tool_list():
    """The daemon's tools: [{name, description, inputSchema, annotations}] (empty if Keep can't be reached)."""
    global _tools
    if _tools is None:
        try:
            _tools = _request({"name": LIST_TOOLS}, LIST_TIMEOUT_S)["result"]
        except Exception as e:  # callers such as the bridge must still start if Keep can't
            print(f"keep_mcp: couldn't load the tool list ({e})", file=sys.stderr)
            return []
    return _tools


def annotations(name):
    return dict(next((t["annotations"] for t in tool_list() if t["name"] == name), {}))


def __getattr__(name):
    """TOOLS and WRITES, the old module's attributes, loaded from the daemon on first use (so importing is free)."""
    if name == "TOOLS":
        # (description, schema, handler): the old module's shape; the handler lives in the daemon now
        return {t["name"]: (t["description"], t["inputSchema"], None) for t in tool_list()}
    if name == "WRITES":
        return {t["name"] for t in tool_list() if not t["annotations"].get("readOnlyHint")}
    raise AttributeError(name)


if __name__ == "__main__":
    os.execv(_node(), [_node(), CLI] + sys.argv[1:])
