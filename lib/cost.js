'use strict';
/**
 * Cost Explorer analytics: transforms GetCostAndUsage (DAILY, grouped by SERVICE)
 * responses into dashboard-ready series, with month-to-date, run-rate forecast,
 * week-over-week change and z-score anomaly detection. Also a deterministic demo dataset.
 */

const SHORT = {
  'Amazon Elastic Compute Cloud - Compute': 'EC2 Compute', 'EC2 - Other': 'EC2 Other', 'Amazon Simple Storage Service': 'S3',
  'AWS Glue': 'Glue', 'Amazon Relational Database Service': 'RDS', 'Amazon Redshift': 'Redshift', 'Amazon EMR': 'EMR', 'Elastic MapReduce': 'EMR',
  'Amazon Athena': 'Athena', 'AWS Lambda': 'Lambda', 'Amazon CloudWatch': 'CloudWatch', 'Amazon Virtual Private Cloud': 'VPC',
  'Amazon Kinesis': 'Kinesis', 'Amazon DynamoDB': 'DynamoDB', 'AWS Key Management Service': 'KMS', 'Amazon Simple Queue Service': 'SQS',
  'Amazon Managed Workflows for Apache Airflow': 'MWAA', 'AWS Step Functions': 'Step Functions', 'Amazon Elastic Container Service': 'ECS',
  'Amazon Elastic Kubernetes Service': 'EKS', 'AWS Data Transfer': 'Data Transfer', 'Amazon SageMaker': 'SageMaker', 'Tax': 'Tax',
  'AWS Lake Formation': 'Lake Formation', 'Amazon Managed Streaming for Apache Kafka': 'MSK', 'AWS Database Migration Service': 'DMS'
};
const short = (s) => SHORT[s] || s.replace(/^(Amazon|AWS)\s+/, '');

function iso(d) { return new Date(d).toISOString().slice(0, 10); }
function addDays(d, n) { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; }

/** Date window for the last N days (End is exclusive, as Cost Explorer expects). */
function window(days, now = new Date()) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start: iso(addDays(end, -days)), end: iso(addDays(end, 1)) };
}

/**
 * @param {object[]} resultsByTime  ResultsByTime array (possibly concatenated from several pages)
 * @param {{now?:Date, topN?:number}} [o]
 */
function analyzeCost(resultsByTime, o = {}) {
  const now = o.now || new Date(); const topN = o.topN || 8;
  const days = []; const svcTotals = new Map(); let unit = 'USD';
  for (const r of resultsByTime || []) {
    const day = { date: r.TimePeriod.Start, total: 0, by: {}, estimated: !!r.Estimated };
    for (const g of r.Groups || []) {
      const m = g.Metrics.UnblendedCost || g.Metrics.AmortizedCost || Object.values(g.Metrics)[0];
      const v = parseFloat(m.Amount) || 0; unit = m.Unit || unit;
      const name = short(g.Keys[0]);
      day.by[name] = (day.by[name] || 0) + v; day.total += v;
      svcTotals.set(name, (svcTotals.get(name) || 0) + v);
    }
    if (!(r.Groups || []).length && r.Total) { const m = Object.values(r.Total)[0]; day.total = parseFloat(m.Amount) || 0; }
    days.push(day);
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  const services = [...svcTotals.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
  const top = services.slice(0, topN).map((s) => s.name);
  const total = days.reduce((a, d) => a + d.total, 0);
  const monthKey = iso(now).slice(0, 7);
  const mtdDays = days.filter((d) => d.date.startsWith(monthKey));
  const mtd = mtdDays.reduce((a, d) => a + d.total, 0);
  const dim = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const complete = days.filter((d) => d.date < iso(now));
  const last7 = complete.slice(-7); const prev7 = complete.slice(-14, -7);
  const avg7 = last7.reduce((a, d) => a + d.total, 0) / Math.max(1, last7.length);
  const avgPrev7 = prev7.reduce((a, d) => a + d.total, 0) / Math.max(1, prev7.length);
  const elapsed = Math.max(0, now.getUTCDate() - 1);
  const forecast = mtd + avg7 * (dim - elapsed);
  const prevMonthKey = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))).slice(0, 7);
  const prevMonthDays = days.filter((d) => d.date.startsWith(prevMonthKey));
  const prevMonthTotal = prevMonthDays.reduce((a, d) => a + d.total, 0);
  const prevSamePeriod = prevMonthDays.filter((d) => +d.date.slice(8) <= elapsed).reduce((a, d) => a + d.total, 0);

  // Per-service anomalies: latest complete day vs trailing 14-day mean/stdev
  const anomalies = [];
  for (const s of services.slice(0, 25)) {
    const vals = complete.map((d) => d.by[s.name] || 0);
    if (vals.length < 8) continue;
    const latest = vals[vals.length - 1]; const hist = vals.slice(-15, -1);
    const mean = hist.reduce((a, v) => a + v, 0) / hist.length;
    const sd = Math.sqrt(hist.reduce((a, v) => a + (v - mean) ** 2, 0) / hist.length);
    const z = sd > 0 ? (latest - mean) / sd : (latest > mean * 1.5 && latest - mean > 1 ? 9 : 0);
    if (z >= 2.5 && latest - mean >= Math.max(1, mean * 0.2)) anomalies.push({ service: s.name, date: complete[complete.length - 1].date, value: latest, expected: mean, z: Math.round(z * 10) / 10, delta: latest - mean, severity: z >= 4 ? 'serious' : 'warning' });
  }
  const growth = services.slice(0, 15).map((s) => {
    const a = last7.reduce((x, d) => x + (d.by[s.name] || 0), 0); const b = prev7.reduce((x, d) => x + (d.by[s.name] || 0), 0);
    return { name: s.name, last7: a, prev7: b, change: b > 0 ? (a - b) / b : (a > 0 ? 1 : 0) };
  });
  return {
    unit, total, days: days.length, mtd, forecast, avg7, wow: avgPrev7 > 0 ? (avg7 - avgPrev7) / avgPrev7 : 0,
    prevMonthTotal, prevSamePeriod, momChange: prevSamePeriod > 0 ? (mtd - prevSamePeriod) / prevSamePeriod : null,
    services, top,
    daily: { categories: days.map((d) => d.date.slice(5)), series: top.map((n) => ({ name: n, values: days.map((d) => +(d.by[n] || 0).toFixed(2)) })).concat(services.length > topN ? [{ name: 'Other', values: days.map((d) => +(d.total - top.reduce((a, n) => a + (d.by[n] || 0), 0)).toFixed(2)) }] : []) },
    trend: { x: days.map((d) => d.date.slice(5)), series: [{ name: 'Daily cost', values: days.map((d) => +d.total.toFixed(2)) }] },
    anomalies, growth: growth.sort((a, b) => b.change - a.change)
  };
}

/** Deterministic pseudo-random demo data shaped like a real GetCostAndUsage response. */
function demoResults(days = 60, now = new Date()) {
  let seed = 42; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const base = { 'AWS Glue': 38, 'Amazon Elastic Compute Cloud - Compute': 52, 'Amazon Simple Storage Service': 21, 'Amazon Redshift': 44, 'Amazon EMR': 30, 'Amazon Athena': 9, 'AWS Lambda': 4, 'Amazon CloudWatch': 6, 'Amazon Managed Workflows for Apache Airflow': 12, 'Amazon Kinesis': 7, 'AWS Key Management Service': 1.2, 'Amazon Virtual Private Cloud': 3.5, 'AWS Step Functions': 0.8 };
  const w = window(days, now); const out = [];
  for (let d = new Date(w.start + 'T00:00:00Z'), i = 0; iso(d) < w.end; d = addDays(d, 1), i++) {
    const dow = d.getUTCDay(); const weekend = dow === 0 || dow === 6;
    const groups = Object.entries(base).map(([svc, b]) => {
      let v = b * (1 + i / days * 0.25) * (weekend && /EMR|Glue|Athena|EC2/.test(svc) ? 0.55 : 1) * (0.85 + rnd() * 0.3);
      if (svc === 'AWS Glue' && i === days - 1) v *= 2.6; // spike to showcase anomaly detection
      if (svc === 'Amazon Athena' && i === days - 1) v *= 3.1;
      return { Keys: [svc], Metrics: { UnblendedCost: { Amount: v.toFixed(4), Unit: 'USD' } } };
    });
    out.push({ TimePeriod: { Start: iso(d), End: iso(addDays(d, 1)) }, Groups: groups, Estimated: i >= days - 2 });
  }
  return out;
}

module.exports = { analyzeCost, demoResults, window, short };
