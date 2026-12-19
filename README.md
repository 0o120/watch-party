# Watch Party

[Open Watch Party](https://0o120.github.io/watch-party/)

**Host** — Enter a name and choose **Create room**. Use **Copy invite** to share the link privately. Drop a local MP4 or MKV on the player. Only you can see the preview. Press **Play** to start broadcasting. Keep the tab open. **Stop broadcast** keeps chat open. **End room** disconnects everyone.

**Join** — Open the invite, enter your name and choose **Join & watch**. Use **Tap to play** if prompted. You control your own sound and fullscreen. **Sync** returns you to the host's position. Viewers help upload verified video by default. Disable this before joining or under **Connection details** on metered networks.

The host can use Space to play or pause and the arrow keys to skip ten seconds. M toggles mute and F toggles fullscreen. Shortcuts are inactive in chat and other form controls.

## Compatibility and privacy

For the widest compatibility, use an ordinary MP4 or MKV with H.264/AVC and optional AAC-LC audio. Each participant's browser needs to support the video and audio codecs in a fragmented MP4 stream.

**MKV** files are repackaged locally as you watch, preserving the encoded picture and sound. HEVC, VP9, AV1, Opus, FLAC and Dolby audio depend on device and browser support. The app uses one video track and automatically picks a compatible audio track, preferring AAC or Opus. Embedded subtitles and manual track switching are unavailable. A duration and regular keyframes are required. An index makes long seeks faster.

If a movie has compatible video but unsupported audio, you can convert just the audio locally with FFmpeg.

```sh
ffmpeg -i input.mkv -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -ac 2 output.mkv
```

Fragmented MP4 input, encrypted media, complex edits, keyframes more than 30 seconds apart and fragments larger than 32 MiB require a compatible copy. For an unencrypted source that needs video conversion, run

```sh
ffmpeg -i input.mkv -map 0:v:0 -map 0:a:0? -c:v libx264 -pix_fmt yuv420p -force_key_frames "expr:gte(t,n_forced*2)" -c:a aac -profile:a aac_low -movflags +faststart output.mp4
```

Anyone with the invite can join and save delivered bytes. Participants may see one another's network addresses. Never publish an invite. The fragment contains a random room identifier, the host's public identity binding and a separate invitation secret. Closing or refreshing the host tab retires the room. Trystero's ephemeral identity warning is intentional. No host keys, chat transcripts or movies are persisted by the app.

GitHub Pages serves static assets. [Trystero](https://github.com/dmotz/trystero) uses public Nostr relays for encrypted discovery, STUN for connection establishment and WebRTC for room traffic. Relays can see network and discovery metadata. Public relays and direct peer connections can fail. Try another network or supply your own temporary TURN server address, username and credential in **Connection settings** before creating or joining. These settings stay in page memory. TURN can relay encrypted traffic. No relay credentials are shipped.

## How playback works

- The host's video element supplies the clock. A worker uses [MP4Box.js](https://github.com/gpac/mp4box.js) to locate MP4 metadata and index keyframes, even with a trailing movie index. For MKV it loads [Mediabunny](https://mediabunny.dev/guide/media-sinks) on demand, reads encoded packets around the current playhead and creates [fragmented MP4](https://mediabunny.dev/guide/output-formats) for both host and viewers. Players serialize Media Source appends and evictions.
- The host announces a rolling window, normally 15 seconds ahead and 8 behind. Touch devices or higher latency connections can request 21 seconds ahead. A depleted buffer raises the target to 24 seconds. Keyframes, bitrate and an 80 MiB encoded cache limit constrain the actual window. Browser decode buffers and the file index use additional memory. Every seek starts a new generation. Only the invite-bound host can publish state and block hashes.
- Viewers pipeline up to 16 requests. Each 64 KiB block travels in messages of at most 15 KiB of payload, avoiding a separate network handshake per block. Reassembly is bounded by the request, sender and generation. The receiver checks SHA-256 for the complete block before forwarding or playback. Viewers reserve different blocks, exchange availability and fall back to the host when necessary. Actual host savings depend on connectivity and peer speed.
- **Connection details** shows the current playable buffer, the start target, drift, round-trip time, verified payload origins and retries. A viewer normally waits for 4 seconds before playing, 6 on touch devices or higher latency paths, and 8 after a stall. A late join or recovery can start up to 2 seconds behind. A small buffer, a long wait or the end of the movie can reduce the start target. The host waits up to 4.2 seconds for guests before scheduling playback. Each guest can finish buffering independently.
- Four timestamps per clock sample estimate offset. Automatic corrections tolerate up to 2 seconds of drift without seeking and avoid speeding up a viewer with a low buffer. **Sync**, host pauses and explicit seeks realign the timeline. A viewer can repair browser-evicted ranges from the verified cache. Missing host snapshots freeze playback after 4.2 seconds. The room closes after a further 20 seconds without recovery.

## Development and verification

Use Node 24, npm, a current desktop Chrome installation, and FFmpeg with libx264 and drawtext for fixture generation.

```sh
npm ci
npm run dev
```

Open [the development server](http://localhost:5173/watch-party/). To run the checks from a clean checkout, stop the development server and run

```sh
npm run check
npm run lint
npm test
npm run fixture
npm run fixture -- silent
npm run fixture -- long
npm run fixture -- uhd
npm run build
npm run e2e
```

The generated MP4 and MKV clips stay under `.tmp/`. The 1080p and 4K cases skip when their optional files are absent. The local suite uses a supplied MP4 sync clip if present. Set `STEADY_MKV=1` to run the 60-second drift measurement with the generated MKV. Browser tests use separate Playwright contexts, a test-only Nostr adapter and actual WebRTC, video decoding and audio analysis. Fault injection uses a development-only entry point. Set `BROWSER_CHANNEL=msedge` to use installed Edge. For the deployed smoke tests with public signaling and only generated media, run in PowerShell

```powershell
$env:LIVE_URL = 'https://0o120.github.io/watch-party/'
npm run e2e -- --grep "published path|MKV streaming|delayed mobile"
Remove-Item Env:LIVE_URL
```

Push to `master` or manually run **Publish Watch Party** to build from the lockfile and publish only `dist/` via GitHub Pages Actions. The site base is `/watch-party/`. Runtime licenses ship in `third-party.txt`.

## Two-network checklist

1. Put the host on Wi-Fi and a viewer on cellular. Refresh both pages before testing an update. Open the invite, chat, and verify **From host** stays at zero through preview.
2. Play the counter clip with sound. Seek to 1m20s, add a second viewer and pause. Compare the visible frame numbers and the audio cues after resume.
3. Seek back to 0m12s. Watch for a minute and check drift, buffer, **From viewers**, **Forwarded** and **Peer bytes appended** on both viewers. Close one viewer during a transfer and check that playback continues.
4. With the long fixture, pause until media uploads settle. Seek near the end and join late. Check the current buffer and sent range. Test forwarding off, file replacement, stopping, reconnecting and ending the room. Record device, browser, ICE path and stalls without saving the link.

The local suite also simulates a late join on a touch viewport with 45 ms of added delay each way using the long fixture. It checks uninterrupted playback, chat delivery and tolerance of a 1.5-second offset. Separate tests remove buffered media and interrupt video delivery while the host clock keeps running. These simulations complement physical phone tests. If the buffer keeps shrinking on a real connection, compare the sustained download rate with the movie's bitrate. A lower-bitrate source may be necessary.
