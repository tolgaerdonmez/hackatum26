"""Pipeline trace: append-only JSONL events of one run (schema: apps/pipeline-replay/README.md, "Event log").

Off unless ``PIPELINE_TRACE_FILE`` names the log; ``PIPELINE_TRACE=0`` turns it off even then. The pipeline runner
(apps/pipeline-replay) sets ``PIPELINE_TRACE_FILE``, ``PIPELINE_RUN_ID``, ``PIPELINE_TRACE_ID`` and
``PIPELINE_PARENT_SPAN_ID`` so that every component writes into one log under one run id.
Tracing only appends to that file: it never changes ``findings.json`` or any other output.
"""

import json
import os
import secrets
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Dict, Iterator, Optional

COMPONENT = "lint-aggregator"
SCHEMA_VERSION = 1


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_span_id() -> str:
    return secrets.token_hex(8)


def new_trace_id() -> str:
    return secrets.token_hex(16)


class Span:
    """An open span: set ``result`` (and ``status``) before it ends."""

    def __init__(self, span_id: str, parent: Optional[str]):
        self.id = span_id
        self.parent = parent
        self.result: Dict[str, Any] = {}
        self.status = "ok"


class Tracer:
    def __init__(self, path: Optional[str] = None, run_id: Optional[str] = None, parent: Optional[str] = None,
                 trace_id: Optional[str] = None, component: str = COMPONENT):
        self.path = path
        self.component = component
        self.run_id = run_id or "run-%d" % int(time.time())
        self.root_parent = parent
        self.trace_id = trace_id
        self._lock = threading.Lock()
        self._local = threading.local()
        self._file = open(path, "a", encoding="utf-8") if path else None
        self.root: Optional[str] = None  # span that threads without their own stack fall back to

    @property
    def enabled(self) -> bool:
        return self._file is not None

    def _stack(self):
        stack = getattr(self._local, "stack", None)
        if stack is None:
            stack = self._local.stack = []
        return stack

    def current(self) -> Optional[str]:
        stack = self._stack()
        return stack[-1] if stack else (self.root or self.root_parent)

    def emit(self, event: Dict[str, Any]) -> None:
        if not self._file:
            return
        line = json.dumps({k: v for k, v in event.items() if v is not None}, separators=(",", ":"), default=str)
        with self._lock:
            self._file.write(line + "\n")
            self._file.flush()

    def _base(self, kind: str, phase: str, action: str, target: Optional[str], target_kind: Optional[str]) -> Dict[str, Any]:
        return {"v": SCHEMA_VERSION, "ts": _now(), "run_id": self.run_id, "kind": kind, "component": self.component,
                "phase": phase, "action": action, "target": target, "target_kind": target_kind}

    @contextmanager
    def span(self, phase: str, action: str, target: Optional[str] = None, target_kind: Optional[str] = None,
             args: Optional[Dict[str, Any]] = None, root: bool = False) -> Iterator[Span]:
        """A start event now, an end event (with duration, status and result) when the block exits."""
        if not self._file:
            yield Span("", None)
            return
        span = Span(new_span_id(), self.current())
        start = self._base("start", phase, action, target, target_kind)
        start.update(span_id=span.id, parent_id=span.parent, args=args or None,
                     trace_id=self.trace_id if root else None)
        self.emit(start)
        if root:
            self.root = span.id
        self._stack().append(span.id)
        began = time.monotonic()
        try:
            yield span
        except BaseException as exc:
            span.status = "error"
            span.result.setdefault("error", "%s: %s" % (type(exc).__name__, exc))
            raise
        finally:
            self._stack().pop()
            end = self._base("end", phase, action, target, target_kind)
            end.update(span_id=span.id, parent_id=span.parent, status=span.status, result=span.result or None,
                       duration_ms=round((time.monotonic() - began) * 1000, 1))
            self.emit(end)

    def point(self, phase: str, action: str, target: Optional[str] = None, target_kind: Optional[str] = None,
              result: Optional[Dict[str, Any]] = None, args: Optional[Dict[str, Any]] = None) -> None:
        """An instantaneous event inside the current span."""
        if not self._file:
            return
        event = self._base("point", phase, action, target, target_kind)
        event.update(parent_id=self.current(), args=args or None, result=result or None)
        self.emit(event)

    def close(self) -> None:
        if self._file:
            self._file.close()
            self._file = None


_TRACER: Optional[Tracer] = None


def tracer() -> Tracer:
    """The process-wide tracer, configured from the environment on first use."""
    global _TRACER
    if _TRACER is None:
        env = os.environ
        path = env.get("PIPELINE_TRACE_FILE") or None
        if env.get("PIPELINE_TRACE", "1") == "0":
            path = None
        _TRACER = Tracer(path, env.get("PIPELINE_RUN_ID"), env.get("PIPELINE_PARENT_SPAN_ID") or None,
                         env.get("PIPELINE_TRACE_ID") or None)
    return _TRACER


def set_tracer(t: Optional[Tracer]) -> None:
    """Replace the process-wide tracer (tests)."""
    global _TRACER
    _TRACER = t
