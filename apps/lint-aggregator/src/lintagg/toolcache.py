"""Per-user cache for pinned tools, verified downloads and a subprocess helper."""

import hashlib
import os
import shutil
import subprocess
import tempfile
import threading
import urllib.request
import zipfile
from pathlib import Path
from typing import Callable, Dict, Mapping, Optional, Sequence


class ToolError(RuntimeError):
    """A tool could not be installed or run."""


_locks: Dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def cache_root() -> Path:
    env = os.environ.get("LINTAGG_CACHE")
    if env:
        return Path(env)
    base = os.environ.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return Path(base) / "lintagg"


def install_once(cache: Path, name: str, install: Callable[[Path], None]) -> Path:
    """Return ``cache/name``, creating it with ``install(tmp_dir)`` if it does not exist yet.

    ``name`` should contain the pinned version, e.g. ``pmd-7.9.0``. The install runs in a temporary
    sibling directory that is renamed into place only when it succeeds.
    """
    dest = cache / name
    with _locks_guard:
        lock = _locks.setdefault(str(dest), threading.Lock())
    with lock:
        if dest.is_dir():
            return dest
        cache.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix=name + ".tmp-", dir=str(cache)))
        try:
            install(tmp)
            os.replace(str(tmp), str(dest))
        except BaseException:
            shutil.rmtree(str(tmp), ignore_errors=True)
            raise
        return dest


def download(url: str, sha256: str, dest: Path) -> None:
    """Download ``url`` to ``dest`` and verify its SHA-256."""
    digest = hashlib.sha256()
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "lintagg"})
        with urllib.request.urlopen(request, timeout=120) as response, open(str(dest), "wb") as out:
            for chunk in iter(lambda: response.read(1 << 20), b""):
                digest.update(chunk)
                out.write(chunk)
    except OSError as exc:
        raise ToolError("download failed: %s: %s" % (url, exc))
    if digest.hexdigest() != sha256.lower():
        dest.unlink()
        raise ToolError("checksum mismatch for %s: got %s, expected %s" % (url, digest.hexdigest(), sha256))


def unzip(archive: Path, dest: Path) -> None:
    """Extract a zip archive, keeping executable bits."""
    with zipfile.ZipFile(str(archive)) as zf:
        for info in zf.infolist():
            target = os.path.realpath(os.path.join(str(dest), info.filename))
            if not target.startswith(os.path.realpath(str(dest)) + os.sep):
                raise ToolError("unsafe path in archive: %s" % info.filename)
            extracted = zf.extract(info, str(dest))
            mode = (info.external_attr >> 16) & 0o777
            if mode and not info.is_dir():
                os.chmod(extracted, mode)


def run(
    cmd: Sequence[str],
    cwd: Optional[Path] = None,
    env: Optional[Mapping[str, str]] = None,
    timeout: Optional[float] = None,
    ok_codes: Sequence[int] = (0,),
) -> subprocess.CompletedProcess:
    """Run a command, capturing output as text. Raises ToolError on a missing binary, timeout or bad exit code."""
    full_env = dict(os.environ)
    if env:
        full_env.update(env)
    try:
        proc = subprocess.run(
            [str(c) for c in cmd],
            cwd=str(cwd) if cwd else None,
            env=full_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            universal_newlines=True,
            errors="replace",
            timeout=timeout,
        )
    except FileNotFoundError:
        raise ToolError("command not found: %s" % cmd[0])
    except subprocess.TimeoutExpired:
        raise ToolError("timed out after %ss: %s" % (timeout, cmd[0]))
    if proc.returncode not in ok_codes:
        tail = (proc.stderr or proc.stdout or "").strip()[-2000:]
        raise ToolError("%s exited with %d: %s" % (os.path.basename(str(cmd[0])), proc.returncode, tail))
    return proc
