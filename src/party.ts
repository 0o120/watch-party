import {
  createUserIdentity,
  joinRoom,
  roles,
  getRelaySockets,
  type Room,
  type RolesPluginApi,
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
  readInvite,
  validUser,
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
import { PersonalPlayback, rewindSteps, type HistorySeconds } from './replay'
import { Transfer } from './transfer'
import { original, quality, streamProfile, type AutoRate, type Quality } from './quality'
import { Transcoder } from './transcoder'
import { startWorker, type VideoSource } from './media-source'
import { connectionHealth, readReport, recentReport, type Report } from './diagnostics'
import { Preflight } from './preflight'
import { Voice } from './voice'
import { Captions, type CaptionBlock } from './captions'
import type { AudioChoice } from './matroska'
import {
  AccessList,
  isBuffer,
  isSize,
  makePoll,
  validAvatar,
  validPoll,
  sizes,
  type Access,
  type Chapter,
  type Poll,
  type Size,
} from './room-options'

const now = () => performance.now()
const ignore = () => {}
export const reactions = ['❤️', '😂', '👏', '😮', '🔥', '🍿', '😢', '👍']
export type Person = {
  avatar?: number
  name: string
  assist: boolean
  joinedAt: number
  report?: Report
  typingUntil?: number
  stalledAt?: number
}
export type Line = {
  name?: string
  avatar?: number
  host?: boolean
  mine?: boolean
  text: string
  time: Date
}
type Callbacks = {
  chat: (line: Line) => void
  redraw: () => void
  end: (reason: string) => void
  reaction?: (emoji: string, who: string) => void
  finished?: () => void
  invite?: (invite: Invite) => void
}
export type Options = {
  name: string
  avatar?: number
  invite?: Invite
  assist: boolean
  turn?: TurnServerConfig
}
const skip = (task: Promise<void>) => void task.catch(ignore)

export class Party {
  readonly host: boolean
  private room!: Room & RolesPluginApi
  readonly people = new Map<string, Person>()
  readonly clock = new Clock()
  readonly follower: Follower
  readonly replay: PersonalPlayback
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
  readonly access = new AccessList()
  private admitted = new Set<string>()
  private connected = new Set<string>()
  private blocked = new Set<string>()
  private epoch = 0
  rotating = false
  private until = 0
  private resumeBreak = false
  private lowerVolume = false
  get locked() {
    return this.host ? this.access.locked : !!this.state?.locked
  }
  get cohost() {
    return !this.host && !!this.state?.moderators?.includes(this.me)
  }
  get manages() {
    return this.host || this.cohost
  }
  get ducking() {
    return this.host ? this.lowerVolume : !!this.state?.duck
  }
  get breakSeconds() {
    const end = this.host ? this.until : this.state?.breakUntil
    const time = this.host
      ? now()
      : this.clock.samples.length
        ? now() + this.clock.best.delta
        : (this.state?.at ?? 0) + now() - this.received
    return end ? Math.max(0, Math.ceil((end - time) / 1000)) : 0
  }
  poll?: Poll
  private ballots = new Map<string, number>()
  chapters: Chapter[] = []
  private chapterWire!: MessageAction<JsonValue>
  bufferChoice = 0
  readonly extra = new Set<Size>()
  private chosen = new Map<string, Size>()
  private pipes = new Map<string, Transfer>()
  private streams = new Map<Size, { encoder: Transcoder; last: number; at: number }>()
  readonly history: { up: number; down: number; ping: number | null; buffer: number | null }[] = []
  get primaryLabel() {
    if (!this.host) return this.state?.primary ?? 'Host quality'
    const q = this.quality
    return q.mode === 'original'
      ? 'Original'
      : q.mode === 'auto'
        ? 'Auto'
        : q.mode === 'custom'
          ? 'Custom ' + q.height + 'p'
          : q.mode + 'p'
  }
  get uploaded() {
    return [...this.pipes.values()].reduce((sum, p) => sum + p.upload, 0)
  }
  get cached() {
    return this.host
      ? [...this.pipes.values()].reduce((sum, p) => sum + p.cached, 0)
      : this.transfer.cached
  }
  qualityFor(id: string) {
    return this.chosen.get(id)
  }
  get available() {
    return this.host ? [...this.extra] : (this.state?.variants ?? [])
  }
  get performance() {
    return [
      { name: this.primaryLabel, encoder: this.encoder },
      ...[...this.extra].map((size) => ({
        name: size + 'p',
        encoder: this.streams.get(size)?.encoder,
      })),
    ]
  }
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
    return this.host ? this.access.everyone : !!this.state?.control
  }
  get canControl() {
    return (
      this.host ||
      (this.allowsControl &&
        !this.replay.active &&
        this.active &&
        !this.failedAt &&
        !this.generationError)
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
    this.replay = new PersonalPlayback(video)
  }
  private async connect(next?: { invite: Invite; identity: UserIdentity }) {
    const epoch = ++this.epoch
    // The default ephemeral identity is reused within a tab. Give each new
    // room its own host identity, including when the same tab hosts again.
    let invite = next?.invite ?? this.opts.invite
    let identity: UserIdentity | 'none' = next?.identity ?? 'none'
    if (!invite) {
      identity = await createUserIdentity()
      if (this.closed) return
      invite = createInvite(identity.userId)
    }
    this.admin = invite.admin
    this.connected.clear()
    this.admitted.clear()
    this.blocked.clear()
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
      if (epoch !== this.epoch || this.closed) return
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
    this.chapterWire = this.room.makeAction<JsonValue>('wp-chapters', { roles: 'admin' })
    this.chapterWire.onReceive(
      ({ userId, byteLength }) => !this.host && userId === this.admin && byteLength <= 60000,
    )
    this.chapterWire.onMessage((data, { userId, roles }) => {
      if (
        this.host ||
        epoch !== this.epoch ||
        userId !== this.admin ||
        !roles.includes('admin') ||
        !this.info ||
        !record(data) ||
        !this.media ||
        data.media !== this.media ||
        !Array.isArray(data.chapters) ||
        data.chapters.length > 160
      )
        return
      const chapters: Chapter[] = []
      for (const c of data.chapters) {
        if (
          !record(c) ||
          typeof c.title !== 'string' ||
          c.title.length > 80 ||
          !num(c.t, this.info.duration)
        )
          return
        chapters.push({ t: c.t, title: clean(c.title) })
      }
      this.chapters = chapters
    })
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
        this.captions.receive(data.tracks, this.target - this.replay.history.seconds - 5)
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
    this.pipes.clear()
    this.transfer = this.pipe()
    this.people.set(this.me, {
      name: this.opts.name,
      avatar: this.opts.avatar,
      assist: this.opts.assist,
      joinedAt: now(),
    })
    this.timeline.onReceive(
      ({ userId, byteLength }) => !this.host && userId === this.admin && byteLength < 4096,
    )
    this.timeline.onMessage((data, { userId, roles }) => {
      if (
        !this.host &&
        epoch === this.epoch &&
        userId === this.admin &&
        roles.includes('admin') &&
        validState(data) &&
        newer(data, this.state)
      )
        this.accept(data)
    })
    this.control.onReceive(({ byteLength }) => byteLength <= 4096)
    this.control.onMessage((data, { userId }) => {
      if (epoch === this.epoch) this.handle(userId, data)
    })
    this.room.onUserJoin(({ userId }) => {
      if (this.closed || userId === this.me || epoch !== this.epoch) return
      this.connected.add(userId)
      if (this.host) {
        if (this.rotating || !this.access.admit(userId)) {
          this.blocked.add(userId)
          this.msg(
            { type: 'removed', reason: this.access.banned.has(userId) ? 'ban' : 'lock' },
            userId,
          )
          return
        }
        this.admit(userId)
        this.send()
        this.transfer.announce(userId)
      } else if (userId === this.admin) {
        this.admit(userId)
        this.resetClock()
        this.ping()
        this.ask()
      } else if (
        !this.failedAt &&
        (this.state?.members?.includes(userId) || (this.state && !this.state.members))
      )
        this.admit(userId)
    })
    this.room.onUserLeave(({ userId }) => {
      if (epoch !== this.epoch || this.closed) return
      this.connected.delete(userId)
      this.blocked.delete(userId)
      this.forget(userId)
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
    const to = target ?? [...this.admitted]
    if (!this.closed && to.length) skip(this.control.send(data, { target: to }))
  }
  private hello(target?: string) {
    this.msg(
      {
        type: 'hello',
        name: this.opts.name,
        avatar: this.opts.avatar ?? 0,
        assist: this.opts.assist,
      },
      target,
    )
  }
  assist(value: boolean) {
    this.opts.assist = value
    for (const pipe of this.pipes.values()) pipe.setAssist(value)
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
  private admit(id: string) {
    if (id === this.me || this.admitted.has(id) || this.blocked.has(id)) return
    this.admitted.add(id)
    for (const pipe of this.pipes.values()) pipe.join(id)
    this.hello(id)
    if (!this.host && id !== this.admin) this.transfer.advertise()
  }
  private forget(id: string) {
    this.admitted.delete(id)
    const person = this.people.get(id)
    if (person) this.event(person.name + ' left')
    this.people.delete(id)
    this.preflight.leave(id)
    this.voice.remove(id)
    for (const key of [
      '',
      'command',
      'react',
      'typing',
      'voice',
      'all',
      'ask',
      'health',
      'manage',
      'size',
      'vote',
    ])
      this.limits.delete(key + id)
    for (const pipe of this.pipes.values()) pipe.leave(id)
    this.ready.delete(id)
    this.requestedLead.delete(id)
    this.encoder?.auto?.leave(id)
    if (this.chosen.delete(id)) this.trimStreams()
    if (this.host && this.ballots.delete(id)) this.tally()
  }
  setRole(id: string, role: Access) {
    if (!this.host || !this.admitted.has(id)) return
    this.access.set(id, role)
    this.send()
    this.ui.redraw()
  }
  private manage(op: string, options: Record<string, JsonValue> = {}) {
    if (this.cohost && this.state?.control)
      this.msg(
        {
          type: 'manage',
          op,
          ...options,
          control: this.state.control,
          session: this.state.session,
        },
        this.admin,
      )
  }
  setLock(value: boolean) {
    if (!this.host) return this.manage('lock', { value })
    if (value) {
      // Only devices present at lock time may reconnect.
      for (const id of this.access.known) if (!this.admitted.has(id)) this.access.remove(id)
    }
    this.access.locked = value
    this.send()
    this.ui.redraw()
  }
  setDucking(value: boolean) {
    if (!this.host) return
    this.lowerVolume = value
    this.send()
  }
  removeUser(id: string, ban = false) {
    if (!this.host) {
      if (!ban) this.manage('kick', { id })
      return
    }
    const person = this.people.get(id)
    if (!person || id === this.me || this.rotating) return
    this.blocked.add(id)
    this.access.remove(id, ban ? person.name : undefined)
    this.msg({ type: 'removed', reason: ban ? 'ban' : 'kick' }, id)
    this.forget(id)
    this.send()
    if (ban) void this.regenerate(id)
    this.ui.redraw()
  }
  unban(id: string) {
    if (this.host && this.access.banned.delete(id)) skip(this.room.unban(id))
  }
  async regenerate(removed?: string) {
    if (!this.host || this.rotating || this.closed) return
    this.rotating = true
    try {
      const identity = await createUserIdentity()
      const invite = createInvite(identity.userId)
      if (this.closed) return
      if (removed) {
        // Admission and media access have already been revoked. Give a
        // cooperative client time to receive the reason and leave before
        // the transport closes. Never let a nonresponsive guest stall us.
        const deadline = now() + 900
        while (this.connected.has(removed) && now() < deadline && !this.closed)
          await new Promise((resolve) => window.setTimeout(resolve, 40))
        if (this.closed) return
        if (this.access.banned.has(removed)) skip(this.room.ban(removed))
      }
      const recipients = [...this.admitted]
      if (recipients.length) {
        await Promise.race([
          this.control
            .send({ type: 'move', fragment: invite.admin + invite.key }, { target: recipients })
            .catch(ignore),
          new Promise((resolve) => window.setTimeout(resolve, 1600)),
        ])
        await new Promise((resolve) => window.setTimeout(resolve, 250))
      }
      await this.move(invite, identity)
      this.event('New invite created. Previous links have expired.')
    } catch {
      this.network = 'Could not replace the invite. Retry or end the room.'
    } finally {
      this.rotating = false
      this.ui.redraw()
    }
  }
  private async move(invite: Invite, identity?: UserIdentity) {
    if (this.closed) return
    const listen = this.voice.joined
    const position = this.position
    const playing = this.active && !['paused', 'finished'].includes(this.mode)
    const previous = this.me
    this.reconnecting = true
    this.epoch++
    if (this.host && this.active) {
      this.mode = 'paused'
      this.video.pause()
      this.cancelEncoding()
    }
    if (!this.host) {
      this.opts.invite = invite
      this.ui.invite?.(invite)
      this.lost()
      this.state = undefined
      this.admin = invite.admin
    }
    this.voice.close()
    this.preflight.close()
    for (const pipe of this.pipes.values()) pipe.clear()
    this.chosen.clear()
    this.people.clear()
    this.limits.clear()
    this.admitted.clear()
    this.connected.clear()
    try {
      await this.room.leave()
      if (this.closed) return
      if (this.host) this.rotating = false
      await this.connect(identity ? { identity, invite } : undefined)
      if (this.closed) return
      this.reconnecting = false
      if (listen) this.voice.join()
      if (this.host) {
        const vote = this.ballots.get(previous)
        if (vote !== undefined) {
          this.ballots.delete(previous)
          this.ballots.set(this.me, vote)
        }
        if (this.info) this.preflight.preview(streamProfile(this.info, this.quality))
        if (this.active) this.reset(playing, position)
        else this.send()
      } else this.refresh()
    } finally {
      this.reconnecting = false
    }
  }
  takeBreak(seconds: number) {
    if (!this.host) return this.manage('break', { seconds })
    if (!this.active || !integer(seconds, 3600)) return
    if (!seconds) {
      this.until = 0
      if (this.resumeBreak && this.mode === 'paused') this.toggle()
      else this.send()
      this.resumeBreak = false
    } else {
      const playing = this.mode !== 'paused' && this.mode !== 'finished'
      if (playing) this.toggle()
      this.resumeBreak = playing || this.resumeBreak
      this.until = now() + seconds * 1000
      this.send()
    }
  }
  startPoll(question: string, choices: string[]) {
    const poll = makePoll(question, choices)
    if (!poll || !this.manages) return false
    if (!this.host) this.manage('poll', { question: poll.question, choices: poll.choices })
    else {
      this.poll = poll
      this.ballots.clear()
      this.tally()
    }
    return true
  }
  vote(index: number) {
    if (!this.poll || this.poll.closed || !integer(index, this.poll.choices.length - 1)) return
    if (!this.host) this.msg({ type: 'vote', id: this.poll.id, index }, this.admin)
    else {
      this.ballots.set(this.me, index)
      this.tally()
    }
  }
  endPoll(clear = false) {
    if (!this.host) return this.manage(clear ? 'clear' : 'endPoll')
    if (!this.poll) return
    if (clear) {
      this.poll = undefined
      this.ballots.clear()
      this.msg({ type: 'poll', value: null })
    } else {
      this.poll.closed = true
      this.tally()
    }
  }
  private tally() {
    if (!this.poll) return
    if (!this.poll.closed) {
      this.poll.totals = this.poll.choices.map(() => 0)
      for (const v of this.ballots.values()) this.poll.totals[v]++
    }
    this.poll.mine = this.ballots.get(this.me) ?? -1
    for (const id of this.admitted)
      this.msg({ type: 'poll', value: { ...this.poll, mine: this.ballots.get(id) ?? -1 } }, id)
  }
  private handle(user: string, data: unknown) {
    if (!record(data) || this.closed || this.limited('all' + user, 60, 3000)) return
    if (!this.host && user === this.admin) {
      if (data.type === 'removed') {
        this.ui.end(
          data.reason === 'lock'
            ? 'This room is locked.'
            : data.reason === 'ban'
              ? 'You were banned from this room.'
              : 'The host removed you from the room.',
        )
        return
      }
      if (
        data.type === 'move' &&
        !this.reconnecting &&
        typeof data.fragment === 'string' &&
        data.fragment.length === 44
      ) {
        const base = location.origin + location.pathname
        const invite = readInvite(base + '#' + data.fragment, base)
        if (invite)
          void this.move(invite).catch(() =>
            this.ui.end('The room moved. Ask the host for the new link.'),
          )
        return
      }
      if (data.type === 'poll') {
        if (data.value === null) this.poll = undefined
        else if (validPoll(data.value)) this.poll = data.value
        return
      }
    }
    if (!this.admitted.has(user)) return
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
        this.people.set(user, {
          name,
          avatar: validAvatar(data.avatar) ? data.avatar : 0,
          assist: data.assist,
          joinedAt: now(),
        })
        this.shared = undefined
        this.event(name + ' joined')
        this.hello(user)
        this.voice.sync(user)
        this.preflight.join(user)
        if (this.host) {
          this.shareSubtitles(user)
          this.sendChapters(user)
          this.tally()
        }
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
        this.host &&
        data.type === 'vote' &&
        this.poll &&
        !this.poll.closed &&
        this.poll.id === data.id &&
        integer(data.index, this.poll.choices.length - 1) &&
        !this.limited('vote' + user, 5, 2500)
      ) {
        this.ballots.set(user, data.index)
        this.tally()
        return
      }
      if (
        this.host &&
        data.type === 'manage' &&
        this.access.role(user) === 'cohost' &&
        data.session === this.session &&
        data.control === this.access.grant(user) &&
        !this.limited('manage' + user, 6, 3000)
      ) {
        if (data.op === 'lock' && typeof data.value === 'boolean') this.setLock(data.value)
        if (data.op === 'break' && integer(data.seconds, 3600)) this.takeBreak(data.seconds)
        if (
          data.op === 'kick' &&
          validUser(data.id) &&
          data.id !== this.me &&
          this.access.role(data.id) !== 'cohost'
        )
          this.removeUser(data.id)
        if (
          data.op === 'poll' &&
          typeof data.question === 'string' &&
          Array.isArray(data.choices) &&
          data.choices.every((x) => typeof x === 'string')
        )
          this.startPoll(data.question, data.choices)
        if (data.op === 'endPoll' || data.op === 'clear') this.endPoll(data.op === 'clear')
        return
      }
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
        !this.until &&
        typeof data.control === 'string' &&
        this.media &&
        this.info &&
        data.control === this.access.grant(user) &&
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
        avatar: person.avatar,
        host: user === this.admin,
        text: clean(data.text),
        time: new Date(),
      })
    }
    if (this.host) {
      if (
        data.type === 'quality' &&
        person &&
        this.media &&
        data.media === this.media &&
        data.gen === this.gen &&
        (data.size === '' || (isSize(data.size) && this.extra.has(data.size))) &&
        !this.limited('size' + user, 5, 3000)
      ) {
        this.choose(user, data.size || undefined)
        return
      }
      if (
        data.type === 'health' &&
        person &&
        !this.chosen.has(user) &&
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
          this.closeStreams()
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
        this.pipe(this.chosen.get(user)).announce(user)
        this.sendChapters(user)
        this.hello(user)
      }
      if (data.type === 'ready' && data.gen === this.gen && data.media === this.media)
        this.ready.add(user)
      if (
        data.type === 'lead' &&
        person &&
        data.gen === this.gen &&
        data.media === this.media &&
        (data.seconds === 15 ||
          data.seconds === 21 ||
          data.seconds === 24 ||
          data.seconds === 30 ||
          data.seconds === 60)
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
      avatar: this.opts.avatar,
      host: this.host,
      mine: true,
      text: body,
      time: new Date(),
    })
    return true
  }
  setViewerControl(on: boolean) {
    if (!this.host || this.closed) return
    this.access.setEveryone(on)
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
    this.replay.reset(true)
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
    return this.pendingStart ?? this.replay.position
  }
  private accept(s: Snapshot) {
    if (s.mode === 'ended') {
      this.ui.end('The host ended the room.')
      return
    }
    if (s.members && !s.members.includes(this.me)) return
    for (const id of this.connected) {
      if (id === this.admin || !s.members || s.members.includes(id)) this.admit(id)
      else if (this.admitted.has(id)) this.forget(id)
    }
    const changed =
      s.gen !== this.state?.gen || this.failedAt > 0 || s.variant !== this.state?.variant
    if (s.media !== this.media) this.chapters = []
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
      this.replay.reset(true)
      this.reader?.close()
      this.reader = undefined
      this.transfer.clear()
      this.transfer = this.pipe(s.variant)
      this.transfer.limit = this.bufferChoice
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
    if (paused && this.replay.active) this.replay.waitingForRoom = true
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
    // The network keeps following the room even when our decoder is behind.
    // Copy only verified fragments as they leave the peer repair window.
    const replay = this.replay
    const history = replay.history
    history.trim(t, replay.pending)
    this.transfer.state(s, t, now() - this.received, (m) => {
      if (m.end > t - history.seconds) history.retain(m, this.transfer.read(m), t)
    })
    this.transfer.pump()
    const playing = s.mode === 'playing' || (s.mode === 'scheduled' && hostNow >= s.go)
    if (playing || s.mode === 'finished') replay.waitingForRoom = false
    const hold =
      this.holding ||
      this.breakSeconds > 0 ||
      (!playing && s.mode !== 'paused' && s.mode !== 'finished')
    if (
      replay.active &&
      !replay.paused &&
      !hold &&
      !replay.waitingForRoom &&
      replay.expired(t, this.transfer)
    ) {
      const earliest = history.earliest(t, this.transfer)
      if (t - earliest < 1) return this.sync()
      const catching = replay.catching
      this.seekPersonal(earliest + 0.5)
      if (!this.reader) return
      replay.resume(catching)
    }
    void this.reader.feed(
      replay.active ? replay.position : t,
      replay.active ? history.metadata(this.transfer.metas) : this.transfer.metas,
      (m) => history.read(m) ?? this.transfer.read(m),
      (m) => {
        if (!history.read(m)) this.transfer.appended(m)
      },
      replay.active ? 10 : Infinity,
    )
    const plan = bufferPlan(this.clock.best.rtt, this.handheld, this.follower.stressed)
    // The host limits the shared window; a guest can only request a preset.
    const lead = this.bufferChoice || plan.lead
    if (lead !== this.lastLead) {
      this.lastLead = lead
      this.msg({ type: 'lead', media: s.media, gen: s.gen, seconds: lead }, this.admin)
    }
    this.startGoal = Math.min(plan.start, this.reader.appendLimit)
    if (replay.active) {
      const result = replay.tick(t, s.rate, hold, () => {
        if (!this.follower.blocked) void this.follower.play()
      })
      if (result === 'live') {
        // Once the two clocks meet, let the normal drift controller take
        // over without a final seek that would interrupt picture and sound.
        if (
          !playing ||
          this.video.paused ||
          this.video.seeking ||
          Math.abs(t - this.video.currentTime) > 0.2
        )
          return this.sync()
        replay.reset()
        this.follower.reset(true)
      }
    } else this.follower.align(t, playing, s.rate, this.startGoal, force)
    const buffer = replay.active ? this.transfer.ahead(t) : bufferAt(this.video, t)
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
          stalled:
            playing &&
            (replay.active ? buffer < 0.05 : this.follower.buffering || this.video.readyState < 3),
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
      playing && !replay.active && !this.video.paused
        ? Math.max(buffer, bufferAt(this.video, this.video.currentTime))
        : buffer
    if (playable < 0.05 && s.mode !== 'finished' && now() - this.lastRequest > 2000) this.ask()
    if (playable < 0.05 && !this.lagSince) this.lagSince = now()
    if (playable >= 0.05 || s.mode === 'finished') this.lagSince = 0
    const grace = s.info.adaptive && this.down > 0 ? 35000 : 18000
    if (this.lagSince && now() - Math.max(this.lagSince, this.generationStart) > grace)
      this.fail('No playable data arrived. Rejoin or ask the host to try a lower bitrate.')
  }
  get canReplay() {
    return (
      !this.host &&
      this.active &&
      !!this.reader &&
      !this.failedAt &&
      !this.generationError &&
      // A clock correction can briefly drop readyState to HAVE_METADATA
      // between button press and click, while the entire range is buffered.
      (this.replay.active ||
        this.video.readyState >= 2 ||
        (this.video.seeking && bufferAt(this.video, this.video.currentTime) > 0.04))
    )
  }
  get rewindAvailable() {
    if (!this.canReplay) return 0
    const end = Math.min(this.position, this.target)
    return Math.max(0, end - this.replay.history.earliest(this.target, this.transfer, end))
  }
  setHistory(seconds: HistorySeconds) {
    if (this.host || !rewindSteps.includes(seconds)) return
    this.replay.history.seconds = seconds
    this.replay.history.trim(this.target)
    this.follow()
  }
  private moveDecoder(t: number) {
    if (!this.info || !this.reader) return
    this.follower.reset()
    if (bufferAt(this.video, t) > 0.04) {
      this.video.currentTime = t
      return
    }
    // The requested frame has fallen out of MSE. Rebuild from the same
    // local initialization segment and the keyframe preceding the target.
    this.reader.close()
    try {
      this.reader = new Reader(this.video, this.info, (m) => this.fail(m))
    } catch (e) {
      this.fail(e instanceof Error ? e.message : conversion)
    }
  }
  private seekPersonal(t: number) {
    this.replay.seek(t)
    this.moveDecoder(t)
  }
  rewindLocal(seconds: HistorySeconds) {
    if (!this.canReplay || !rewindSteps.includes(seconds)) return
    const amount = Math.min(seconds, this.rewindAvailable)
    if (amount < 0.2) return
    this.seekPersonal(Math.max(0, Math.min(this.target, this.position) - amount))
    this.follow()
  }
  togglePersonal() {
    if (!this.canReplay) return
    if (!this.replay.active) this.follower.reset()
    if (this.replay.paused || this.replay.waitingForRoom) this.replay.resume()
    else this.replay.pause()
    this.follow()
  }
  catchUp() {
    if (!this.canReplay || !this.replay.active) return
    this.replay.resume(!this.replay.catching)
    this.follow()
  }
  sync(): void {
    if (this.replay.active) {
      this.replay.reset()
      this.moveDecoder(this.target)
      this.follow(true)
      return
    }
    this.follow(true)
    this.ask()
  }
  setBuffer(seconds: number) {
    if (!isBuffer(seconds)) return
    this.bufferChoice = seconds
    if (!this.host) this.transfer.limit = seconds
    this.lastLead = 0
    if (this.host) this.send()
    else this.follow()
  }
  private audience(size?: Size) {
    return [...this.admitted].filter((id) => this.chosen.get(id) === size)
  }
  private pipe(size?: Size) {
    const name = size ?? ''
    const old = this.pipes.get(name)
    if (old) return old
    const pipe = new Transfer(
      this.host,
      this.me,
      this.admin,
      this.room,
      this.host ? () => this.audience(size) : () => [...this.admitted],
      size ? String(sizes.indexOf(size)) : '',
    )
    pipe.assist = this.opts.assist
    for (const id of this.admitted) pipe.join(id)
    this.pipes.set(name, pipe)
    return pipe
  }
  setExtra(size: Size, on: boolean) {
    if (!this.host || !this.info || !isSize(size) || size === this.quality.mode) return
    if (on) this.extra.add(size)
    else {
      this.extra.delete(size)
      for (const id of this.audience(size)) this.choose(id)
    }
    this.trimStreams()
    this.send()
  }
  watch(size?: Size) {
    if (this.host || !this.media || (size && !this.available.includes(size))) return
    this.pipe(size)
    this.msg({ type: 'quality', media: this.media, gen: this.gen, size: size ?? '' }, this.admin)
  }
  private choose(id: string, size?: Size) {
    if (this.chosen.get(id) === size) return
    this.pipe(this.chosen.get(id)).leave(id)
    this.pipe(this.chosen.get(id)).join(id)
    if (size) this.chosen.set(id, size)
    else this.chosen.delete(id)
    this.encoder?.auto?.leave(id)
    this.trimStreams()
    this.startStreams()
    this.send()
    this.pipe(size).announce(id)
    this.shareSubtitles(id)
  }
  private endStream(size: Size) {
    this.streams.get(size)?.encoder.close()
    this.streams.delete(size)
    this.pipes.get(size)?.clear()
  }
  private closeStreams() {
    for (const size of this.streams.keys()) this.endStream(size)
  }
  private trimStreams() {
    for (const size of this.streams.keys())
      if (!this.extra.has(size) || !this.audience(size).length) this.endStream(size)
  }
  private startStreams() {
    if (!this.host || !this.media || !this.sourceFile || !this.info) return
    for (const size of this.extra) {
      if (this.streams.has(size) || !this.audience(size).length) continue
      const pipe = this.pipe(size)
      const fail = (why: string) => {
        if (!this.streams.has(size)) return
        this.notice = size + 'p is unavailable. Viewers returned to the main stream. ' + why
        this.endStream(size)
        this.setExtra(size, false)
      }
      const encoder = new Transcoder(
        this.sourceFile,
        this.info,
        quality(size),
        (init, p) => {
          const output = this.streams.get(size)
          if (output?.encoder !== encoder) return
          output.last = p.meta.n
          this.send()
          if ((init && !pipe.add(init)) || !pipe.add(p)) {
            fail('The media window could not accommodate this stream.')
            return
          }
          this.fillStream(size)
        },
        fail,
        undefined,
        false,
        this.selectedAudio,
      )
      this.streams.set(size, { encoder, last: 0, at: 0 })
      this.fillStream(size)
    }
  }
  private fillStream(size: Size) {
    const output = this.streams.get(size)
    if (!output) return
    output.at = now()
    const pipe = this.pipe(size)
    const end = pipe.metas.get(output.last)?.end ?? 0
    if (
      end >= output.encoder.profile.duration ||
      end >= this.position + this.windowFor(size) ||
      pipe.size > MAX_CACHE - MAX_FRAGMENT
    )
      return
    output.encoder.request(this.position)
  }
  private streamState(base: Snapshot, size: Size): Snapshot {
    const output = this.streams.get(size)!
    const last = output.last
    const first =
      [...this.pipe(size).metas.values()].find((m) => m.n && m.end > base.t - 8)?.n ?? last
    return {
      ...base,
      first,
      last,
      variant: size,
      info: output.encoder.profile,
      seeds: this.audience(size)
        .filter((id) => this.people.get(id)?.assist)
        .sort(),
      window: this.windowFor(size) > 30 ? 60 : 30,
    }
  }
  private sendChapters(target?: string) {
    const to = target ?? [...this.admitted]
    if (!this.host || !this.media || !this.chapters.length || !to.length) return
    skip(this.chapterWire.send({ media: this.media, chapters: this.chapters }, { target: to }))
  }
  private send() {
    if (!this.host || !this.transfer || this.closed || this.reconnecting) return
    const t = (this.target = this.media ? this.position : 0)
    const first =
      [...this.transfer.metas.values()].find((m) => m.n && m.end > t - 8)?.n ?? this.last
    const seeds = [...this.people]
      .filter(([u, p]) => u !== this.me && p.assist && !this.chosen.has(u))
      .map(([u]) => u)
      .sort()
    const s: Snapshot = {
      v: 1,
      members: [...this.admitted],
      moderators: [...this.admitted].filter((id) => this.access.role(id) === 'cohost'),
      locked: this.access.locked,
      duck: this.lowerVolume,
      ...(this.until ? { breakUntil: this.until } : {}),
      primary: this.primaryLabel,
      variants: [...this.extra],
      window: this.lead > 30 ? 60 : 30,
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
    const editions = new Map<Size, Snapshot>()
    for (const size of this.streams.keys()) {
      const alt = this.streamState(s, size)
      this.pipe(size).state(alt, t, 0)
      editions.set(size, alt)
    }
    for (const id of this.admitted) {
      const size = this.chosen.get(id)
      const state = (size && editions.get(size)) || s
      const grant = this.access.grant(id)
      skip(this.timeline.send(grant ? { ...state, control: grant } : state, { target: id }))
    }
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
    if ((tracks.length || this.subtitleSeq) && this.admitted.size)
      skip(
        this.subtitleWire.send(
          { tracks, gen: this.gen, media: this.media, seq: ++this.subtitleSeq },
          { target: target ?? [...this.admitted] },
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
        chapters?: Chapter[]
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
      if (w !== this.worker || (this.reconnecting && this.active)) return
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
        this.chapters = (data.chapters ?? []).filter((c) => num(c.t, data.info!.duration))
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
    if (isSize(choice.mode) && this.extra.has(choice.mode)) this.setExtra(choice.mode, false)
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
    this.closeStreams()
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
    return this.windowFor()
  }
  private windowFor(size?: Size) {
    const requested = Math.max(
      15,
      this.bufferChoice,
      ...this.audience(size).map((id) => this.requestedLead.get(id) ?? 0),
    )
    const rate = (size ? this.streams.get(size)?.encoder.profile.mbps : this.streamInfo?.mbps) ?? 0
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
    this.startStreams()
    this.send()
    this.sendChapters()
    if (!this.encoder) this.transfer.add(this.init!)
    this.fill()
  }
  toggle() {
    if (!this.host) {
      if (this.mode !== 'finished') this.command(this.mode === 'paused' ? 'resume' : 'pause')
      return
    }
    if (!this.info || !this.init || this.loading) return
    this.until = 0
    this.resumeBreak = false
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
    this.until = 0
    this.resumeBreak = false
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
    if (this.reconnecting) return
    if (this.until && time >= this.until) this.takeBreak(0)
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
    for (const [size, stream] of this.streams) {
      const pipe = this.pipe(size)
      if (this.state) pipe.state(this.streamState(this.state, size), this.target, 0)
      if (time - stream.at > 420) this.fillStream(size)
      pipe.pump()
    }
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
      for (const pipe of this.pipes.values()) pipe.announce()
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
      !this.replay.active &&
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
              (this.replay.active
                ? this.transfer.ahead(this.target)
                : bufferAt(
                    this.video,
                    this.follower.buffering ? this.target : this.video.currentTime,
                  )) * 10,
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
    const upload = this.uploaded
    const raw = [...this.pipes.values()].reduce((total, p) => total + p.raw, 0)
    const factor = 0.008 / Math.max(1, now() - sample.at)
    this.up = Math.max(0, upload - sample.up) * factor
    this.down = Math.max(0, raw - sample.down) * factor
    this.measure = { at: now(), up: upload, down: raw }
    const buffers = [...this.people.values()].flatMap(
      (p) => recentReport(p.report, now())?.buffer ?? [],
    )
    const { ping, buffer } = this.connection
    this.history.push({
      up: this.up,
      down: this.down,
      ping,
      buffer: this.host ? (buffers.length ? Math.min(...buffers) : null) : (buffer ?? null),
    })
    if (this.history.length > 60) this.history.shift()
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
      this.replay.reset(true)
      this.reader?.close()
      this.reader = undefined
      this.transfer.clear()
    }
    this.error = why
    this.ui.redraw()
  }
  stop(keepFile = false) {
    if (!keepFile) {
      this.extra.clear()
      this.chosen.clear()
    }
    this.chapters = []
    this.until = 0
    this.resumeBreak = false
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
    this.replay.reset(true)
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
