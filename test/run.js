'use strict';
const fs = require('fs');
const path = require('path');
const { test, run, assert } = require('./harness');
const { mergeProfiles, lintProfiles, parseIni, mask, ssoTokens } = require('../lib/profiles');
const { analyzeCost, demoResults, window } = require('../lib/cost');
const dir = path.join(__dirname, '..', 'samples');
const { profiles, ssoSessions } = mergeProfiles(fs.readFileSync(path.join(dir, 'config'), 'utf8'), fs.readFileSync(path.join(dir, 'credentials'), 'utf8'));

test('INI parsing handles comments, sections and nested values', () => {
  const s = parseIni('# c\n[default]\nregion = eu-west-1 # trailing\ns3 =\n  max_concurrent_requests = 20\n');
  assert.strictEqual(s.default.region, 'eu-west-1');
  assert.ok(s.default.s3.includes('max_concurrent_requests'));
});

test('profiles merge config + credentials with auth types', () => {
  const by = Object.fromEntries(profiles.map((p) => [p.name, p]));
  assert.strictEqual(profiles[0].name, 'default');
  assert.strictEqual(by.default.type, 'static-keys');
  assert.strictEqual(by.default.region, 'eu-west-1');
  assert.strictEqual(by['data-dev'].type, 'sso');
  assert.strictEqual(by['data-dev'].ssoStartUrl, 'https://acme.awsapps.com/start');
  assert.strictEqual(by['analytics-us'].type, 'assume-role');
  assert.strictEqual(by['analytics-us'].account, '777788889999');
  assert.strictEqual(by['sandbox-temp'].type, 'temporary-keys');
  assert.ok(!JSON.stringify(profiles.map(({ __raw, ...p }) => p)).includes('wJalrXUtnFEMI'), 'secret never exposed');
  assert.strictEqual(mask('AKIAIOSFODNN7EXAMPLE'), 'AKIA••••••••MPLE');
});

test('config lint finds real problems', () => {
  const f = lintProfiles(profiles, ssoSessions); const codes = (p) => f.filter((x) => x.profile === p).map((x) => x.code);
  assert.ok(codes('default').includes('AWS001'));
  assert.ok(codes('broken-role').includes('AWS004'));
  assert.ok(codes('broken-role').includes('AWS007'));
  assert.ok(codes('broken-role').includes('AWS012'));
  assert.ok(codes('legacy-etl').includes('AWS009'));
  assert.ok(codes('legacy-etl').includes('AWS010'));
  assert.ok(codes('sandbox-temp').includes('AWS003'));
  assert.deepStrictEqual(codes('data-dev'), []);
  assert.deepStrictEqual(codes('analytics-us'), []);
});

test('SSO token cache parsing', () => {
  const now = Date.parse('2026-01-01T10:00:00Z');
  const t = ssoTokens([JSON.stringify({ startUrl: 'u', accessToken: 'x', expiresAt: '2026-01-01T11:30:00Z' }), '{"bad"', JSON.stringify({ accessToken: 'y', expiresAt: '2026-01-01T09:00:00UTC' })], now);
  assert.strictEqual(t.length, 2);
  assert.strictEqual(t[0].minutesLeft, 90);
  assert.strictEqual(t[1].expired, true);
});

test('cost analysis: totals, forecast, anomalies', () => {
  const now = new Date('2026-03-20T12:00:00Z');
  const w = window(30, now); assert.strictEqual(w.end, '2026-03-21'); assert.strictEqual(w.start, '2026-02-18');
  const c = analyzeCost(demoResults(60, now), { now });
  assert.strictEqual(c.days, 61);
  assert.ok(c.total > 1000);
  assert.strictEqual(c.services[0].name === 'EC2 Compute' || c.services[0].name === 'Redshift', true);
  assert.ok(c.mtd > 0 && c.forecast > c.mtd);
  const an = c.anomalies.map((x) => x.service);
  assert.ok(an.includes('Glue'), 'glue spike detected: ' + an);
  assert.ok(an.includes('Athena'), 'athena spike detected');
  assert.ok(!an.includes('S3'));
  assert.strictEqual(c.daily.series.length, 9, 'top 8 + Other');
  const sum = c.daily.series.reduce((a, s) => a + s.values[10], 0);
  assert.ok(Math.abs(sum - c.trend.series[0].values[10]) < 0.1, 'stack sums to total');
});

run();
