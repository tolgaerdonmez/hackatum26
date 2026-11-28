"""Stage 1 (history) - churn, authors, hotspots and change coupling from `git log`.

Design choices (the 'how much history?' question):
  * a TIME WINDOW (default 12 months), not the whole history: recent behaviour predicts
    future pain better than 10-year-old churn, and it keeps the run fast;
  * merge commits are skipped (they duplicate their parents' changes);
  * commits touching more than MAX_FILES source files (mass renames, reformatting, bulk
    migrations) count for churn but NOT for change coupling, because they would link
    everything to everything.
"""
import re, subprocess, math
from collections import defaultdict, Counter
from itertools import combinations
from .schema import Finding, Edge

MAX_FILES = 50          # commits touching more source files than this are ignored for coupling
MIN_COCHANGES = 8       # a module pair must co-change at least this often ...
MIN_CONFIDENCE = 0.25   # ... and in at least this share of the rarer module's commits

def _new_path(p):
    """numstat shows renames as 'a/{old => new}/b' or 'old => new'; return the new path."""
    if "=>" not in p:
        return p
    m = re.match(r"^(.*)\{(.*) => (.*)\}(.*)$", p)
    if m:
        pre, _a, b, post = m.groups()
        return (pre + b + post).replace("//", "/")
    return p.split(" => ")[1]

def read_log(repo, since):
    fmt = "--format=%x1e%H%x1f%ae%x1f%at%x1f%s"
    out = subprocess.run(
        ["git", "-C", repo, "log", f"--since={since}", "--no-merges", "--numstat", "-M", "--relative", fmt],
        capture_output=True, text=True, errors="ignore", check=True).stdout
    commits = []
    for chunk in out.split("\x1e")[1:]:
        lines = chunk.split("\n")
        sha, email, ts, subject = (lines[0].split("\x1f") + ["", "", "", ""])[:4]
        files = []
        for ln in lines[1:]:
            parts = ln.split("\t")
            if len(parts) == 3:
                a, d, path = parts
                files.append((_new_path(path), int(a) if a.isdigit() else 0, int(d) if d.isdigit() else 0))
        commits.append({"sha": sha, "author": email, "ts": int(ts or 0), "subject": subject, "files": files})
    return commits

def is_truncated(repo, since):
    """True only if the clone is shallow AND its oldest commit is newer than the window start."""
    sh = subprocess.run(["git", "-C", repo, "rev-parse", "--is-shallow-repository"],
                        capture_output=True, text=True).stdout.strip() == "true"
    if not sh:
        return False
    cut = subprocess.run(["git", "-C", repo, "rev-parse", f"--since={since}"],
                         capture_output=True, text=True).stdout.strip()      # '--max-age=<unix ts>'
    ts = subprocess.run(["git", "-C", repo, "log", "--format=%at"], capture_output=True, text=True).stdout.split()
    return bool(cut.startswith("--max-age=") and ts and int(ts[-1]) > int(cut.split("=")[1]))

def analyze_history(repo, since, files, mod_of):
    """Returns (file_stats, module_stats, cochange, summary)."""
    loc = {f.path: f.loc for f in files}
    commits = read_log(repo, since)
    fs = defaultdict(lambda: {"commits": 0, "churn": 0, "authors": set(), "last": 0})
    ms = defaultdict(lambda: {"commits": 0, "churn": 0, "authors": set()})
    co = Counter(); co_subjects = defaultdict(list)
    skipped = 0
    for c in commits:
        known = [(p, a, d) for p, a, d in c["files"] if p in loc and p in mod_of]
        if not known:
            continue
        mods = set()
        for p, a, d in known:
            s = fs[p]; s["commits"] += 1; s["churn"] += a + d; s["authors"].add(c["author"])
            s["last"] = max(s["last"], c["ts"])
            m = mod_of[p]; mods.add(m)
            ms[m]["churn"] += a + d; ms[m]["authors"].add(c["author"])
        for m in mods:
            ms[m]["commits"] += 1
        if len(known) > MAX_FILES:
            skipped += 1
            continue
        for lang in {m.split(":")[0] for m in mods}:        # same-language pairs only
            for a, b in combinations(sorted(m for m in mods if m.startswith(lang + ":")), 2):
                co[(a, b)] += 1
                if len(co_subjects[(a, b)]) < 3:
                    co_subjects[(a, b)].append(c["subject"][:90])
    summary = {"since": since, "commits": len(commits), "files_touched": len(fs),
               "bulk_commits_ignored_for_coupling": skipped, "truncated_by_shallow_clone": is_truncated(repo, since)}
    return fs, ms, (co, co_subjects), summary

def apply_to_nodes(nodes, module_stats):
    for n in nodes:
        s = module_stats.get(n.id)
        if s:
            n.churn = s["churn"]; n.authors = len(s["authors"]); n.metrics["commits"] = s["commits"]

def hotspot_findings(file_stats, files, mod_of, top=15):
    """hotspot = changes often AND is big. Complexity proxy = LOC (no real complexity metric yet).
    score = percentile(commits) x percentile(loc), so both must be high."""
    loc = {f.path: f.loc for f in files}
    paths = [p for p in file_stats if p in loc]
    if len(paths) < 2:
        return []
    def pct(vals):
        order = sorted(set(vals)); rank = {v: i / (len(order) - 1 or 1) for i, v in enumerate(order)}
        return rank
    rc = pct([file_stats[p]["commits"] for p in paths]); rl = pct([loc[p] for p in paths])
    scored = sorted(((rc[file_stats[p]["commits"]] * rl[loc[p]], p) for p in paths), reverse=True)[:top]
    out = []
    for sc, p in scored:
        s = file_stats[p]
        out.append(Finding(id=f"hotspot:{p}", type="hotspot", severity=round(sc, 2),
                           nodes=[mod_of[p]],
                           evidence={"file": p, "commits": s["commits"], "churn": s["churn"],
                                     "authors": len(s["authors"]), "loc": loc[p]}))
    return out

def cochange_findings(cochange, module_stats, import_pairs):
    """Hidden coupling: modules that keep changing together although neither imports the other."""
    co, subjects = cochange
    out, edges = [], []
    mx = max(co.values(), default=1)
    for (a, b), n in co.items():
        if n < MIN_COCHANGES:
            continue
        conf = n / min(module_stats[a]["commits"], module_stats[b]["commits"])
        if conf < MIN_CONFIDENCE:
            continue
        edges.append(Edge(src=a, dst=b, type="co-changes", weight=n, confidence=round(conf, 2),
                          examples=subjects[(a, b)]))
        if (a, b) not in import_pairs and (b, a) not in import_pairs:
            out.append(Finding(id=f"cochange:{a}<->{b}", type="change-coupling",
                               severity=round(0.5 * conf + 0.5 * n / mx, 2), nodes=[a, b],
                               evidence={"co_commits": n, "confidence": round(conf, 2),
                                         "sample_commits": subjects[(a, b)]}))
    return sorted(out, key=lambda f: -f.severity), edges
