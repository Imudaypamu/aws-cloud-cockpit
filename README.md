# ☁ AWS Cloud Cockpit

© 2026 Imudaypamu · Source: [github.com/Imudaypamu/aws-cloud-cockpit](https://github.com/Imudaypamu/aws-cloud-cockpit)

![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.85-007ACC?logo=visualstudiocode) ![AWS CLI v2](https://img.shields.io/badge/AWS%20CLI-v2-FF9900?logo=amazonaws) ![License](https://img.shields.io/badge/license-MIT-green) ![Dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)

**Your AWS identity, region and spend, always visible in VS Code.** Switch profiles from the status bar and every new terminal follows. See when your SSO session expires, catch broken `~/.aws` configuration before it bites, and open a Cost Explorer dashboard with daily spend by service, a month-end forecast and automatic anomaly detection.

---

## Features

### 🔀 Profile and region switcher
- The status bar shows `☁ data-dev · eu-west-1`. Click it, or press **Ctrl+Alt+P**, to pick from every profile in `~/.aws/config` and `~/.aws/credentials`. Profiles are labelled with their auth type, account and role.
- **Terminals follow along.** `AWS_PROFILE`, `AWS_REGION` and `AWS_DEFAULT_REGION` are exported to new integrated terminals, so `aws`, boto3, Terraform, the CDK and SAM all use the same identity.
- Profiles with **`prod` in the name turn the status bar amber**, a cue against accidental production changes.

### 🔐 SSO and identity
- One-click `aws sso login` for the active profile or any listed profile.
- **Session countdown** read from the SSO token cache, so you know before a long job fails mid-run.
- `Who Am I?` runs `sts get-caller-identity` and offers to copy the ARN.

### 🩺 Config health (13 checks)
| Code | Check |
|---|---|
| AWS001 | Long-term access keys stored in plaintext |
| AWS002/003 | Key without a secret; temporary `ASIA…` key without a session token |
| AWS004–007 | Missing `source_profile`, conflicting sources, `role_arn` without a source, malformed role ARN |
| AWS008/009 | Missing `[sso-session]` block; legacy SSO configuration that can't refresh tokens |
| AWS010–013 | No region, no credential source, unknown region, keys overriding role settings |

Secrets are **never** shown. Access key ids are masked (`AKIA••••••••MPLE`).

### 💰 Cost Explorer dashboard
- **Daily stacked spend by service** (top 8 + Other) over 14–365 days.
- **Month-to-date, month-end forecast** (7-day run rate) and change against the same period last month.
- **Week-over-week change** per service.
- **Anomaly detection**: z-score of the latest day against the trailing 14 days, per service. It catches a runaway Glue job or a surprise Athena scan.
- Results are cached per profile (6 h by default), because Cost Explorer charges $0.01 per API request.

### 🧪 Demo mode
Set `awsCockpit.demoMode` to `true` to explore every feature with sample profiles and 60 days of synthetic costs. No AWS account is needed.

## Requirements
- [AWS CLI v2](https://aws.amazon.com/cli/) on your PATH (or set `awsCockpit.cliPath`).
- For cost data: `ce:GetCostAndUsage` permission. The extension stores **no credentials**; it uses your existing CLI configuration.

## Commands
| Command | Description |
|---|---|
| `AWS Cockpit: Open Dashboard` | Cost, profiles, config health and identity |
| `AWS Cockpit: Switch Profile` (`Ctrl+Alt+P`) / `Switch Region` | Status-bar pickers |
| `AWS Cockpit: SSO Login` | Opens a terminal with `aws sso login --profile <active>` |
| `AWS Cockpit: Who Am I?` | `sts get-caller-identity` |
| `AWS Cockpit: Refresh Cost Data` | Bypasses the cache |
| `AWS Cockpit: Open ~/.aws/config` / `Open AWS Console` | Shortcuts |

## Settings
| Setting | Default | Description |
|---|---|---|
| `awsCockpit.profile` / `awsCockpit.region` | `""` | Initial profile/region |
| `awsCockpit.cliPath` | `aws` | AWS CLI path |
| `awsCockpit.exportToTerminals` | `true` | Export the profile/region env vars to terminals |
| `awsCockpit.highlightProduction` | `true` | Amber status bar for `*prod*` profiles |
| `awsCockpit.loadCost` | `true` | Load Cost Explorer data |
| `awsCockpit.costDays` | `60` | Days of history |
| `awsCockpit.costMetric` | `UnblendedCost` | Cost metric |
| `awsCockpit.costCacheHours` | `6` | Cache lifetime |
| `awsCockpit.demoMode` | `false` | Sample data mode |

<!-- common:start -->
## Installation

**From a release (recommended)**

1. Download `aws-cloud-cockpit-x.y.z.vsix` from the [Releases](https://github.com/Imudaypamu/aws-cloud-cockpit/releases) page.
2. In VS Code, open the Extensions view → `⋯` menu → **Install from VSIX…** and pick the file.
   Or from a terminal: `code --install-extension aws-cloud-cockpit-1.0.0.vsix`

**From source**

```bash
git clone https://github.com/Imudaypamu/aws-cloud-cockpit.git
cd aws-cloud-cockpit
code .        # then press F5 to launch an Extension Development Host
```

The extension is written in plain JavaScript with **zero runtime dependencies**. There's no `npm install` and no build step.

## Development

| Task | Command |
|---|---|
| Run unit tests | `node test/run.js` (or `npm test`) |
| Debug the extension | Open the folder in VS Code and press **F5** |
| Build a `.vsix` | `npx @vscode/vsce package` |
| Publish to the Marketplace | `npx @vscode/vsce publish` (requires a publisher + PAT) |

Project layout:

```
extension.js      # activation, commands, providers
lib/              # analysis engine (unit-tested, no VS Code dependency) + webview helper
media/            # dashboard UI: app.js, ui.css and charts.js (self-contained SVG charts, no CDN)
samples/          # example inputs to try the extension instantly
test/             # zero-dependency unit tests
```

## Branching model

| Branch | Purpose |
|---|---|
| `main` | Stable, released code. Every commit is tagged and shippable. |
| `develop` | Integration branch. Feature branches merge here first. |
| `release` | Release staging: version bumps, changelog and final QA before merging into `main`. |

Workflow: `feature/*` → `develop` → `release` → `main` (tagged `vX.Y.Z`).

## License

[MIT](LICENSE) · © 2026 Imudaypamu · Source: [github.com/Imudaypamu/aws-cloud-cockpit](https://github.com/Imudaypamu/aws-cloud-cockpit)
<!-- common:end -->
