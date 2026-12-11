#!/usr/bin/env python3
"""Make a synthetic payments edge list for the public RedString demo.

Standard library only. Deterministic for a given --seed and --scale.
Every row is one transfer. Every transfer touches a "reported" member
(a member flagged illicit), so the graph is a neighbourhood of flagged
members: merchants, outside VPAs, banks, cards and other members around them.

All numbers below are rounded shape parameters. No real id, row or exact
count is used. Ids are made up and look different from any real source.

Usage:
  python3 scripts/make_demo_payments.py [--seed 7] [--scale 0.1] [--out PATH]
  scale 1.0 gives about 2 million rows. Default out: data/demo/demo_payments.csv
"""
import argparse
import bisect
import datetime
import math
import os
import random
import sys

COLS = ("from_id,to_id,amount,ts,holder_from,holder_to,currency,payment_format,"
        "illicit_from,illicit_to,status,kind_from,kind_to")

# ---- shape parameters (full size, rounded) ----
N_REPORTED = 13000          # reported members at scale 1.0
DAYS = 92
HOUR_W = [.020, .012, .0072, .0054, .0044, .0047, .0090, .018, .030, .042, .052, .060,
          .063, .066, .065, .064, .065, .070, .076, .073, .067, .057, .043, .028]
DOW_W = [1.0, .98, .98, .97, 1.04, 1.02, 1.02]          # Sunday first
WEEK_W = [10, 11, 12, 13, 15, 13, 11, 9, 7, 5, 4, 3, 3]  # mild hump
START_DOW = 4                                            # 2026-10-01 is a Thursday

LAM = 0.8            # shared activity factor in the log of per-member counts
# distinct counterparties per reported member: (median, sigma, share with none)
MER_OUT = (17, 1.0, .015)
VPA_OUT = (12, 1.15, .013)
VPA_IN = (17, 0.9, .006)
# gateways: share of reported members touching rank k.
# (a, b, k1, b2, K): a * k ** -b up to k1, then a flatter slope b2 up to K
MER_GW = (.75, 1.12, 500, .55, 3500)
VPA_OUT_GW = (.11, 1.0, 120, .6, 450)
VPA_IN_GW = (.05, 1.05, 100, .6, 600)
BANK_GW = (.004, .8, 30, .8, 30)
P_BANK_GW = .015
NC_GW = (.0009, .25, 600, .25, 600)
HUB_SHARED = 8        # top sender VPAs that are also top receiver VPAs
GW_HEAVY_RANKS = 40   # top gateways get more repeat payments per payer
Q_NEW = dict(mer=.92, vpa_out=.98, vpa_in=.985, nc=.95, bank=.985, oth=.9)
P_VIN_FROM_VOUT = .06  # share of sender-VPA picks that reuse a receiver VPA
P_SELF = .37
SELF_N = (9, 1.5)
P_NC = .75            # members with other (unflagged) member counterparts
NC_N = (1.8, 1.1)
NC_DIR = (.4, .35)   # out only, in only; rest both
P_NC_LOOP = .5
CC_PAIRS = .1         # flagged-to-flagged pairs per flagged member
P_BANK = .07
P_OTH = .005
CARDS = 1500
OTH_SENDERS = 7
OTH_SENDER_ROWS = 1100
REFUND_ROWS = 5500
REFUND_MERCHANTS = 95
LOOP_VPA = 11000      # a->v->a or v->a->a within 60 min
LOOP_MER = 640
CHAIN_VPA = 200       # flagged -> vpa -> flagged within 60 min
CHAIN_NC = 90
P_RELAY = .5          # share of outgoing sends that follow an incoming one
RELAY_MED, RELAY_SIG = 330, 1.7   # seconds after the incoming transfer
P_RELAY_SAME_AMT = .5

# amounts: (p10, p50, p90, p99, max)
AMT = dict(
    mer_out=(10, 40, 450, 3900, 130000),
    vpa_out=(10, 200, 2000, 6000, 100000),
    vpa_in=(10, 350, 2000, 10000, 100000),
    nc=(5, 100, 1500, 5000, 100000),
    self=(10, 100, 1200, 6500, 60000),
    bank=(2, 820, 5000, 10000, 30000),
    oth=(1, 180, 5600, 17000, 20000),
    card_in=(85, 1400, 5000, 5000, 5000),
    oth_in=(4, 49, 1700, 5000, 5000),
    refund=(10, 39, 4000, 4000, 21000),
)
# status: share failed, share other (initiated/pending/terminated)
STATUS = dict(
    mer_out=(.02, .01), vpa_out=(.17, .0), vpa_in=(.23, .0), nc=(.055, .005),
    self=(.058, .0015), bank=(.22, .0), oth=(.67, .01), card_in=(.52, .16),
    oth_in=(.34, .03), refund=(.019, .001),
)
OTHER_STATUS = ["Initiated"] * 17 + ["Pending"] * 2 + ["Terminated"]
MODES = dict(
    mer_out=[("UPI P2M", .88), ("Card", .07), ("Wallet", .05)],
    vpa_out=[("UPI P2P", .88), ("Bank transfer", .07), ("Wallet", .05)],
    vpa_in=[("UPI P2P", .9), ("Bank transfer", .06), ("Wallet", .04)],
    nc=[("UPI P2P", .7), ("Wallet", .2), ("Bank transfer", .1)],
    self=[("Wallet", .5), ("Bank transfer", .5)],
    bank=[("Bank transfer", 1.0)],
    oth=[("UPI P2P", 1.0)],
    card_in=[("Card", 1.0)],
    oth_in=[("UPI P2P", 1.0)],
    refund=[("UPI P2M", 1.0)],
)
# ---- end of parameters ----

M64 = (1 << 64) - 1
KIND = {"vpa": "outside_vpa", "bank": "bank_account"}


class Gen:
    def __init__(self, seed, scale, out):
        self.rnd = random.Random(seed)
        self.scale = scale
        self.out = out
        self.rows = 0
        r = self.rnd
        # id salts so ids differ per seed
        self.salt = {k: r.randrange(1 << 30) for k in
                     ("member", "merchant", "vpa", "bank", "card", "other")}
        start = datetime.datetime(2026, 10, 1, tzinfo=datetime.timezone(
            datetime.timedelta(hours=5, minutes=30)))
        self.t0 = int(start.timestamp())
        self.t_end = self.t0 + DAYS * 86400
        # day and hour samplers
        dw = []
        for d in range(DAYS):
            dw.append(WEEK_W[min(d // 7, len(WEEK_W) - 1)] * DOW_W[(START_DOW + d) % 7])
        self.day_cum = self._cum(dw)
        self.hour_cum = self._cum(HOUR_W)
        self.counters = dict(merchant=0, vpa=0, bank=0, card=0, other=0, nc=0)
        self.modes = {k: ([m for m, _ in v], self._cum([w for _, w in v]))
                      for k, v in MODES.items()}

    @staticmethod
    def _cum(w):
        c, t = [], 0.0
        for x in w:
            t += x
            c.append(t)
        return c

    # ---- sampling helpers ----
    def pick(self, cum):
        return bisect.bisect(cum, self.rnd.random() * cum[-1])

    def ts(self):
        return (self.t0 + self.pick(self.day_cum) * 86400 + self.pick(self.hour_cum) * 3600
                + self.rnd.randrange(3600))

    def lognorm(self, med, sig, z=None):
        g = self.rnd.gauss(0, 1)
        if z is not None:
            g = LAM * z + math.sqrt(1 - LAM * LAM) * g
        return med * math.exp(sig * g)

    def lognorm_count(self, med, sig, z=None):
        return max(1, int(round(self.lognorm(med, sig, z))))

    def poisson(self, lam):
        r = self.rnd
        if lam > 30:
            return max(0, int(round(r.gauss(lam, math.sqrt(lam)))))
        limit, k, p = math.exp(-lam), 0, 1.0
        while True:
            p *= r.random()
            if p <= limit:
                return k
            k += 1

    def repeats(self, heavy=False):
        r = self.rnd
        u = r.random()
        if heavy:
            if u < .4:
                return 1
            if u < .6:
                return 2
            if u < .72:
                return 3
            if u < .8:
                return 4
            return 5 + int(r.expovariate(1 / 6.0))
        if u < .68:
            return 1
        if u < .82:
            return 2
        if u < .9:
            return 3
        return 4 + int(r.expovariate(1 / 3.5))

    def repeats_nc(self):
        r = self.rnd
        u = r.random()
        if u < .7:
            return 1
        if u < .82:
            return 2
        if u < .88:
            return 3
        if u < .94:
            return r.randrange(4, 6)
        return 6 + int(r.expovariate(1 / 7.0))

    def amount(self, key):
        r = self.rnd
        p10, p50, p90, p99, mx = AMT[key]
        lo = max(1.0, p10 / 4.0)
        knots = [(0.0, lo), (.1, p10), (.5, p50), (.9, p90), (.99, p99),
                 (.999, min(mx, 2 * p99)), (1.0, mx)]
        u = r.random()
        j = 1
        while knots[j][0] < u and j < len(knots) - 1:
            j += 1
        (u0, a0), (u1, a1) = knots[j - 1], knots[j]
        x = a0 * (max(a1, a0 + 1e-9) / a0) ** ((u - u0) / (u1 - u0))
        s = r.random()
        if s < .05:
            return "%.2f" % round(x, 2)
        if x < 100:
            v = 10 * round(x / 10) if s < .72 else round(x)
        elif x < 1000:
            v = 100 * round(x / 100) if s < .65 else (10 * round(x / 10) if s < .9 else round(x))
        else:
            v = 100 * round(x / 100) if s < .85 else (10 * round(x / 10) if s < .95 else round(x))
        return "%.1f" % max(1, v)

    def status(self, key):
        r = self.rnd
        f, o = STATUS[key]
        u = r.random()
        if u < f:
            return "Failed"
        if u < f + o:
            return OTHER_STATUS[r.randrange(len(OTHER_STATUS))]
        return "Success"

    def mode(self, key):
        names, cum = self.modes[key]
        return names[self.pick(cum)]

    # ---- ids ----
    def ident(self, kind, idx):
        salt = self.salt[kind]
        if kind == "member":
            return "MBR-%06d" % (100000 + (idx * 7919 + salt) % 900000)
        if kind == "merchant":
            return "mer:%06d" % (100000 + (idx * 7919 + salt) % 900000)
        if kind == "other":
            return "oth:%06d" % (100000 + (idx * 7919 + salt) % 900000)
        if kind == "card":
            return "card:%08d" % ((idx * 7919 + salt) % 100000000)
        if kind == "bank":
            return "bank:%08x" % ((idx * 2654435761 + salt) & 0xFFFFFFFF)
        x = ((idx + 1 + (salt << 20)) * 0x9E3779B97F4A7C15) & M64
        x ^= x >> 30
        x = (x * 0xBF58476D1CE4E5B9) & M64
        x ^= x >> 27
        x = (x * 0x94D049BB133111EB) & M64
        x ^= x >> 31
        return "vpa:%016x" % x

    def new_id(self, kind):
        n = self.counters[kind]
        self.counters[kind] = n + 1
        return n

    # ---- output ----
    def label(self, kind, ident, illicit):
        if kind == "member":
            return "%s (%s)" % (ident, "reported" if illicit else "member")
        return ident

    def emit(self, fk, tk, ts, amt, key):
        """fk/tk: (kind, idx) or ('member', idx, flagged)."""
        st = self.status(key)
        ts = min(ts, self.t_end - 1)
        fid, tid = self.ident(fk[0], fk[1]), self.ident(tk[0], tk[1])
        fx, tx = fk[2] if len(fk) > 2 else False, tk[2] if len(tk) > 2 else False
        self.out.write("%s,%s,%s,%d,%s,%s,INR,%s · %s,%s,%s,%s,%s,%s\n" % (
            fid, tid, amt, ts, self.label(fk[0], fid, fx), self.label(tk[0], tid, tx),
            self.mode(key), st, "true" if fx else "false", "true" if tx else "false",
            st, KIND.get(fk[0], fk[0]), KIND.get(tk[0], tk[0])))
        self.rows += 1


class Pool:
    """Gateway ranks with Zipf reach, plus a preferential-attachment tail."""

    def __init__(self, g, kind, q_new, gw=None, shared=None, reuse=None):
        self.g, self.kind, self.q = g, kind, q_new
        self.reuse = reuse  # (other pool, probability): reuse its tail accounts
        self.hist = []
        self.gw_p = []
        self.gw_ids = []
        if gw:
            a, b, k1, b2, k = gw
            for rank in range(1, k + 1):
                p = a * rank ** -b if rank <= k1 else a * k1 ** -b * (rank / k1) ** -b2
                self.gw_p.append(min(.95, p))
                if shared is not None and rank <= len(shared):
                    self.gw_ids.append(shared[rank - 1])
                else:
                    self.gw_ids.append(g.new_id(kind))

    def tail(self, taken):
        r = self.g.rnd
        idx = None
        for _ in range(4):
            if self.reuse and self.reuse[0].hist and r.random() < self.reuse[1]:
                cand = self.reuse[0].hist[r.randrange(len(self.reuse[0].hist))]
            elif not self.hist or r.random() < self.q:
                cand = self.g.new_id(self.kind)
            else:
                cand = self.hist[r.randrange(len(self.hist))]
            if cand not in taken:
                idx = cand
                break
        if idx is None:
            return None
        self.hist.append(idx)
        taken.add(idx)
        return idx

    def assign(self, n_members):
        """Per member list of (account idx, rank or None) from the gateways."""
        r = self.g.rnd
        out = [[] for _ in range(n_members)]
        for rank, (p, idx) in enumerate(zip(self.gw_p, self.gw_ids), 1):
            n = min(n_members, self.g.poisson(p * n_members) if p < .5
                    else int(round(p * n_members)))
            for m in r.sample(range(n_members), n):
                out[m].append((idx, rank))
        return out


def run(seed, scale, out_path):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n", buffering=1 << 20) as out:
        out.write(COLS + "\n")
        g = Gen(seed, scale, out)
        build(g)
    return g.rows


def build(g):
    r = g.rnd
    n_rep = max(30, int(round(N_REPORTED * g.scale)))
    nc_off = n_rep  # unflagged members get member idx after the flagged ones

    def rep(i):
        return ("member", i, True)

    def ncm(j):
        return ("member", nc_off + j, False)

    mer = Pool(g, "merchant", Q_NEW["mer"], MER_GW)
    vout = Pool(g, "vpa", Q_NEW["vpa_out"], VPA_OUT_GW)
    hubs = vout.gw_ids[:HUB_SHARED]
    vin = Pool(g, "vpa", Q_NEW["vpa_in"], VPA_IN_GW, shared=hubs, reuse=(vout, P_VIN_FROM_VOUT))
    ncp = Pool(g, "nc", Q_NEW["nc"], NC_GW)
    bank = Pool(g, "bank", Q_NEW["bank"], BANK_GW)
    bank_cum = g._cum(bank.gw_p)
    oth = Pool(g, "other", Q_NEW["oth"])
    gw_mer = mer.assign(n_rep)
    gw_vout = vout.assign(n_rep)
    gw_vin = vin.assign(n_rep)
    gw_nc = ncp.assign(n_rep)
    last_refund = {}
    mer_pay = {}   # top merchant rank -> list of (member, ts), for refund loops

    def pairs(pool, gw_list, med_sig_zero, z):
        med, sig, zero = med_sig_zero
        if r.random() < zero:
            return []
        n = g.lognorm_count(med, sig, z)
        taken = set(i for i, _ in gw_list)
        got = list(gw_list)
        for _ in range(max(0, n - len(got))):
            idx = pool.tail(taken)
            if idx is not None:
                got.append((idx, None))
        return got

    def relay_ts(in_ev):
        """Time of an outgoing send that follows a random incoming one."""
        if not in_ev or r.random() >= P_RELAY:
            return None, None
        t_in, a_in = in_ev[r.randrange(len(in_ev))]
        for _ in range(5):
            dt = RELAY_MED * math.exp(RELAY_SIG * r.gauss(0, 1))
            if dt < 3600:
                t = t_in + max(1, int(dt))
                if t < g.t_end:
                    return t, a_in
        return None, None

    for i in range(n_rep):
        z = max(-3.0, min(2.0, r.gauss(0, 1)))
        me = rep(i)
        in_ev = []   # (ts, amount) of incoming non-self transfers
        # incoming from outside VPAs
        for idx, rank in pairs(vin, gw_vin[i], VPA_IN, z):
            for _ in range(g.repeats(rank is not None and rank <= GW_HEAVY_RANKS)):
                t, a = g.ts(), g.amount("vpa_in")
                in_ev.append((t, a))
                g.emit(("vpa", idx), me, t, a, "vpa_in")
        # incoming from other members
        nc_pairs = []
        if r.random() < P_NC:
            n = 1 + int(g.lognorm(NC_N[0], NC_N[1]))
            got = [j for j, _ in gw_nc[i]]
            taken = set(got)
            for _ in range(max(0, n - len(got))):
                j = ncp.tail(taken)
                if j is not None:
                    got.append(j)
            for j in got:
                u = r.random()
                nc_pairs.append((j, "out" if u < NC_DIR[0] else
                                 "in" if u < NC_DIR[0] + NC_DIR[1] else "both"))
        for j, d in nc_pairs:
            if d in ("in", "both"):
                for _ in range(g.repeats_nc()):
                    t, a = g.ts(), g.amount("nc")
                    in_ev.append((t, a))
                    g.emit(ncm(j), me, t, a, "nc")
            if d == "both" and r.random() < P_NC_LOOP:
                t = g.ts()
                dt = r.randrange(60, 3500)
                if r.random() < .5:
                    g.emit(me, ncm(j), t, g.amount("nc"), "nc")
                    g.emit(ncm(j), me, t + dt, g.amount("nc"), "nc")
                else:
                    g.emit(ncm(j), me, t, g.amount("nc"), "nc")
                    g.emit(me, ncm(j), t + dt, g.amount("nc"), "nc")

        def send(tk, key):
            t, a_in = relay_ts(in_ev)
            if t is None:
                t, a = g.ts(), g.amount(key)
            else:
                a = g.amount(key)
                if key != "mer_out" and r.random() < P_RELAY_SAME_AMT:
                    try:
                        a = "%.1f" % max(1.0, round(float(a_in) * r.uniform(.8, 1.0)))
                    except ValueError:
                        pass
            g.emit(me, tk, t, a, key)
            return t

        for idx, rank in pairs(mer, gw_mer[i], MER_OUT, z):
            for _ in range(g.repeats(rank is not None and rank <= GW_HEAVY_RANKS)):
                t = send(("merchant", idx), "mer_out")
                if rank is not None and rank <= 100:
                    mer_pay.setdefault(rank, []).append((i, t))
        for idx, rank in pairs(vout, gw_vout[i], VPA_OUT, z):
            for _ in range(g.repeats(rank is not None and rank <= GW_HEAVY_RANKS)):
                send(("vpa", idx), "vpa_out")
        for j, d in nc_pairs:
            if d in ("out", "both"):
                for _ in range(g.repeats_nc()):
                    send(ncm(j), "nc")
        if r.random() < P_BANK:
            taken = set()
            for _ in range(1 + int(g.lognorm(.6, 1.3))):
                if r.random() < P_BANK_GW:
                    idx = bank.gw_ids[g.pick(bank_cum)]
                    taken.add(idx)
                else:
                    idx = bank.tail(taken)
                if idx is not None:
                    for _ in range(g.repeats()):
                        send(("bank", idx), "bank")
        if r.random() < P_OTH:
            taken = set()
            for _ in range(1 + int(g.lognorm(.6, 1.4))):
                idx = oth.tail(taken)
                if idx is not None:
                    for _ in range(g.repeats()):
                        send(("other", idx), "oth")
        # self transfers
        if r.random() < P_SELF:
            for _ in range(min(800, g.lognorm_count(SELF_N[0], SELF_N[1]))):
                g.emit(me, me, g.ts(), g.amount("self"), "self")

    # flagged to flagged pairs
    for _ in range(int(CC_PAIRS * n_rep)):
        a, b = r.sample(range(n_rep), 2)
        for _ in range(max(1, g.lognorm_count(2, 1.2))):
            if r.random() < .5:
                a, b = b, a
            g.emit(rep(a), rep(b), g.ts(), g.amount("nc"), "nc")

    # cards paying flagged members
    for _ in range(int(CARDS * g.scale)):
        c = g.new_id("card")
        to = rep(r.randrange(n_rep))
        for _ in range(g.repeats()):
            g.emit(("card", c), to, g.ts(), g.amount("card_in"), "card_in")
    # a few "other" accounts paying flagged members
    n_os = max(1, int(round(OTH_SENDERS * g.scale)))
    per = max(5, int(OTH_SENDER_ROWS * g.scale / n_os))
    for _ in range(n_os):
        o = g.new_id("other")
        for _ in range(max(1, int(per * math.exp(.8 * r.gauss(0, 1))))):
            g.emit(("other", o), rep(r.randrange(n_rep)), g.ts(),
                   g.amount("oth_in"), "oth_in")

    # merchant refunds: sends from busy merchants to flagged members
    # the busiest merchant plus others from mid ranks
    ref_ids = [mer.gw_ids[0]] + [mer.gw_ids[k] for k in
                                 r.sample(range(40, 1900), REFUND_MERCHANTS - 1)]
    cum = g._cum([k ** -1.7 for k in range(1, REFUND_MERCHANTS + 1)])
    for _ in range(int(REFUND_ROWS * g.scale)):
        rank = g.pick(cum)
        to = last_refund.get(rank)
        if to is None or r.random() >= .6:
            to = last_refund[rank] = r.randrange(n_rep)
        g.emit(("merchant", ref_ids[rank]), rep(to),
               g.ts(), g.amount("refund"), "refund")
    # refund loops: a pays merchant, merchant pays a back within 60 min
    for _ in range(int(LOOP_MER * g.scale)):
        rank = 1 + int(r.random() ** 2 * 15)
        pays = mer_pay.get(rank)
        if not pays:
            continue
        a, t = pays[r.randrange(len(pays))]
        g.emit(("merchant", mer.gw_ids[rank - 1]), rep(a),
               t + r.randrange(60, 3500), g.amount("refund"), "refund")

    # VPA loops
    for _ in range(int(LOOP_VPA * g.scale)):
        v = ("vpa", g.new_id("vpa"))
        a = rep(r.randrange(n_rep))
        t = g.ts()
        dt = r.randrange(60, 3500)
        if r.random() < .5:
            amt = g.amount("vpa_out")
            g.emit(a, v, t, amt, "vpa_out")
            g.emit(v, a, t + dt, amt, "vpa_in")
        else:
            amt = g.amount("vpa_in")
            g.emit(v, a, t, amt, "vpa_in")
            g.emit(a, v, t + dt, amt, "vpa_out")
    # VPA chains: flagged a -> v -> flagged c within 60 min
    for _ in range(int(CHAIN_VPA * g.scale)):
        v = ("vpa", g.new_id("vpa"))
        u = r.random()
        n = 1 if u < .6 else 2 if u < .85 else r.randrange(3, 6) if u < .95 else r.randrange(6, 30)
        for _ in range(n):
            a, c = r.sample(range(n_rep), 2)
            t = g.ts()
            amt = g.amount("vpa_out")
            g.emit(rep(a), v, t, amt, "vpa_out")
            g.emit(v, rep(c), t + r.randrange(120, 3500), amt, "vpa_in")
    # member chains
    for _ in range(int(CHAIN_NC * g.scale)):
        m = ncm(g.new_id("nc"))
        a, c = r.sample(range(n_rep), 2)
        t = g.ts()
        amt = g.amount("nc")
        g.emit(rep(a), m, t, amt, "nc")
        g.emit(m, rep(c), t + r.randrange(120, 3500), amt, "nc")


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(here)
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--scale", type=float, default=0.1,
                    help="1.0 is about 2 million rows (default 0.1)")
    ap.add_argument("--out", default=os.path.join(root, "data", "demo", "demo_payments.csv"))
    a = ap.parse_args()
    if not 0 < a.scale <= 2.5:
        sys.exit("scale must be above 0 and at most 2.5 (6-digit ids run out)")
    n = run(a.seed, a.scale, a.out)
    print("wrote %d rows to %s" % (n, a.out))


if __name__ == "__main__":
    main()
