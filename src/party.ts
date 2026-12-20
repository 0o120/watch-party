import {
  createUserIdentity,
  joinRoom,
  roles,
  getRelaySockets,
  type Room,
  type JsonValue,
  type MessageAction,
  type TurnServerConfig,
  type UserIdentity,
} from 'trystero'
import {
  bufferAt,
  bufferPlan,
  Clock,
  clean,
  createInvite,
  GRACE,
  integer,
  inviteUrl,
  MAX_CACHE,
  MAX_FRAGMENT,
  newer,
  num,
  project,
  record,
  STALE,
  token,
  validState,
  type Info,
  type Invite,
  type Mode,
  type Piece,
  type Snapshot,
} from './protocol'
import { compatible, conversion, Follower, Reader, supportedAudio } from './player'
import { Transfer } from './transfer'
import { original, quality, streamProfile, type AutoRate, type Quality } from './quality'
import { Transcoder } from './transcoder'
import { startWorker, type VideoSource } from './media-source'
import { connectionHealth, readReport, recentReport, type Report } from './diagnostics'
import { Preflight } from './preflight'
import { Voice } from './voice'
import { Captions, type CaptionBlock } from './captions'
import type { AudioChoice } from './matroska'

const now = () => performance.now()
const ignore = () => {}
export const reactions = ['❤️', '😂', '👏', '😮', '🔥', '🍿', '😢', '👍']
export type Person = {
  name: string
  assist: boolean
  joinedAt: number
  report?: Report
  typingUntil?: number
  stalledAt?: number
}
export type Line = { name?: string; host?: boolean; mine?: boolean; text: string; time: Date }
type Callbacks = {
  chat: (line: Line) => void
  redraw: () => void
  end: (reason: string) => void
  reaction?: (emoji: string, who: string) => void
  finished?: () => void
}
export type Options = { name: string; invite?: Invite; assist: boolean; turn?: TurnServerConfig }
const skip = (task: Promise<void>) => void task.catch(ignore)

export class Party {
  readonly host: boolean
  private room!: Room
  readonly people = new Map<string, Person>()
  readonly clock = new Clock()
  readonly follower: Follower
  readonly started = now()
  readonly session = token()
  me = ''
  admin = ''
  link = ''
  transfer!: Transfer
  private control!: MessageAction<JsonValue>
  private timeline!: MessageAction<JsonValue>
  private subtitleWire!: MessageAction<JsonValue>
  readonly captions = new Captions()
  private subtitleAt = 0
  private subtitleKey = ''
  private subtitleSeq = 0
  audioChoices: AudioChoice[] = []
  selectedAudio?: number
  private restore?: { position: number; active: boolean; playing: boolean }
  private timers: number[] = []
  private events = new AbortController()
  private seen = new Set<string>()
  private limits = new Map<string, number[]>()
  private objectUrl = ''
  private worker?: Worker
  private sourceFile?: VideoSource
  private detach?: () => void
  get remote() {
    return this.sourceFile !== undefined && !(this.sourceFile instanceof File)
  }
  private encoder?: Transcoder
  private localParts = new Map<number, Piece>()
  private localGen = 0
  private lastHealth = 0
  private encodingHold = false
  quality = original
  get streamInfo() {
    if (this.encoder) return this.encoder.profile
    return this.host && this.info && this.quality.processing === 'preserve'
      ? streamProfile(this.info, this.quality)
      : this.info
  }
  get encodedMbps() {
    return this.encoder?.average ?? 0
  }
  private init?: Piece
  private media = ''
  private gen = 0
  private seq = 0
  private last = 0
  private go = 0
  private preparing = 0
  private ready = new Set<string>()
  private requestedLead = new Map<string, number>()
  private lastLead = 0
  private handheld = navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches
  startGoal = 4
  private lastIndex = 0
  private lastSend = 0
  private lastFill = 0
  private lastPing = 0
  private lastClock = 0
  private lastWall = Date.now()
  private readyAt = 0
  private failedAt = 0
  private reader?: Reader
  private preview?: Piece
  private pendingStart?: number
  private loadingSince = 0
  private lastRequest = 0
  private generationStart = 0
  private lagSince = 0
  private generationError = false
  private closed = false
  private joining = false
  state?: Snapshot
  received = 0
  info?: Info
  dolby?: 'ac3' | 'eac3'
  mode: Mode = 'idle'
  loading = false
  error = ''
  network = ''
  notice = ''
  path = '—'
  lowBuffer = false
  private peerRtt: number | null = null
  private peerInterrupted = false
  private lastPong?: { at: number; rtt: number }
  private shared?: Report
  preflight!: Preflight
  voice!: Voice
  private grant?: string
  private typingAt = 0
  private reconnecting = false
  private reconnectAt = 0
  private reconnectAttempts = 0
  pauseOnStall = false
  smart = false
  private heldAt = 0
  private lastHold = -Infinity
  get holding() {
    return this.host ? !!this.heldAt : !!this.state?.holding
  }
  get allowsControl() {
    return this.host ? !!this.grant : !!this.state?.control
  }
  get canControl() {
    return (
      this.host || (this.allowsControl && this.active && !this.failedAt && !this.generationError)
    )
  }
  private retriesAtLastSample = 0
  private retryUntil = 0
  down = 0
  up = 0
  target = 0
  private measure = { at: now(), up: 0, down: 0 }
  private pingIds = new Set<number>()
  constructor(
    readonly video: HTMLVideoElement,
    readonly opts: Options,
    private ui: Callbacks,
  ) {
    this.host = !opts.invite
    this.follower = new Follower(video)
  }
  private async connect() {
    // The default ephemeral identity is reused within a tab. Give each new
    // room its own host identity, including when the same tab hosts again.
    let invite = this.opts.invite
    let identity: UserIdentity | 'none' = 'none'
    if (!invite) {
      identity = await createUserIdentity()
      if (this.closed) return
      invite = createInvite(identity.userId)
    }
    this.admin = invite.admin
    this.room = joinRoom(
      {
        appId: 'io.github.0o120.watch-party.v1',
        use: [roles()],
        password: invite.key,
        identity,
        maxUsers: 24,
        maxReceiveBytes: 1024 * 1024,
        turnConfig: this.opts.turn ? [this.opts.turn] : undefined,
        relayConfig: {
          urls: [
            'wss://relay.snort.social',
            'wss://relay.primal.net',
            'wss://nos.lol',
            'wss://relay.nostr.net',
            'wss://nostr-01.yakihonne.com',
          ],
          warnOnRelayFailure: false,
        },
      },
      invite.room,
    )
    this.room.onError((e) => {
      if (e.code === 'peer-connect-failed')
        this.network = 'A direct connection failed. Try another network or add a TURN server.'
      if (e.code === 'relay-failed')
        this.network = 'Signaling unavailable. Check your connection and retry.'
      if (e.code === 'decrypt-failed')
        this.network = 'Could not unlock this room. Ask for a fresh invite.'
      if (e.code === 'room-full') this.network = 'This room has reached its participant limit.'
    })
    this.timeline = this.room.makeAction<JsonValue>('wp1-state', { roles: 'admin' })
    this.control = this.room.makeAction<JsonValue>('wp1-control')
    this.subtitleWire = this.room.makeAction<JsonValue>('wp-text', { roles: 'admin' })
    this.subtitleWire.onReceive(
      ({ userId, byteLength }) => !this.host && userId === this.admin && byteLength <= 48000,
    )
    this.subtitleWire.onMessage((data, { userId, roles }) => {
      if (
        !this.host &&
        userId === this.admin &&
        roles.includes('admin') &&
        record(data) &&
        this.media &&
        data.media === this.media &&
        data.gen === this.gen &&
        integer(data.seq) &&
        data.seq >= this.subtitleSeq
      ) {
        this.subtitleSeq = data.seq
        this.captions.receive(data.tracks)
      }
    })
    const self = await this.room.getSelf()
    if (this.closed) return
    if (this.host) {
      if (!self.isAdmin || self.userId !== invite.admin || self.roomId !== invite.room)
        throw new Error('Could not verify the room owner.')
      this.link = inviteUrl(location.origin + location.pathname, invite)
    }
    this.me = self.userId
    this.voice = new Voice(this.room, (joined, talking, target) =>
      this.msg({ type: 'voice', joined, talking }, target),
    )
    this.preflight = new Preflight(this.room, this.host, this.admin, () => this.active)
    this.transfer = new Transfer(this.host, this.me, this.admin, this.room)
    this.transfer.assist = this.opts.assist
    this.people.set(this.me, { name: this.opts.name, assist: this.opts.assist, joinedAt: now() })
    this.timeline.onReceive(
      ({ userId, byteLength }) => !this.host && userId === this.admin && byteLength < 4096,
    )
    this.timeline.onMessage((data, { userId, roles }) => {
      if (
        !this.host &&
        userId === this.admin &&
        roles.includes('admin') &&
        validState(data) &&
        newer(data, this.state)
      )
        this.accept(data)
    })
    this.control.onReceive(({ byteLength }) => byteLength <= 4096)
    this.control.onMessage((data, { userId }) => this.handle(userId, data))
    this.room.onUserJoin(({ userId }) => {
      if (this.closed || userId === this.me) return
      this.transfer.join(userId)
      this.hello(userId)
      if (this.host) {
        this.send()
        this.transfer.announce(userId)
      } else if (userId === this.admin) {
        this.resetClock()
        this.ping()
        this.ask()
      } else this.transfer.advertise()
    })
    this.room.onUserLeave(({ userId }) => {
      const person = this.people.get(userId)
      if (person) this.event(person.name + ' left')
      this.people.delete(userId)
      this.preflight.leave(userId)
      this.voice.remove(userId)
      for (const key of ['command', 'react', 'typing', 'voice']) this.limits.delete(key + userId)
      this.transfer.leave(userId)
      this.ready.delete(userId)
      this.requestedLead.delete(userId)
      this.encoder?.auto?.leave(userId)
      this.limits.delete(userId)
      this.limits.delete('all' + userId)
      this.limits.delete('ask' + userId)
      this.limits.delete('health' + userId)
      if (userId === this.admin && !this.host) this.lost()
      if (this.host) this.send()
      this.ui.redraw()
    })
  }
  async open() {
    await this.connect()
    if (this.closed) return
    const options = { signal: this.events.signal }
    const v = this.video
    v.addEventListener(
      'error',
      () => {
        if (v.error && v.hasAttribute('src')) this.fail('Incompatible video. ' + conversion)
      },
      options,
    )
    if (this.host) {
      v.addEventListener(
        'playing',
        () => {
          if (this.mode === 'buffering' || this.mode === 'scheduled') {
            this.mode = 'playing'
            this.send()
          }
        },
        options,
      )
      v.addEventListener(
        'waiting',
        () => {
          if (this.mode === 'playing') {
            this.mode = 'buffering'
            this.send()
          }
        },
        options,
      )
      v.addEventListener(
        'pause',
        () => {
          if (this.mode === 'playing' || this.mode === 'buffering') {
            this.mode = v.ended ? 'finished' : 'paused'
            this.send()
          }
        },
        options,
      )
      v.addEventListener(
        'ended',
        () => {
          if (this.media) {
            this.mode = 'finished'
            this.send()
            this.ui.finished?.()
          }
        },
        options,
      )
      v.addEventListener(
        'play',
        () => {
          if (!this.media || this.mode === 'paused' || this.mode === 'preparing') v.pause()
        },
        options,
      )
    }
    document.addEventListener('visibilitychange', () => this.refresh(), options)
    window.addEventListener(
      'online',
      () => {
        this.reconnectAt = now() + 600
        this.refresh()
      },
      options,
    )
    window.addEventListener(
      'offline',
      () => {
        if (!this.host && this.received) this.lost()
      },
      options,
    )
    this.timers.push(
      window.setInterval(() => this.tick(), 65),
      window.setInterval(() => this.metrics(), 1000),
    )
    this.ui.redraw()
  }
  private event(text: string) {
    this.ui.chat({ text, time: new Date() })
  }
  private msg(data: JsonValue, target?: string) {
    if (!this.closed) skip(this.control.send(data, { target }))
  }
  private hello(target?: string) {
    this.msg({ type: 'hello', name: this.opts.name, assist: this.opts.assist }, target)
  }
  assist(value: boolean) {
    this.opts.assist = value
    this.transfer.setAssist(value)
    this.people.get(this.me)!.assist = value
    this.hello()
  }
  private limited(id: string, max: number, period: number) {
    const entries = (this.limits.get(id) ?? []).filter((t) => t > now() - period)
    if (entries.length >= max) return true
    entries.push(now())
    this.limits.set(id, entries)
    return false
  }
  private handle(user: string, data: unknown) {
    if (!record(data) || this.closed || this.limited('all' + user, 60, 3000)) return
    if (
      data.type === 'hello' &&
      typeof data.name === 'string' &&
      data.name.length <= 48 &&
      clean(data.name) &&
      typeof data.assist === 'boolean'
    ) {
      const name = clean(data.name),
        known = this.people.get(user)
      if (known && known.name !== name) return
      if (known) known.assist = data.assist
      else {
        this.people.set(user, { name, assist: data.assist, joinedAt: now() })
        this.shared = undefined
        this.event(name + ' joined')
        this.hello(user)
        this.voice.sync(user)
        this.preflight.join(user)
        if (this.host) this.shareSubtitles(user)
      }
      if (this.host) {
        this.send()
        if (!known) this.transfer.announce(user)
      }
      this.ui.redraw()
      return
    }
    const person = this.people.get(user)
    if (person && user !== this.me) {
      if (
        data.type === 'voice' &&
        typeof data.joined === 'boolean' &&
        typeof data.talking === 'boolean' &&
        !this.limited('voice' + user, 15, 3000)
      ) {
        this.voice.member(user, data.joined, data.talking)
        return
      }
      if (
        data.type === 'reaction' &&
        typeof data.emoji === 'string' &&
        reactions.includes(data.emoji) &&
        !this.limited('react' + user, 5, 3000)
      ) {
        this.ui.reaction?.(data.emoji, person.name)
        return
      }
      if (
        data.type === 'typing' &&
        typeof data.on === 'boolean' &&
        !this.limited('typing' + user, 6, 3000)
      ) {
        person.typingUntil = data.on ? now() + 3500 : 0
        return
      }
      if (
        data.type === 'transport' &&
        this.host &&
        this.grant &&
        this.media &&
        this.info &&
        data.control === this.grant &&
        data.session === this.session &&
        data.media === this.media &&
        data.gen === this.gen &&
        integer(data.seq) &&
        data.seq <= this.seq &&
        this.seq - data.seq < 24 &&
        !this.limited('command' + user, 5, 2000)
      ) {
        if (data.op === 'seek' && num(data.t, this.info.duration)) this.seek(data.t)
        else if (
          data.op === 'pause' &&
          ['scheduled', 'playing', 'buffering', 'preparing'].includes(this.mode)
        )
          this.toggle()
        else if (data.op === 'resume' && this.mode === 'paused') this.toggle()
        return
      }
    }
    if (data.type === 'connection') {
      // Bind each report to the verified sender, never a supplied user ID.
      const at = now()
      if (!person || user === this.me || (person.report && at - person.report.at < 500)) return
      const report = readReport(data, at)
      if (report) {
        person.report = report
        if (
          report.stalled &&
          this.mode === 'playing' &&
          data.media === this.media &&
          data.gen === this.gen
        )
          person.stalledAt ||= at
        else person.stalledAt = undefined
      }
      return
    }
    if (
      data.type === 'chat' &&
      person &&
      typeof data.id === 'string' &&
      /^[0-9a-f]{32}$/.test(data.id) &&
      typeof data.text === 'string' &&
      data.text.length <= 600 &&
      clean(data.text) &&
      !this.limited(user, 6, 5000)
    ) {
      const id = user + data.id
      if (this.seen.has(id)) return
      this.seen.add(id)
      person.typingUntil = 0
      if (this.seen.size > 400) this.seen.delete(this.seen.values().next().value!)
      this.ui.chat({
        name: person.name,
        host: user === this.admin,
        text: clean(data.text),
        time: new Date(),
      })
    }
    if (this.host) {
      if (
        data.type === 'health' &&
        person &&
        this.encoder?.auto &&
        data.gen === this.gen &&
        data.media === this.media &&
        num(data.buffer, 60) &&
        num(data.download, 10000) &&
        typeof data.stalled === 'boolean' &&
        !this.limited('health' + user, 1, 1500)
      ) {
        const auto = this.encoder.auto
        auto.report(user, now(), data.buffer, data.download, data.stalled)
        const before = auto.rate
        const after = auto.update(now())
        // When the only guest has no playable data, draining the old,
        // oversized queue first can leave them chasing the timeline forever.
        // Rebuild just the outgoing stream. The host keeps playing locally.
        if (
          after < before &&
          this.people.size === 2 &&
          this.mode === 'playing' &&
          data.stalled &&
          data.buffer < 0.1 &&
          this.info &&
          this.position < this.info.duration - 3
        ) {
          this.encoder.close()
          this.transfer.clear()
          this.gen++
          this.last = 0
          this.openEncoder(auto)
          this.send()
          this.fill()
        }
      }
      if (data.type === 'ping' && num(data.a)) {
        const b = now()
        this.msg({ type: 'pong', a: data.a, b, c: now() }, user)
      }
      if (data.type === 'ask' && !this.limited('ask' + user, 2, 1500)) {
        this.send()
        this.transfer.announce(user)
        this.hello(user)
      }
      if (data.type === 'ready' && data.gen === this.gen && data.media === this.media)
        this.ready.add(user)
      if (
        data.type === 'lead' &&
        person &&
        data.gen === this.gen &&
        data.media === this.media &&
        (data.seconds === 15 || data.seconds === 21 || data.seconds === 24)
      )
        this.requestedLead.set(user, data.seconds)
    } else if (
      user === this.admin &&
      data.type === 'pong' &&
      num(data.a) &&
      num(data.b) &&
      num(data.c) &&
      this.pingIds.delete(data.a)
    ) {
      const at = now()
      // Clock alignment filters latency spikes. The ping display should still
      // reflect those round trips, even when they are poor clock samples.
      if (num(at - data.a, 10000)) this.lastPong = { at, rtt: at - data.a }
      this.clock.add(data.a, data.b, data.c, at)
    }
  }
  chat(text: string) {
    const body = clean(text).slice(0, 600)
    if (!body || this.closed) return false
    if (this.limited(this.me, 6, 5000)) {
      this.event('Please wait a few seconds between messages.')
      return false
    }
    this.typing(false)
    this.msg({ type: 'chat', id: token(), text: body })
    this.ui.chat({
      name: this.opts.name,
      host: this.host,
      mine: true,
      text: body,
      time: new Date(),
    })
    return true
  }
  setViewerControl(on: boolean) {
    if (!this.host || this.closed) return
    this.grant = on ? token() : undefined
    this.send()
  }
  private command(op: 'pause' | 'resume' | 'seek', t = 0) {
    const s = this.state
    if (!this.host && this.canControl && s?.control)
      this.msg(
        {
          type: 'transport',
          op,
          t,
          control: s.control,
          session: s.session,
          media: s.media,
          gen: s.gen,
          seq: s.seq,
        },
        this.admin,
      )
  }
  react(emoji: string) {
    if (this.closed || !reactions.includes(emoji) || this.limited('react' + this.me, 5, 3000))
      return
    this.msg({ type: 'reaction', emoji })
    this.ui.reaction?.(emoji, this.opts.name)
  }
  typing(on: boolean) {
    if (
      this.closed ||
      !this.me ||
      (!on && !this.typingAt) ||
      (on && this.typingAt && now() - this.typingAt < 1100)
    )
      return
    this.typingAt = on ? now() : 0
    this.msg({ type: 'typing', on })
  }
  private resetClock() {
    this.clock.samples = []
    this.pingIds.clear()
    this.lastPong = undefined
  }
  private ping() {
    this.lastPing = now()
    this.pingIds.add(this.lastPing)
    if (this.pingIds.size > 12) this.pingIds.delete(this.pingIds.values().next().value!)
    this.msg({ type: 'ping', a: this.lastPing }, this.admin)
  }
  private ask() {
    this.lastRequest = now()
    this.msg({ type: 'ask' }, this.admin)
  }
  refresh() {
    if (this.host) {
      this.send()
      return
    }
    this.resetClock()
    this.ping()
    this.ask()
    this.follow()
  }
  private lost() {
    if (this.failedAt) return
    this.failedAt = now()
    this.voice.talk(false)
    this.reconnectAt = now() + 3000
    this.video.pause()
    this.transfer.clear()
    this.reader?.close()
    this.reader = undefined
    this.resetClock()
    this.event('Host disconnected. Trying to reconnect…')
  }
  private async reconnect() {
    this.reconnecting = true
    const listen = this.voice.joined
    this.reconnectAt = now() + Math.min(9000, 4000 * 2 ** this.reconnectAttempts++)
    try {
      this.voice.close()
      this.preflight.close()
      this.transfer.clear()
      await this.room.leave()
      if (this.closed) return
      this.people.clear()
      this.limits.clear()
      await this.connect()
      if (this.closed) return
      if (listen) this.voice.join()
      this.refresh()
    } catch {
      this.network = 'Reconnecting to the room…'
    } finally {
      this.reconnecting = false
    }
  }
  get offline() {
    return this.failedAt ? Math.max(0, Math.ceil((GRACE - now() + this.failedAt) / 1000)) : 0
  }
  get timedOut() {
    return !this.host && !this.received && now() - this.started > 17000
  }
  get active() {
    return !!this.media
  }
  get position() {
    return this.pendingStart ?? this.video.currentTime
  }
  private accept(s: Snapshot) {
    if (s.mode === 'ended') {
      this.ui.end('The host ended the room.')
      return
    }
    const changed = s.gen !== this.state?.gen || this.failedAt > 0
    const paused = s.mode === 'paused' && this.state?.mode !== 'paused'
    if (this.failedAt) this.event('Host reconnected')
    this.failedAt = 0
    this.reconnectAttempts = 0
    this.state = s
    this.received = now()
    this.network = ''
    this.mode = s.mode
    this.media = s.media
    this.captions.follow(s.media)
    this.gen = s.gen
    if (changed) {
      this.reader?.close()
      this.reader = undefined
      this.transfer.clear()
      this.follower.reset()
      this.lastLead = 0
      this.lagSince = 0
      this.readyAt = 0
      this.error = ''
      this.generationError = false
      this.info = s.info ?? undefined
      this.generationStart = now()
      this.retryUntil = 0
      this.retriesAtLastSample = this.transfer.retries
      this.lastHealth = 0
      this.subtitleSeq = 0
      this.captions.remote = []
      if (this.media) this.preflight.cancel()
    }
    // The first encoded fragment confirms the encoder's actual AVC level.
    // Don't reject the requested profile before the bytes are available.
    if (s.info && s.last && !this.reader && !this.generationError) {
      this.info = s.info
      try {
        this.reader = new Reader(this.video, s.info, (m) => this.fail(m))
      } catch (e) {
        this.fail(e instanceof Error ? e.message : conversion)
      }
    }
    if (this.info && s.info?.adaptive) this.info.mbps = s.info.mbps
    this.follow(paused)
  }
  private follow(force = false) {
    const s = this.state
    if (this.host || !s || this.failedAt || !s.info || !this.reader || this.generationError) return
    const hostNow = this.clock.samples.length
      ? now() + this.clock.best.delta
      : s.at + now() - this.received
    const t = (this.target = project(s, hostNow))
    this.transfer.state(s, t, now() - this.received)
    this.transfer.pump()
    void this.reader.feed(
      t,
      this.transfer.metas,
      (m) => this.transfer.read(m),
      (m) => this.transfer.appended(m),
    )
    const playing = s.mode === 'playing' || (s.mode === 'scheduled' && hostNow >= s.go)
    const plan = bufferPlan(this.clock.best.rtt, this.handheld, this.follower.stressed)
    // The host limits the shared window; a guest can only request a preset.
    if (plan.lead !== this.lastLead) {
      this.lastLead = plan.lead
      this.msg({ type: 'lead', media: s.media, gen: s.gen, seconds: plan.lead }, this.admin)
    }
    this.startGoal = Math.min(plan.start, this.reader.appendLimit)
    this.follower.align(t, playing, s.rate, this.startGoal, force)
    const buffer = bufferAt(this.video, t)
    if (
      s.info.adaptive &&
      (playing || s.mode === 'preparing') &&
      !this.follower.blocked &&
      now() - this.lastHealth > 1800 &&
      now() - this.generationStart > 1750
    ) {
      this.lastHealth = now()
      this.msg(
        {
          type: 'health',
          media: s.media,
          gen: s.gen,
          buffer,
          download: this.down,
          stalled: playing && (this.follower.buffering || this.video.readyState < 3),
        },
        this.admin,
      )
    }
    if (
      s.mode === 'preparing' &&
      now() - this.readyAt > 400 &&
      buffer > 0 &&
      buffer >= Math.min(this.startGoal - 0.08, s.info.duration - t - 0.1)
    ) {
      this.readyAt = now()
      this.msg({ type: 'ready', gen: s.gen, media: s.media }, this.admin)
    }
    const playable =
      playing && !this.video.paused
        ? Math.max(buffer, bufferAt(this.video, this.video.currentTime))
        : buffer
    if (playable < 0.05 && now() - this.lastRequest > 2000) this.ask()
    if (playable < 0.05 && !this.lagSince) this.lagSince = now()
    if (playable >= 0.05 || s.mode === 'finished') this.lagSince = 0
    const grace = s.info.adaptive && this.down > 0 ? 35000 : 18000
    if (this.lagSince && now() - Math.max(this.lagSince, this.generationStart) > grace)
      this.fail('No playable data arrived. Rejoin or ask the host to try a lower bitrate.')
  }
  sync() {
    this.follow(true)
    this.ask()
  }
  private send() {
    if (!this.host || !this.transfer || this.closed) return
    const t = (this.target = this.media ? this.position : 0)
    const first =
      [...this.transfer.metas.values()].find((m) => m.n && m.end > t - 8)?.n ?? this.last
    const seeds = [...this.people]
      .filter(([u, p]) => u !== this.me && p.assist)
      .map(([u]) => u)
      .sort()
    const s: Snapshot = {
      v: 1,
      ...(this.grant ? { control: this.grant } : {}),
      ...(this.heldAt ? { holding: true } : {}),
      session: this.session,
      media: this.media,
      seq: ++this.seq,
      gen: this.gen,
      mode: this.mode,
      t,
      at: now(),
      go: this.go,
      rate: this.video.playbackRate,
      info: this.media ? this.streamInfo! : null,
      seeds,
      first,
      last: this.last,
    }
    this.state = s
    this.lastSend = now()
    this.transfer.state(s, t, 0)
    skip(this.timeline.send(s))
  }
  shareSubtitles(target?: string) {
    if (!this.host || !this.active || this.closed) return
    const tracks = this.captions.window(this.position)
    const key = JSON.stringify([this.gen, tracks])
    if (!target && key === this.subtitleKey && now() - this.subtitleAt < 4500) return
    if (!target) {
      this.subtitleKey = key
      this.subtitleAt = now()
    }
    if (tracks.length || this.subtitleSeq)
      skip(
        this.subtitleWire.send(
          { tracks, gen: this.gen, media: this.media, seq: ++this.subtitleSeq },
          { target },
        ),
      )
  }
  changeAudio(index: number) {
    if (
      !this.host ||
      this.loading ||
      !this.sourceFile ||
      index === this.selectedAudio ||
      !this.audioChoices.some((x) => x.index === index && x.supported)
    )
      return
    this.select(this.sourceFile, index)
  }
  select(file: VideoSource, selected?: number) {
    if (!this.host || this.closed) return
    const switching = selected !== undefined && file === this.sourceFile
    const restore = switching
      ? {
          position: this.position,
          active: this.active,
          playing: this.active && !['paused', 'finished'].includes(this.mode),
        }
      : undefined
    const quality = this.quality,
      smart = this.smart
    this.stop(switching)
    if (restore) {
      this.restore = restore
      this.quality = quality
      this.smart = smart
    }
    this.sourceFile = file
    this.loading = true
    this.loadingSince = now()
    this.error = ''
    const w = (this.worker = new Worker(new URL('./media.worker.ts', import.meta.url), {
      type: 'module',
    }))
    w.onerror = () => {
      if (this.worker === w) this.fail('Unable to package this video. ' + conversion)
    }
    w.onmessage = ({
      data,
    }: {
      data: {
        error?: string
        actionable?: boolean
        dolby?: 'ac3' | 'eac3'
        choices?: AudioChoice[]
        selected?: number
        subtitles?: { id: string; label: string }[]
        cues?: CaptionBlock[]
        info?: Info
        p?: Piece
        preview?: Piece
        generation?: number
        idle?: number
      }
    }) => {
      if (w !== this.worker) return
      if (data.error) {
        this.fail(data.actionable ? data.error : data.error + ' ' + conversion)
        return
      }
      if (data.info && data.p) {
        try {
          compatible(data.info)
        } catch (e) {
          this.fail(e instanceof Error ? e.message : conversion)
          return
        }
        this.info = data.info
        this.audioChoices = data.choices ?? []
        this.selectedAudio = data.selected
        this.captions.embedded = (data.subtitles ?? []).map((x) => ({ ...x, cues: [] }))
        this.dolby = data.dolby
        this.preflight.preview(streamProfile(this.info, this.quality))
        const current = data.info
        // A positive MSE probe only says the container and codecs are accepted.
        // Ask the device about this particular resolution and decode rate too.
        if (navigator.mediaCapabilities?.decodingInfo && current.fps > 0) {
          void navigator.mediaCapabilities
            .decodingInfo({
              type: 'media-source',
              video: {
                contentType: current.mime.replace(/, [^"]+/, ''),
                width: current.width,
                height: current.height,
                framerate: current.fps,
                bitrate: Math.ceil(current.mbps * 1e6),
              },
            })
            .then((result) => {
              if (this.info === current && (!result.supported || !result.smooth))
                this.notice =
                  'This device may struggle to decode this video. Consider a lower resolution.'
            })
            .catch(ignore)
        }
        this.init = data.p
        if (data.preview) {
          this.preview = data.preview
          this.openLocal(0)
        } else if (file instanceof File) {
          this.objectUrl = URL.createObjectURL(file)
          this.video.src = this.objectUrl
          this.loading = false
        } else this.fail('Could not preview this remote video.')
        this.ui.redraw()
      } else if (data.generation === this.gen && data.p && !this.media && this.reader) {
        this.preview = data.p
      } else if (data.generation === this.localGen && data.p && this.media) {
        if (this.encoder) {
          // Original fragments go exclusively to the host's local player.
          if (this.reader) this.localParts.set(data.p.meta.n, data.p)
        } else this.publish(data.p)
      }
      if (
        data.cues &&
        (data.info || data.generation === this.gen || data.generation === this.localGen)
      ) {
        this.captions.insert(data.cues, this.position)
        this.shareSubtitles()
      }
    }
    this.detach = startWorker(w, file, { audioCodecs: supportedAudio(), selected })
    this.ui.redraw()
  }
  private publish(p: Piece) {
    const m = p.meta
    this.last = m.n
    this.send()
    if (!this.transfer.add(p) && m.end > this.target)
      this.fail('This video exceeds the active buffer limit. ' + conversion)
    else if (m.end < this.target + this.lead) this.fill()
  }
  setQuality(choice: Quality) {
    if (!this.host || !this.info || this.loading || this.closed) return
    this.quality = choice
    if (choice.mode === 'original') this.smart = false
    this.preflight.preview(streamProfile(this.info, choice))
    this.notice = ''
    if (this.active) {
      const t = this.position
      const playing = this.mode !== 'paused' && this.mode !== 'finished'
      this.mode = 'paused'
      this.video.pause()
      this.reset(playing, t, false)
    }
    this.ui.redraw()
  }
  setSmart(value: boolean) {
    if (!this.host || !this.info) return
    this.smart = value
    this.setQuality(
      value && this.quality.mode === 'original'
        ? quality('auto')
        : !value && this.quality.mode === 'auto'
          ? quality('720')
          : this.quality,
    )
  }
  private cancelEncoding() {
    this.encoder?.close()
    this.encoder = undefined
    this.localParts.clear()
    this.encodingHold = false
  }
  private openEncoder(learned?: AutoRate) {
    this.encoder = new Transcoder(
      this.sourceFile!,
      this.info!,
      this.quality,
      (init, p) => {
        if (init) this.transfer.add(init)
        this.publish(p)
      },
      (reason) => this.encodingFailed(reason),
      learned,
      this.smart,
      this.selectedAudio,
    )
  }
  private encodingFailed(reason: string) {
    const t = this.position
    this.cancelEncoding()
    this.mode = 'idle'
    this.media = ''
    this.gen++
    this.last = 0
    this.go = 0
    this.video.pause()
    this.transfer.clear()
    this.notice = reason
    this.send()
    this.seek(t)
    this.ui.redraw()
  }
  // MKV and remote hosts play the original fragments locally.
  // The private preview never enters Transfer.
  private openLocal(t: number) {
    this.reader?.close()
    this.pendingStart = t
    this.loadingSince = now()
    this.reader = new Reader(this.video, this.info!, (why) => this.fail(why))
  }
  private feedLocal() {
    if (!this.reader || !this.init) return
    const local = this.preview
    if (local && !this.media && this.pendingStart !== undefined) {
      const init = this.init
      void this.reader.feed(
        this.position,
        new Map([
          [0, init.meta],
          [local.meta.n, local.meta],
        ]),
        (m) => (m.n ? local.bytes : init.bytes),
        ignore,
      )
    } else if (this.media && this.encoder) {
      // Keep at most a few seconds of the original for local playback.
      for (const [n, part] of this.localParts) {
        if (n && part.meta.end < this.position - 2) this.localParts.delete(n)
      }
      const local = this.localParts
      void this.reader.feed(
        this.position,
        new Map([...local].map(([n, p]) => [n, p.meta])),
        (m) => local.get(m.n)?.bytes,
        ignore,
      )
    } else if (this.media) {
      void this.reader.feed(
        this.position,
        this.transfer.metas,
        (m) => this.transfer.read(m),
        ignore,
      )
    }
    if (
      this.pendingStart !== undefined &&
      this.video.readyState >= 2 &&
      !this.video.seeking &&
      Math.abs(this.video.currentTime - this.pendingStart) < 0.1
    ) {
      this.pendingStart = undefined
      this.loading = false
    }
  }
  private get lead() {
    // Let Auto see actual delivery during startup before encoding a long
    // queue at a bitrate a slow viewer might never be able to sustain.
    if (this.encoder?.auto && (this.mode === 'preparing' || this.people.size === 1)) return 8
    // Keep the existing repair allowance and room for one unusually large
    // fragment. The hard byte check in fill also handles bitrate peaks.
    const requested = Math.max(15, ...this.requestedLead.values())
    const rate = this.streamInfo?.mbps ?? 0
    const capacity = rate > 0 ? Math.floor(((MAX_CACHE - MAX_FRAGMENT) * 8) / (rate * 1e6)) - 8 : 24
    return Math.min(requested, Math.max(10, capacity))
  }
  private fill() {
    if (!this.worker || !this.media) return
    this.lastFill = now()
    if (this.encoder && this.reader) {
      const parts = [...this.localParts.values()]
      if (
        (parts.at(-1)?.meta.end ?? 0) < this.position + 4 &&
        parts.reduce((sum, p) => sum + p.meta.size, 0) < MAX_CACHE - MAX_FRAGMENT
      )
        this.worker.postMessage({ t: this.position, generation: this.localGen, lead: 4 })
    }
    if (this.transfer.size > MAX_CACHE - MAX_FRAGMENT) return
    const last = this.transfer.metas.get(this.last)
    if (
      this.last &&
      last &&
      this.info &&
      (last.end >= this.info.duration || last.end >= this.position + this.lead)
    )
      return
    if (this.encoder) {
      this.encoder.request(this.position)
      return
    }
    this.worker.postMessage({
      t: this.position,
      generation: this.gen,
      lead: this.lead,
    })
  }
  private reset(playing: boolean, t = this.position, keepRate = true) {
    this.heldAt = 0
    for (const person of this.people.values()) person.stalledAt = undefined
    this.preflight.cancel()
    this.gen++
    this.localGen = this.gen
    const learned = keepRate ? this.encoder?.auto : undefined
    this.cancelEncoding()
    this.transfer.clear()
    this.preview = undefined
    if (this.reader) this.openLocal(t)
    this.last = 0
    this.go = 0
    this.preparing = now()
    this.ready.clear()
    this.requestedLead.clear()
    this.mode = playing ? 'preparing' : 'paused'
    if (this.quality.mode !== 'original') {
      this.openEncoder(learned)
      if (this.reader) this.localParts.set(0, this.init!)
    }
    this.send()
    if (!this.encoder) this.transfer.add(this.init!)
    this.fill()
  }
  toggle() {
    if (!this.host) {
      if (this.mode !== 'finished') this.command(this.mode === 'paused' ? 'resume' : 'pause')
      return
    }
    if (!this.info || !this.init || this.loading) return
    this.heldAt = 0
    if (['playing', 'scheduled', 'preparing', 'buffering'].includes(this.mode)) {
      this.mode = 'paused'
      this.encodingHold = false
      this.video.pause()
      // The last painted playback frame can lead currentTime by a frame.
      // Use the same accurate presentation-time seek as the other players.
      const position = this.video.currentTime
      if (!this.video.seeking && this.video.readyState >= 2) this.video.currentTime = position
      this.go = 0
      this.send()
    } else if (!this.media || this.mode === 'finished') {
      this.notice = ''
      const start = this.mode === 'finished' ? 0 : this.position
      if (this.mode === 'finished' && !this.reader) this.video.currentTime = 0
      this.media = token()
      this.reset(true, start)
    } else {
      this.mode = 'preparing'
      this.preparing = now()
      this.ready.clear()
      this.send()
    }
  }
  seek(t: number) {
    if (!this.host) {
      if (this.info && Number.isFinite(t))
        this.command('seek', Math.max(0, Math.min(t, this.info.duration)))
      return
    }
    if (!this.host || !this.info || !Number.isFinite(t)) return
    const playing = ['playing', 'buffering', 'scheduled', 'preparing'].includes(this.mode)
    this.video.pause()
    const position = Math.max(0, Math.min(t, this.info.duration - 0.04))
    if (!this.reader) this.video.currentTime = position
    if (this.media) this.reset(playing, position)
    else if (this.reader) {
      this.preview = undefined
      this.openLocal(position)
      this.worker?.postMessage({ t: position, generation: ++this.gen, lead: 2 })
    }
  }
  private broadcast() {
    const time = now()
    this.feedLocal()
    if (this.restore && !this.loading && this.pendingStart === undefined && this.info) {
      const restore = this.restore
      this.restore = undefined
      if (restore.active) {
        this.media = token()
        this.reset(restore.playing, restore.position)
      } else this.seek(restore.position)
    }
    if ((this.loading || this.pendingStart !== undefined) && time - this.loadingSince > 20000) {
      this.fail(
        this.remote
          ? 'Remote video timed out. Check the link or choose a local copy.'
          : 'Video preparation timed out. ' + conversion,
      )
      return
    }
    if (time - this.lastSend >= 960) this.send()
    if (!this.media) return
    if (this.heldAt) {
      const refilling = [...this.people.values()].some((p) => {
        const r = recentReport(p.report, time)
        return r?.buffer !== undefined && r.buffer < 4
      })
      if (
        !this.pauseOnStall ||
        time - this.heldAt > 12000 ||
        (!refilling && time - this.heldAt > 1500)
      )
        this.toggle()
    } else if (
      this.pauseOnStall &&
      this.mode === 'playing' &&
      time - this.lastHold > 30000 &&
      this.info &&
      this.position + 5 < this.info.duration &&
      [...this.people.values()].some(
        (p) => p.stalledAt && time - p.stalledAt >= 4000 && p.report && time - p.report.at < 4500,
      )
    ) {
      this.heldAt = this.lastHold = time
      this.mode = 'paused'
      this.video.pause()
      this.send()
    }
    this.target = this.position
    if (this.state) this.transfer.state(this.state, this.target, 0)
    if (time - this.lastFill > 420) this.fill()
    this.transfer.pump()
    const until = this.transfer.metas.get(this.last)?.end ?? 0
    const complete = until >= (this.info?.duration ?? Infinity) - 0.001
    // Hold the room clock if the device cannot encode fast enough, rather
    // than letting guests chase frames the host hasn't produced yet.
    if (
      this.encoder &&
      this.last > 1 &&
      this.mode === 'playing' &&
      !complete &&
      until - this.position < 0.5
    ) {
      this.encodingHold = true
      this.mode = 'preparing'
      this.preparing = time
      this.ready.clear()
      this.video.pause()
      this.notice = 'Encoder is catching up. Try a smaller resolution if this repeats.'
      this.send()
    }
    if (this.mode !== 'paused' && time - this.lastIndex >= 5000) {
      this.lastIndex = time
      this.transfer.announce()
    }
    if (this.mode === 'preparing') {
      const waited = time - this.preparing
      // A touch viewer needs three two-second fragments. UHD encoding can
      // take most of that time, so allow a longer initial wait until someone is ready.
      const extendedStart = this.encoder?.auto || this.quality.height === 2160
      const guestWait = extendedStart && !this.ready.size ? 8500 : 4200
      if (
        this.last &&
        (!this.encoder ||
          complete ||
          until - this.position >= Math.min(4, this.info!.duration - this.position - 0.1)) &&
        this.pendingStart === undefined &&
        !this.video.seeking &&
        ((this.ready.size >= this.people.size - 1 && waited > 180) || waited > guestWait)
      ) {
        this.go = time + (this.people.size > 1 ? 480 : 120)
        this.mode = 'scheduled'
        if (this.encodingHold) {
          this.encodingHold = false
          this.notice = ''
        }
        this.send()
      } else if (waited > 15000) {
        if (this.encoder)
          this.encodingFailed('Encoding timed out. Choose a smaller preset or Original.')
        else this.fail('Video preparation timed out. ' + conversion)
      }
    }
    if (this.mode === 'scheduled' && time >= this.go && !this.joining) {
      this.joining = true
      this.video
        .play()
        .catch(() => {
          if (this.mode === 'scheduled') {
            this.mode = 'paused'
            this.send()
            this.notice = 'Press Play to allow playback.'
          }
        })
        .finally(() => {
          this.joining = false
        })
    }
  }
  private tick() {
    if (this.closed) return
    const time = now()
    if (this.host) {
      this.broadcast()
      return
    }
    if (this.received && time - this.received > STALE) this.lost()
    if (this.failedAt && time - this.failedAt > GRACE) {
      this.ui.end('The host disconnected. Ask for a new invite.')
      return
    }
    if (this.reconnecting) return
    if (
      this.failedAt &&
      time >= this.reconnectAt &&
      navigator.onLine &&
      !this.room.getUsers()[this.admin]
    ) {
      void this.reconnect()
      return
    }
    if (Math.abs(Date.now() - this.lastWall - (time - this.lastClock)) > 1500 && this.lastClock)
      this.refresh()
    this.lastClock = time
    this.lastWall = Date.now()
    if (time - this.lastPing > (this.clock.samples.length < 5 ? 350 : 4000)) this.ping()
    if (
      (!this.received || this.failedAt) &&
      time - this.lastRequest > Math.min(5000, 1000 + (time - this.started) / 5)
    )
      this.ask()
    this.follow()
  }
  get connection() {
    const at = now()
    const viewers = this.people.size - Number(this.people.has(this.admin))
    const connected = this.host ? viewers > 0 : !!this.received
    const reconnecting = !!this.offline || this.peerInterrupted
    let rtt = this.peerRtt
    if (this.host) {
      // Match the viewer rows when available. WebRTC stats also work with
      // older clients and while waiting for the first report.
      let slowest: number | null = null
      let measured = 0
      for (const person of this.people.values()) {
        const ping = recentReport(person.report, at)?.ping
        if (ping == null) continue
        measured++
        slowest = Math.max(slowest ?? 0, ping)
      }
      if (slowest !== null) rtt = measured < viewers ? Math.max(slowest, rtt ?? 0) : slowest
    } else if (this.lastPong && at - this.lastPong.at < 10000) rtt = this.lastPong.rtt
    const ping = connected && !reconnecting && num(rtt, 60000) ? Math.round(rtt) : null
    const playing =
      !this.host &&
      this.mode === 'playing' &&
      !this.follower.blocked &&
      !this.error &&
      !this.video.seeking &&
      this.target + 3 < (this.info?.duration ?? 0)
    const health = connectionHealth({
      host: this.host,
      viewers,
      connected,
      timedOut: this.timedOut,
      reconnecting,
      rtt: ping,
      stalled: playing && this.follower.buffering && this.follower.stressed,
      lowBuffer: playing && this.lowBuffer,
      retrying: playing && at < this.retryUntil,
    })
    const buffer =
      !this.host && this.active && !this.offline && !this.error
        ? Math.min(
            120,
            Math.round(
              bufferAt(this.video, this.follower.buffering ? this.target : this.video.currentTime) *
                10,
            ) / 10,
          )
        : undefined
    return {
      ...health,
      ping,
      buffer,
      stalled: playing && this.follower.buffering && this.follower.stressed,
    }
  }
  private shareConnection() {
    if (this.people.size < 2) return
    const { label, ping, buffer, stalled } = this.connection
    const at = now()
    if (
      this.shared?.label === label &&
      this.shared.ping === ping &&
      this.shared.buffer === buffer &&
      this.shared.stalled === stalled &&
      at - this.shared.at < 4000
    )
      return
    this.shared = { label, ping, at, buffer, stalled }
    this.msg({
      type: 'connection',
      label,
      ping,
      ...(buffer !== undefined ? { buffer, stalled, media: this.media, gen: this.gen } : {}),
    })
  }
  private metrics() {
    if (this.closed || this.reconnecting) return
    this.preflight.tick()
    if (this.host && this.active) this.shareSubtitles()
    const x = this.transfer,
      sample = this.measure
    const factor = 0.008 / Math.max(1, now() - sample.at)
    this.up = (x.upload - sample.up) * factor
    this.down = (x.raw - sample.down) * factor
    this.measure = { at: now(), up: x.upload, down: x.raw }
    if (x.retries - this.retriesAtLastSample >= 3) this.retryUntil = now() + 6000
    this.retriesAtLastSample = x.retries
    const offline =
      'Signaling is offline. Check your internet connection or retry on a different network.'
    if (
      now() - this.started > 8500 &&
      !Object.values(getRelaySockets()).some((socket) => socket.readyState === 1)
    )
      this.network = offline
    else if (this.network === offline) this.network = ''
    const links = Object.values(this.room.getPeers()).flatMap((p) =>
      p.connection && (this.host || p.userId === this.admin) ? [p.connection] : [],
    )
    this.peerInterrupted = links.some(
      (c) => c.connectionState === 'disconnected' || c.connectionState === 'failed',
    )
    void this.measureLinks(links, this.measure.at)
    this.ui.redraw()
    this.shareConnection()
  }
  private async measureLinks(links: RTCPeerConnection[], sample: number) {
    // Inspect only local WebRTC stats. The host summarizes its viewer links;
    // a viewer measures the host link, independent of other forwarding peers.
    const reports = await Promise.all(
      links.map(async (connection) => {
        const stats = await connection.getStats().catch(() => undefined)
        if (!stats) return
        let pair
        stats.forEach((report) => {
          if (report.type === 'transport' && report.selectedCandidatePairId)
            pair = stats.get(report.selectedCandidatePairId)
        })
        if (!pair) return
        const selected: RTCIceCandidatePairStats = pair
        const relay = [
          stats.get(selected.localCandidateId),
          stats.get(selected.remoteCandidateId),
        ].some((c) => c?.candidateType === 'relay')
        return { path: relay ? 'TURN' : 'Direct', rtt: selected.currentRoundTripTime }
      }),
    )
    if (this.closed || sample !== this.measure.at) return
    this.path = reports[0]?.path ?? '—'
    const delays = reports.flatMap((r) => (num(r?.rtt) ? [r.rtt * 1000] : []))
    this.peerRtt = delays.length ? Math.max(...delays) : null
  }
  private fail(why: string) {
    if (this.closed) return
    if (this.host) this.stop()
    else {
      this.generationError = true
      this.reader?.close()
      this.reader = undefined
      this.transfer.clear()
    }
    this.error = why
    this.ui.redraw()
  }
  stop(keepFile = false) {
    this.preflight?.cancel()
    this.preflight?.preview()
    this.heldAt = 0
    this.smart = false
    this.cancelEncoding()
    this.detach?.()
    this.detach = undefined
    if (!keepFile && this.sourceFile && !(this.sourceFile instanceof File)) this.sourceFile.close()
    this.captions.reset(keepFile)
    this.subtitleSeq = 0
    this.subtitleKey = ''
    this.restore = undefined
    this.audioChoices = []
    this.selectedAudio = undefined
    this.sourceFile = undefined
    this.dolby = undefined
    this.quality = original
    this.requestedLead.clear()
    this.media = ''
    this.mode = 'idle'
    this.gen++
    this.last = 0
    this.go = 0
    this.loading = false
    this.info = undefined
    this.init = undefined
    this.preview = undefined
    this.pendingStart = undefined
    this.reader?.close()
    this.reader = undefined
    this.error = ''
    this.notice = ''
    this.worker?.terminate()
    this.worker = undefined
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl)
    this.objectUrl = ''
    this.transfer.clear()
    this.send()
    this.ui.redraw()
  }
  close() {
    if (this.closed) return
    if (this.host && this.me) {
      this.stop()
      this.mode = 'ended'
      this.send()
    }
    this.voice?.close()
    this.preflight?.close()
    this.closed = true
    this.events.abort()
    this.timers.forEach(clearInterval)
    this.reader?.close()
    this.transfer?.clear()
    this.people.clear()
    this.seen.clear()
    this.limits.clear()
    if (this.room) window.setTimeout(() => skip(this.room.leave()), this.host ? 180 : 0)
  }
}
