"""Stage 3 - Model: files -> modules, file edges -> weighted module edges."""
from collections import defaultdict, Counter
from .schema import Node, Edge
from .parse_java import JavaResolver
from .parse_ts import TsResolver

ROOTS = set()   # modules made of files sitting directly in the module-layer folder (entry points)

def _module_map(files):
    """Auto-detect modules without configuration.
    Per language and top-level directory, build a directory tree and descend into the
    child that holds the bulk (>=70%) of the files, as long as the current directory has
    no files of its own (src/main/java/de/tum/...). The first directory where the code
    fans out is the 'module layer'; each of its children is one module."""
    mod_of = {}
    groups = defaultdict(list)
    for f in files:
        top = f.path.split("/")[0] if "/" in f.path else ""
        groups[(f.lang, top)].append(f)
    lang_total = Counter(f.lang for f in files)
    for (lang, top), fs in groups.items():
        if len(fs) < 0.10 * lang_total[lang]:      # small side project (docs, scripts, tooling)
            for f in fs:
                mod_of[f.path] = f"{lang}:~other/{top or '.'}"
            continue
        root = {"dirs": {}, "files": 0, "total": 0}
        for f in fs:
            node = root
            node["total"] += 1
            for seg in f.path.split("/")[:-1]:
                node = node["dirs"].setdefault(seg, {"dirs": {}, "files": 0, "total": 0})
                node["total"] += 1
            node["files"] += 1
        node, base = root, []
        while node["files"] == 0 and node["dirs"]:
            seg, child = max(node["dirs"].items(), key=lambda kv: kv[1]["total"])
            if child["total"] < 0.7 * node["total"]:
                break
            node = child; base.append(seg)
        for f in fs:
            dirs = f.path.split("/")[:-1]
            if dirs[:len(base)] != base:            # stray files outside the main tree
                m = "~other/" + ("/".join(dirs[:3]) or ".")
            elif len(dirs) <= len(base):
                m = "/".join(base) or "."
                ROOTS.add(f"{lang}:{m}")
            else:
                m = "/".join(base + [dirs[len(base)]])
            mod_of[f.path] = f"{lang}:{m}"
    return mod_of

def build(files):
    files = sorted(files, key=lambda f: f.path)   # deterministic regardless of OS listing order
    by_lang = defaultdict(list)
    for f in files:
        by_lang[f.lang].append(f)
    resolvers = {"java": JavaResolver(by_lang["java"]), "ts": TsResolver(by_lang["ts"])}

    file_edges = Counter()
    for f in files:
        for t in resolvers[f.lang].imports_of(f):
            file_edges[(f.path, t)] += 1

    ROOTS.clear()
    mod_of = _module_map(files)
    # drop files outside the main source tree (templates, scripts, docs code...)
    files = [f for f in files if "~other" not in mod_of[f.path]]
    file_edges = Counter({(a, b): n for (a, b), n in file_edges.items()
                          if a in mod_of and b in mod_of
                          and "~other" not in mod_of[a] and "~other" not in mod_of[b]})
    loc = Counter(); nfiles = Counter()
    for f in files:
        loc[mod_of[f.path]] += f.loc; nfiles[mod_of[f.path]] += 1

    edge_w = Counter(); ex = defaultdict(list)
    for (a, b), n in file_edges.items():
        ma, mb = mod_of[a], mod_of[b]
        if ma == mb:
            continue
        edge_w[(ma, mb)] += n
        if len(ex[(ma, mb)]) < 3:
            ex[(ma, mb)].append([a, b])

    nodes = [Node(id=m, kind="module", lang=m.split(":")[0], path=m.split(":", 1)[1],
                  loc=loc[m], metrics={"files": nfiles[m], "is_root": m in ROOTS}) for m in loc]
    edges = [Edge(src=a, dst=b, type="imports", weight=w, examples=ex[(a, b)])
             for (a, b), w in edge_w.items()]
    return nodes, edges, file_edges, mod_of
