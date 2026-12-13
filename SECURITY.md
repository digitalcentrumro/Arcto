# Security policy

Arcto handles real money when someone runs it on mainnet, so security reports matter even though no one operates it
as a service today.

## Reporting a vulnerability

Please do **not** open a public issue, discussion or pull request for a security problem.

Report it privately on GitHub: open this repository's **Security** tab and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and what an attacker could do with it. Reports are handled by volunteers,
so please allow reasonable time for a fix before you disclose it.

## Scope

In scope: the code in this repository, including the contract in `contracts/`.

Out of scope: Hyperliquid, Privy, Relay and other third-party services (report those to them), and any deployment run
by someone else (report to its operator).

When testing, use Hyperliquid's **testnet** and your own accounts and deployment only.
