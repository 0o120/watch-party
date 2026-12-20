import {
  createIcons,
  CircleQuestionMark,
  Settings2,
  SlidersHorizontal,
  Link2,
  LogOut,
  LayoutDashboard,
  Ellipsis,
  Layers,
  PictureInPicture2,
  RefreshCw,
  Play,
  ArrowLeft,
  LockKeyhole,
  FileVideoCamera,
  Popcorn,
  Pause,
  History,
  SkipBack,
  RotateCcw,
  RotateCw,
  Radio,
  Volume2,
  VolumeX,
  Maximize,
  Clapperboard,
  FolderOpen,
  Square,
  Activity,
  ChevronDown,
  Users,
  MessageCircle,
  MessagesSquare,
  Smile,
  Headphones,
  SmilePlus,
  ListVideo,
  Captions,
  SendHorizontal,
  X,
} from 'lucide'
import { Party, type Line, type Options } from './party'
import { RemoteVideo } from './remote'
import { convertAudio, quality, streamProfile, type Quality } from './quality'
import { hdrLabel, type Processing } from './hdr'
import { pictureControls } from './picture'
import { composer } from './composer'
import { fullscreenPlayer } from './fullscreen'
import { formatBytes, formatPing, recentReport, REPORT_TTL, type Reading } from './diagnostics'
import { bufferAt, clean, inviteUrl, readInvite } from './protocol'
import { $, field, show, text, button, label, tag, clock } from './dom'
import { RoomUI } from './room-ui'
import { profile } from './profile'
import { avatarText } from './room-options'
import { Dashboard } from './dashboard'
import './style.css'
import './room.css'
import './dashboard.css'
import './replay.css'

createIcons({
  icons: {
    CircleHelp: CircleQuestionMark,
    Settings2,
    SlidersHorizontal,
    Link2,
    LogOut,
    LayoutDashboard,
    Ellipsis,
    Layers,
    PictureInPicture2,
    RefreshCw,
    Play,
    ArrowLeft,
    LockKeyhole,
    FileVideo: FileVideoCamera,
    Popcorn,
    Pause,
    History,
    SkipBack,
    RotateCcw,
    RotateCw,
    Radio,
    Volume2,
    VolumeX,
    Maximize,
    Clapperboard,
    FolderOpen,
    Square,
    Activity,
    ChevronDown,
    Users,
    MessageCircle,
    MessagesSquare,
    Smile,
    Headphones,
    SmilePlus,
    ListVideo,
    Captions,
    SendHorizontal,
    X,
  },
})
const v = $<HTMLVideoElement>('film'),
  dlg = $<HTMLDialogElement>('dialog')
const picture = pictureControls(v)
const base = location.origin + location.pathname
const identity = profile()
let party: Party | undefined
let dashboard: Dashboard | undefined
let tools: RoomUI | undefined
let joining = false
let invite = readInvite(location.href, base)
let turnConfig: Options['turn']
let unread = 0
let scrolled = false
let seeking = false
let renderId = 0
const peopleRows = new Map<
  string,
  {
    li: HTMLElement
    status: HTMLElement
    ping: HTMLElement
    reserve: HTMLElement
    voice: HTMLElement
    fit: HTMLElement
  }
>()
let closedChat = false
let copyTimer = 0
let lastBuffer = 0
let risk = 0
const mediaKeys = [
  'play',
  'pause',
  'seekto',
  'seekforward',
  'seekbackward',
  'nexttrack',
  'previoustrack',
  'stop',
] as const
const messages = $('messages')
const draft = composer($<HTMLTextAreaElement>('message'), (value) => party?.chat(value) ?? false)
function panel(id: string, heading: string) {
  for (const child of dlg.querySelectorAll('section')) child.hidden = child.id !== id
  text('heading', heading)
  dlg.showModal()
}
$('help').onclick = () => panel('about', 'How it works')
$('settings').onclick = () => panel('connection', 'Connection settings')
dlg.onclose = () => {
  field('manualLink').value = ''
  resetVideoForm()
}
field('turn').oninput = () => field('turn').setCustomValidity('')
$('turnForm').onsubmit = (e) => {
  e.preventDefault()
  const url = field('turn').value.trim()
  if (
    url &&
    !/^turns?:(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?(?:\?transport=(?:tcp|udp))?$/i.test(url)
  ) {
    field('turn').setCustomValidity('Enter a TURN or TURNS address without embedded credentials.')
    field('turn').reportValidity()
    return
  }
  turnConfig = url
    ? { urls: url, username: field('turnName').value, credential: field('turnPass').value }
    : undefined
  dlg.close()
}
function home(join: boolean, message = '') {
  joining = join
  show('entryMessage', !!message)
  text('entryMessage', message)
  show('linkField', join && !invite)
  field('link').required = join && !invite
  show('disclosure', join)
  text('title', join ? 'Join a watch party' : 'Watch together')
  button('start', join ? 'Join & watch' : 'Create room')
  show('join', !join)
  show('back', join)
  show('room', false)
  show('roomTools', false)
  show('lobby')
  show('lobbyTools')
  document.body.classList.remove('watching')
}
home(
  !!location.hash,
  location.hash && !invite ? 'This invite is invalid. Paste a complete Watch Party link.' : '',
)
$('join').onclick = () => {
  home(true)
  field('link').focus()
}
$('back').onclick = () => {
  history.replaceState(null, '', location.pathname)
  invite = undefined
  field('link').value = ''
  home(false)
}
$('entry').onsubmit = (e) => {
  e.preventDefault()
  const name = clean(field('name').value)
  if (!name) {
    home(joining, 'Please enter a display name.')
    field('name').focus()
    return
  }
  if (joining) {
    invite = invite ?? readInvite(field('link').value, base)
    if (!invite) {
      home(true, 'Paste the complete invite from this Watch Party site.')
      return
    }
    history.replaceState(null, '', inviteUrl(base, invite))
  }
  void open({
    name,
    avatar: identity.submit(),
    invite,
    assist: field('assist').checked,
    turn: turnConfig,
  })
}
async function open(opts: Options) {
  if (party) return
  if (!window.isSecureContext || !window.RTCPeerConnection) {
    home(joining, 'Open this site over HTTPS in a browser with WebRTC support.')
    return
  }
  try {
    const p = (party = new Party(v, opts, {
      chat: addLine,
      reaction: (emoji, name) => tools?.reaction(emoji, name),
      finished: () => tools?.library?.finished(),
      invite: (next) => {
        invite = next
        history.replaceState(null, '', inviteUrl(base, next))
      },
      redraw: () => {
        if (party?.me) render()
      },
      end: leave,
    }))
    $<HTMLButtonElement>('start').disabled = true
    await Promise.race([
      p.open(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 12000)),
    ])
    if (p !== party || !p.me) return
    tools = new RoomUI(p, panel, render)
    dashboard = new Dashboard(p, panel)
    show('lobby', false)
    show('lobbyTools', false)
    show('room')
    show('roomTools')
    document.body.classList.add('watching')
    show('copy', p.host)
    button('leave', p.host ? 'End room' : 'Leave')
    label('leave', p.host ? 'End room' : 'Leave room')
    show('inRoomAssist', !p.host)
    field('forwarding').checked = opts.assist
    show('transport', p.host)
    show('sync', !p.host)
    show('scrub', p.host)
    show('progress', !p.host)
    $('roster').removeAttribute('open')
    if (innerWidth > 760) $('roster').setAttribute('open', '')
    chatToggle(false)
    show('empty')
    field('link').value = ''
    setupMediaSession(p)
    render()
    renderId = window.setInterval(render, 180)
  } catch {
    leave('Could not open the room. Check your connection and try again.', true)
  } finally {
    $<HTMLButtonElement>('start').disabled = false
  }
}
function leave(reason = '', keep = false) {
  const old = party
  party = undefined
  dashboard?.close()
  dashboard = undefined
  identity.reset()
  tools?.close()
  tools = undefined
  old?.close()
  picture.reset()
  if ('mediaSession' in navigator)
    for (const action of mediaKeys) {
      try {
        navigator.mediaSession.setActionHandler(action, null)
      } catch {
        /* Unsupported action. */
      }
    }
  clearInterval(renderId)
  clearTimeout(copyTimer)
  button('copy', 'Copy invite')
  dlg.close()
  messages.replaceChildren()
  $('people').replaceChildren()
  $('metrics').replaceChildren()
  peopleRows.clear()
  risk = lastBuffer = unread = 0
  scrolled = seeking = false
  draft.clear()
  field('file').value = ''
  show('picker', false)
  show('unread', false)
  show('latest', false)
  fullscreen.exit()
  if (!keep) {
    invite = undefined
    history.replaceState(null, '', location.pathname)
  }
  home(!!invite, reason)
}
$('retry').onclick = () => {
  const opts = party?.opts
  if (!opts) return
  leave('', true)
  window.setTimeout(() => void open(opts), 450)
}
$('leave').onclick = () => (party?.host ? panel('confirm', 'End the room for everyone?') : leave())
$('end').onclick = () => leave('Room ended.')
window.addEventListener('pagehide', () => {
  dashboard?.close()
  dashboard = undefined
  tools?.close()
  tools = undefined
  party?.close()
})
window.addEventListener('pageshow', (e) => {
  if (e.persisted) leave('Reopen the invite to reconnect.', !!invite)
})
window.addEventListener('hashchange', () => {
  if (!party) {
    invite = readInvite(location.href, base)
    home(!!location.hash)
  }
})
$('copy').onclick = async () => {
  const link = party?.link
  if (!link) return
  try {
    await navigator.clipboard.writeText(link)
    button('copy', 'Copied!')
    clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => button('copy', 'Copy invite'), 2100)
  } catch {
    field('manualLink').value = link
    panel('manual', 'Copy invite')
    field('manualLink').select()
  }
}
function setupMediaSession(p: Party) {
  if (!('mediaSession' in navigator)) return
  for (const action of mediaKeys) {
    try {
      navigator.mediaSession.setActionHandler(action, (ev) => {
        if (party !== p || !p.host || !p.active) return
        if ((action === 'play' && v.paused) || (action === 'pause' && !v.paused)) togglePlayback()
        if (action === 'seekto' && ev.seekTime !== undefined) p.seek(ev.seekTime)
        if (action === 'seekforward' || action === 'seekbackward')
          p.seek(v.currentTime + (action === 'seekforward' ? 10 : -10))
        if (action === 'stop') tools?.library?.stop()
      })
    } catch {
      /* Browser-specific action support. */
    }
  }
}
let checking: AbortController | undefined
function resetVideoForm() {
  checking?.abort()
  checking = undefined
  field('videoUrl').value = ''
  field('videoUrl').removeAttribute('aria-invalid')
  show('urlError', false)
  setChecking(false)
}
function setChecking(busy: boolean) {
  field('videoUrl').readOnly = busy
  $<HTMLButtonElement>('loadUrl').disabled = busy
  button('loadUrl', busy ? 'Checking link…' : 'Preview video')
}
function videoForm(change: boolean) {
  if (!party?.host) return
  resetVideoForm()
  show('localChoice', change)
  panel('videoSource', change ? 'Change video' : 'Open video URL')
  if (!change) field('videoUrl').focus()
}
$('choose').onclick = () => field('file').click()
$('pasteUrl').onclick = () => videoForm(false)
$('change').onclick = () => videoForm(true)
$('browse').onclick = () => {
  dlg.close()
  field('file').click()
}
$('cancelUrl').onclick = () => dlg.close()
$('cancelLoad').onclick = () => tools?.library?.stop()
field('videoUrl').oninput = () => {
  field('videoUrl').removeAttribute('aria-invalid')
  show('urlError', false)
}
$('urlForm').onsubmit = async (e) => {
  e.preventDefault()
  const p = party
  if (!p?.host || checking || !dlg.open) return
  const attempt = (checking = new AbortController())
  const input = field('videoUrl')
  show('urlError', false)
  setChecking(true)
  try {
    const source = await RemoteVideo.open(input.value, attempt.signal)
    if (checking !== attempt || p !== party || !dlg.open) {
      source.close()
      return
    }
    dlg.close()
    tools?.library?.select(source, 'Remote video · ' + new URL(input.value).hostname)
  } catch (error) {
    if (checking !== attempt || !dlg.open) return
    checking = undefined
    setChecking(false)
    text('urlError', error instanceof Error ? error.message : 'Could not open this link.')
    show('urlError')
    input.setAttribute('aria-invalid', 'true')
    input.focus()
  }
}
field('file').onchange = () => {
  tools?.library?.files(Array.from(field('file').files ?? []))
  field('file').value = ''
}
const stage = $('stage')
const fullscreen = fullscreenPlayer(stage, v)
stage.ondragover = (e) => {
  e.preventDefault()
  if (party?.host) stage.classList.add('drag')
}
stage.ondragleave = () => stage.classList.remove('drag')
stage.ondrop = (e) => {
  e.preventDefault()
  stage.classList.remove('drag')
  tools?.library?.files(Array.from(e.dataTransfer?.files ?? []))
}
$('stop').onclick = () => tools?.library?.stop()
const selector = $<HTMLSelectElement>('qualityMode')
const hdrMode = $<HTMLSelectElement>('hdrMode')
const resolution = $<HTMLSelectElement>('qualitySize')
const bitrate = field('qualityRate')
const canEncode = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined'
for (const option of selector.options) if (option.value !== 'original') option.disabled = !canEncode
hdrMode.querySelector<HTMLOptionElement>('option[value="sdr"]')!.disabled = !canEncode
let previousFile: Party['info']
function selection(): Quality | undefined {
  if (selector.value === 'custom' && !bitrate.validity.valid) return
  const choice = quality(selector.value, +resolution.value, bitrate.valueAsNumber)
  return party?.info?.hdr ? { ...choice, processing: hdrMode.value as Processing } : choice
}
function editQuality(event: Event) {
  if (event.target === hdrMode) {
    if (hdrMode.value === 'preserve') selector.value = 'original'
    if (hdrMode.value === 'sdr' && selector.value === 'original') selector.value = 'auto'
  } else if (
    event.target === selector &&
    ((selector.value === 'original' && hdrMode.value === 'sdr') ||
      (selector.value !== 'original' && hdrMode.value === 'preserve'))
  )
    hdrMode.value = 'auto'
  const next = selection()
  if (party?.host && !party.active && next) party.setQuality(next)
  render()
}
selector.onchange = hdrMode.onchange = resolution.onchange = bitrate.oninput = editQuality
$('applyQuality').onclick = () => {
  const next = selection()
  if (next) party?.setQuality(next)
  else bitrate.reportValidity()
}
function renderQuality(p: Party) {
  const info = p.info!
  if (previousFile !== info) {
    previousFile = info
    selector.value = p.quality.mode
    hdrMode.value = p.quality.processing ?? 'auto'
    resolution.value = '720'
    bitrate.value = '2.5'
  }
  const custom = selector.value === 'custom'
  show('customQuality', custom)
  show('hdrField', !!info.hdr)
  show('hdrHint', !!info.hdr)
  if (info.hdr) {
    const note =
      hdrMode.value === 'preserve'
        ? 'Original keeps HDR for native playback. Everyone needs a compatible browser and display.'
        : hdrMode.value === 'sdr'
          ? 'Everyone sees SDR. Conversion uses a video encoder, so Original switches to Auto quality.'
          : selector.value === 'original'
            ? 'Original keeps the HDR stream. SDR screens use local tone mapping.'
            : 'Viewers receive SDR. Your screen adapts to its HDR capability.'
    text('hdrHint', hdrLabel(info.hdr) + ' · ' + note)
  }
  const next = selection()
  const changed =
    next &&
    (next.mode !== p.quality.mode ||
      next.height !== p.quality.height ||
      next.mbps !== p.quality.mbps ||
      (next.processing ?? 'auto') !== (p.quality.processing ?? 'auto'))
  show('applyQuality', p.active && !!changed)
  const invalid = !next
  for (const id of ['play', 'bigPlay']) $<HTMLButtonElement>(id).disabled = invalid && !p.active
  const target = p.active ? p.streamInfo! : streamProfile(info, next ?? p.quality)
  const rate = target.mbps + ' Mbps'
  const prefix = target.width + ' × ' + target.height + ' · '
  const audio = p.dolby
    ? p.dolby.toUpperCase() + ' audio converted to stereo AAC.'
    : !info.mime.includes(', ')
      ? 'Video only.'
      : convertAudio(info.mime)
        ? 'Audio converted to stereo AAC.'
        : 'Original AAC audio.'
  let hint = p.dolby
    ? 'Original video. ' + audio
    : 'Viewers receive the source video and audio at full quality.'
  if (!canEncode)
    hint =
      (p.dolby ? audio + ' ' : '') +
      'Original quality is available. Lower bitrates require a browser with WebCodecs encoding support.'
  else if (!next) hint = 'Enter a bitrate from 0.25 to 20 Mbps.'
  else if (p.active && changed)
    hint = 'Applying a change briefly pauses the room to refill the buffer.'
  else if (p.quality.mode === 'auto')
    hint =
      prefix +
      rate +
      (p.active ? ' now' : ' initially') +
      ' · Adjusts to viewer buffering. ' +
      audio
  else if (p.quality.mode !== 'original')
    hint =
      prefix +
      rate +
      ' video target. ' +
      audio +
      ' ' +
      (target.mbps >= info.mbps
        ? 'This may use more bandwidth than Original.'
        : 'You keep full quality.')
  text('qualityHint', hint)
}
function togglePlayback() {
  if (party?.host && party.info && !party.active && !selection()) {
    bitrate.reportValidity()
    return
  }
  party?.toggle()
}
$('bigPlay').onclick = $('play').onclick = togglePlayback
$('restart').onclick = () => party?.seek(0)
$('rewind').onclick = () => party?.seek(v.currentTime - 10)
$('forward').onclick = () => party?.seek(v.currentTime + 10)
$('allow').onclick = () => {
  if (!party?.replay.active) party?.sync()
  void party?.follower.play()
}
$('sync').onclick = () => party?.sync()
field('forwarding').onchange = () => party?.assist(field('forwarding').checked)
field('scrub').oninput = () => {
  seeking = true
  render()
}
field('scrub').onchange = () => {
  seeking = false
  party?.seek(+field('scrub').value)
}
field('volume').oninput = () => {
  if (dashboard) dashboard.volume = +field('volume').value
  else v.volume = +field('volume').value
  v.muted = +field('volume').value === 0
}
$('sound').onclick = () => {
  v.muted = !v.muted
  if (!v.muted && !v.volume) {
    if (dashboard) dashboard.volume = 0.7
    else v.volume = 0.7
  }
  render()
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    show('picker', false)
  }
  if (
    !party ||
    dlg.open ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey ||
    (e.target as HTMLElement)?.closest('input,select,textarea,button,summary,[contenteditable]')
  )
    return
  if (e.key === ' ' && (party.canControl || party.canReplay)) {
    e.preventDefault()
    if (party.canControl) togglePlayback()
    else party.togglePersonal()
  }
  if (e.key === 'ArrowLeft') {
    if (party.canControl) party.seek(v.currentTime - 10)
    else if (party.canReplay) {
      e.preventDefault()
      party.rewindLocal(10)
    }
  }
  if (e.key === 'ArrowRight' && party.canControl) party.seek(v.currentTime + 10)
  if (e.key.toLowerCase() === 'm') $('sound').click()
  if (e.key.toLowerCase() === 'f') $('full').click()
})
function resetUnread() {
  unread = 0
  show('unread', false)
  show('latest', false)
}
function bottom() {
  messages.scrollTop = messages.scrollHeight
  scrolled = false
  resetUnread()
}
function chatToggle(collapse: boolean) {
  closedChat = collapse
  $('chatTitle').setAttribute('aria-expanded', String(!collapse))
  show('chatBody', !collapse)
  $('side').classList.toggle('collapsed', collapse)
  if (collapse) {
    $('message').blur()
    show('picker', false)
  }
  if (!collapse && !scrolled) bottom()
}
$('chatTitle').onclick = () => chatToggle(!closedChat)
$('latest').onclick = bottom
messages.onscroll = () => {
  scrolled = messages.scrollHeight - messages.clientHeight - messages.scrollTop > 24
  if (!scrolled && !closedChat) resetUnread()
}
new ResizeObserver(() => {
  if (!closedChat && !scrolled && messages.clientHeight) bottom()
}).observe(messages)
function addLine(line: Line) {
  if (!party) return
  tools?.message(line)
  const el = tag('div', '', line.name ? 'line' : 'event')
  if (line.name || messages.childElementCount >= 2) show('empty', false)
  if (line.name) {
    el.classList.toggle('mine', !!line.mine)
    el.classList.toggle('from-host', !!line.host)
    const avatar = tag('span', avatarText(line.name, line.avatar), 'avatar')
    avatar.dataset.portrait = String(line.avatar ?? 0)
    avatar.setAttribute('aria-hidden', 'true')
    const row = tag('div', '', 'byline')
    const name = tag('b', line.name)
    name.title = line.name
    row.append(name)
    if (line.host) row.append(tag('small', 'Host', 'badge'))
    row.append(
      tag('time', line.time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })),
    )
    el.append(avatar, row)
  }
  const body = tag('span', line.text, 'messageText')
  body.dir = 'auto'
  el.append(body)
  messages.append(el)
  if (messages.childElementCount > 200) messages.firstElementChild!.remove()
  if ((!closedChat && !scrolled) || line.mine) bottom()
  else if (line.name) {
    text('unread', String(++unread))
    show('unread')
    show('latest')
  }
}
$('emoji').onclick = () => show('picker', !!$('picker').hidden)
for (const emoji of ['🍿', '🎬', '😂', '❤️', '😮', '👏', '🔥', '🙈', '👍', '😭', '🥹', '🤯']) {
  const btn = tag('button', emoji) as HTMLButtonElement
  btn.type = 'button'
  btn.onclick = () => draft.insert(emoji)
  $('picker').append(btn)
}
function people(p: Party, mine: Reading) {
  text('count', String(p.people.size))
  for (const [id, row] of peopleRows) {
    if (p.people.has(id)) continue
    row.li.remove()
    peopleRows.delete(id)
  }
  const at = performance.now()
  for (const [id, user] of p.people) {
    const host = id === p.admin
    let row = peopleRows.get(id)
    if (!row) {
      const li = tag('li', '')
      const identity = tag('span', '', 'person')
      const name = tag('b', user.name)
      name.title = user.name
      identity.append(name)
      if (id === p.me) identity.append(tag('small', 'You'))
      if (host) identity.append(tag('small', 'Host', 'badge'))
      const voice = tag('small', '', 'voiceMark')
      identity.append(voice)
      const status = tag('span', '', 'personHealth')
      const reserve = tag('span', '', 'reserve')
      const fit = tag('span', '', 'fit')
      const ping = tag('span', '', 'ping')
      ping.title = host ? 'Slowest measured round trip to a viewer' : 'Round trip to the host'
      const avatar = tag('span', avatarText(user.name, user.avatar), 'avatar')
      avatar.dataset.portrait = String(user.avatar ?? 0)
      avatar.setAttribute('aria-hidden', 'true')
      const metrics = tag('div', '', 'peerStats')
      metrics.append(status, reserve, ping)
      li.append(avatar, identity, metrics, fit)
      if (host) $('people').prepend(li)
      else $('people').append(li)
      row = { li, status, ping, reserve, voice, fit }
      peopleRows.set(id, row)
    }
    const reading = id === p.me ? mine : recentReport(user.report, at)
    const reserve =
      p.active && !host && reading?.buffer !== undefined
        ? reading.buffer.toFixed(1) + ' s buffered'
        : ''
    if (row.reserve.textContent !== reserve) row.reserve.textContent = reserve
    const member = id === p.me ? p.voice.joined : p.voice.members.has(id)
    const talking = id === p.me ? p.voice.talking : p.voice.speakers.has(id)
    const moderator = p.host ? p.access.role(id) === 'cohost' : p.state?.moderators?.includes(id)
    const voice = member ? (talking ? 'Talking' : 'Voice') : moderator ? 'Co-host' : ''
    if (row.voice.textContent !== voice) row.voice.textContent = voice
    row.voice.hidden = !voice
    const check = p.host && !host && p.info ? p.preflight.results.get(id) : undefined
    const fit = check
      ? ['Video · ' + check.fit, check.mbps === undefined ? '' : check.mbps.toFixed(1) + ' Mbps']
          .filter(Boolean)
          .join(' · ')
      : ''
    row.fit.dataset.state = check?.fit ?? ''
    row.fit.hidden = !fit || (p.active && check?.fit === 'Supported')
    if (row.fit.textContent !== fit) row.fit.textContent = fit
    const state = reading?.label ?? (at - user.joinedAt < REPORT_TTL ? 'Measuring' : 'Unavailable')
    if (row.status.dataset.state !== state) {
      row.status.textContent = state
      row.status.dataset.state = state
      row.status.setAttribute('aria-label', 'Connection health, ' + state)
    }
    const ping = (host ? 'Max ping ' : 'Ping ') + formatPing(reading?.ping ?? null)
    if (row.ping.textContent !== ping) row.ping.textContent = ping
  }
  text('owner', p.people.get(p.admin)?.name ?? 'Waiting for host')
}
function diagnostics(p: Party, buffer: number) {
  const x = p.transfer
  const viewers = p.people.size - Number(p.people.has(p.admin))
  const drift = p.follower.drift
  const health = p.connection
  people(p, health)
  const badge = $('health')
  if (badge.textContent !== health.label) {
    badge.textContent = health.label
    badge.dataset.state = health.label
    badge.setAttribute('aria-label', 'Connection health, ' + health.label)
  }
  text('healthReason', health.reason)
  text(
    'method',
    !p.active
      ? 'No broadcast'
      : viewers < 2 || (p.state?.seeds.length ?? 0) < 2
        ? 'Host only'
        : p.host
          ? 'Viewer sharing enabled'
          : x.fromGuests
            ? 'Peer-assisted playback'
            : 'Receiving from host',
  )
  if (!$<HTMLDetailsElement>('details').open) return
  // Numeric entries are byte counts. Keep the exact integer for inspection.
  const measures: Record<string, string | number> = {
    'Stream resolution':
      p.active && p.streamInfo ? p.streamInfo.width + ' × ' + p.streamInfo.height : '—',
    'Stream codecs': p.active && p.streamInfo ? p.streamInfo.mime.split('"')[1] : '—',
    'Encoded stream': p.host && p.encodedMbps ? p.encodedMbps.toFixed(2) + ' Mbps' : '—',
    'Video encoder':
      p.host && p.active ? (p.performance[0].encoder?.acceleration ?? 'Video passthrough') : '—',
    Buffer: p.active ? buffer.toFixed(1) + ' s' : '—',
    'Start buffer': !p.host && p.active ? p.startGoal + ' s' : '—',
    'From host': x.fromHost,
    Cached: p.cached,
    ...(!p.host && {
      'Replay history': p.replay.history.bytes,
      'Behind live': p.replay.active ? p.replay.behind(p.target).toFixed(1) + ' s' : '—',
    }),
    'Local picture': p.info ? picture.label : '—',
    Drift: p.host || drift === null ? '—' : (drift > 0 ? '+' : '') + Math.round(drift) + ' ms',
    'Playback rate': v.playbackRate.toFixed(3) + '×',
    Viewers: String(viewers),
    Upload: p.up.toFixed(2) + ' Mbps',
    Download: p.down.toFixed(2) + ' Mbps',
    'From viewers': x.fromGuests,
    Forwarded: x.forwarded,
    Sent: p.uploaded,
    Retries: String(x.retries),
    'Duplicate or invalid': x.raw - x.fromHost - x.fromGuests,
    'First ICE path': p.path,
    'Peer bytes appended': x.usableGuest,
    'First peer block': x.firstSample || '—',
    'Latest peer block': x.sample || '—',
    'Refused requests': String(x.rejected),
    'Sent range': x.history.length
      ? x.history.at(-1)!.start.toFixed(1) + '–' + x.history.at(-1)!.end.toFixed(1) + ' s'
      : '—',
    'Clock RTT': p.clock.samples.length ? p.clock.best.rtt.toFixed(1) + ' ms' : '—',
  }
  const list = $('metrics')
  if (!list.childElementCount) {
    for (const k in measures) {
      const div = tag('div', '')
      div.append(tag('dt', k), tag('dd', ''))
      list.append(div)
    }
  }
  Object.values(measures).forEach((value, i) => {
    const dd = list.children[i].lastElementChild as HTMLElement
    if (typeof value === 'number') {
      if (dd.dataset.bytes === String(value)) return
      dd.dataset.bytes = String(value)
      dd.title = value.toLocaleString('en-US') + (value === 1 ? ' byte' : ' bytes')
      dd.textContent = formatBytes(value)
    } else if (dd.textContent !== value) dd.textContent = value
  })
}
function playbackStatus(p: Party, preview: boolean) {
  if (preview) return 'Private preview'
  if (p.holding) return 'Waiting for buffer'
  if (p.replay.paused) return 'Paused for you'
  if (
    p.replay.active &&
    !p.replay.waitingForRoom &&
    ['playing', 'finished', 'paused'].includes(p.mode)
  ) {
    if (v.readyState < 2) return 'Loading replay…'
    return p.replay.catching ? 'Catching up' : 'Replaying'
  }
  if (p.mode === 'paused') return p.host ? 'Paused' : 'Host paused'
  if (p.mode === 'finished') return 'Ended'
  if (p.mode === 'preparing' || p.mode === 'scheduled')
    return p.host && p.quality.mode !== 'original' ? 'Encoding…' : 'Preparing…'
  if (
    p.mode === 'buffering' ||
    (p.mode === 'playing' && (v.readyState < 3 || (!p.host && p.follower.buffering)))
  )
    return 'Buffering…'
  return 'Playing'
}
function render() {
  const p = party
  if (!p?.transfer) return
  tools?.draw()
  dashboard?.draw()
  const control = p.canControl
  if (!control) seeking = false
  show('transport', control)
  show('play', p.host || p.mode !== 'finished')
  show('scrub', control)
  show('progress', !control)
  show('sync', !p.host && !control && !p.replay.active)
  const info = p.loading ? undefined : p.info,
    buffer = p.replay.active
      ? p.transfer.ahead(p.target)
      : bufferAt(v, !p.host && p.follower.buffering ? p.target : v.currentTime)
  const playing = ['playing', 'buffering', 'preparing', 'scheduled'].includes(p.mode)
  const preview = !!info && !p.active
  const retry = p.timedOut || (!p.host && !!p.error)
  const blocked = !p.host && p.follower.blocked && !!info
  show('sources', p.host && !p.loading && !info)
  show('cancelLoad', p.host && p.loading)
  show('waiting', p.loading || (!p.host && (!info || !!p.error || !!p.offline)))
  const wait = p.loading
    ? p.remote
      ? 'Preparing remote video…'
      : 'Reading video…'
    : p.offline
      ? 'Reconnecting · ' + p.offline + 's'
      : p.error
        ? 'Playback unavailable'
        : p.received
          ? 'Waiting for the host to play a video'
          : p.timedOut
            ? 'Couldn’t reach the host'
            : 'Connecting to host…'
  text('waitText', wait)
  show('retry', retry)
  show('allow', blocked)
  show('bigPlay', p.host && preview)
  show('controls', !!info && !p.error)
  show('editor', p.host && !!info)
  show('stop', p.active)
  show('spec', p.host && !!info)
  show('quality', p.host && !!info)
  picture.update(
    p.error ? undefined : info,
    p.host ? (p.quality.processing ?? 'auto') : info?.preserve ? 'preserve' : 'auto',
  )
  if (p.host && info) renderQuality(p)
  if (info) {
    text(
      'spec',
      (p.remote ? 'Remote · ' : '') +
        [
          info.width + ' × ' + info.height,
          p.dolby
            ? info.mime.split('"')[1].split(',')[0] + ', ' + p.dolby.toUpperCase()
            : info.mime.split('"')[1],
          clock(info.duration),
          info.fps.toFixed(1) + ' fps',
          info.mbps.toFixed(2) + ' Mbps average',
        ].join('  ·  '),
    )
    const status = playbackStatus(p, preview)
    show('status', !p.error && !p.offline)
    text('status', status)
    $('status').classList.toggle(
      'live',
      status === 'Playing' || status === 'Replaying' || status === 'Catching up',
    )
    $('play').classList.toggle('alt', playing)
    label(
      'play',
      !p.host && control
        ? playing
          ? 'Pause room'
          : 'Resume room'
        : playing
          ? 'Pause'
          : p.mode === 'finished'
            ? 'Replay'
            : 'Play',
    )
    const t = seeking ? +field('scrub').value : p.position
    const scrub = field('scrub')
    scrub.max = String(info.duration)
    if (!seeking) scrub.value = String(t)
    scrub.style.setProperty('--pos', (100 * t) / info.duration + '%')
    const progress = $<HTMLProgressElement>('progress')
    progress.max = info.duration
    progress.value = t
    text('elapsed', clock(t))
    text('duration', ' / ' + clock(info.duration))
    $('duration').classList.toggle('long', info.duration >= 3600)
  } else show('status', false)
  $('sound').classList.toggle('alt', v.muted)
  label('sound', v.muted ? 'Unmute' : 'Mute')
  field('volume').value = String(v.muted ? 0 : (dashboard?.volume ?? v.volume))
  if (
    !p.host &&
    !p.replay.active &&
    p.mode === 'playing' &&
    buffer < 3 &&
    buffer < lastBuffer &&
    p.down < (info?.mbps ?? 0)
  )
    risk++
  else if (buffer > 4 || p.mode !== 'playing' || p.replay.active) risk = 0
  lastBuffer = buffer
  p.lowBuffer = risk > 5
  const warn =
    p.error ||
    p.notice ||
    p.network ||
    (p.timedOut
      ? 'Check that the host is online and the link is complete. A restrictive network may require TURN.'
      : p.lowBuffer
        ? 'Buffer is running low. A slower connection or video bitrate peak may interrupt playback.'
        : '')
  show('warning', !!warn)
  text('warning', warn)
  diagnostics(p, buffer)
}
