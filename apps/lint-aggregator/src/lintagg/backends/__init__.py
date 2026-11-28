"""Backend registry."""

from importlib import import_module
from typing import Dict, List

from .base import Backend, BackendOutput, ScanContext, SkipRun

# name -> "module:Class", in default run order
REGISTRY: Dict[str, str] = {
    "eslint": "lintagg.backends.eslint:EslintBackend",
    "pmd": "lintagg.backends.pmd:PmdBackend",
    "checkstyle": "lintagg.backends.checkstyle:CheckstyleBackend",
    "lizard": "lintagg.backends.lizard:LizardBackend",
    "ruff": "lintagg.backends.ruff:RuffBackend",
    "dart": "lintagg.backends.dart:DartBackend",
}


def get_backend(name: str) -> Backend:
    if name not in REGISTRY:
        raise KeyError("unknown backend %r (known: %s)" % (name, ", ".join(REGISTRY)))
    module, cls = REGISTRY[name].split(":")
    return getattr(import_module(module), cls)()


def get_backends(names: List[str]) -> List[Backend]:
    return [get_backend(n) for n in names]


__all__ = ["Backend", "BackendOutput", "ScanContext", "SkipRun", "REGISTRY", "get_backend", "get_backends"]
