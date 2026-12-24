#!/usr/bin/env python3
"""Refuse to deploy a bundle that is not internally consistent.

Runs after the rebuild and before the upload. Everything it checks is something
that would show up as a broken page or a wrong number, not a style preference.
"""
import json, os, sys
site = sys.argv[1]
d = os.path.join(site, 'data')
fail = []

shards = sorted(f for f in os.listdir(d) if f.startswith('s') and f.endswith('.json')
                and f != 'symbols.json')
if len(shards) != 400:
    fail.append(f'expected 400 shards, found {len(shards)}')

try:
    syms = json.load(open(os.path.join(d, 'symbols.json')))
except Exception as e:
    print('symbols.json unreadable:', e); sys.exit(1)
# Entries flagged `nh` are symbols NSE lists that have no usable history here
# yet. They carry no series and no shard, so every check about the history has
# to be made against the rest.
hist = [m for m in syms if not m.get('nh')]
if len(hist) < 3000:
    fail.append(f'only {len(hist)} symbols with history; expected at least 3000')
if any('s' not in m for m in hist):
    fail.append('some symbols with history carry no shard index')

try:
    b = json.load(open(os.path.join(d, 'BUILD.json')))
except Exception as e:
    print('BUILD.json unreadable:', e); sys.exit(1)
st = b.get('stats', {})
if st.get('analysed') != len(hist):
    fail.append(f"stats cover {st.get('analysed')} symbols but the bundle has {len(hist)} with history")
if not (0.4 <= float(st.get('meanAuc', 0)) <= 0.6):
    fail.append(f"mean AUC {st.get('meanAuc')} is outside a believable range")
if not b.get('newest'):
    fail.append('BUILD.json has no newest session')

# every symbol must be inside the shard its index names, or the page 404s on it
cache, missing = {}, 0
for m in hist:
    k = f"s{m['s']:03d}.json"
    if k not in cache:
        try: cache[k] = json.load(open(os.path.join(d, k)))
        except Exception: cache[k] = {}
    if m['key'] not in cache[k]:
        missing += 1
if missing:
    fail.append(f'{missing} symbols are absent from the shard they point at')

if fail:
    print('REFUSING TO DEPLOY:')
    for f in fail: print('  -', f)
    sys.exit(1)
print(f"ok: {len(hist)} symbols with history "
      f"(+{len(syms) - len(hist)} listed, no history yet), newest {b['newest']}, "
      f"{b.get('atNewest','?')} at that session, mean AUC {st.get('meanAuc')}")
