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
if len(syms) < 3000:
    fail.append(f'only {len(syms)} symbols; expected at least 3000')

try:
    b = json.load(open(os.path.join(d, 'BUILD.json')))
except Exception as e:
    print('BUILD.json unreadable:', e); sys.exit(1)
st = b.get('stats', {})
if st.get('analysed') != len(syms):
    fail.append(f"stats cover {st.get('analysed')} symbols but the bundle has {len(syms)}")
if not (0.4 <= float(st.get('meanAuc', 0)) <= 0.6):
    fail.append(f"mean AUC {st.get('meanAuc')} is outside a believable range")
if not b.get('newest'):
    fail.append('BUILD.json has no newest session')

# every symbol must be inside the shard its index names, or the page 404s on it
cache, missing = {}, 0
for m in syms:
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
print(f"ok: {len(syms)} symbols, newest {b['newest']}, "
      f"{b.get('atNewest','?')} at that session, mean AUC {st.get('meanAuc')}")
