/* AWS Cloud Cockpit dashboard */
(function () {
  const { h, clear, fmt, post, on, badge, hero, btn, kpis, card, empty, table, findingsList } = UI;
  const app = document.getElementById('app');
  let d = null;
  const money = (v, unit) => (unit && unit !== 'USD' ? unit + ' ' : '$') + fmt.num(v || 0, (v || 0) < 100 ? 2 : 0);
  const pct = (v) => (v === null || v === undefined ? '–' : (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%');

  on('loading', () => { if (!d) boot('Connecting to AWS…'); else { const b = document.getElementById('busy'); if (b) b.style.display = 'inline-flex'; } });
  on('cockpit', (x) => { d = x; render(); });
  on('error', (e) => { clear(app); app.appendChild(card(null, empty('⚠', 'Something went wrong', e.message))); });

  function boot(text) { clear(app); app.appendChild(h('div', { class: 'boot' }, h('span', { class: 'spinner' }), h('div', { class: 'mt-8' }, text))); }

  function render() {
    clear(app);
    const a = d.active; const prof = d.profiles.find((p) => p.name === (a.profile || 'default'));
    const region = a.region || (prof && prof.region) || 'no region';
    app.appendChild(hero({
      icon: '☁', title: 'AWS Cloud Cockpit',
      subtitle: `${a.profile || 'default'} · ${region}${d.identity ? ' · ' + d.identity.Arn : ''}`,
      meta: d.demo ? [badge('info', 'Demo mode: sample profiles and costs')] : [],
      actions: [
        h('span', { id: 'busy', class: 'subtle', style: { display: 'none', alignItems: 'center', gap: '6px' } }, h('span', { class: 'spinner' }), 'refreshing'),
        btn('Switch profile', () => post('pickProfile')), btn('Region', () => post('pickRegion')),
        btn('SSO login', () => post('ssoLogin', {})), btn('Console ↗', () => post('console', {})),
        btn('⟳ Refresh cost', () => post('refresh', { force: true }), { kind: 'primary' })
      ]
    }));
    if (d.error) {
      app.appendChild(h('div', { class: 'grid' }, card('Connection', h('div', null,
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, badge(d.error.code === 'EXPIRED' ? 'warning' : 'critical', d.error.code), h('strong', null, d.error.message)),
        d.error.hint ? h('p', { class: 'muted' }, d.error.hint) : null,
        h('div', { class: 'row mt-8', style: { gap: '8px' } },
          d.error.code === 'EXPIRED' || (prof && prof.type === 'sso') ? btn('Run aws sso login', () => post('ssoLogin', {}), { kind: 'primary' }) : null,
          btn('Try demo mode', () => post('setDemo', { on: true })))), { span: 12 })));
    }
    const c = d.cost; const sev = { critical: 0, serious: 0, warning: 0 };
    d.findings.forEach((f) => { if (sev[f.severity] !== undefined) sev[f.severity]++; });
    const tok = d.tokens.filter((t) => !t.expired).sort((x, y) => x.minutesLeft - y.minutesLeft)[0];
    app.appendChild(kpis([
      { label: 'Month to date', value: c ? money(c.mtd, c.unit) : '–', foot: c && c.momChange !== null ? `${pct(c.momChange)} vs same period last month` : (d.costError ? d.costError.code : 'cost not loaded'), status: c && c.momChange > 0.2 ? 'warning' : '' },
      { label: 'Forecast (month)', value: c ? money(c.forecast, c.unit) : '–', foot: c ? `7-day avg ${money(c.avg7, c.unit)}/day` : '' },
      { label: 'Week over week', value: c ? pct(c.wow) : '–', status: c ? (c.wow > 0.25 ? 'serious' : c.wow > 0.1 ? 'warning' : 'good') : '', foot: 'daily average, last 7 vs prior 7 days' },
      { label: 'Cost anomalies', value: c ? String(c.anomalies.length) : '–', status: c && c.anomalies.length ? 'serious' : 'good', foot: 'z-score ≥ 2.5 on the latest day' },
      { label: 'Profiles', value: String(d.profiles.length), foot: `${sev.critical + sev.serious} serious config issues`, status: sev.critical ? 'critical' : sev.serious ? 'serious' : 'good' },
      { label: 'SSO session', value: tok ? (tok.minutesLeft >= 60 ? Math.floor(tok.minutesLeft / 60) + 'h ' + (tok.minutesLeft % 60) + 'm' : tok.minutesLeft + 'm') : (d.tokens.length ? 'expired' : '–'), status: tok ? (tok.minutesLeft < 30 ? 'warning' : 'good') : (d.tokens.length ? 'critical' : ''), foot: tok ? tok.startUrl.replace(/^https:\/\//, '') : 'no cached SSO token' }
    ]));
    const host = h('div'); app.appendChild(host);
    UI.tabs(host, [
      { id: 'cost', label: 'Cost explorer', render: renderCost },
      { id: 'profiles', label: 'Profiles', count: d.profiles.length, render: renderProfiles },
      { id: 'health', label: 'Config health', count: d.findings.length, render: renderHealth },
      { id: 'identity', label: 'Identity & sessions', render: renderIdentity }
    ], { key: 'cockpit' });
  }

  function renderCost(el) {
    const c = d.cost;
    if (!c) {
      el.appendChild(card(null, empty('$', d.costError ? 'Cost data unavailable' : 'Not connected', d.costError ? `${d.costError.message} ${d.costError.hint || ''} Cost Explorer needs ce:GetCostAndUsage.` : 'Sign in to a profile to load Cost Explorer data, or try demo mode.', btn('Try demo mode', () => post('setDemo', { on: true })))));
      return;
    }
    const grid = h('div', { class: 'grid' }); el.appendChild(grid);
    grid.appendChild(card(`Daily cost by service: last ${c.days} days`, Charts.columns(c.daily, { fmt: (v) => '$' + fmt.compact(v), height: 260 }), { span: 12, hint: d.costAt ? 'cached ' + new Date(d.costAt).toLocaleString() : '' }));
    grid.appendChild(card('Top services', Charts.hbars(c.services.slice(0, 12).map((s, i) => ({ label: s.name, value: s.total, color: i < 8 ? Charts.seriesColor(i) : 'var(--ink-3)' })), { fmt: (v) => money(v, c.unit) }), { span: 6 }));
    grid.appendChild(card('Anomalies', c.anomalies.length ? h('div', { class: 'list' }, c.anomalies.map((x) => h('div', { class: 'list-item finding' }, badge(x.severity, 'z ' + x.z), h('div', { style: { flex: 1 } }, h('strong', null, x.service), h('div', { class: 'muted' }, `${x.date}: ${money(x.value)} vs expected ${money(x.expected)} (+${money(x.delta)})`))))) : empty('✓', 'No anomalies', 'Latest daily spend is within normal range for every service.'), { span: 6 }));
    grid.appendChild(card('Week-over-week by service', table(c.growth, [
      { key: 'name', label: 'Service' },
      { key: 'last7', label: 'Last 7 days', num: true, fmt: (v) => money(v), bar: { color: 'var(--s1)' } },
      { key: 'prev7', label: 'Prior 7 days', num: true, fmt: (v) => money(v) },
      { key: 'change', label: 'Change', num: true, render: (r) => badge(r.change > 0.25 ? 'serious' : r.change > 0.1 ? 'warning' : 'good', pct(r.change)) }
    ], { search: false, sort: { key: 'last7', dir: 'desc' } }), { span: 12 }));
  }

  function renderProfiles(el) {
    const typeStatus = { sso: 'good', 'assume-role': 'good', 'web-identity': 'good', process: 'info', 'temporary-keys': 'warning', 'static-keys': 'serious', unknown: 'warning' };
    el.appendChild(card(null, table(d.profiles, [
      { key: 'name', label: 'Profile', render: (r) => h('span', null, h('strong', null, r.name), r.name === (d.active.profile || 'default') ? h('span', { class: 'subtle' }, '  ● active') : null) },
      { key: 'type', label: 'Auth', render: (r) => badge(typeStatus[r.type] || 'info', r.type) },
      { key: 'account', label: 'Account', fmt: (v) => v || '–' },
      { key: 'role', label: 'Role', fmt: (v) => v || '–' },
      { key: 'region', label: 'Region', fmt: (v) => v || '–' },
      { key: 'accessKey', label: 'Key', fmt: (v) => v || '–' },
      { key: 'x', label: '', sortable: false, render: (r) => h('span', { class: 'row', style: { gap: '6px' } }, btn('Use', () => post('useProfile', { name: r.name, region: r.region })), r.type === 'sso' ? btn('Login', () => post('ssoLogin', { name: r.name })) : null) }
    ]), { span: 12, tools: [btn('Open config', () => post('openConfig', { which: 'config' })), btn('Open credentials', () => post('openConfig', { which: 'credentials' }))] }));
  }

  function renderHealth(el) {
    el.appendChild(card(null, findingsList(d.findings.map((f) => ({ ...f, title: `[${f.profile}] ${f.message}`, detail: `${f.code} · ${f.fix}` })), { emptyTitle: 'Configuration looks healthy', emptyText: 'No issues found in your AWS config and credentials files.' }), { span: 12 }));
  }

  function renderIdentity(el) {
    const grid = h('div', { class: 'grid' }); el.appendChild(grid);
    const id = d.identity;
    grid.appendChild(card('Caller identity', id ? h('div', { class: 'kv' }, ['Account', 'Arn', 'UserId'].map((k) => h('div', { class: 'row', style: { gap: '8px', padding: '4px 0' } }, h('span', { class: 'muted', style: { width: '80px' } }, k), h('span', { class: 'mono', style: { wordBreak: 'break-all' } }, id[k]), btn('Copy', () => UI.copy(id[k]))))) : empty('?', 'Not signed in', d.error ? d.error.message : ''), { span: 6 }));
    grid.appendChild(card('SSO sessions', d.tokens.length ? table(d.tokens, [
      { key: 'startUrl', label: 'Start URL' }, { key: 'region', label: 'Region' },
      { key: 'minutesLeft', label: 'Expires', num: true, render: (r) => badge(r.expired ? 'critical' : r.minutesLeft < 30 ? 'warning' : 'good', r.expired ? 'expired' : r.minutesLeft + ' min') }
    ], { search: false }) : empty('🔑', 'No SSO tokens cached', 'Run aws sso login to start a session.'), { span: 6 }));
    grid.appendChild(card('Terminal integration', h('p', { class: 'muted' }, 'New integrated terminals get AWS_PROFILE, AWS_REGION and AWS_DEFAULT_REGION for the active profile, so `aws`, boto3, Terraform and the CDK all use the same identity. Toggle this with the awsCockpit.exportToTerminals setting.'), { span: 12 }));
  }

  boot('Loading AWS profiles…');
  post('ready');
})();
