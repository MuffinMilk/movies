# Implementation Plan - Finding and Integrating Additional Custom Streaming Sources

## Goal
Discover, test, and integrate additional working direct-capable (custom player) streaming sources and video mirrors (`VidSrcCC`, `StreamFlix`, `AutoEmbed`, `SmashyStream`, `VidZee`, `RiveStream`, `VidSrcRIP`, etc.) into the applet's multi-source scanner and player.

## Proposed Changes

### 1. Backend Source Discovery & Extractors (`server.ts`)
- Implement new robust HLS stream extractors for additional popular streaming mirrors (`VidSrcCC`, `AutoEmbed`, `SmashyStream`, `StreamFlix`, `VidZee`).
- Support automatic upstream token decryption or JSON stream parsing for each new source.
- Route all direct HLS streams through our signed `/api/stream/hls` and `/api/stream/seg` proxy with SSRF protection and automatic PNG segment header stripping.

### 2. Sources Registry Expansion (`src/lib/sources.ts`)
- Add new sources to the `sources` list with `directCapable: true` so the scanner probes them for direct HLS playback alongside `VidPrime`, `MoviesAPI`, `VidRock`, `VidSrcBuzz`, `VidEm`, and `2Embed`.

### 3. Verification & Testing
- Run live test probes against multiple test titles (`movie/550`, `movie/1339713`, `show/1399/1/1`) to verify that the newly added custom sources return valid `#EXTM3U` HLS playlists and playable media segments through the signed proxy.
- Verify production build and compilation.

## Security Safeguards
- Strictly validate all outbound URLs against SSRF and block internal loopback/metadata addresses.
- Require cryptographic HMAC-SHA256 expiring tokens on every proxied playlist and segment request.
