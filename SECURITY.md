# Security policy

## Reporting a vulnerability

Use the private GitHub Security Advisory form at [Report a vulnerability](https://github.com/draarivpatel-ui/agentpay/security/advisories/new). Do not open a public issue, pull request or discussion with exploit details.

Never include a live secret, token, cookie, private key, victim hostname, payment credential or proprietary payload in a report. Use synthetic values and redacted transcripts.

## Supported versions

| Version | Status |
| --- | --- |
| latest `main` | Supported |

Security fixes are applied to the latest state of the default branch.

## Scope

This policy covers the static AgentPay browser application, including the policy engine, simulated checkout boundary, audit chain, ledger rendering, adversarial spend lab, exports, bookmarked state links and browser persistence.

In scope:

- A cross-site scripting or HTML injection path through policy data, merchant data, proposal data, audit entries, ledger rows, bookmarked state links or generated reports.
- A simulated checkout or payment boundary flaw that makes the application claim or attempt a live PayPal payment, call a live payment endpoint, or hide that a checkout is simulated.
- An audit-chain verification, export checksum or tamper-detection flaw that lets altered ledger or audit data pass as intact.
- A policy matching, velocity accounting, amount handling or integer cents flaw that bypasses a configured spend control while presenting the result as policy compliant.
- A report export or spreadsheet escaping flaw that makes generated output execute a formula or script when opened.
- A local persistence or share-link decoding flaw that corrupts another user's policy state or executes attacker-controlled code.

Out of scope:

- Browser vulnerabilities, operating system compromise or physical access to the machine.
- Damage caused by modified copies of the static application that do not come from this repository.
- PayPal platform security, since this repository does not integrate with or call PayPal.
- The documented fact that the agent is a seeded simulator rather than a live shopping model.

## Coordinated disclosure

- Acknowledgment: within 3 business days.
- Initial triage: within 14 calendar days.
- Fix or mitigation target: within 90 calendar days for confirmed reports.
- Coordinated public disclosure: up to 90 days by default, adjusted by mutual agreement when exploitation or user risk requires a different date.
