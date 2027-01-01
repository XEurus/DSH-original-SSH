# DSH-Original-SSH

> [!WARNING]
> **AI wrote most of the code. I have not personally reviewed it.** I make no guarantees about code quality, security, stability or results. The plugin runs with your account privileges and opens SSH connections. Review the code and try it in a test environment before relying on it.

[中文](README.md) · [Download v0.1.4](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/DSH-Original-SSH-0.1.4.tgz) · [SHA-256](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/SHA256SUMS.txt)

A community plugin for [DeepSeek Harness Desktop](https://github.com/deepseek-ai/deepseek-harness). Pick an OpenSSH host in the lower-left corner to switch the current window to its DSH workspace. Switching devices keeps previous workspaces open in the same window.

## Switching devices

**The source tree is at v0.1.5-rc.3.** The download above is v0.1.4. To try saved devices and background reconnection, follow the build instructions below and install the resulting archive starting at step 2.

After upgrading, connect to each host once to save it under **My devices**. Select **Local** to leave the remote workspace running, then select the device to return. To keep a device offline across restarts, open its **···** menu and disconnect with auto-connect disabled.

<img src="docs/images/my-devices.png" alt="Saved devices and SSH config aliases" width="320"> <img src="docs/images/device-menu.png" alt="Per-device settings" width="320">

## Why I built this plugin

I liked how [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) lets me pick a device and open a remote workspace over SSH. Its approach to switching devices, connecting over SSH and reusing a remote engine inspired much of this design. Thank you to the DSH Go developers and contributors.

I prefer the original DSH Desktop and wanted to keep using my existing desktop plugins. I was unsure how well those plugins would work in another client. All I needed was an SSH picker in the lower-left corner and an easy way back to my local workspace. A standalone plugin lets Desktop handle everything else.

## Installation

1. Download the `DSH-Original-SSH-0.1.4.tgz` file and keep it in a stable location. Leave it compressed.
2. Open **Plugins → Add plugin** in the official desktop app. Paste the full local path, install the package and enable it.
3. Quit the app completely and restart it. Open the device picker in the lower-left corner.
4. Select an alias from `~/.ssh/config` (Windows uses `%USERPROFILE%\.ssh\config`) or enter a host manually. Verify the server fingerprint through a trusted channel before accepting it.

Use an installed OpenSSH client. The remote SSH account needs access to Node.js and a working DSH installation. No remote plugin installation is required. The plugin checks for a compatible DSH Go service first. On Linux and macOS it can also start the existing `dsh web` executable on loopback. Windows targets require a compatible DSH Go service.

Each workspace uses its own sessions, model settings and plugins. The first successful connection saves a device under **My devices** with auto-connect enabled. On startup, the plugin reconnects in the background and stays on the local page. Select a device to resume its workspace or complete authentication. The **···** menu lets you rename, reconnect, disconnect, remove or change auto-connect. Disconnecting disables auto-connect and keeps the device. Removing a device leaves SSH config intact. Closing the window releases its connections without stopping remote services. Some native desktop features, pop-ups, nested frames and external sign-in flows are limited in the embedded Web workspace.

## Compatibility and development

The plugin was tested on the official Linux x64 Desktop 0.4.0-rc.2 with a local OpenSSH test server, Node.js 24 and a separate remote DSH profile. Windows CI exercises the system OpenSSH client, configuration permissions, fingerprint confirmation, password prompts and key authentication with a loopback test server. Full Windows desktop interaction and macOS remain untested.

Use Node.js 24.9 or later in the 24.x line. Run `npm ci`, `npm run typecheck`, `npm test`, then `npm pack` from the repository root. See the [SSH backend notes](src/ssh-backend/README.md) for the connection lifecycle and how to stop the managed service.

## Maintenance

I will try to maintain this project. My AI token budget is limited, so I cannot work on every issue continuously or promise a release schedule or a time to fix a bug. [Issues](https://github.com/XEurus/DSH-original-SSH/issues) and pull requests are welcome. Include the operating systems, DSH versions and steps to reproduce the problem. Remove host addresses, keys and login details.

## License

This project uses the [GNU General Public License version 3 only](LICENSE) (`GPL-3.0-only`). When distributing modified versions, follow GPLv3, retain the license notices and provide the corresponding source to recipients. See [NOTICE](NOTICE) and the [original DeepSeek MIT notice](licenses/DeepSeek-MIT.txt) for third-party terms.
