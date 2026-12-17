'use strict';
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { aws, describeError } = require('./lib/aws');
const { mergeProfiles, lintProfiles, ssoTokens, REGIONS } = require('./lib/profiles');
const { analyzeCost, demoResults, window: costWindow } = require('./lib/cost');
const { createPanel } = require('./lib/panel');

const SECTION = 'awsCockpit';
const VIEW = 'awsCockpit.dashboard';
let ctx; let status; let current = null;

const cfg = () => vscode.workspace.getConfiguration(SECTION);
const awsDir = () => path.join(os.homedir(), '.aws');
const configFile = () => process.env.AWS_CONFIG_FILE || path.join(awsDir(), 'config');
const credFile = () => process.env.AWS_SHARED_CREDENTIALS_FILE || path.join(awsDir(), 'credentials');
const readSafe = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return ''; } };
const isDemo = () => cfg().get('demoMode', false);

function loadProfiles() {
  if (isDemo()) {
    const dir = path.join(ctx.extensionPath, 'samples');
    return { ...mergeProfiles(readSafe(path.join(dir, 'config')), readSafe(path.join(dir, 'credentials'))), files: { config: path.join(dir, 'config'), credentials: path.join(dir, 'credentials') } };
  }
  return { ...mergeProfiles(readSafe(configFile()), readSafe(credFile())), files: { config: configFile(), credentials: credFile() } };
}

function active() {
  const a = ctx.globalState.get('awsCockpit.active') || {};
  return { profile: a.profile !== undefined ? a.profile : (cfg().get('profile') || process.env.AWS_PROFILE || ''), region: a.region !== undefined ? a.region : (cfg().get('region') || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || '') };
}

async function setActive(next) {
  const a = { ...active(), ...next };
  await ctx.globalState.update('awsCockpit.active', a);
  applyEnv(a); updateStatus();
  if (current) await pushDashboard(false);
}

function applyEnv(a) {
  const env = ctx.environmentVariableCollection;
  env.description = 'AWS profile/region selected in AWS Cloud Cockpit';
  if (!cfg().get('exportToTerminals', true)) { env.clear(); return; }
  if (a.profile) env.replace('AWS_PROFILE', a.profile); else env.delete('AWS_PROFILE');
  if (a.region) { env.replace('AWS_REGION', a.region); env.replace('AWS_DEFAULT_REGION', a.region); } else { env.delete('AWS_REGION'); env.delete('AWS_DEFAULT_REGION'); }
}

function updateStatus() {
  const a = active(); const { profiles } = loadProfiles();
  const p = profiles.find((x) => x.name === (a.profile || 'default'));
  const region = a.region || (p && p.region) || '';
  status.text = `$(cloud) ${a.profile || 'default'}${region ? ' · ' + region : ''}`;
  const prod = /prod/i.test(a.profile || '');
  status.backgroundColor = prod && cfg().get('highlightProduction', true) ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  status.tooltip = new vscode.MarkdownString(`**AWS Cloud Cockpit**${isDemo() ? ' _(demo mode)_' : ''}\n\nProfile: \`${a.profile || 'default'}\`${p ? ` (${p.type}${p.account ? ', ' + p.account : ''})` : ''}\n\nRegion: \`${region || 'not set'}\`\n\nClick to switch profile`);
  status.show();
}

async function pickProfile() {
  const { profiles } = loadProfiles(); const a = active();
  if (!profiles.length) { vscode.window.showWarningMessage('No AWS profiles found. Run `aws configure sso` or `aws configure`, or enable awsCockpit.demoMode.'); return; }
  const icon = { sso: '$(organization)', 'assume-role': '$(arrow-swap)', 'static-keys': '$(key)', 'temporary-keys': '$(watch)', process: '$(terminal)', 'web-identity': '$(globe)', unknown: '$(question)' };
  const pick = await vscode.window.showQuickPick(profiles.map((p) => ({ label: `${icon[p.type] || ''} ${p.name}`, description: [p.type, p.account, p.role].filter(Boolean).join(' · '), detail: p.region ? `region ${p.region}` : undefined, picked: p.name === a.profile, name: p.name })), { placeHolder: `Current: ${a.profile || 'default'} - pick an AWS profile` });
  if (!pick) return;
  const p = profiles.find((x) => x.name === pick.name);
  await setActive({ profile: pick.name === 'default' ? '' : pick.name, region: (p && p.region) || active().region });
  vscode.window.setStatusBarMessage(`AWS profile → ${pick.name}`, 3000);
}

async function pickRegion() {
  const a = active();
  const pick = await vscode.window.showQuickPick(REGIONS.map((r) => ({ label: r, picked: r === a.region })), { placeHolder: `Current region: ${a.region || 'not set'}` });
  if (pick) await setActive({ region: pick.label });
}

function ssoLogin(profile) {
  const a = active(); const name = profile || a.profile || 'default';
  const t = vscode.window.createTerminal({ name: `AWS SSO: ${name}` });
  t.show(); t.sendText(`aws sso login --profile ${name}`);
}

async function whoami() {
  const a = active();
  try {
    const id = isDemo() ? demoIdentity() : await aws(SECTION, ['sts', 'get-caller-identity'], { profile: a.profile, region: a.region, timeout: 30000 });
    const choice = await vscode.window.showInformationMessage(`${id.Arn}  (account ${id.Account})`, 'Copy ARN');
    if (choice) vscode.env.clipboard.writeText(id.Arn);
  } catch (e) { showAwsError(e); }
}

function showAwsError(e) {
  const d = describeError(e);
  const actions = d.code === 'EXPIRED' ? ['SSO Login'] : d.code === 'NO_CLI' ? ['Enable demo mode'] : [];
  vscode.window.showErrorMessage(`AWS: ${d.message}${d.hint ? ' - ' + d.hint : ''}`, ...actions).then((x) => {
    if (x === 'SSO Login') ssoLogin();
    if (x === 'Enable demo mode') cfg().update('demoMode', true, vscode.ConfigurationTarget.Global);
  });
}

const demoIdentity = () => ({ UserId: 'AROADEMO:demo.user', Account: '111122223333', Arn: 'arn:aws:sts::111122223333:assumed-role/DataEngineer/demo.user' });

async function fetchCost(profile, force) {
  const days = cfg().get('costDays', 60);
  const key = `cost:${profile || 'default'}:${days}`;
  const cached = ctx.globalState.get(key);
  const ttl = cfg().get('costCacheHours', 6) * 3600e3;
  if (!force && cached && Date.now() - cached.at < ttl) return cached;
  const w = costWindow(days); const results = []; let token;
  do {
    const args = ['ce', 'get-cost-and-usage', '--time-period', `Start=${w.start},End=${w.end}`, '--granularity', 'DAILY', '--metrics', cfg().get('costMetric', 'UnblendedCost'), '--group-by', 'Type=DIMENSION,Key=SERVICE'];
    if (token) args.push('--next-page-token', token);
    const r = await aws(SECTION, args, { profile, region: 'us-east-1', timeout: 60000 });
    results.push(...(r.ResultsByTime || [])); token = r.NextPageToken;
  } while (token);
  const value = { at: Date.now(), results };
  await ctx.globalState.update(key, value);
  return value;
}

async function buildPayload(forceCost) {
  const a = active(); const { profiles, ssoSessions, files } = loadProfiles();
  const findings = lintProfiles(profiles, ssoSessions);
  const cache = path.join(awsDir(), 'sso', 'cache');
  let tokens = [];
  if (!isDemo()) { try { tokens = ssoTokens(fs.readdirSync(cache).filter((f) => f.endsWith('.json')).map((f) => readSafe(path.join(cache, f)))); } catch (_) { /* no cache */ } }
  else tokens = [{ startUrl: 'https://acme.awsapps.com/start', session: 'acme', region: 'eu-west-1', expiresAt: Date.now() + 5.5 * 3600e3, minutesLeft: 330, expired: false }];
  const base = { demo: isDemo(), active: a, profiles: profiles.map(({ __raw, ...p }) => p), findings, tokens, files, regions: REGIONS, costDays: cfg().get('costDays', 60) };
  if (isDemo()) return { ...base, identity: demoIdentity(), cost: analyzeCost(demoResults(cfg().get('costDays', 60))), costAt: Date.now() };
  let identity = null; let error = null; let cost = null; let costAt = null; let costError = null;
  try { identity = await aws(SECTION, ['sts', 'get-caller-identity'], { profile: a.profile, region: a.region, timeout: 30000 }); } catch (e) { error = describeError(e); }
  if (identity && cfg().get('loadCost', true)) {
    try { const c = await fetchCost(a.profile, forceCost); cost = analyzeCost(c.results); costAt = c.at; } catch (e) { costError = describeError(e); }
  }
  return { ...base, identity, error, cost, costAt, costError };
}

async function pushDashboard(forceCost) {
  if (!current) return;
  current.post('loading', {});
  try { current.post('cockpit', await buildPayload(forceCost)); } catch (e) { current.post('error', { message: String(e.message || e) }); }
}

function openDashboard(context) {
  const { panel, reused, post } = createPanel(context, {
    viewType: VIEW, title: 'AWS Cloud Cockpit', script: 'app.js',
    onMessage: async (msg) => {
      const p = msg.payload || {};
      if (msg.type === 'ready') await pushDashboard(false);
      else if (msg.type === 'refresh') await pushDashboard(!!p.force);
      else if (msg.type === 'useProfile') await setActive({ profile: p.name === 'default' ? '' : p.name, region: p.region || active().region });
      else if (msg.type === 'pickProfile') await pickProfile();
      else if (msg.type === 'pickRegion') await pickRegion();
      else if (msg.type === 'ssoLogin') ssoLogin(p.name);
      else if (msg.type === 'openConfig') await vscode.window.showTextDocument(vscode.Uri.file(p.which === 'credentials' ? loadProfiles().files.credentials : loadProfiles().files.config));
      else if (msg.type === 'console') vscode.env.openExternal(vscode.Uri.parse(`https://console.aws.amazon.com/${p.path || ''}${active().region ? '?region=' + active().region : ''}`));
      else if (msg.type === 'setDemo') { await cfg().update('demoMode', !!p.on, vscode.ConfigurationTarget.Global); }
    }
  });
  if (!reused) { current = { panel, post }; panel.onDidDispose(() => { current = null; }); }
  else pushDashboard(false);
}

function activate(context) {
  ctx = context;
  status = vscode.window.createStatusBarItem('awsCockpit.profile', vscode.StatusBarAlignment.Left, 50);
  status.name = 'AWS Profile'; status.command = 'awsCockpit.switchProfile';
  context.subscriptions.push(status);
  applyEnv(active()); updateStatus();
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg('awsCockpit.dashboard', () => openDashboard(context));
  reg('awsCockpit.switchProfile', pickProfile);
  reg('awsCockpit.switchRegion', pickRegion);
  reg('awsCockpit.ssoLogin', () => ssoLogin());
  reg('awsCockpit.whoami', whoami);
  reg('awsCockpit.refreshCost', async () => { if (!current) openDashboard(context); else await pushDashboard(true); });
  reg('awsCockpit.openConfig', () => vscode.window.showTextDocument(vscode.Uri.file(loadProfiles().files.config)));
  reg('awsCockpit.openConsole', () => vscode.env.openExternal(vscode.Uri.parse(`https://console.aws.amazon.com/${active().region ? '?region=' + active().region : ''}`)));
  // keep status bar in sync with external edits to ~/.aws/config|credentials
  try {
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(awsDir()), '{config,credentials}'));
    w.onDidChange(updateStatus); w.onDidCreate(updateStatus); context.subscriptions.push(w);
  } catch (_) { /* ignore */ }
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration(SECTION)) { applyEnv(active()); updateStatus(); if (current) pushDashboard(false); } }));
}

function deactivate() {}
module.exports = { activate, deactivate };
