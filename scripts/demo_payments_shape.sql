-- Aggregate shape metrics for a payments edge CSV.
-- Works on the demo generator output and on any CSV with the same columns.
-- Prints only aggregates (metric, value). No row, id or label is printed.
--
-- Usage (replace the placeholder with a CSV path):
--   sed "s#__CSV__#data/demo/demo_payments.csv#" scripts/demo_payments_shape.sql | duckdb -csv > shape.csv
--
-- Kinds: any kind outside the five listed below is mapped to 'member'.
-- Counts are also given as rates (per 100k transfers) so scales compare.

create temp table e as
select from_id f, to_id g, try_cast(amount as double) amt, cast(ts as bigint) ts,
  case when kind_from in ('outside_vpa','merchant','bank_account','card','other') then kind_from else 'member' end kf,
  case when kind_to in ('outside_vpa','merchant','bank_account','card','other') then kind_to else 'member' end kt,
  illicit_from = 'true' xf, illicit_to = 'true' xt, status st,
  split_part(payment_format, ' · ', 1) pmode
from read_csv('__CSV__', header = true, all_varchar = true);

create temp table en as select * from e where f <> g;
create temp table acct as
select id, any_value(k) kind, bool_or(x) xc
from (select f id, kf k, xf x from e union all select g, kt, xt from e) group by id;
create temp table nrows as select count(*)::double n from e;
create temp table m (metric varchar, v double);

-- 01 totals
insert into m select '01.rows', n from nrows;
insert into m select '01.accounts', count(*) from acct;
insert into m select '01.self_share', avg((f = g)::int) from e;
insert into m select '01.span_days', (max(ts) - min(ts)) / 86400.0 from e;
insert into m select '01.edges_with_convicted_end_share', avg((xf or xt)::int) from e;
insert into m select '01.distinct_modes', count(distinct pmode) from e;

-- 02 accounts per kind, transfers per kind pair
insert into m select '02.acct_share.' || kind, count(*) / (select count(*) from acct) from acct group by kind;
insert into m select '02.pair_share.' || kf || '>' || kt, count(*) / (select n from nrows) from e group by kf, kt;
insert into m select '02.pair_share_self.' || kf || '>' || kt, count(*) / (select n from nrows) from e where f = g group by kf, kt;

-- 03 status
insert into m select '03.status.' || (case when st in ('Success','Failed') then st else 'Other' end),
  count(*) / (select n from nrows) from e group by 1;
insert into m select '03.mode_top1_share', max(c) / sum(c) from (select count(*) c from e group by pmode);
insert into m select '03.mode_top3_share', sum(c) / (select n from nrows)
from (select count(*) c from e group by pmode order by c desc limit 3);

-- 04 degrees on non-self edges, per kind, over accounts with degree > 0
create temp table deg as
select id, kind,
  coalesce(i.n, 0) din, coalesce(o.n, 0) dout
from acct a
left join (select g id, count(*) n from en group by g) i using (id)
left join (select f id, count(*) n from en group by f) o using (id);
create temp table und as select f a, g b from en union select g, f from en;
create temp table cpn as select a id, count(*) dcp from und group by a;

create temp table q as
select 'in' dir, kind, quantile_disc(din, [0.5, 0.9, 0.99, 1.0]) qs from deg where din > 0 group by kind
union all select 'out', kind, quantile_disc(dout, [0.5, 0.9, 0.99, 1.0]) from deg where dout > 0 group by kind
union all select 'cp', kind, quantile_disc(dcp, [0.5, 0.9, 0.99, 1.0])
  from cpn join acct using (id) group by kind;
insert into m select '04.deg.' || dir || '.' || kind || '.' || lbl, v
from (select dir, kind, unnest(qs) v, unnest(['p50','p90','p99','max']) lbl from q);

-- share of the kind's incoming transfers held by the top 1% receivers (tail weight)
insert into m
select '04.in_top1pct_share.' || kind, sum(din) filter (where rk <= greatest(1, cnt * 0.01)) / sum(din)
from (select kind, din, row_number() over (partition by kind order by din desc) rk,
        count(*) over (partition by kind) cnt from deg where din > 0)
group by kind;
insert into m
select '04.out_top1pct_share.' || kind, sum(dout) filter (where rk <= greatest(1, cnt * 0.01)) / sum(dout)
from (select kind, dout, row_number() over (partition by kind order by dout desc) rk,
        count(*) over (partition by kind) cnt from deg where dout > 0)
group by kind;
insert into m select '04.deg_in_zero_share.' || kind, avg((din = 0)::int) from deg group by kind;
insert into m select '04.deg_out_zero_share.' || kind, avg((dout = 0)::int) from deg group by kind;

-- repeat transfers per ordered pair
create temp table pr as select kf, kt, count(*) c from en group by f, g, kf, kt;
insert into m
select '04.pair_repeat.' || kf || '>' || kt || '.' || lbl, v
from (select kf, kt, unnest(quantile_disc(c, [0.5, 0.9, 0.99])) v, unnest(['p50','p90','p99']) lbl,
        count(*) n from pr group by kf, kt)
where n >= 300;

-- 05 amounts per kind pair (pairs with 0.5% of transfers or more)
insert into m
select '05.amt.' || kf || '>' || kt || '.' || lbl, v
from (select kf, kt, unnest(quantile_cont(amt, [0.1, 0.5, 0.9, 0.99])) v,
        unnest(['p10','p50','p90','p99']) lbl, count(*) n from e group by kf, kt)
where n >= 0.005 * (select n from nrows);
insert into m select '05.amt_all.' || lbl, v
from (select unnest(quantile_cont(amt, [0.1, 0.5, 0.9, 0.99, 0.999])) v,
        unnest(['p10','p50','p90','p99','p999']) lbl from e);
insert into m select '05.amt_integer_share', avg((amt = round(amt))::int) from e;
insert into m select '05.amt_mult10_share', avg((amt % 10 = 0)::int) from e;
insert into m select '05.amt_mult100_share', avg((amt % 100 = 0)::int) from e;
insert into m select '05.amt_two_decimals_share', avg((amt <> round(amt, 1))::int) from e;

-- 06 time of day (IST, 4h buckets) and day of week (0 = Sunday)
insert into m select '06.hour4.' || lpad(((((ts + 19800) % 86400) // 14400) * 4)::int::varchar, 2, '0'),
  count(*) / (select n from nrows) from e group by 1;
insert into m select '06.dow.' || ((((ts + 19800) // 86400) + 4) % 7)::int::varchar,
  count(*) / (select n from nrows) from e group by 1;

-- 07 relay speed: incoming transfer followed by an outgoing one at the same account
create temp table rl as
select i.kind, i.id, o.ts - i.ts gap
from (select g id, ts, kt kind from en) i
asof left join (select f id, ts from en) o on i.id = o.id and i.ts <= o.ts;
insert into m select '07.relay30.' || kind, avg(coalesce((gap <= 1800)::int, 0)) from rl group by kind;
insert into m select '07.relay60.' || kind, avg(coalesce((gap <= 3600)::int, 0)) from rl group by kind;
insert into m select '07.relay_acct60.' || kind, avg(hit) from
  (select kind, id, max(coalesce((gap <= 3600)::int, 0)) hit from rl group by kind, id) group by kind;

-- 08 convicted structure
insert into m select '08.convicted_acct_share.' || kind, avg(xc::int) from acct group by kind;
insert into m select '08.convicted_members', count(*) from acct where kind = 'member' and xc;
insert into m select '08.cc_edge_share_nonself', count(*) / (select n from nrows) from en where xf and xt;
insert into m select '08.cc_pairs_per_convicted',
  count(*) / (select count(*) from acct where xc)
from (select distinct (case when f < g then f else g end) a, (case when f < g then g else f end) b from en where xf and xt);
insert into m select '08.self_transfer_convicted_share', avg(xf::int) from e where f = g;
insert into m select '08.convicted_with_self_share', count(distinct f) / (select count(*) from acct where xc)
from e where f = g and xf;

-- non-convicted accounts: distinct convicted counterparties
create temp table expo as
select u.a id, count(*) ncp, count(*) filter (where c.xc) nconv
from und u join acct c on c.id = u.b group by u.a;
insert into m
select '08.exposure.' || a.kind || '.' || (case when nconv = 1 then '1' when nconv = 2 then '2'
    when nconv <= 4 then '3-4' when nconv <= 9 then '5-9' else '10+' end),
  count(*) / (select count(*) from acct c where c.kind = a.kind and not c.xc)
from expo x join acct a using (id) where not a.xc and nconv > 0 group by 1, a.kind;
insert into m
select '08.exposure_p99.' || a.kind, quantile_disc(nconv, 0.99)
from expo x join acct a using (id) where not a.xc and nconv > 0 group by a.kind;
insert into m
select '08.exposure_max.' || a.kind, max(nconv)
from expo x join acct a using (id) where not a.xc and nconv > 0 group by a.kind;
-- non-convicted accounts whose counterparties are all (or 90% or more) convicted
insert into m select '08.all_convicted_cp_share.' || a.kind || '.min1', avg((nconv = ncp)::int)
from expo x join acct a using (id) where not a.xc group by a.kind;
insert into m select '08.all_convicted_cp_share.' || a.kind || '.min3', avg((nconv = ncp and ncp >= 3)::int)
from expo x join acct a using (id) where not a.xc group by a.kind;
insert into m select '08.near_all_convicted_cp_share.' || a.kind || '.min3', avg((nconv >= 0.9 * ncp and ncp >= 3)::int)
from expo x join acct a using (id) where not a.xc group by a.kind;
insert into m select '08.mixed_cp_share.' || a.kind, avg((nconv < ncp)::int)
from expo x join acct a using (id) where not a.xc group by a.kind;

-- collection accounts: merchants and outside VPAs paid by many convicted accounts
create temp table pay as
select g id, kt kind, count(distinct f) filter (where xf) cpay, count(distinct f) filter (where not xf) opay
from en group by g, kt;
insert into m select '08.collection.' || kind || '.conv_payers_ge' || th || '_per100k_rows',
  count(*) filter (where cpay >= th and cpay >= 2 * opay) * 100000.0 / (select n from nrows)
from pay, (select unnest([5, 20, 100]) th) where kind in ('merchant', 'outside_vpa') group by kind, th;
insert into m select '08.collection_other_payer_share.' || kind, avg((opay > 0)::int)
from pay where kind in ('merchant', 'outside_vpa') and cpay >= 5 group by kind;
-- gateways: many convicted payers and many other payers
insert into m select '08.gateway.' || kind || '.conv_ge50_other_ge50_per100k_rows',
  count(*) filter (where cpay >= 50 and opay >= 50) * 100000.0 / (select n from nrows)
from pay where kind in ('merchant', 'outside_vpa') group by kind;
insert into m select '08.gateway.' || kind || '.conv_ge500_per100k_rows',
  count(*) filter (where cpay >= 500) * 100000.0 / (select n from nrows)
from pay where kind in ('merchant', 'outside_vpa') group by kind;
insert into m select '08.conv_payers_max.' || kind, max(cpay) from pay group by kind;
insert into m select '08.conv_payer_top10_share.' || kind, sum(cpay) filter (where rk <= 10) / sum(cpay)
from (select kind, cpay, row_number() over (partition by kind order by cpay desc) rk from pay) group by kind;

-- chains: convicted -> non-convicted -> convicted within 60 min
create temp table ch as
select e1.f a, e1.g mid, e2.g c, e1.kt mk
from en e1 join en e2 on e1.g = e2.f and e2.ts >= e1.ts and e2.ts <= e1.ts + 3600
where e1.xf and not e1.xt and e2.xt and not e2.xf and e1.f <> e2.g;
insert into m select '08.chain60.rows_per100k', count(*) * 100000.0 / (select n from nrows) from ch;
insert into m select '08.chain60.middles_per100k', count(distinct mid) * 100000.0 / (select n from nrows) from ch;
insert into m select '08.chain60.middle_kind.' || mk, count(distinct mid) * 100000.0 / (select n from nrows) from ch group by mk;
insert into m select '08.chain60.starts_per100k', count(distinct a) * 100000.0 / (select n from nrows) from ch;

-- 2-hop loops a -> b -> a within 60 min (distinct unordered pairs)
create temp table lp as
select distinct (case when e1.f < e1.g then e1.f else e1.g end) a, (case when e1.f < e1.g then e1.g else e1.f end) b,
  (case when e1.kf < e1.kt then e1.kf else e1.kt end) k1, (case when e1.kf < e1.kt then e1.kt else e1.kf end) k2
from en e1 join en e2 on e1.f = e2.g and e1.g = e2.f and e2.ts >= e1.ts and e2.ts <= e1.ts + 3600;
insert into m select '08.loop60.pairs_per100k', count(*) * 100000.0 / (select n from nrows) from lp;
insert into m select '08.loop60.kinds.' || k1 || '-' || k2, count(*) * 100000.0 / (select n from nrows) from lp group by k1, k2;

-- convicted members: where do their transfers go, where do they come from
create temp table cm as select * from e where kf = 'member' and xf;
insert into m select '08.conv_out_dest.' || (case when f = g then 'self' when kt = 'member' and xt then 'member_convicted'
    else kt end), count(*) / (select count(*) from cm) from cm group by 1;
insert into m select '08.conv_in_src.' || (case when f = g then 'self' when kf = 'member' and xf then 'member_convicted'
    else kf end), count(*) / (select count(*) from e where kt = 'member' and xt) from e where kt = 'member' and xt group by 1;
create temp table cmo as
select f id, count(*) n, count(*) filter (where g <> f) nn, count(distinct g) filter (where g <> f) dcp
from e where kf = 'member' and xf group by f;
insert into m select '08.conv_member_out.' || lbl, v
from (select unnest(quantile_disc(nn, [0.5, 0.9, 0.99, 1.0])) v, unnest(['p50','p90','p99','max']) lbl from cmo);
insert into m select '08.conv_member_out_distinct.' || lbl, v
from (select unnest(quantile_disc(dcp, [0.5, 0.9, 0.99, 1.0])) v, unnest(['p50','p90','p99','max']) lbl from cmo);
insert into m select '08.conv_member_out_distinct_by_kind.' || kt || '.' || lbl, v
from (select kt, unnest(quantile_disc(d, [0.5, 0.9, 0.99])) v, unnest(['p50','p90','p99']) lbl
      from (select f, kt, count(distinct g) d from en where kf = 'member' and xf group by f, kt) group by kt);
insert into m select '08.conv_member_out_share_with_kind.' || kt, count(distinct f) / (select count(*) from cmo)
from en where kf = 'member' and xf group by kt;

select metric, round(v, 6) val from m order by metric;
