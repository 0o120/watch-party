# Watch Party

[Open Watch Party](https://0o120.github.io/watch-party/)

**Host** — Enter a name and choose **Create room**. Use **Copy invite** to share the link privately. Choose **Browse files**, drop a local video on the player, or choose **Paste URL** to open a remote MP4 or MKV. Only you can see the preview. Press **Play** to start broadcasting. Keep the tab open. **Stop broadcast** keeps chat open. **End room** disconnects everyone.

**Join** — Open the invite, enter your name and choose **Join & watch**. Use **Tap to play** if prompted. You control your own sound and fullscreen. **Sync** returns you to the host's position. Viewers help upload verified video by default. Disable this before joining or under **Connection details** on metered networks.

Click the picture beside **Display name** to choose a preset or use your initial. **Remember me on this device** starts unchecked. When enabled, the app stores only your display name and avatar choice for your profile in this browser. Uncheck it to forget both. Playback positions have a separate setting.

People with playback access can use Space to pause or resume and the arrow keys to skip ten seconds. Double-tap the left or right side of the picture on a touchscreen to skip ten seconds. M toggles mute and F toggles fullscreen. Shortcuts are inactive in chat and other form controls.

Open **Playback options** (three dots) to choose Fit, Fill or Zoom, use picture-in-picture when supported, switch between offered streams, or jump to an embedded chapter with playback permission. Chapter navigation supports MP4 chapter lists and referenced chapter tracks plus standard MKV chapters. The player shows up to 160 entries. The browser's floating video window omits in-page overlays such as captions, reactions, chat and local picture filters.

In fullscreen, the controls fade out after three seconds of playback without interaction. Tap the picture, move the pointer or press Tab to bring them back. The bar stays visible while paused, while adjusting a slider or using keyboard controls, and while Picture settings is open.

## Personal replay

Viewers can open **Replay** (the clock with a curved arrow) to **Pause for me** or rewind 10, 30 or 60 seconds. A watch-only viewer can also use the pause button, Space or the left arrow. With room playback permission, use the Replay menu for private actions. While you're behind, the player controls affect only you.

The bar shows how far behind live you are. Resume at normal speed, choose **Catch up 1.25×** to return automatically with [pitch correction](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preservesPitch), or **Jump to live** immediately. Subtitles follow the scene on your screen. Chat, reactions and voice stay live.

**Room settings → Personal replay history** offers 10, 30 or 60 seconds, with 60 as the default. You can rewind only through video your device has already received. A recent join, high bitrate or gap in the stream can shorten that time. If the recording window moves past your paused frame, the picture stays paused and you resume at the earliest available point. A room seek, stream change, reconnection or new movie resets your history.

The viewer continues receiving the ordinary live stream while replaying. A separate in-memory cache keeps up to 64 MiB of verified media as it leaves the peer repair window. Replay can rebuild a [browser buffer](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/buffered) from this cache without requesting the old video again. Other viewers cannot request these retired fragments. Leaving the room clears the cache.

## Dashboard

Open **Dashboard** in the header as the host.

- **People** shows each viewer's connection, buffer and selected quality. Assign Room default, Watch only, Playback control or Co-host. Only the host can appoint co-hosts. Co-hosts can pause, resume, seek, run polls, start or end breaks, lock the room and kick ordinary viewers. The host alone can choose media, manage encodes, change roles, replace invites, ban or end the room.
- **Lock room** keeps new people out and allows connected browser identities to reconnect. **Kick** removes someone who can return with a valid invite if the room is unlocked. **Ban** blocks that browser identity and replaces the invite. Without accounts, a new browser identity with the new link can return. Unbanning an identity does not restore a previous invite.
- **Replace invite** moves connected participants to a fresh encrypted room. The host keeps the film and queue. Playback can pause briefly during reconnection. Use **Copy invite** again for anyone joining later. People who miss the change need the new link. Microphones must be enabled again after the move.
- **Broadcast** manages additional qualities and voice ducking. Encoder performance shows output seconds produced per second of processing and the bitrate per active quality. The [WebCodecs acceleration setting](https://developer.mozilla.org/en-US/docs/Web/API/VideoEncoder/configure) expresses a preference. The browser chooses the actual encoder and may use software.
- **Network** charts the past minute of upload, download, ping and buffer. Each person's **Connection details** includes local charts. The host sees the slowest measured ping and the lowest reported viewer buffer.
- **Activities** starts a timed intermission of 1 to 3,600 seconds. A playing movie resumes when the timer expires or a moderator ends the break. An already paused movie stays paused. Start a poll with two to six options. Everyone can vote and change their vote until a moderator closes it.

## Room settings

The sliders in the room header open **Room settings**. Settings for the room appear only for the host.

- **Allow viewer controls** starts off. This sets the default for viewers without an individual override. Playback control covers pause, resume and seek during a broadcast. The host checks every command and can revoke access at any time.
- **Pause for sustained buffering** is optional. After a viewer reports a stall for four seconds, the room can pause for up to twelve seconds. The host can resume sooner. A cooldown prevents repeated pauses.
- **Adaptive bitrate** reduces the target when viewers struggle. Enabling it from Original selects Auto. On fixed presets the selected bitrate becomes the upper limit. Auto already includes this feature.
- **Buffer ahead** offers Auto, 15, 30 or 60 seconds. It sets a target for ongoing playback. Startup can begin with a shorter reserve. The host can request a larger shared window, and viewers can choose their own targets. Available memory, keyframes, bandwidth and bitrate limit the effective reserve.
- **Keep screen awake** requests a screen wake lock during visible playback on supported devices. The browser can decline it. Playback releases the lock when paused, hidden or stopped.

## Queue and resume

Browse or drop multiple files to preview the first and queue the rest. The host's **Queue** menu also accepts direct video URLs. Reorder or remove upcoming items and turn **Play next automatically** off to stop between videos. The first broadcast still requires Play. Queued videos inherit the current quality when advanced during a broadcast. Names and source links stay on the host.

When you reopen a video, choose **Resume at** to broadcast from the saved position or Play to start from your preview. The host browser stores up to 60 recent positions for 90 days, indexed by a fingerprint of the file size and first 64 KiB. No filenames, links, media or chat are saved with them. Turn off **Remember playback positions** to erase the history. If storage is blocked, playback still works.

## Audio and subtitles

For a file with multiple audio tracks, use **Audio track** below the host's video. A change affects everyone and briefly reloads the stream at the current position. Unavailable tracks are disabled.

Open **Subtitles** in the player to select an embedded MKV text track or import a UTF-8 SRT or WebVTT file. The host's tracks become available to the room during broadcast. A viewer can import a private track. Everyone can turn captions off, adjust text size or shift timing by up to five seconds. Positive delay displays captions later. The host shares a short window of text around playback. Embedded UTF-8, WebVTT and plain dialogue from ASS/SSA are supported in ordinary indexed MKVs. Bitmap subtitles, complex styling and unusual cluster layouts can require a separate SRT or VTT file.

## Chat and voice

**React** briefly shows the emoji and sender's display name along the right edge of the picture. Up to three reactions appear at once. A typing indicator shares activity without sharing draft text. Incoming messages briefly appear over fullscreen video. Each person can disable these overlays in room settings.

Choose **Join voice** to listen. Only **Enable mic** requests microphone access. Hold the talk button or V to speak, or turn off push-to-talk in Voice settings for a mute toggle. **Leave voice** stops the microphone and remote audio. Voice is live over WebRTC and the app makes no recording. Voice participants may be able to record what they hear. A rebuilt connection requires enabling the microphone again.

Adjust other participants' voice levels individually under **Voice settings**. The host can enable **Lower movie volume during speech** under Dashboard → Broadcast. It starts off and applies only to participants listening in voice. The app restores each listener's chosen movie volume when speech stops. Some mobile browsers restrict programmatic volume changes.

## Chat on phones

Tap the message field to type. When the on-screen keyboard opens, the typing bar follows its top edge and the chat stays in place. On small screens, the video fits above the bar. Either Send button posts your message and closes the keyboard. Tap the down arrow to dismiss it and keep the draft. The people button beside Chat opens the participant list.

The typing bar uses the browser's keyboard bounds when available and the visible viewport otherwise. The input stays mounted to preserve focus, emoji insertion and text selection. A keyboard that reports neither its position nor a change in visible space can still cover a field.

## Remote videos

Choose **Paste URL**, enter a direct HTTPS link to an MP4 or MKV, then choose **Preview video**. **Change video** lets you switch between a local file and a link. You can seek and select broadcast quality before pressing **Play**. Viewers join with the usual room invite.

Only the host fetches the video. The file server receives the host's requests, including any query parameters in a signed link. The app omits cookies and referrers, keeps the URL out of room messages and does not save it. The host needs sufficient bandwidth to download the source and send video to the room. Lowering broadcast quality reduces outgoing traffic.

- The link must return the file itself. Webpages, sign-in prompts, streaming playlists and DRM services are unsupported. A signed URL must stay valid during playback.
- The file server must allow browser access from `https://0o120.github.io` via CORS. For large videos, it must support [byte ranges](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Range) and provide the total size. If you control the server, [expose](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers) `Content-Range` and `ETag` on partial responses. The app can also read the total size from a whole-file response's headers.
- The host reads 1 MiB ranges on demand and caches up to 16 of them in memory for preview and encoding. If a server ignores ranges, a file of up to 32 MiB can load in memory before preview. For a larger file on such a server, download it first and choose **Browse files**.

## Before broadcasting

Watch Party automatically checks each connected viewer's browser support for the selected format. Only the format, dimensions, frame rate and bitrate are sent for this check. The host sees a summary below the quality selector and individual reports in **In the room**. A positive browser response cannot guarantee smooth decoding.

**Test upload** measures delivery of sample data over the existing viewer connections, using up to 960 KiB per viewer and 6 MiB in total. The recommendation leaves room for overhead and reflects that short test. Real Internet connections can change. It never starts the movie.

## Connection health

Open **In the room** above chat to see everyone's health and ping. On a phone, tap the people count beside **Chat**. **Ping** measures the round trip between a viewer and the host. The host's **Max ping** shows the slowest measured viewer link. A host alone sees **Waiting** and a dash.

Each participant shares their health label and rounded ping with the room over WebRTC, including before playback. During playback the room also sees how many seconds each viewer has buffered. Readings update automatically. If a browser stops reporting or runs an older version, its row shows **Unavailable** after 12 seconds. The app keeps these readings in memory only.

The badge beside **Connection details** estimates the current connection. Expand the panel to see why. The host sees the slowest measured viewer link. Each viewer sees their link to the host, with local playback conditions included.

- **Good** indicates a measured round trip below 150 ms.
- **Fair** indicates 150–349 ms, a sustained low buffer or several recent retries.
- **Poor** indicates 350 ms or more, or a stall while refilling the video buffer.

Waiting, connecting and reconnecting have their own indicators. An idle download with a full buffer is normal. These are estimates, and a low round-trip time alone cannot guarantee enough bandwidth.

Transfer totals use B, KB, MB and GB with 1,000 bytes per KB. Hover over a value to see the exact byte count. **From host** counts verified data received during the session. **Cached** shows how much video is currently held for playback and sharing.

## Broadcast quality

Each video starts with **one** broadcast quality. Select the main quality below the preview. To offer more, use **Manage broadcast qualities** or Dashboard → Broadcast. Select additional 480p, 720p, 1080p or 2160p presets. Choose Original as the main quality if you want to include the untouched source picture. Viewers can change their own **Playback quality** without changing anyone else's.

One encoder per additional quality starts when someone selects it. People watching the same quality share an encoder and can exchange verified blocks. When the last viewer switches away, the extra encoder and its cached media are released. Removing an option moves its viewers to the main stream. Extra encodes cost CPU or GPU time, memory and upload bandwidth. A device that cannot sustain an additional stream can fall back to the main one. There is no upscaling.

During playback, select a new main quality and choose **Apply quality**. The room briefly refills its buffer at the current position. The host keeps the source picture.

| Mode | Video sent to viewers |
| --- | --- |
| Original quality | Source resolution, frame rate and encoded video |
| Auto | Up to 720p, starting at up to 2.5 Mbps and adjusting to viewer conditions |
| 2160p (4K) | Up to 3840 × 2160 at a 15 Mbps target |
| 1080p | Up to 1920 × 1080 at a 5 Mbps target |
| 720p | Up to 1280 × 720 at a 2.5 Mbps target |
| 480p | Up to 854 × 480 at a 1 Mbps target |
| Custom | Choose a resolution limit up to 2160p and 0.25–20 Mbps |

The targets apply to video. **Connection details** shows the measured encoded stream rate including audio and packaging. **Stream codecs** identifies the tracks sent to viewers. The line below the host player describes the input file. Selecting a high target on a small file can increase the transfer size.

**Watching with Safari** — If a viewer cannot play the original, select **1080p** or **Auto** and choose **Apply quality**. For HDR video, choose **Convert to SDR** as needed. The room switches to H.264 and AAC-LC without requiring a new invite. The host copies existing AAC-LC audio, converts other supported audio such as Opus to stereo AAC at a 160 kbps target, and leaves silent videos silent. The [software AAC encoder](https://mediabunny.dev/guide/extensions/aac-encoder) loads on demand if native AAC encoding is unavailable.

For 4K, choose **2160p (4K)** or select **Custom** and set **Max resolution** to 2160p. The host needs to encode UHD in real time and each viewer needs 4K H.264 decoding support. If the source is already a suitable 4K stream, **Original quality** saves encoding work and preserves frame rates above 30 fps.

The optional encoder uses WebCodecs on the host in a dedicated worker. It prefers hardware acceleration and can use software when available. It makes H.264 video at up to 30 fps, preserves aspect ratio and avoids upscaling. Transcoding uses extra processing power and can soften the image. If the encoder falls behind, playback can pause while it catches up. Choose a lower resolution or return to Original. An encoder failure returns the host to private preview without silently sending the original.

In Auto, viewers report buffer, download rate and stalls to the host. Sustained pressure reduces the video target for upcoming fragments. A healthy buffer across the room allows gradual recovery. Changes can take time to reach the screen. If the only viewer has run out of playable data, the host can replace the outgoing queue at the lower bitrate while continuing local playback.

## HDR and picture settings

When Watch Party detects PQ (including HDR10) or HLG in an MP4 or MKV, the host sees **HDR processing** beside **Broadcast quality**. Watch Party checks the transfer function. A 4K resolution or 10-bit video alone does not enable HDR processing.

| HDR processing | What happens |
| --- | --- |
| Auto (default) | Original keeps the HDR stream. Screens reporting HDR support use native playback. Other screens apply local tone mapping. With an encoded quality, viewers receive SDR and the host's display still adapts locally. |
| Preserve HDR | Selects Original quality and uses the browser's native HDR playback on all screens. Each viewer needs compatible decoding and display support. |
| Convert to SDR | Applies tone mapping on the host and sends an SDR H.264 stream to viewers. Starting from Original selects Auto quality. You can also choose a fixed preset or Custom. |

If a movie looks too dark, try **Convert to SDR** and choose **Apply quality** during a broadcast. The host still needs to decode the source. For example, a 10-bit HEVC file requires a compatible host browser and device. A dedicated WebGL 2 shader converts PQ or HLG to linear light, maps wide-gamut colors into the SDR gamut and compresses highlights. Devices without the required graphics support rely on browser color handling. Results can vary with display settings. Dynamic Dolby Vision and HDR10+ metadata are not interpreted by the shader.

Use **Picture settings** (the sliders beside volume) to adjust brightness, contrast or shadows on your own screen, including in fullscreen. **Reset** restores neutral values. These adjustments stay local and clear when playback is stopped or the room is closed. **Connection details** shows the local picture mode.

## Compatibility and privacy

For the widest compatibility, use an ordinary MP4 or MKV with H.264/AVC and optional AAC-LC audio. Each participant's browser needs to support the video and audio codecs in a fragmented MP4 stream.

**AC3 and EAC3** — Open an MKV or MP4 as usual. When the selected track is Dolby Digital (AC3) or Dolby Digital Plus (EAC3), the host converts the sound to stereo AAC for private preview and for everyone watching. This also works in **Original quality**, which keeps the encoded video intact. The original file stays unchanged. The host first checks for native decoding and loads the [built-in software decoder](https://mediabunny.dev/guide/extensions/ac3) only when needed. Viewers receive AAC and never need the Dolby decoder.

For MKV files with multiple tracks, the app prefers a playable AAC or Opus track. An unused Dolby track does not trigger conversion. Other supported tracks keep their original audio in **Original quality**. HEVC, VP9, AV1, Opus and FLAC playback depend on device and browser support. The host can choose another supported track. A duration and regular keyframes are required. An index makes long seeks faster.

If a movie has compatible video but unsupported audio, you can convert just the audio locally with FFmpeg.

```sh
ffmpeg -i input.mkv -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -ac 2 output.mkv
```

Fragmented MP4 input, encrypted media, complex edits, keyframes more than 30 seconds apart and fragments larger than 32 MiB require a compatible copy. For an unencrypted source that needs video conversion, run

```sh
ffmpeg -i input.mkv -map 0:v:0 -map 0:a:0? -c:v libx264 -pix_fmt yuv420p -force_key_frames "expr:gte(t,n_forced*2)" -c:a aac -profile:a aac_low -movflags +faststart output.mp4
```

## Invite links and privacy

**Copy invite** creates an 81-character link on [the hosted site](https://0o120.github.io/watch-party/). Each new room gets a fresh host identity, even in the same tab. Its 22-character public ID identifies the room and lets Trystero verify the host. A separate random 128-bit secret takes 22 more characters in Base64URL. Both stay after the `#`, so GitHub Pages never receives them in the page request. No link shortener or lookup service is involved.

Longer links from earlier versions still work while the original host keeps the room open. Closing or refreshing the host tab retires the room. Refresh older tabs before creating a new room or pasting a short invite.

Anyone with the invite can join and save delivered bytes. Participants may see one another's network addresses. Never publish an invite. The app keeps the host's private signing key in memory and does not store chat transcripts or movies.

GitHub Pages serves static assets. [Trystero](https://github.com/dmotz/trystero) uses public Nostr relays for encrypted discovery, STUN for connection establishment and WebRTC for room traffic. Relays can see network and discovery metadata. Public relays and direct peer connections can fail. Try another network or supply your own temporary TURN server address, username and credential in **Connection settings** before creating or joining. These settings stay in page memory. TURN can relay encrypted traffic. No relay credentials are shipped.

## How playback works

- The host's video element supplies the clock. A worker uses [MP4Box.js](https://github.com/gpac/mp4box.js) to locate MP4 metadata and index keyframes, even with a trailing movie index. For MKV it loads [Mediabunny](https://mediabunny.dev/guide/media-sinks) on demand, reads encoded packets around the current playhead and creates [fragmented MP4](https://mediabunny.dev/guide/output-formats) for both host and viewers. Players serialize Media Source appends and evictions.
- The host announces a rolling window, normally 15 seconds ahead and 8 behind. Touch devices or higher latency connections can request 21 seconds ahead. A depleted buffer raises the target to 24 seconds. Manual targets allow up to 60 seconds of lead. Keyframes, bitrate and an 80 MiB encoded cache limit per stream constrain the actual window. Browser decode buffers, personal replay and the file index use additional memory. Every shared seek starts a new generation. Only the invite-bound host can publish state and block hashes.
- Viewers pipeline up to 16 requests. Each 64 KiB block travels in messages of at most 15 KiB of payload, avoiding a separate network handshake per block. Reassembly is bounded by the request, sender and generation. The receiver checks SHA-256 for the complete block before forwarding or playback. Viewers reserve different blocks, exchange availability and fall back to the host when necessary. Actual host savings depend on connectivity and peer speed.
- **Connection details** shows the current playable buffer, the start target, drift, round-trip time, verified payload origins and retries. A viewer normally waits for 4 seconds before playing, 6 on touch devices or higher latency paths, and 8 after a stall. A late join or recovery can start up to 2 seconds behind. A small buffer, a long wait or the end of the movie can reduce the start target. Once video is ready, the host normally allows guests up to 4.2 seconds to prepare. Auto and 2160p can wait up to 8.5 seconds if no guest is ready. Each guest can finish buffering independently.
- Four timestamps per clock sample estimate offset. Automatic corrections tolerate up to 2 seconds of drift without seeking and avoid speeding up a viewer with a low buffer. **Sync**, host pauses and explicit seeks realign the timeline. A viewer can repair browser-evicted ranges from the verified cache. Missing host snapshots freeze playback after 4.2 seconds. A disconnected viewer retries the same invite with backoff and rejoins the host’s current position. The room closes after a further 20 seconds without recovery.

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
npm run fixture:hdr
npm run fixture:opus
npm run fixture:dolby
npm run fixture:room
npm run fixture:chapters
npm run build
npm run e2e
```

The room fixture uses the generated sync MP4 to build multilingual MP4 and MKV clips and a timed text track. The voice test runs only on localhost with a synthetic microphone and checks audio on the receiving peer. The wake-lock lifecycle test uses an instrumented browser API.

The Dolby fixtures contain a 5.1 center-channel tone in both MKV and MP4. Browser tests verify audio at both ends, private preview, seeking and switching quality, including a host with native audio decoding and encoding disabled.

The Opus fixture uses FFmpeg with libsvtav1 and libopus for 4K HDR video and a center-channel tone in a 5.1 mix. The local Chromium regression test explicitly rejects Opus to exercise recovery, then verifies actual H.264 and AAC playback, sound and seeking. The **Test macOS playback** workflow runs a Chrome host and a WebKit viewer with a temporary loopback TURN relay on the same Mac. It uses `npm run fixture:opus -- --sdr` for a 1080p SDR input with the same audio, so the viewer check can run without host AV1 and HDR support.

The generated MP4 and MKV clips stay under `.tmp/`. The 1080p and 4K cases skip when their optional files are absent. The local suite uses a supplied MP4 sync clip if present. Set `STEADY_MKV=1` to run the 60-second drift measurement with the generated MKV. Browser tests use separate Playwright contexts, a test-only Nostr adapter and actual WebRTC, video decoding and audio analysis. Fault injection uses a development-only entry point. Set `BROWSER_CHANNEL=msedge` to use installed Edge. For the deployed smoke tests with public signaling and only generated media, run in PowerShell

```powershell
$env:LIVE_URL = 'https://0o120.github.io/watch-party/'
npm run e2e -- --grep "simultaneous qualities|buffer targets|shared poll|viewer controls require|multilingual audio|queue advances|typing, reactions|published path|compact invite|phone chat|connection details|fullscreen viewer|MKV streaming|automatic audio|remote MP4|remote MKV|mobile URL|delayed mobile|broadcast quality|2160p 4K|HDR playback"
Remove-Item Env:LIVE_URL
```

Push to `master` or manually run **Publish Watch Party** to build from the lockfile and publish only `dist/` via GitHub Pages Actions. The site base is `/watch-party/`. Runtime licenses ship in `third-party.txt`.

The HDR fixture script requires FFmpeg with libx265 and libvpx-vp9. It creates 10-bit PQ and HLG test charts with luminance steps, color patches and audio in `.tmp/`. Browser tests check decoded brightness levels, transfer tags, native preservation, SDR conversion, seeking, and local slider isolation. The HEVC test skips when the browser cannot play HEVC Main 10.

## Two-network checklist

1. Put the host on Wi-Fi and a viewer on cellular. Refresh both pages before testing an update. Open the invite, chat, and verify **From host** stays at zero through preview.
2. Play the counter clip with sound. Seek to 1m20s, add a second viewer and pause. Compare the visible frame numbers and the audio cues after resume.
3. Seek back to 0m12s. Watch for a minute and check drift, buffer, **From viewers**, **Forwarded** and **Peer bytes appended** on both viewers. Close one viewer during a transfer and check that playback continues.
4. With the long fixture, pause until media uploads settle. Seek near the end and join late. Check the current buffer and sent range. Test forwarding off, file replacement, stopping, reconnecting and ending the room. Record device, browser, ICE path and stalls without saving the link.
5. Try 720p, then switch back to Original. Check the viewer's stream resolution, audio and playback time after each change. If the buffer keeps shrinking, try Auto or 480p.
6. While the video plays on a phone, type a long message and insert an emoji. Hide the keyboard using the phone's own Back or down button, then tap the message field again without tapping anywhere else. Repeat a few times, including one quick retap. Check that the draft remains directly above the keyboard and the chat position stays fixed, then send. Repeat with the phone rotated.

The local suite also simulates a late join on a touch viewport with 45 ms of added delay each way using the long fixture. It checks uninterrupted playback, chat delivery and tolerance of a 1.5-second offset. Separate tests constrain upload bandwidth, remove buffered media and interrupt video delivery while the host clock keeps running. These simulations complement physical phone tests.
