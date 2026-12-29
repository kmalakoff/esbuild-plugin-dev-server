# Changelog

## [4.4.1] - 2026-12-29

### Fixed

- Importing the ES module build from node -e, node -p or a script piped to Node no longer resolves files and dependencies from the current directory (or crashes); it now behaves as it does from a script file.

## [4.4.0] - 2026-12-28

### Added

- `https` option: pass Node `https.ServerOptions` (such as `key` and `cert`) to serve over HTTPS. Live reload connects over `wss` on the same port. Thanks to rwbaskette for the original proposal (#91).

## [4.3.0] - 2026-12-28

### Changed

- Live reload and build errors now travel over a WebSocket: the server uses `ws` and the page uses the browser's built-in `WebSocket`. The `/esbuild` path, the message format (the esbuild build result as JSON), the reload on success and the error overlay on failure are unchanged. The page no longer loads the SockJS client script from the CDN.
- `sockjs` is removed, which clears its `websocket-driver` and `uuid` security advisories from the runtime dependency tree. A page can no longer fall back to HTTP polling where WebSockets are blocked.

## [4.2.18] - 2026-12-28

### Fixed

- The browser client starts once per page. A page that loads more than one bundle built with the plugin used to start the error overlay and the live-reload connection once per bundle, which could throw "Already listening" and leave the overlay unreliable.

## [4.2.16] - 2026-11-18

### Changed

- The "open in editor" button in the error overlay now launches the editor through `launch-editor` instead of `react-dev-utils`. The endpoint, its query parameters and `REACT_EDITOR` behave as before. `REACT_EDITOR=none` still turns the button off. What differs: VS Code now reuses the current window when it opens a file; vim and emacs are opened at the column as well as the line; more editors are detected when `REACT_EDITOR` is not set (Cursor, Zed and others); `LAUNCH_EDITOR` is also read; and the Windows command-injection and UNC-path fixes in `launch-editor` 2.14.2 apply.
- Installs no longer pull in `react-dev-utils` and its 24 dependencies, which removes the `picomatch` audit finding from the runtime dependency tree.
