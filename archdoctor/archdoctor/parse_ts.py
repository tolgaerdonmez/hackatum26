"""Stage 2 - Parse (TypeScript): file -> set of repo files it imports."""
import re, posixpath

STATIC = re.compile(r"""(?:import|export)\s+(?:type\s+)?(?:[\w*${}\s,]+?\s*from\s*)?['"]([^'"\n]+)['"]""")
DYNAMIC = re.compile(r"""import\(\s*['"]([^'"\n]+)['"]\s*\)""")
EXTS = ("", ".ts", ".tsx", "/index.ts", "/index.tsx")

class TsResolver:
    def __init__(self, files):
        self.known = {f.path for f in files}

    def _try(self, base):
        for e in EXTS:
            if base + e in self.known:
                return base + e
        return None

    def resolve(self, importer, spec):
        d = posixpath.dirname(importer)
        if spec.startswith("."):
            return self._try(posixpath.normpath(posixpath.join(d, spec)))
        # Non-relative ('app/foo/bar'): try it against each ancestor directory of the importer.
        # Heuristic that emulates tsconfig baseUrl without parsing tsconfig.
        while True:
            hit = self._try(posixpath.normpath(posixpath.join(d, spec)) if d else spec)
            if hit:
                return hit
            if not d:
                return None
            d = posixpath.dirname(d)

    def imports_of(self, f):
        specs = STATIC.findall(f.text) + DYNAMIC.findall(f.text)
        out = []
        for s in specs:
            t = self.resolve(f.path, s)
            if t and t != f.path:
                out.append(t)
        return out
