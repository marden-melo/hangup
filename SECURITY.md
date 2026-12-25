# Security

Please report vulnerabilities in private, through [Report a vulnerability](https://github.com/marden-melo/hangup/security/advisories/new), and not in a public issue.

Fixes go into the latest version.

Hangup is a testing tool. It only listens on your own machine and refuses requests addressed to other hosts, unless you open it with `--listen` or `--host`. With `--listen 0.0.0.0`, anyone in your network can reach it. With `--target` it forwards your requests, headers included, to the address you give it.
