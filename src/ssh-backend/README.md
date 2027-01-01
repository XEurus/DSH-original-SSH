# Desktop SSH backend

English | [中文](README.zh.md)

`DesktopSshBackend` lists concrete aliases from the user's OpenSSH configuration and opens the selected alias or manual address. Discovery reads configuration files directly. Only a connection attempt runs OpenSSH. A private temporary configuration keeps native host matching, identities, `IdentityAgent`, `ProxyJump` and `ProxyCommand`. It disables client environment forwarding, agent forwarding and configured port forwards. Host keys use OpenSSH's known-host files and interactive first-use confirmation. Changed keys fail verification. The askpass executable sends questions to the local main process over an authenticated loopback request. Responses stay in memory and go directly to OpenSSH.

The SSH relay runs in memory on the selected device. HTTP/2 streams use SSH standard input and output to reach the authenticated DSH Web service on `127.0.0.1`. The desktop gateway listens on local loopback and assigns a random `.localhost` origin. The `dsh-app://app` parent starts a sandboxed iframe with a one-time launch URL. The gateway exchanges that ticket for a host-only, partitioned HttpOnly cookie and returns a static page that immediately navigates to `/` from the gateway origin. This avoids carrying the cross-site launch through an HTTP redirect. Ordinary requests must come from the iframe's origin, and WebSocket upgrades require the matching `Origin`. The gateway keeps the remote service's authentication cookie in memory and supplies it only to that service.

The gateway serves the bundled `remote.js` next to the compiled host entry, through an authenticated route. Frame ancestry, child frames, service workers, and upstream redirects are restricted. Reconnecting preserves the iframe origin and the browser session. Closing the desktop connection stops the local gateway and invalidates its session.

The remote relay checks for a live, authenticated DSH Go managed instance before starting an existing `dsh` executable on the device. On POSIX devices the new DSH instance has a detached owner with a private `$HOME/.dsh-desktop-remote/control.sock`. The socket reserves one owner before `dsh web --host 127.0.0.1 --port 0 --no-open` starts. The owner drains startup output and holds its launch token and Cookie only in memory. The DSH process and its work survive closing or switching Desktop devices. Active DSH Go instances are used read-only. A stale control socket after an abrupt owner failure blocks automatic launch so a potentially running DSH process can be inspected before the socket is removed.

Run this command on the SSH device from the account that started the owner.

```sh
curl --unix-socket "$HOME/.dsh-desktop-remote/control.sock" -X POST http://localhost/stop
```

This closes the dedicated control socket and stops its own DSH process group. Windows SSH devices can reuse a healthy DSH Go instance when Node.js is available through SSH. Starting a new persistent instance currently uses POSIX local sockets and process groups.
