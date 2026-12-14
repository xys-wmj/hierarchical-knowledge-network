# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 1.x     | ✅        |
| < 1.0   | ❌        |

Only the latest release receives security fixes. Please confirm the problem still exists in the newest version before reporting it.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report vulnerabilities privately through GitHub's private vulnerability reporting:

<https://github.com/xys-wmj/hierarchical-knowledge-network/security/advisories/new>

Please include:

- The plugin, Obsidian, and operating system versions.
- A description of the issue and its potential impact.
- Reproduction steps or a proof of concept, if available.
- Any suggested mitigation.

You can expect an initial response within a few days. Once a fix is ready, a new release is published and the advisory is disclosed with credit unless you prefer to remain anonymous.

## Scope and threat model

Hierarchical Knowledge Network runs entirely inside Obsidian on your machine. It has **no server component, makes no network requests, and collects no telemetry**.

The plugin does have broad access to your vault, as any Obsidian plugin does. Relevant behavior:

- It writes a hidden HTML comment (`<!-- hkn-meta ... -->`) into Markdown notes it manages.
- It can create, copy, move, and (when explicitly enabled) delete notes inside `remember/` and `subconscious/`.
- It patches the built-in Graph view and file explorer at runtime, using internal Obsidian APIs that may change between releases.

Back up your vault before using file-moving or deletion features. If you discover a path where the plugin modifies files outside its documented archive directories, or where a malicious vault could cause unintended file operations, please report it.

## Dependency and supply-chain policy

- The plugin bundle has no runtime dependencies beyond the Obsidian API provided by the app.
- Development dependencies are pinned in `package-lock.json` and installed with `npm ci` in CI.
- Release artifacts are built from tagged source by GitHub Actions, not from a maintainer's local machine.
