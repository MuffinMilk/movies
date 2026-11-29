# Fix Custom Player Sources on Vercel

When deployed to Vercel, the serverless scanner endpoint failed at runtime and caused the client to fall back to embed-only mode (`13 ready · 0 custom player · 22 total`). This plan fixes Vercel serverless execution and routing, adds more direct custom-player extractors, and introduces automatic retry handling so custom HLS playback works reliably in both preview and Vercel deployments.

## User Review & Critical Decisions

> [!IMPORTANT]
> Confirmed decisions from clarification will guide execution immediately after plan approval.

- **Target Environment**: Vercel deployment after pushing recent updates (`Custom (0)` / `13 ready · 0 custom player`).
- **Recovery Strategy**: Expand direct stream extractors across more providers and automatically retry serverless scans on Vercel instead of silently dropping to embed-only mode.

---

## 1. Overview & Core Concept

- **What It Does**: Restores and expands Custom Player (`.m3u8` / `.mp4` direct playback inside the custom HTML5/HLS player) on Vercel while keeping AI Studio preview behavior intact.
- **Root Cause Identified**:
  1. **Serverless Module Resolution Mismatch**: Under `"type": "module"`, relative `.ts` import specifiers inside the serverless handler fail after Vercel transpiles them to JavaScript (`ERR_MODULE_NOT_FOUND`), causing `/api/sources/scan` to error and triggering client embed fallback (`13 ready · 0 custom player`).
  2. **Cold-Start / Timeout Budget Pressure**: Probing all 22 sources concurrently plus a cold start can approach Vercel's serverless timeout unless direct extractors are prioritized and timed tightly.
  3. **No Automatic Scan Retry**: A single transient serverless `500`/`502`/`504` or buffered `EventSource` failure dropped straight into embed-only fallback with zero retries.
- **Key Value**: Custom Player sources reliably populate (`Custom (N)`) on Vercel as well as locally, with automatic retries and broader extractor coverage.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Launch Title**: Player opens with the progressive scanning screen (`Loading ...` -> `Trying ...`).
  2. **Resilient Scanning & Retry**: Client connects via live `EventSource` stream; if the stream cannot establish, it falls back to JSON scanning with a short automatic retry on transient serverless errors (`500`/`502`/`503`/`504`). If embeds succeed while direct probes timed out, a targeted direct-only quick scan runs before settling.
  3. **Custom Player Auto-Start & Drawer Clarity**: Direct streams automatically launch in the Custom Player (`MonitorPlay` indicator + `Custom (N)` count). If the user opens the **Sources** drawer while `Custom (0)`, a clear inline retry option lets them re-probe direct extractors or switch to working Source Players.
- **Visual Identity & Theme**: Preserves the existing dark obsidian cinema palette (`#0f0f13`, high-contrast white active tab pills, sky-blue `Custom Player` indicators, emerald `Source Player` status, and rose `Down` error reasons).
- **Interactive Feedback**: Non-blocking notice toast during automatic source switching and clear status feedback during retries.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Standard ESM Runtime Module Boundary (`.mjs`) for Serverless & Local Server**
  - *Chosen Approach*: Keep shared source definitions and the Express API factory in standard ESM JavaScript modules imported identically by the local Node/Vite server and the Vercel serverless entrypoint.
  - *Why*: Eliminates Vercel `@vercel/node` `.ts`-extension `ERR_MODULE_NOT_FOUND` crashes while maintaining native compatibility with Node 22, `tsx`, Vite, and TypeScript type-checking.
  - *Alternatives Considered*: Keeping `.ts` relative specifiers (breaks compiled Vercel ESM output) or changing `tsconfig` to `NodeNext` (forces `.js` specifiers across the Vite client build).

- **Decision 2: Expand Direct Custom-Player Extractors & Multi-Server Fallback**
  - *Chosen Approach*: Add direct HLS/MP4 extraction support for additional providers (such as `123Embed` playlist/direct resolution, `Hexa` / `CinemaOS` / `VidSrc.su` / `VidFast` / `VidLink` JSON/API endpoints where extractable without browser-only challenges, plus expanded mirror failover across `VidPrime`, `MoviesAPI`, `VidRock`, `VidSrcBuzz`, `VidEm`, and `2Embed`).
  - *Why*: Increases custom-player hit rate even when individual providers rate-limit or block datacenter IPs on Vercel.

- **Decision 3: Two-Stage Serverless Scan & Bounded Retry**
  - *Chosen Approach*: Tighten individual upstream probe timeouts (~4.5s) to stay safely inside Vercel's 10s serverless window, support `?mode=direct` for fast custom-only probing, and automatically retry failed JSON fallback scans once (~700ms backoff) before falling back to client embeds.
  - *Why*: Prevents cold-start or transient gateway errors from immediately triggering `Custom (0)`.

- **Decision 4: Cross-Container Stream Token Resilience**
  - *Chosen Approach*: Continue signing `/api/stream/hls` and `/api/stream/seg` tokens via `STREAM_SECRET` (or ephemeral 256-bit key in single-container / warm-lambda reuse), and enhance the player's fatal HTTP `403` handler to trigger a single clean token refresh / source switch instead of stalling.
  - *Why*: Keeps stream proxying locked strictly against arbitrary open-proxy abuse with zero hardcoded secrets while handling Vercel container scaling gracefully.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌────────────────────┐      1. EventSource (/api/sources/scan)      ┌──────────────────────────┐
│   Browser Client   │ ───────────────────────────────────────────▶ │   Vercel Edge Rewrites   │
│  (useSourceScanner │      2. Fallback JSON + Auto-Retry           │   /api/* ──▶ Serverless  │
│   & VideoPlayer)   │ ◀─────────────────────────────────────────── │   /*     ──▶ Vite SPA    │
└─────────┬──────────┘                                              └─────────────┬────────────┘
          │                                                                       │
          │ 3. Play Verified HLS (/api/stream/hls & /seg)                         ▼
          │                                                         ┌──────────────────────────┐
          └───────────────────────────────────────────────────────▶ │  Shared ESM API Handler  │
                                                                    │  (createApiApp + Probes) │
                                                                    └─────────────┬────────────┘
                                                                                  │
                                                   ┌──────────────────────────────┴──────────────┐
                                                   ▼                                             ▼
                                    ┌─────────────────────────────┐               ┌─────────────────────────────┐
                                    │ Direct Custom Extractors    │               │ Embed Availability Probes   │
                                    │ (VidPrime, MoviesAPI,       │               │ (VidLink, VidFast, Hexa,    │
                                    │  VidRock, Buzz, 2Embed,     │               │  VidNest, CinemaOS, etc.)   │
                                    │  123Embed, VidSrcSU/Mirrors)│               └─────────────────────────────┘
                                    └─────────────────────────────┘
```

- **Data Model & State**:
  - Client scanner tracks `receivedSseMessage`, `retryAttempted`, `directCount`, and `backendUnavailable` states independently so transient network failures trigger retries while clean `0` custom results trigger targeted `?mode=direct` recovery before declaring `Custom (0)`.
- **Interactive State Mapping**:
  - **Initial Scan**: Live SSE updates populate `resultsMap` progressively; `autoSelectedResult` waits cleanly for direct-capable extractors before settling on an embed.
  - **Serverless Fallback / Retry**: Non-SSE `EventSource` errors trigger `fetch('/api/sources/scan?...&format=json')` with one automatic retry; if `available > 0` embeds return without direct results, a focused direct pass runs.
  - **Direct Playback & Recovery**: `VideoPlayer` validates signed `/api/stream/hls` URLs, swaps among ready custom sources on fatal segment/403 errors, and degrades smoothly to verified source players only when all direct streams fail.
