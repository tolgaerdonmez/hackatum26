"""Stage 2 - Parse (Java): file -> set of repo files it imports."""
import re, os

PKG = re.compile(r"^\s*package\s+([\w.]+)\s*;", re.M)
IMP = re.compile(r"^\s*import\s+(?:static\s+)?([\w.]+?)(\.\*)?\s*;", re.M)

class JavaResolver:
    def __init__(self, files):
        self.fqcn = {}     # "a.b.ClassName" -> path
        self.pkg = {}      # "a.b"           -> any path in that package (for wildcards)
        self.pkg_of = {}
        for f in files:
            m = PKG.search(f.text)
            if not m:
                continue
            pkg = m.group(1)
            self.pkg_of[f.path] = pkg
            self.fqcn[f"{pkg}.{os.path.splitext(os.path.basename(f.path))[0]}"] = f.path
            self.pkg.setdefault(pkg, f.path)

    def imports_of(self, f):
        targets = []
        for name, _wild in IMP.findall(f.text):
            parts = name.split(".")
            hit = None
            # strip trailing segments: handles nested classes and static members
            for i in range(len(parts), 0, -1):
                cand = ".".join(parts[:i])
                if cand in self.fqcn:
                    hit = self.fqcn[cand]; break
                if cand in self.pkg and i == len(parts):   # wildcard on a package
                    hit = self.pkg[cand]; break
            if hit and hit != f.path:
                targets.append(hit)
        return targets
