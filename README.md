# MacPuTTY

A native-feeling SSH, Telnet, Raw and Serial client for macOS, modelled on the
PuTTY workflow: one configuration window, saved sessions, and a terminal window
per connection.

> **Not affiliated with PuTTY.** MacPuTTY is an independent project inspired by
> [PuTTY](https://www.chiark.greenend.org.uk/~sgtatham/putty/) by Simon Tatham.
> It contains no PuTTY code; it is built on Electron, [xterm.js](https://xtermjs.org/)
> and [ssh2](https://github.com/mscdex/ssh2).

## Features

- **Protocols:** SSH, Telnet, Raw TCP and serial lines
- **SSH authentication:** password, keyboard-interactive, OpenSSH private keys
  (with passphrase) and the SSH agent (`SSH_AUTH_SOCK`), plus agent forwarding
- **Host key checking:** unknown and changed host keys are shown before
  connecting, and accepted keys are remembered
- **Port forwarding:** local, remote and dynamic (SOCKS4/5)
- **Serial:** speed, data bits, stop bits, parity and flow control
  (XON/XOFF, RTS/CTS)
- **Saved sessions:** load, save, delete, duplicate and restart sessions
- **Session logging** with PuTTY-style file name placeholders
  (`&H` host, `&P` port, `&Y&M&D` date, `&T` time)
- **Terminal options:** fonts, colours, cursor, scrollback, bell, backspace key,
  local echo, copy on select and right-click paste
- **Event log** per session, keepalives and close-on-exit behaviour

Passwords are never stored: they are typed at each login. Saved sessions and
known host keys are kept in the app's data folder with `0600` permissions.

## Download

Get the DMG from the [Releases](../../releases) page. Builds are **Apple
Silicon (arm64) only**.

The app is ad-hoc signed, not notarized by Apple, so macOS will block it the
first time. To open it:

1. Drag **MacPuTTY** to **Applications**.
2. Right-click the app and choose **Open**, then confirm. On recent macOS
   versions, go to **System Settings → Privacy & Security** and click
   **Open Anyway**.

## Build from source

Requirements: macOS, Node.js 20 or later, Xcode Command Line Tools (for native
modules).

```bash
npm install
npm start          # run in development
npm run dist       # build dist/MacPuTTY-<version>-arm64.dmg
```

Run the end-to-end tests (they start local fake SSH and Telnet servers):

```bash
npx electron test/e2e.js
```

## License

[MIT](LICENSE). PuTTY attribution is included in the license file.
