#!/usr/bin/env python3
"""StockSeer data refresh.

Rebuilds the whole bundle the page reads: ten years of daily bars per symbol,
brought up to the last completed NSE session.

  history   adjusted for splits and bonuses, from two community mirrors
  recent    NSE's own daily full bhavcopy, which is authoritative but NOT
            split-adjusted -- so a recent bar is only accepted when its
            PREV_CLOSE matches the close already held for the session before
            it. That chain check is also a split detector: on the day a split
            takes effect the chain breaks, the bar is refused, and the symbol
            waits for the mirrors to republish an adjusted history rather than
            silently acquiring a 1:5 cliff.

Usage:
  python3 -I refresh.py --hist DIR --eod2 DIR --bhav DIR --names DIR --out DIR
"""
import argparse, csv, collections, datetime, json, math, os, re, sys
from concurrent.futures import ProcessPoolExecutor

MAXBARS = 2500
MIN_BARS = 40
NSHARD = 400

ap = argparse.ArgumentParser()
ap.add_argument('--hist', required=True, help='clone of aswinv90/indian-historical-stock-price')
ap.add_argument('--eod2', required=True, help='clone of BennyThadikaran/eod2_data')
ap.add_argument('--bhav', required=True, help='clone of tilak999/NSE-Data-bank')
ap.add_argument('--names', required=True, help='directory holding sme_names.txt and extra_names.txt')
ap.add_argument('--equities', default='', help="NSE's EQUITY_L.csv, for listings too new to have history")
ap.add_argument('--out', required=True)
ap.add_argument('--work', default=None, help='scratch dir for per-symbol series (default <out>/../series)')
A = ap.parse_args()

EODD = os.path.join(A.eod2, 'daily')
BHAVD = os.path.join(A.bhav, 'data')
SER = A.work or os.path.join(os.path.dirname(os.path.abspath(A.out)), 'series')
os.makedirs(SER, exist_ok=True)
os.makedirs(os.path.join(A.out, 'data'), exist_ok=True)

fin = lambda v: v is not None and isinstance(v, (int, float)) and math.isfinite(v)

# ---------------------------------------------------------------- bhavcopy
def bhav_path(d):  return os.path.join(BHAVD, f'sec_bhavdata_full_{d}.csv')
def bhav_days():
    out = []
    for f in os.listdir(BHAVD):
        m = re.fullmatch(r'sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv', f)
        if m:
            dd, mm, yy = m.groups()
            out.append((f'{yy}-{mm}-{dd}', f'{dd}{mm}{yy}'))
    out.sort()
    return out

def load_bhav(day):
    out = {}
    with open(bhav_path(day), newline='') as fh:
        rdr = csv.reader(fh)
        head = [h.strip() for h in next(rdr)]
        ix = {h: i for i, h in enumerate(head)}
        for r in rdr:
            if len(r) < len(head): continue
            sym = r[ix['SYMBOL']].strip().upper()
            def f(k):
                v = r[ix[k]].strip()
                try: return float(v)
                except ValueError: return None
            rec = {'prev': f('PREV_CLOSE'), 'o': f('OPEN_PRICE'), 'h': f('HIGH_PRICE'),
                   'l': f('LOW_PRICE'), 'c': f('CLOSE_PRICE'), 'v': f('TTL_TRD_QNTY'),
                   'ser': r[ix['SERIES']].strip()}
            # one row per symbol; prefer the main traded series
            if sym not in out or rec['ser'] in ('EQ', 'SM'):
                out[sym] = rec
    return out

DAYS = bhav_days()[-6:]                 # the last handful of sessions is plenty
NEWEST = DAYS[-1][0]
CUTOFF = (datetime.date.fromisoformat(NEWEST) - datetime.timedelta(days=12)).isoformat()
print(f'bhavcopy sessions available: {DAYS[0][0]} .. {NEWEST}')

# ------------------------------------------------------------------ names
def read_pairs(path):
    out = {}
    if os.path.exists(path):
        for line in open(path):
            if '|' in line:
                k, v = line.strip().split('|', 1)
                out[k.strip()] = v.strip()
    return out
SME_NAMES   = read_pairs(os.path.join(A.names, 'sme_names.txt'))
EXTRA_NAMES = read_pairs(os.path.join(A.names, 'extra_names.txt'))

nse_list, bse_list = {}, {}
with open(os.path.join(A.hist, 'stock_list_nse.csv'), newline='') as fh:
    for r in csv.DictReader(fh):
        k = (r['SYMBOL'] or '').strip()
        if k: nse_list[k] = (r['NAME OF COMPANY'] or '').strip()
with open(os.path.join(A.hist, 'stock_list_bse.csv'), newline='') as fh:
    for r in csv.DictReader(fh):
        k = (r['Tradingsymbol'] or '').strip()
        if k: bse_list[k] = (r['Issuer Name'] or '').strip()

# ------------------------------------------------------- series extraction
def clean(dates, O, H, L, C, V):
    d=[];o=[];h=[];l=[];c=[];v=[]
    for i in range(len(dates)):
        ci = C[i]
        if not fin(ci) or ci <= 0: continue
        oi = O[i] if fin(O[i]) and O[i] > 0 else ci
        hi = H[i] if fin(H[i]) and H[i] > 0 else max(oi, ci)
        li = L[i] if fin(L[i]) and L[i] > 0 else min(oi, ci)
        hi = max(hi, oi, ci); li = min(li, oi, ci)
        if hi < li: continue
        vi = V[i] if fin(V[i]) and V[i] >= 0 else 0
        d.append(dates[i]); o.append(oi); h.append(hi); l.append(li); c.append(ci); v.append(vi)
    return d, o, h, l, c, v

def tail(d, o, h, l, c, v):
    """Cut to the window actually shipped, before judging quality."""
    if len(c) <= MAXBARS:
        return d, o, h, l, c, v
    return d[-MAXBARS:], o[-MAXBARS:], h[-MAXBARS:], l[-MAXBARS:], c[-MAXBARS:], v[-MAXBARS:]

def quality(d, c, is_index=False):
    # Judged on the bars that will be bundled, never on history that gets
    # truncated away: several mirrors carry split-adjustment glitches from the
    # mid-2000s, and rejecting a symbol for bars nobody will ever see loses
    # perfectly good companies (JBM Auto was dropped for 2005 data).
    n = len(c)
    if n < MIN_BARS: return f'only {n} bars'
    if d[-1] < CUTOFF: return f'stale (last {d[-1]})'
    if len(set(c[-30:])) == 1: return 'dead quote (flat 30 sessions)'
    if not is_index:
        jumps = sum(1 for i in range(1, n) if c[i-1] > 0 and abs(math.log(c[i]/c[i-1])) > 0.92)
        if jumps > 2: return f'{jumps} unexplained jumps'
    return None

def write(key, kind, name, d, o, h, l, c, v):
    if len(c) > MAXBARS:
        d,o,h,l,c,v = (x[-MAXBARS:] for x in (d,o,h,l,c,v))
    json.dump({'key': key, 'kind': kind, 'name': name, 'date': d, 'open': o,
               'high': h, 'low': l, 'close': c, 'volume': v},
              open(os.path.join(SER, key.replace('/', '_') + '.json'), 'w'),
              separators=(',', ':'))
    return len(c)

def read_eod_csv(path):
    with open(path) as fh:
        rdr = list(csv.reader(fh))
    if not rdr: return None
    head = [x.strip().lower() for x in rdr[0]]
    try:
        iD, iO, iH = head.index('date'), head.index('open'), head.index('high')
        iL, iC, iV = head.index('low'), head.index('close'), head.index('volume')
    except ValueError:
        return None
    dates=[];O=[];H=[];L=[];C=[];V=[]
    for r in rdr[1:]:
        if len(r) <= iV: continue
        def f(x):
            try: return float(x)
            except ValueError: return None
        dates.append(r[iD].strip()); O.append(f(r[iO])); H.append(f(r[iH]))
        L.append(f(r[iL])); C.append(f(r[iC])); V.append(f(r[iV]))
    return clean(dates, O, H, L, C, V)

def do_parquet(args):
    import pyarrow.parquet as pq
    key, name = args
    p = os.path.join(A.hist, 'data/NSE', key + '_NS.parquet')
    try:
        t = pq.read_table(p, columns=['Date','Open','High','Low','Close','Volume']).to_pydict()
    except Exception as e:
        return (key, None, f'read error: {e}')
    dates = [str(x)[:10] for x in t['Date']]
    d,o,h,l,c,v = clean(dates, t['Open'], t['High'], t['Low'], t['Close'], t['Volume'])
    if not c: return (key, None, 'no usable bars')
    d,o,h,l,c,v = tail(d,o,h,l,c,v)
    q = quality(d, c)
    if q: return (key, None, q)
    return (key, write(key, 'equity', name, d,o,h,l,c,v), None)

def do_eod(args):
    fname, key, name, kind = args
    r = read_eod_csv(os.path.join(EODD, fname))
    if r is None: return (key, None, 'bad header')
    d,o,h,l,c,v = r
    if not c: return (key, None, 'no usable bars')
    d,o,h,l,c,v = tail(d,o,h,l,c,v)
    q = quality(d, c, is_index=(kind == 'index'))
    if q: return (key, None, q)
    return (key, write(key, kind, name, d,o,h,l,c,v), None)

# ---- job lists
jobs_pq = [[k, n] for k, n in nse_list.items()
           if os.path.exists(os.path.join(A.hist, 'data/NSE', k + '_NS.parquet'))]

jobs_eod = []
SKIP_IDX = re.compile(r'g-sec|tr index|arbitrage|futures|1d rate|sdl|psu bond|bharat bond|'
                      r'liquid|target maturity|cpse bond|composite|debt|gilt|aaa|short duration|'
                      r'banking & psu|credit risk|corporate bond|money market|ultra short|low duration|'
                      r'overnight|dynamic bond|10 yr|5 yr|4-8|11-15|15 yr', re.I)
SPECIAL = {'nifty 50': ('NIFTY','Nifty 50'), 'nifty bank': ('BANKNIFTY','Nifty Bank'),
           'nifty financial services': ('FINNIFTY','Nifty Financial Services'),
           'nifty midcap select': ('MIDCPNIFTY','Nifty Midcap Select'),
           'nifty next 50': ('NIFTYNEXT50','Nifty Next 50'), 'india vix': ('INDIAVIX','India VIX'),
           'nifty midcap 50': ('NIFTYMIDCAP','Nifty Midcap 50'),
           'nifty midcap 100': ('NIFTYMIDCAP100','Nifty Midcap 100'),
           'nifty smallcap 100': ('NIFTYSMLCAP100','Nifty Smallcap 100'),
           'nifty healthcare index': ('NIFTYHEALTH','Nifty Healthcare')}
def titlecase(s):
    out = []
    for w in s.split():
        if w.lower() in ('it','psu','fmcg','ipo','ev','fpi','reit','vix','g','sme','ai','cpse','pse'):
            out.append(w.upper())
        elif re.match(r'^\d', w): out.append(w)
        else: out.append(w[:1].upper() + w[1:])
    return ' '.join(out)

used = {}
for f in sorted(os.listdir(EODD)):
    if not f.endswith('.csv'): continue
    stem = f[:-4].strip()
    if ' ' in f:                                   # index file
        low = stem.lower()
        if SKIP_IDX.search(low): continue
        if low in SPECIAL: key, nm = SPECIAL[low]
        else:
            nm = titlecase(low)
            body = re.sub(r'[^a-z0-9]', '', low[len('nifty '):] if low.startswith('nifty ') else low).upper()
            key = (('NIFTY' + body) if low.startswith('nifty ') else body)[:22] or 'IDX'
        if key in used:
            n = 2
            while f'{key}{n}' in used: n += 1
            key = f'{key}{n}'
        used[key] = 1
        jobs_eod.append([f, key, nm, 'index'])
        continue
    key = stem.upper()
    if key.endswith('_SME'):
        base = key[:-4]
        jobs_eod.append([f, key, SME_NAMES.get(base) or bse_list.get(base) or base.title(), 'sme'])
    elif key not in nse_list:
        nm = EXTRA_NAMES.get(key) or bse_list.get(key)
        jobs_eod.append([f, key, nm or key, 'equity' if nm else 'etf'])

print(f'jobs: {len(jobs_pq)} mainboard parquet, {len(jobs_eod)} eod2 (sme/etf/index)')

def read_calendar(names_dir):
    """NSE trading holidays, so the page can name the session a forecast is for.

    Shipped inside BUILD.json rather than as its own file: the page already
    fetches BUILD.json, and a second request is one more thing to fail
    silently. Returns empty when the list is missing or unmarked, and the page
    then names no date rather than guessing one — a wrong date is worse than
    none.
    """
    path = os.path.join(names_dir, 'nse_holidays.txt')
    if not os.path.exists(path):
        print('no holiday list; sessions will not be named')
        return {}
    days, through = [], None
    for line in open(path):
        line = line.strip()
        if line.startswith('#'):
            if 'covered-through:' in line:
                through = line.split('covered-through:')[1].strip()
            continue
        if line[:4].isdigit():
            days.append(line.split()[0])
    if not through:
        print('holiday list has no covered-through marker; sessions will not be named')
        return {}
    left = [d for d in days if d >= datetime.date.today().isoformat()]
    print(f'holidays: {len(days)} listed, {len(left)} ahead, covered through {through}')
    if len(left) < 3:
        print("WARNING: holiday list nearly exhausted - add next year's circular")
    return {'holidays': sorted(days), 'holidaysThrough': through}


if __name__ == '__main__':
    res = []
    with ProcessPoolExecutor(max_workers=2) as ex:
        for r in ex.map(do_parquet, [tuple(j) for j in jobs_pq], chunksize=8): res.append(r)
        for r in ex.map(do_eod, [tuple(j) for j in jobs_eod], chunksize=8): res.append(r)
    ok = [r for r in res if r[1]]
    REJECTED = len(res) - len(ok)
    rejected = collections.Counter(r[2].split('(')[0].strip() for r in res if not r[1])
    print(f'extracted {len(ok)}, rejected {REJECTED}  {dict(rejected.most_common(4))}')

    # ------------------------------------ fresher majors from the parquet set
    import pyarrow.parquet as pq
    IDXMAP = {'INDIA_VIX': ('INDIAVIX','India VIX'), 'NIFTY_50': ('NIFTY','Nifty 50'),
              'NIFTY_BANK': ('BANKNIFTY','Nifty Bank'), 'NIFTY_100': ('NIFTY100','Nifty 100'),
              'NIFTY_200': ('NIFTY200','Nifty 200'), 'NIFTY_500': ('NIFTY500','Nifty 500'),
              'NIFTY_IT': ('NIFTYIT','Nifty IT'), 'NIFTY_MIDCAP_50': ('NIFTYMIDCAP','Nifty Midcap 50'),
              'NIFTY_PHARMA': ('NIFTYPHARMA','Nifty Pharma'), 'SENSEX': ('SENSEX','BSE Sensex')}
    nidx = 0
    for f, (key, nm) in IDXMAP.items():
        p = os.path.join(A.hist, 'data/INDICES', f + '.parquet')
        if not os.path.exists(p): continue
        t = pq.read_table(p, columns=['Date','Open','High','Low','Close','Volume']).to_pydict()
        dates = [str(x)[:10] for x in t['Date']]
        d,o,h,l,c,v = tail(*clean(dates, t['Open'], t['High'], t['Low'], t['Close'], t['Volume']))
        if len(c) < MIN_BARS or d[-1] < CUTOFF: continue
        write(key, 'index', nm, d,o,h,l,c,v); nidx += 1
    print(f'indices refreshed from parquet: {nidx}')

    # ------------------------------------------- bring everything to the close
    books = {iso: load_bhav(day) for iso, day in DAYS}
    st = collections.Counter()
    for fn in sorted(os.listdir(SER)):
        p = os.path.join(SER, fn)
        rec = json.load(open(p))
        if rec['kind'] == 'index':
            st['index (no bhavcopy report)'] += 1; continue
        key = rec['key'].upper()
        look = key[:-4] if key.endswith('_SME') else key
        changed = False

        # A trailing bar that disagrees with NSE's own close was scraped
        # intraday by the other mirror; drop it so the official one can land.
        while rec['date'] and rec['date'][-1] in books:
            row = books[rec['date'][-1]].get(look)
            if not row or row['c'] is None: break
            if abs(row['c'] - rec['close'][-1]) <= 0.015: break
            for k in ('date','open','high','low','close','volume'): rec[k] = rec[k][:-1]
            st['intraday bar replaced'] += 1; changed = True

        for iso, _day in DAYS:
            if rec['date'][-1] >= iso: continue
            row = books[iso].get(look)
            if not row: st['session absent'] += 1; continue      # did not trade
            if row['c'] is None or row['c'] <= 0: st['no close'] += 1; continue
            if row['prev'] is None or abs(row['prev'] - rec['close'][-1]) > 0.015:
                st['chain broken -> refused'] += 1; continue
            c = row['c']; o = row['o'] or c
            h = max(row['h'] or c, o, c); l = min(row['l'] or c, o, c)
            if h < l: st['broken bar'] += 1; continue
            rec['date'].append(iso); rec['open'].append(o); rec['high'].append(h)
            rec['low'].append(l); rec['close'].append(c); rec['volume'].append(row['v'] or 0)
            st['bars appended'] += 1; changed = True

        # prefer NSE's own figures wherever both sources cover the same session
        for iso, _day in DAYS:
            if iso not in rec['date']: continue
            row = books[iso].get(look)
            if not row or row['c'] is None or row['c'] <= 0: continue
            i = rec['date'].index(iso)
            c = row['c']; o = row['o'] or c
            h = max(row['h'] or c, o, c); l = min(row['l'] or c, o, c)
            new = (o, h, l, c, row['v'] or 0)
            old = (rec['open'][i], rec['high'][i], rec['low'][i], rec['close'][i], rec['volume'][i])
            if any(abs(x-y) > 0.005 for x, y in zip(new, old)):
                (rec['open'][i], rec['high'][i], rec['low'][i],
                 rec['close'][i], rec['volume'][i]) = new
                st['bars corrected to official'] += 1; changed = True

        if changed:
            if len(rec['close']) > MAXBARS:
                for k in ('date','open','high','low','close','volume'): rec[k] = rec[k][-MAXBARS:]
            json.dump(rec, open(p, 'w'), separators=(',', ':'))
    for k, v in st.most_common(): print(f'  {k:32s} {v}')

    # ------------------------------------------------------------- pack
    import base64
    def enc(nums):
        out = bytearray()
        for v in nums:
            z = (v << 1) ^ (v >> 63) if v < 0 else (v << 1)
            while True:
                b = z & 0x7f; z >>= 7
                out.append(b | 0x80 if z else b)
                if not z: break
        return base64.b64encode(bytes(out)).decode()

    recs = [json.load(open(os.path.join(SER, f))) for f in sorted(os.listdir(SER))]
    taken = {r['key'] for r in recs if r['kind'] != 'sme'}
    for r in recs:
        if r['kind'] == 'sme':
            base = r['key'][:-4] if r['key'].endswith('_SME') else r['key']
            r['name'] = SME_NAMES.get(base, r['name'])
            r['key'] = base if base not in taken else base + '-SME'
            taken.add(r['key'])

    def pack(r):
        n = len(r['close']); dates = r['date']
        b0 = datetime.date.fromisoformat(dates[0])
        offs = [(datetime.date.fromisoformat(x) - b0).days for x in dates]
        doff = [offs[0]] + [offs[i] - offs[i-1] for i in range(1, n)]
        P = lambda x: int(round(x * 100))
        C = [P(x) for x in r['close']]
        dC = [C[0]] + [C[i] - C[i-1] for i in range(1, n)]
        V = [int(round((r['volume'][i] or 0) / 100)) for i in range(n)]
        dV = [V[0]] + [V[i] - V[i-1] for i in range(1, n)]
        return {'d0': dates[0], 'n': n, 't': enc(doff), 'C': enc(dC),
                'O': enc([P(r['open'][i]) - C[i] for i in range(n)]),
                'H': enc([P(r['high'][i]) - C[i] for i in range(n)]),
                'L': enc([P(r['low'][i])  - C[i] for i in range(n)]),
                'V': enc(dV)}

    packed = {r['key']: pack(r) for r in recs}
    meta = [{'key': r['key'], 'name': r['name'], 'kind': r['kind'],
             'n': len(r['close']), 'last': r['date'][-1],
             'close': round(r['close'][-1], 2)} for r in recs]
    sizes = {k: len(json.dumps(v, separators=(',', ':'))) for k, v in packed.items()}
    # Shard by a stable hash of the symbol, not by packing sizes into the
    # emptiest bucket. A symbol must land in the same shard on every rebuild:
    # the bundle is published in more than one call, and if a later call fails
    # the already-updated shards still agree with the symbols.json the page is
    # holding. Size-balanced packing would quietly move symbols between shards
    # as their series grow, and a half-finished publish would strand them.
    def shard_of(key):
        h = 0x811c9dc5
        for ch in key.encode():
            h = ((h ^ ch) * 0x01000193) & 0xffffffff
        return h % NSHARD
    shards = [[] for _ in range(NSHARD)]; load = [0]*NSHARD
    for k in sorted(sizes):
        i = shard_of(k)
        shards[i].append(k); load[i] += sizes[k]
    sidx = {}
    for i, sh in enumerate(shards):
        json.dump({k: packed[k] for k in sh},
                  open(os.path.join(A.out, 'data', f's{i:03d}.json'), 'w'),
                  separators=(',', ':'))
        for k in sh: sidx[k] = i
    for m in meta: m['s'] = sidx[m['key']]

    # A company that listed this week has no completed sessions, so it cannot
    # be forecast and never reaches `meta`. Returning nothing for it is still
    # the wrong answer: the honest one is "listed, no history yet". These
    # entries carry no series and no shard, and every count that describes the
    # history excludes them.
    listed = []
    if A.equities and os.path.exists(A.equities):
        have = {m['key'] for m in meta}
        with open(A.equities, newline='', encoding='utf-8', errors='replace') as f:
            for row in csv.DictReader(f):
                r = {(k or '').strip().upper(): (v or '').strip() for k, v in row.items()}
                sym = r.get('SYMBOL', '').upper()
                if not sym or sym in have or r.get('SERIES') not in ('EQ', 'BE'):
                    continue
                iso = ''
                try:
                    iso = datetime.datetime.strptime(
                        r.get('DATE OF LISTING', ''), '%d-%b-%Y').date().isoformat()
                except ValueError:
                    pass
                listed.append({'key': sym, 'name': r.get('NAME OF COMPANY', sym),
                               'kind': 'equity', 'n': 0, 'nh': 1, 'listed': iso})
        print(f'listed with no usable history: {len(listed)}')

    allsyms = sorted(meta + listed, key=lambda m: (m['kind'] != 'index', m['key']))
    json.dump(allsyms, open(os.path.join(A.out, 'data', 'symbols.json'), 'w'), separators=(',', ':'))

    tally = collections.Counter(m['last'] for m in meta)
    modal = tally.most_common(1)[0][0]
    json.dump({'newest': modal, 'built': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='minutes'),
               'symbols': len(meta), 'atNewest': tally[modal], 'rejected': REJECTED,
               'listedNoHistory': len(listed),
               **read_calendar(A.names),
               'kinds': dict(collections.Counter(m['kind'] for m in meta))},
              open(os.path.join(A.out, 'data', 'BUILD.json'), 'w'), indent=1)
    total = sum(sizes.values())
    print(f'packed {len(meta)} symbols, {total/1e6:.1f} MB, {NSHARD} shards (max {max(load)/1e3:.0f} KB)')
    print('kinds:', dict(collections.Counter(m['kind'] for m in meta)))
    print('NEWEST_SESSION=' + modal)
    print('AT_NEWEST=%d of %d' % (tally[modal], len(meta)))
