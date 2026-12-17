'use strict';
/**
 * Pure helpers for ~/.aws/config and ~/.aws/credentials: INI parsing, profile
 * merging, auth-type detection, secret masking and configuration linting.
 * Secrets are never returned unmasked.
 */

function parseIni(text) {
  const sections = {}; let cur = null; let lastKey = null;
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\s+[#;].*$/, '');
    if (!line.trim() || /^\s*[#;]/.test(raw)) return;
    const sec = line.match(/^\s*\[\s*([^\]]+?)\s*\]\s*$/);
    if (sec) { cur = sections[sec[1]] = sections[sec[1]] || { __line: i }; lastKey = null; return; }
    if (!cur) return;
    if (/^\s+\S/.test(line) && lastKey && (cur[lastKey] === '' || cur[lastKey].includes('\n') || !line.includes('='))) { cur[lastKey] += '\n' + line.trim(); return; }
    const kv = line.match(/^\s*([^=]+?)\s*=\s*(.*?)\s*$/);
    if (kv) { lastKey = kv[1].toLowerCase(); cur[lastKey] = kv[2]; }
  });
  return sections;
}

function mask(v) {
  if (!v) return '';
  const s = String(v);
  return s.length <= 8 ? '••••' : s.slice(0, 4) + '••••••••' + s.slice(-4);
}

function authType(p) {
  if (p.sso_session || p.sso_start_url) return 'sso';
  if (p.role_arn && p.web_identity_token_file) return 'web-identity';
  if (p.role_arn) return 'assume-role';
  if (p.credential_process) return 'process';
  if (p.aws_access_key_id) return p.aws_session_token || /^ASIA/.test(p.aws_access_key_id) ? 'temporary-keys' : 'static-keys';
  return 'unknown';
}

/**
 * Merge config + credentials into a profile list.
 * @returns {{profiles:object[], ssoSessions:object}}
 */
function mergeProfiles(configText, credentialsText) {
  const cfg = parseIni(configText); const cred = parseIni(credentialsText);
  const map = new Map(); const ssoSessions = {};
  for (const [name, body] of Object.entries(cfg)) {
    if (name.startsWith('sso-session ')) { ssoSessions[name.slice(12).trim()] = { ...body }; continue; }
    if (name.startsWith('services ')) continue;
    const pname = name === 'default' ? 'default' : name.replace(/^profile\s+/, '');
    map.set(pname, { name: pname, ...(map.get(pname) || {}), ...body, __inConfig: true });
  }
  for (const [name, body] of Object.entries(cred)) map.set(name, { name, ...(map.get(name) || {}), ...body, __inCredentials: true });
  const profiles = [...map.values()].map((p) => {
    const sso = p.sso_session ? ssoSessions[p.sso_session] || {} : {};
    return {
      name: p.name,
      type: authType(p),
      region: p.region || '',
      output: p.output || '',
      account: p.sso_account_id || (p.role_arn ? (p.role_arn.split(':')[4] || '') : ''),
      role: p.sso_role_name || (p.role_arn ? p.role_arn.split('/').pop() : ''),
      roleArn: p.role_arn || '',
      sourceProfile: p.source_profile || '',
      ssoSession: p.sso_session || '',
      ssoStartUrl: p.sso_start_url || sso.sso_start_url || '',
      ssoRegion: p.sso_region || sso.sso_region || '',
      mfa: !!p.mfa_serial,
      accessKey: p.aws_access_key_id ? mask(p.aws_access_key_id) : '',
      hasSecret: !!p.aws_secret_access_key,
      inConfig: !!p.__inConfig, inCredentials: !!p.__inCredentials,
      __raw: p
    };
  }).sort((a, b) => (a.name === 'default' ? -1 : b.name === 'default' ? 1 : a.name.localeCompare(b.name)));
  return { profiles, ssoSessions };
}

/** Lint profiles for security and correctness issues. */
function lintProfiles(profiles, ssoSessions = {}) {
  const out = []; const names = new Set(profiles.map((p) => p.name));
  const add = (profile, severity, code, message, fix) => out.push({ profile, severity, code, message, fix });
  for (const p of profiles) {
    const r = p.__raw || {};
    if (p.type === 'static-keys') {
      add(p.name, 'serious', 'AWS001', 'Long-term access keys stored in plaintext (~/.aws/credentials).', 'Prefer IAM Identity Center (aws configure sso) or credential_process with a secrets manager.');
    }
    if (r.aws_access_key_id && !r.aws_secret_access_key) add(p.name, 'critical', 'AWS002', 'aws_access_key_id has no matching aws_secret_access_key.', 'Add the secret or remove the key id.');
    if (r.aws_access_key_id && /^ASIA/.test(r.aws_access_key_id) && !r.aws_session_token) add(p.name, 'critical', 'AWS003', 'Temporary key (ASIA…) without aws_session_token - calls will fail.', 'Add aws_session_token or refresh the credentials.');
    if (r.source_profile && !names.has(r.source_profile)) add(p.name, 'critical', 'AWS004', `source_profile "${r.source_profile}" does not exist.`, 'Fix the profile name.');
    if (r.source_profile && r.credential_source) add(p.name, 'serious', 'AWS005', 'source_profile and credential_source are mutually exclusive.', 'Keep only one.');
    if (r.role_arn && !r.source_profile && !r.credential_source && !r.web_identity_token_file) add(p.name, 'serious', 'AWS006', 'role_arn without source_profile / credential_source.', 'Add source_profile = <profile with base credentials>.');
    if (r.role_arn && !/^arn:aws[\w-]*:iam::\d{12}:role\//.test(r.role_arn)) add(p.name, 'serious', 'AWS007', `role_arn looks malformed: ${r.role_arn}`, 'Expected arn:aws:iam::<12-digit account>:role/<name>.');
    if (r.sso_session && !ssoSessions[r.sso_session]) add(p.name, 'critical', 'AWS008', `sso_session "${r.sso_session}" has no [sso-session ${r.sso_session}] block.`, 'Run aws configure sso-session.');
    if (r.sso_start_url && !r.sso_session) add(p.name, 'info', 'AWS009', 'Legacy SSO configuration (no sso_session) - tokens cannot be refreshed automatically.', 'Run aws configure sso to migrate to an sso-session.');
    if (p.type !== 'unknown' && !p.region && !(r.source_profile && (profiles.find((x) => x.name === r.source_profile) || {}).region)) add(p.name, 'warning', 'AWS010', 'No region configured - commands depend on AWS_REGION.', 'Add region = <region>.');
    if (p.type === 'unknown' && p.name !== 'default') add(p.name, 'warning', 'AWS011', 'Profile has no credential source.', 'Add SSO, role or key settings.');
    if (r.region && !REGIONS.includes(r.region) && !/^(us-gov|cn|us-iso[a-z]?|eu-isoe)-[a-z]+-\d$/.test(r.region)) add(p.name, 'warning', 'AWS012', `Unknown region "${r.region}".`, 'Use a region code such as eu-west-1.');
    if (p.inConfig && p.inCredentials && r.aws_access_key_id && (r.sso_session || r.role_arn)) add(p.name, 'warning', 'AWS013', 'Keys and SSO/role settings in the same profile - the keys win and the role is ignored.', 'Split into two profiles.');
  }
  return out;
}

/** Parse SSO cache tokens (~/.aws/sso/cache/*.json content list). */
function ssoTokens(list, now = Date.now()) {
  return list.map((t) => {
    try {
      const j = typeof t === 'string' ? JSON.parse(t) : t;
      if (!j.accessToken || !j.expiresAt) return null;
      const exp = new Date(j.expiresAt.replace(/UTC$/, 'Z')).getTime();
      return { startUrl: j.startUrl || '', session: j.sessionName || '', region: j.region || '', expiresAt: exp, minutesLeft: Math.round((exp - now) / 60000), expired: exp <= now };
    } catch (_) { return null; }
  }).filter(Boolean);
}

const REGIONS = ['us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'sa-east-1', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1', 'eu-central-2', 'eu-north-1', 'eu-south-1', 'ap-south-1', 'ap-south-2', 'ap-southeast-1', 'ap-southeast-2', 'ap-southeast-3', 'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3', 'ap-east-1', 'me-south-1', 'me-central-1', 'af-south-1', 'il-central-1'];

module.exports = { parseIni, mergeProfiles, lintProfiles, mask, authType, ssoTokens, REGIONS };
