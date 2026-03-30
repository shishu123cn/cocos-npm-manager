# Cocos NPM Extension Manager

[中文](./README.md) | English

> Browse, install, update, and sync Cocos Creator extensions from your private npm repository — all without leaving the editor.

---

## Overview

**Cocos NPM Extension Manager** is a Cocos Creator editor extension designed for teams that host their in-house extensions on a private npm repository (Nexus, Verdaccio, etc.). It brings a familiar "store-like" experience directly into the editor: browse your repository catalog, install any version with one click, track updates, and let teammates restore the full extension environment in seconds via a shared config file.

No terminals. No manual `npm install`. No version mismatch headaches.

---

## Key Features

### 📦 Browse & Install

Fetches all available packages from your private repository and displays them as cards with name, version, description, and author. Real-time keyword search (debounced) lets you quickly find what you need. Select any version from the drop-down and click **Install**.

![Browse tab screenshot](./doc/1.png)

### 🔄 Version Management

Each extension card has a version selector. You can install any historical version, upgrade to a newer one, or roll back to an older release. The install button label updates automatically to reflect the current state:

| State | Button Label | Style |
|-------|-------------|-------|
| Not installed | Install vX.Y.Z | Blue |
| Installed, same version selected | Installed | Gray (disabled) |
| Installed, newer version selected | Update to vX.Y.Z | Blue |
| Installed, older version selected | Roll back to vX.Y.Z | Orange |

### ✅ Update Checker

The **Updates** tab compares each installed extension's local version against the latest version in the repository and lists only packages with a newer release available. Supports updating individually or all at once.

![Updates tab screenshot](./doc/2.png)

### 👥 Team Sync & One-Click Restore

Every install/uninstall action is written to `cocos-npm-config.json` in your project root. Commit this file to Git and any team member can click **Restore All** to automatically reinstall the exact same set of extensions at the correct versions.

### 🔑 Private Repository Authentication

Supports HTTP Basic Auth. Enter the Base64-encoded credential string in the Settings panel and the manager will include it in all requests to your secured repository.

### 🗂️ Multi-Repository Support

Configure multiple npm registries simultaneously. The manager queries all of them in parallel and merges the results, making cross-repository management seamless.

### 🌍 Bilingual Interface

Built-in Chinese 🇨🇳 / English 🇺🇸 language support. Switch languages by clicking the flag buttons in the Settings panel — your preference is saved automatically.

![Settings & language switcher screenshot](./doc/3.png)

---

## Use Cases

| Scenario | Problem Solved |
|----------|---------------|
| Distributing in-house extensions | No manual `npm install`; distribute from the editor itself |
| Keeping the whole team in sync | Config file + Restore All ensures every member runs the same versions |
| Air-gapped / intranet environments | Supports HTTP and fully custom repository URLs |
| Extension version testing | Quickly switch between versions to test compatibility |

---

## Getting Started

### 1. Install the Extension

Copy the extension folder into your Cocos Creator project's `extensions/` directory:

```
<your-project>/
└── extensions/
    └── cocos-npm-manager/
```

Restart the editor. You will find **Extensions → NPM Extension Manager → Open** in the menu bar.

### 2. Configure Your repository

Click the ⚙️ icon in the panel footer to open the Settings panel. Enter your repository URL and Auth string, then click **Save**.

**Example configuration:**

```jsonc
{
  "registries": [
    {
      "name": "Company Nexus",
      "url": "https://nexus.your-company.com/repository/npm-cocos/",
      "auth": "dXNlcjpwYXNz"   // Base64(username:password)
    }
  ]
}
```

> To generate the auth string: run `echo -n "username:password" | base64` in your terminal.

### 3. Browse and Install

Switch to the **Browse** tab, wait for the package list to load, and click **Install** on any extension card.

### 4. Sync Your Team

Commit `cocos-npm-config.json` to Git. Teammates pull the file and click **Restore All** in the extension panel — done.

---

## Installed Extensions View

The **Installed** tab categorizes all extensions in your project:

- 🔵 **Managed** — Installed through this manager; version is tracked
- 🟡 **Local** — Exists in `extensions/` but not tracked by the manager
- 🔴 **Missing** — Recorded in config but the folder is absent on disk

Local extensions can be adopted into managed tracking with a single click.

---

## Changelog Viewer

Click **Changelog** on any extension card to open a modal showing the full version history: version numbers, publish dates, and release notes (sourced from the `releaseNotes` field in the npm package metadata).

---

## System Requirements

| Requirement | Value |
|-------------|-------|
| Cocos Creator | ≥ 3.8.2 |
| Operating System | Windows / macOS |
| Network | Access to your private npm repository |

> The extension uses Cocos Creator's built-in Node.js runtime — no additional dependencies required.

---

## FAQ

**Q: Which private npm registries are supported?**  
A: Any npm-protocol-compatible repository. Verified with Sonatype Nexus, Verdaccio, and npm-proxy.

**Q: How do I create the Base64 auth string?**  
A: Run `echo -n "username:password" | base64` in your terminal and paste the output into the Auth field in Settings.

**Q: What should I check when an install fails or times out?**  
A: Verify the repository URL is reachable and the auth credentials are correct. Click the log icon in the panel footer to view detailed error output.

**Q: Can I manage extensions from multiple registries at the same time?**  
A: Yes. Add multiple repository entries in the Settings panel. The manager queries all of them in parallel and merges the results.

**Q: Is the auth credential stored securely?**  
A: The credential is stored as a Base64 string in `cocos-npm-config.json`. Base64 is encoding, not encryption. Avoid committing real credentials to public repositories; consider using environment-specific config files for sensitive projects.

---

## License

This project is licensed under the [MIT License](./LICENSE).
