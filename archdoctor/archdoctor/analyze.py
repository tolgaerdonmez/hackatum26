"""Stage 5 - Analyze: coupling metrics and dependency cycles (deterministic)."""
from collections import defaultdict
from .schema import Finding

def tarjan_scc(graph):
    index, low, onstack, stack, out, counter = {}, {}, set(), [], [], 0
    for root in graph:
        if root in index:
            continue
        index[root] = low[root] = counter; counter += 1
        stack.append(root); onstack.add(root)
        work = [(root, iter(graph[root]))]
        while work:
            v, it = work[-1]
            advanced = False
            for w in it:
                if w not in index:
                    index[w] = low[w] = counter; counter += 1
                    stack.append(w); onstack.add(w)
                    work.append((w, iter(graph.get(w, ())))); advanced = True; break
                elif w in onstack:
                    low[v] = min(low[v], index[w])
            if advanced:
                continue
            work.pop()
            if work:
                u = work[-1][0]; low[u] = min(low[u], low[v])
            if low[v] == index[v]:
                comp = []
                while True:
                    w = stack.pop(); onstack.discard(w); comp.append(w)
                    if w == v:
                        break
                out.append(comp)
    return out

def coupling_metrics(nodes, edges):
    fin, fout = defaultdict(set), defaultdict(set)
    for e in edges:
        fout[e.src].add(e.dst); fin[e.dst].add(e.src)
    for n in nodes:
        i, o = len(fin[n.id]), len(fout[n.id])
        n.metrics.update(fan_in=i, fan_out=o, instability=round(o / (i + o), 2) if i + o else 0.0)

def find_cycles(nodes, edges):
    graph = {n.id: [] for n in nodes}
    w = {}
    for e in edges:
        graph[e.src].append(e.dst); w[(e.src, e.dst)] = e.weight
    findings = []
    for comp in tarjan_scc(graph):
        if len(comp) < 2:
            continue
        cs = set(comp)
        internal = sorted(((a, b, w[(a, b)]) for (a, b) in w if a in cs and b in cs), key=lambda x: x[2])
        # PLACEHOLDER severity: grows with cycle size. Tune it in stage 5/7.
        sev = min(1.0, 0.3 + 0.07 * len(comp))
        findings.append(Finding(
            id=f"cycle:{sorted(comp)[0]}", type="cycle", severity=round(sev, 2), nodes=sorted(comp),
            evidence={"size": len(comp), "internal_edges": len(internal),
                      "cheapest_edges_to_cut": [list(x) for x in internal[:5]]}))
    return sorted(findings, key=lambda f: -f.severity)


# ---------------------------------------------------------------- layering
import random
from collections import Counter

def infer_layers(nodes, edges, lang, seed=0):
    """Order modules foundation-first so that as little import weight as possible points
    'upwards'. Minimising that weight is the feedback-arc-set problem (NP-hard), so this is
    a heuristic: several starting orders + insertion local search. The result is an UPPER
    BOUND on the true minimum, and the ordering is an inference, not documented truth."""
    ids = sorted(n.id for n in nodes if n.lang == lang and not n.metrics.get("is_root"))
    idx = {m: i for i, m in enumerate(ids)}
    el = sorted((idx[e.src], idx[e.dst], e.weight) for e in edges if e.src in idx and e.dst in idx)
    n = len(ids)

    def cost(order):
        pos = [0] * n
        for p, i in enumerate(order):
            pos[i] = p
        return sum(w for i, j, w in el if pos[j] > pos[i])

    w_in, w_out, d_in, d_out = [0] * n, [0] * n, [set() for _ in range(n)], [set() for _ in range(n)]
    for i, j, w in el:
        w_out[i] += w; w_in[j] += w; d_out[i].add(j); d_in[j].add(i)
    starts = [
        sorted(range(n), key=lambda i: -(w_in[i] - w_out[i])),
        sorted(range(n), key=lambda i: -(len(d_in[i]) - len(d_out[i]))),
        sorted(range(n), key=lambda i: w_out[i]),
    ]
    rng = random.Random(seed)
    for _ in range(4):
        o = list(range(n)); rng.shuffle(o); starts.append(o)

    best, best_cost = None, None
    for order in starts:
        order = list(order); cur = cost(order)
        for _ in range(40):
            improved = False
            for node in list(order):
                base = [x for x in order if x != node]
                trial_best, trial_pos = cur, None
                for p in range(n):
                    cand = base[:p] + [node] + base[p:]
                    c = cost(cand)
                    if c < trial_best:
                        trial_best, trial_pos = c, p
                if trial_pos is not None:
                    order = base[:trial_pos] + [node] + base[trial_pos:]
                    cur = trial_best; improved = True
            if not improved:
                break
        if best_cost is None or cur < best_cost:
            best, best_cost = order, cur
    return [ids[i] for i in best], best_cost, sum(w for _, _, w in el)

def layer_findings(nodes, edges, file_edges, mod_of, lang, file_stats=None):
    """layer-violation findings (one per module pair going the wrong way) + per-file stats."""
    order, vio_cost, total = infer_layers(nodes, edges, lang)
    pos = {m: i for i, m in enumerate(order)}
    by_id = {n.id: n for n in nodes}
    for m, p in pos.items():
        by_id[m].metrics["layer"] = p

    bad = [e for e in edges if e.src in pos and e.dst in pos and pos[e.dst] > pos[e.src]]
    pair_files = defaultdict(Counter)
    file_vio = Counter()
    for (a, b), cnt in file_edges.items():
        ma, mb = mod_of.get(a), mod_of.get(b)
        if ma in pos and mb in pos and pos[mb] > pos[ma]:
            pair_files[(ma, mb)][a] += cnt
            file_vio[a] += cnt

    mx = max((e.weight for e in bad), default=1)
    activity = {}
    if file_stats:      # recent commits in the violating source files of each module pair
        for k, pf in pair_files.items():
            activity[k] = sum(file_stats[f]["commits"] for f in pf if f in file_stats)
    amx = max(activity.values(), default=0) or 1
    findings = []
    for e in sorted(bad, key=lambda e: -e.weight):
        pf = pair_files[(e.src, e.dst)]
        findings.append(Finding(
            id=f"layer:{e.src}->{e.dst}", type="layer-violation",
            severity=round(e.weight / mx, 2),            # relative to the worst violation
            nodes=[e.src, e.dst],
            evidence={"weight": e.weight, "source_files": len(pf),
                      "top_source_files": [[f, c] for f, c in pf.most_common(3)],
                      "examples": e.examples,
                      "src_layer": pos[e.src], "dst_layer": pos[e.dst],
                      "recent_commits": activity.get((e.src, e.dst), 0)},
            # PLACEHOLDER ranking: severity, boosted up to 2x by how actively the code changes
            score=round(e.weight / mx * (1 + activity.get((e.src, e.dst), 0) / amx), 3)))

    ranked = file_vio.most_common()
    tot_v = sum(file_vio.values()) or 1
    stats = {"layer_order": order, "total_import_weight": total,
             "violating_weight": vio_cost,
             "violating_pct": round(100 * vio_cost / total, 1) if total else 0.0,
             "violating_module_pairs": len(bad),
             "violating_files": len(ranked),
             "top10_files_share_pct": round(100 * sum(c for _, c in ranked[:10]) / tot_v, 1),
             "top_files": [[f, c] for f, c in ranked[:10]]}
    # sanity: dropping the violating edges must leave an acyclic graph
    bad_set = {(e.src, e.dst) for e in bad}
    g = {m: [] for m in order}
    for e in edges:
        if e.src in pos and e.dst in pos and (e.src, e.dst) not in bad_set:
            g[e.src].append(e.dst)
    stats["acyclic_after_fix"] = all(len(c) == 1 for c in tarjan_scc(g))
    findings.sort(key=lambda f: -f.score)
    return findings, stats
