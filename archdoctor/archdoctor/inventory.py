"""Stage 0: quick inventory -> how big is the repo, where is the code?
Usage: python -m archdoctor.inventory <repo> [depth]"""
import os, sys, collections

EXT = {".java": "java", ".ts": "ts"}
SKIP = {".git", "node_modules", "build", "dist", ".gradle", ".angular"}

def loc(path):
    try:
        with open(path, "rb") as f:
            return sum(1 for _ in f)
    except OSError:
        return 0

def main(repo, depth=2):
    by_lang = collections.Counter(); files = collections.Counter()
    by_dir = collections.defaultdict(collections.Counter)
    for root, dirs, fs in os.walk(repo):
        dirs[:] = [d for d in dirs if d not in SKIP]
        rel = os.path.relpath(root, repo)
        for f in fs:
            lang = EXT.get(os.path.splitext(f)[1])
            if not lang: continue
            n = loc(os.path.join(root, f))
            by_lang[lang] += n; files[lang] += 1
            key = "/".join(rel.split(os.sep)[:depth])
            by_dir[key][lang] += n
    print("LANGUAGE TOTALS")
    for l in by_lang: print(f"  {l:5} {files[l]:6} files {by_lang[l]:9} LOC")
    print("\nTOP DIRECTORIES (LOC)")
    ranked = sorted(by_dir.items(), key=lambda kv: -sum(kv[1].values()))[:15]
    for d, c in ranked: print(f"  {sum(c.values()):8}  {d}  {dict(c)}")

if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 2)
