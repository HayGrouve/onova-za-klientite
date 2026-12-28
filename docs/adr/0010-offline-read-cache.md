# ADR 0010: Offline means a read-only snapshot, served by an SPA shell

**Status:** Proposed. Milestone 1 builds the shell. Milestone 10 builds the snapshot.

## Context

The design doc says: view offline, edit online. Today's jobs, client contacts and open job details must stay readable with no signal, with no local-first sync engine. Convex data arrives over a websocket, so a service worker can't cache it, and Convex deliberately has no offline or stale-data mode ([convex-js#77](https://github.com/get-convex/convex-js/issues/77)). The app is entirely behind sign-in, so server rendering gains nothing.

## Decision

- **Shell:**
  - TanStack Start in SPA mode (`spa: { enabled: true }`), which prerenders a static `/_shell.html`.
  - A small hand-written service worker, emitted by a tiny Vite plugin from the client bundle's file list:
    - it keeps two caches: a small versioned one for the shell, icons and manifest, and a stable `assets` cache for hashed `/assets/*` files, so a deploy downloads only the files whose names changed and activation drops the ones the build no longer lists;
    - it precaches only what the offline view needs (the entry graph, the signed-in layout, the start screen, the snapshot view, the Cyrillic and Latin fonts); lazy chunks and other font subsets are cached the first time the browser asks for them;
    - it answers every navigation with the cached shell;
    - it passes Clerk, Convex and `/_serverFn/*` straight through.
  - `vite-plugin-pwa` is not used, because it doesn't support the Vite Environment API that Start builds on ([vite-plugin-pwa#786](https://github.com/vite-pwa/vite-plugin-pwa/pull/786)).
  - A new service worker shows "Има нова версия" instead of taking over silently.
  - Amended (D142): the notice stands in the page, not in a toast, in the shell and in the saved copy; on every screen without them (the start page, the spinner, the error screens) one from the root lies over the empty top, so a version that can't start still offers the next. A tab reloads when one worker replaces another, not on the first visit, and not while something is unsaved. The version also covers the response headers, because the worker keeps the shell with its CSP.
- **Data:**
  - One Convex query, `offline.snapshot`, returns what must survive a basement: today's and open jobs with their details, and clients with contacts.
  - The client writes its latest result to IndexedDB (`idb-keyval`), keyed by user, and wipes it on sign-out.
  - When the connection is down, the screens that support it render from the snapshot with "Последно обновено в 14:32".
  - The app asks for `navigator.storage.persist()`.
- **Connection state:**
  - Offline is decided from three signals: the browser's `online`/`offline` events, Convex's `useConvexConnectionState()`, and a 2–3 s debounce so a phone waking up doesn't flash a banner.
  - Editing controls are disabled offline with a plain message: "Без връзка. Може да разглеждате, но не и да променяте."
  - If the websocket stays down for 15 s after the browser reports `online`, the app reloads. This guards against a known hang, [convex-js#181](https://github.com/get-convex/convex-js/issues/181).
  - Amended (D128): the reload waits while something is unsaved or being sent, and is offered as a button instead.
- **Offline rendering doesn't wait for auth.** The cached view uses the last signed-in user id, because Clerk's web SDK can't load offline.
  - Amended (D154): the copy also carries the sign-in it was saved under, read from Clerk's `__client_uat` cookies, which every onovaza.com subdomain sees. Signing out on the hub sets them to `0`, and then the copy is wiped at the next start, also offline. Under another sign-in it isn't shown.

## Consequences

- The response headers of `/sw.js`, `/_shell.html` and the manifest must be checked on the first Vercel preview, because Nitro's Vercel preset can cache public files for a year.
- SPA mode with `@clerk/tanstack-react-start` is unconfirmed. Milestone 1 spikes it, with `@clerk/react` as the fallback, since Convex is what verifies tokens.
- The snapshot is a copy of personal data on the phone. It is wiped on sign-out and limited to what the doc lists.
