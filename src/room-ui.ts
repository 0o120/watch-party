import { $, field, show, text, button, tag, clock, label } from './dom'
import { rewindSteps, type HistorySeconds } from './replay'
import { Library } from './library'
import { reactions, type Party, type Line } from './party'
import { ScreenLock } from './voice'

const select = (id: string) => $<HTMLSelectElement>(id)
const disable = (id: string, value: boolean) => ($<HTMLButtonElement>(id).disabled = value)
const panelVisible = (id: string) => $<HTMLDialogElement>('dialog').open && !$(id).hidden
const close = () => $<HTMLDialogElement>('dialog').close()
const dismiss = (item: HTMLElement, delay: number) => window.setTimeout(() => item.remove(), delay)
const canEncode = () => typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined'

export class RoomUI {
  library?: Library
  private events = new AbortController()
  private wake = new ScreenLock()
  private queueRevision = -1
  private tracks = ''
  private subtitles = ''
  private lastTyping = 0
  private lastVoice = false
  constructor(
    private p: Party,
    panel: (id: string, heading: string) => void,
    refresh: () => void,
  ) {
    const opts = { signal: this.events.signal }
    if (p.host) this.library = new Library(p)
    const lib = this.library
    const click = (id: string, fn: () => void) => $(id).addEventListener('click', fn, opts)
    const change = (id: string, fn: (value: boolean) => void) =>
      $(id).addEventListener(
        'change',
        () => {
          fn(field(id).checked)
          refresh()
        },
        opts,
      )
    for (const done of document.querySelectorAll('.done'))
      done.addEventListener('click', close, opts)
    for (const id of ['viewerControl', 'pauseOnStall', 'smartBitrate']) field(id).checked = false
    for (const id of ['showChat', 'showReactions', 'awake', 'autoNext', 'push'])
      field(id).checked = true
    show('hostOptions', p.host)
    show('replaySettings', !p.host)
    select('replayWindow').value = String(p.replay.history.seconds)
    change('replayWindow', () =>
      p.setHistory(Number(select('replayWindow').value) as HistorySeconds),
    )
    click('replay', () => {
      panel('replayPanel', 'Personal replay')
      this.drawReplay()
    })
    const localAction = (id: string, action: () => void) =>
      click(id, () => {
        if (panelVisible('replayPanel')) close()
        action()
        refresh()
      })
    for (const seconds of rewindSteps) localAction('back' + seconds, () => p.rewindLocal(seconds))
    for (const id of ['personalToggle', 'personalPause']) localAction(id, () => p.togglePersonal())
    localAction('catchUp', () => p.catchUp())
    localAction('jumpLive', () => p.sync())
    show('queueButton', p.host)
    show('voiceBar', false)
    if (lib) field('remember').checked = lib.remember
    click('roomSettings', () => {
      refresh()
      panel('preferences', 'Room settings')
    })
    change('viewerControl', (v) => p.setViewerControl(v))
    change('pauseOnStall', (v) => {
      p.pauseOnStall = v
    })
    change('smartBitrate', (v) => {
      p.setSmart(v)
      select('qualityMode').value = p.quality.mode
      select('hdrMode').value = p.quality.processing ?? 'auto'
    })
    change('remember', (v) => lib?.setRemember(v))
    change('showChat', (v) => {
      if (!v) $('overlayChat').replaceChildren()
    })
    change('showReactions', (v) => {
      if (!v) $('reactionLayer').replaceChildren()
    })
    change('awake', () => this.updateWake())
    for (const event of ['playing', 'pause', 'ended', 'emptied'])
      p.video.addEventListener(event, () => this.updateWake(), opts)
    document.addEventListener(
      'visibilitychange',
      () => {
        this.updateWake()
        if (document.hidden) {
          p.voice.talk(false)
          p.typing(false)
          lib?.save(true)
        }
      },
      opts,
    )
    window.addEventListener('pagehide', () => lib?.save(true), opts)
    click('queueButton', () => {
      this.drawQueue()
      panel('queuePanel', 'Playback queue')
    })
    click('enqueue', () => field('queueFiles').click())
    field('queueFiles').addEventListener(
      'change',
      () => {
        const files = Array.from(field('queueFiles').files ?? [])
        field('queueFiles').value = ''
        lib?.files(files, true)
        this.drawQueue()
      },
      opts,
    )
    $('queueForm').addEventListener(
      'submit',
      (e) => {
        e.preventDefault()
        if (!lib) return
        lib.error = ''
        try {
          lib.add(field('queueUrl').value)
          field('queueUrl').value = ''
        } catch (e) {
          lib.error = e instanceof Error ? e.message : 'Invalid URL'
        }
        this.drawQueue()
      },
      opts,
    )
    change('autoNext', (v) => {
      if (lib) lib.auto = v
    })
    click('playNext', () => {
      if (!lib) return
      close()
      void lib.next(p.active)
    })
    click('skipNext', () => {
      if (lib?.busy) lib.cancel()
      else void lib?.next(p.active)
    })
    click('resume', () => {
      if (!lib?.resumeAt) return
      p.seek(lib.resumeAt)
      lib.resumeAt = 0
      p.toggle()
    })
    $('track').addEventListener('change', () => p.changeAudio(+select('track').value), opts)
    click('speedTest', () => {
      if (p.preflight.running) p.preflight.cancel()
      else p.preflight.start()
      refresh()
    })
    click('cc', () => {
      text(
        'subHint',
        p.host
          ? 'Imported subtitles are available to everyone during playback. Each person chooses their own track.'
          : 'Choose a shared track or open a file just for you.',
      )
      text('subError', '')
      this.drawCaptions()
      panel('captionPanel', 'Subtitles')
    })
    click('addSub', () => field('subtitleFile').click())
    $('subtitleTrack').addEventListener(
      'change',
      () => {
        p.captions.selected = select('subtitleTrack').value
        this.drawCaptions()
      },
      opts,
    )
    field('subSize').addEventListener(
      'input',
      () => {
        p.captions.size = +field('subSize').value
        this.drawCaptions()
      },
      opts,
    )
    field('subDelay').addEventListener(
      'change',
      () => {
        p.captions.offset = Math.max(-5, Math.min(5, +field('subDelay').value || 0))
        field('subDelay').value = String(p.captions.offset)
      },
      opts,
    )
    field('subtitleFile').addEventListener(
      'change',
      async () => {
        const file = field('subtitleFile').files?.[0]
        field('subtitleFile').value = ''
        if (!file) return
        try {
          await p.captions.add(file)
          if (this.events.signal.aborted) return
          p.shareSubtitles()
          text('subError', '')
          this.drawCaptions()
        } catch (e) {
          if (!this.events.signal.aborted)
            text('subError', e instanceof Error ? e.message : 'Could not read the file.')
        }
      },
      opts,
    )
    click('clearSubs', () => {
      p.captions.local = []
      p.captions.selected = ''
      p.shareSubtitles()
      this.drawCaptions()
    })
    p.video.addEventListener('timeupdate', () => this.drawText(), opts)
    const tray = $('reactions')
    tray.replaceChildren()
    for (const icon of reactions) {
      const btn = tag('button', icon)
      btn.addEventListener(
        'click',
        () => {
          close()
          p.react(icon)
        },
        opts,
      )
      tray.append(btn)
    }
    for (const id of ['react', 'fullReact'])
      click(id, () => panel('reactionPanel', 'Send a reaction'))
    $('message').addEventListener(
      'input',
      () => {
        p.typing(!!field('message').value.trim())
        clearTimeout(this.lastTyping)
        this.lastTyping = window.setTimeout(() => p.typing(false), 2200)
      },
      opts,
    )
    $('message').addEventListener('blur', () => p.typing(false), opts)
    click('voice', () => {
      if (p.voice.joined) p.voice.leave()
      else p.voice.join()
      this.drawVoice()
    })
    click('voiceSettings', () => panel('voicePanel', 'Voice settings'))
    click('enableMic', () => {
      void p.voice.enable().then(() => {
        if (!this.events.signal.aborted) this.drawVoice()
      })
      this.drawVoice()
    })
    click('disableMic', () => {
      p.voice.disable()
      close()
      this.drawVoice()
    })
    click('voiceSound', () => p.voice.resume())
    change('push', (v) => {
      p.voice.talk(false)
      p.voice.push = v
    })
    const talk = $('talk')
    talk.addEventListener(
      'pointerdown',
      (e) => {
        if (!p.voice.push) return
        talk.setPointerCapture(e.pointerId)
        p.voice.talk(true)
        this.drawVoice()
      },
      opts,
    )
    click('talk', () => {
      if (!p.voice.push) p.voice.talk(!p.voice.talking)
      this.drawVoice()
    })
    const release = () => {
      if (p.voice.push) p.voice.talk(false)
      this.drawVoice()
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      talk.addEventListener(type, release, opts)
    window.addEventListener('blur', release, opts)
    document.addEventListener(
      'keydown',
      (e) => {
        if (
          !p.voice.push ||
          !p.voice.enabled ||
          e.repeat ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          $<HTMLDialogElement>('dialog').open ||
          (e.target as Element)?.closest('input,select,textarea,[contenteditable]')
        )
          return
        if (e.code === 'KeyV' || (e.target === talk && ['Space', 'Enter'].includes(e.code))) {
          e.preventDefault()
          p.voice.talk(true)
          this.drawVoice()
        }
      },
      opts,
    )
    document.addEventListener(
      'keyup',
      (e) => {
        if (['KeyV', 'Space', 'Enter'].includes(e.code)) release()
      },
      opts,
    )
  }
  private updateWake() {
    this.wake.update(
      field('awake').checked && !this.p.video.paused && !this.p.video.ended && this.p.active,
    )
  }
  private drawQueue() {
    const l = this.library
    if (!l) return
    text('queueCount', String(l.queue.length))
    show('queueCount', !!l.queue.length)
    text('currentTitle', l.title ? 'Now selected · ' + l.title : 'Select a video to begin')
    text('queueError', l.error)
    field('autoNext').checked = l.auto
    disable('playNext', !l.queue.length || l.busy || this.p.loading)
    text('playNext', l.busy ? 'Opening…' : this.p.active ? 'Play next' : 'Preview next')
    show('upNext', !!l.queue.length || !!l.error)
    const next = $('upNext').querySelector('span')!
    const line =
      l.error || (l.busy ? 'Opening next video…' : 'Up next · ' + (l.queue[0]?.title ?? ''))
    if (next.textContent !== line) next.textContent = line
    text('skipNext', l.busy ? 'Cancel' : this.p.active ? 'Play next' : 'Preview next')
    show('skipNext', !!l.queue.length)
    if (this.queueRevision === l.revision) return
    this.queueRevision = l.revision
    const list = $('queueItems')
    list.replaceChildren()
    if (!l.queue.length) list.append(tag('li', 'The queue is empty.'))
    l.queue.forEach((item, i) => {
      const li = tag('li', '')
      const title = tag('span', i + 1 + '. ' + item.title)
      title.title = item.title
      li.append(title)
      for (const [d, s, name] of [
        [-1, '↑', 'Move up'],
        [1, '↓', 'Move down'],
        [0, '×', 'Remove'],
      ] as const) {
        const b = tag('button', s) as HTMLButtonElement
        b.setAttribute('aria-label', name + ' ' + item.title)
        b.disabled = i + d < 0 || i + d >= l.queue.length
        b.onclick = () => {
          l.modify(i, d)
          this.drawQueue()
        }
        li.append(b)
      }
      list.append(li)
    })
  }
  private drawText() {
    const value = this.p.info ? this.p.captions.text(this.p.video.currentTime) : ''
    text('subtitles', value)
    show('subtitles', !!value)
  }
  private drawCaptions() {
    const cc = this.p.captions
    const items = cc.tracks
    const key = JSON.stringify(items.map((t) => [t.id, t.label]))
    const selector = select('subtitleTrack')
    if (this.subtitles !== key) {
      this.subtitles = key
      selector.replaceChildren(new Option('Off', ''))
      for (const item of items) selector.add(new Option(item.label, item.id))
    }
    selector.value = cc.selected
    $('cc').classList.toggle('selected', !!cc.selected)
    $('subtitles').style.setProperty('--zoom', String(cc.size / 100))
    field('subSize').value = String(cc.size)
    text('sizeValue', cc.size + '%')
    if (document.activeElement !== field('subDelay')) field('subDelay').value = String(cc.offset)
    show('clearSubs', cc.local.length > 0)
    this.drawText()
  }
  private drawVoice() {
    const v = this.p.voice
    if (!v) return
    if (v.joined !== this.lastVoice) {
      button('voice', v.joined ? 'Leave voice' : 'Join voice')
      this.lastVoice = v.joined
    }
    show('voiceBar', v.joined)
    $('voice').classList.toggle('selected', v.joined)
    $('side').classList.toggle('withVoice', v.joined)
    if (!v.joined) return
    show('enableMic', !v.enabled)
    disable('enableMic', v.pending)
    text('enableMic', v.pending ? 'Waiting for mic…' : 'Enable mic')
    show('talk', v.enabled)
    show('disableMic', v.enabled)
    field('push').checked = v.push
    text(
      'talk',
      v.push ? (v.talking ? 'Talking…' : 'Hold to talk') : v.talking ? 'Mute mic' : 'Unmute mic',
    )
    $('talk').classList.toggle('talking', v.talking)
    text('voiceError', v.error)
    show('voiceError', !!v.error)
    show('voiceSound', v.error.includes('Enable sound'))
  }
  private drawChecks() {
    const p = this.p
    const checks = p.preflight
    if (!checks) return
    if (!p.host) {
      const msg = [
        p.allowsControl ? 'Viewer controls enabled' : '',
        !p.active && checks.local ? 'Playback check · ' + checks.local : '',
      ]
        .filter(Boolean)
        .join(' · ')
      show('permission', !!msg)
      text('permission', msg)
      return
    }
    show('permission', p.allowsControl)
    text('permission', 'Viewer controls enabled')
    const rows = [...checks.results.values()]
    const bad = rows.filter((x) => x.fit === 'Unsupported' || x.fit === 'Try 720p').length
    const confirmed = rows.filter((x) => x.fit === 'Supported').length
    const message = !rows.length
      ? 'Compatibility checked when viewers join'
      : bad
        ? bad +
          ' viewer' +
          (bad === 1 ? '' : 's') +
          ' may need ' +
          (p.quality.mode === 'original' ? 'Auto or 720p' : 'a lower resolution')
        : confirmed === rows.length
          ? 'All viewers support this format'
          : rows.some((x) => x.fit === 'Checking')
            ? 'Checking viewer support…'
            : confirmed + ' of ' + rows.length + ' confirmed compatible'
    text('compatibility', message)
    $('compatibility').classList.toggle('caution', !!bad)
    show('speedTest', !p.active && !!rows.length)
    disable('speedTest', checks.cooldown && !checks.running)
    button('speedTest', checks.running ? 'Cancel test' : 'Test upload')
    const note = checks.running ? 'Testing upload with connected viewers…' : checks.result
    text('speedResult', note)
    show('speedResult', !!note)
    field('viewerControl').checked = p.allowsControl
    field('pauseOnStall').checked = p.pauseOnStall
    field('smartBitrate').checked = p.smart || p.quality.mode === 'auto'
    field('smartBitrate').disabled = !canEncode() || !p.info || p.loading
    text(
      'smartHint',
      !p.info
        ? 'Select a video first.'
        : !canEncode()
          ? 'Encoding is unavailable on this device.'
          : p.quality.mode === 'auto'
            ? 'Auto adjusts to viewer buffering. Turn off for a fixed 720p target.'
            : 'Reduce bitrate under pressure. Original changes to Auto. Fixed presets become upper limits.',
    )
    const selectAudio = select('track')
    const key = JSON.stringify(p.audioChoices)
    if (this.tracks !== key) {
      this.tracks = key
      selectAudio.replaceChildren()
      for (const x of p.audioChoices) {
        const option = new Option(x.label + (x.supported ? '' : ' (unavailable)'), String(x.index))
        option.disabled = !x.supported
        selectAudio.add(option)
      }
    }
    selectAudio.value = String(p.selectedAudio)
    show('tracksRow', p.audioChoices.length > 1)
  }
  private drawReplay() {
    const p = this.p
    const r = p.replay
    show('personalToggle', !p.host && !p.canControl)
    show('replay', !p.host)
    show('replayBar', r.active)
    $('stage').classList.toggle('replaying', r.active)
    if (p.host) return
    const paused = r.paused || r.waitingForRoom
    const title = paused ? 'Resume for me' : 'Pause for me'
    for (const id of ['personalToggle', 'personalPause', 'replay']) disable(id, !p.canReplay)
    label('personalToggle', title)
    $('personalToggle').classList.toggle('alt', paused)
    text('personalPause', title)
    if (r.active) {
      const behind = Math.round(r.behind(p.target))
      const expired = r.paused && r.expired(p.target, p.transfer)
      text(
        'replayLag',
        expired ? 'At replay limit' : behind ? behind + 's behind live' : 'At live position',
      )
      $('replayLag').title = expired
        ? 'Resume from the earliest saved moment'
        : behind + ' seconds behind live'
      text('catchUp', r.catching ? 'Watch 1×' : 'Catch up 1.25×')
    }
    if (!panelVisible('replayPanel')) return
    const available = p.rewindAvailable
    const secondsAvailable = Math.floor(available + 0.02)
    text('replayAvailable', secondsAvailable + 's available')
    for (const seconds of rewindSteps) {
      const id = 'back' + seconds
      disable(id, !secondsAvailable || seconds > r.history.seconds)
      $(id).title =
        seconds > r.history.seconds
          ? 'Increase personal replay history in Room settings'
          : 'Rewind up to ' + Math.min(seconds, secondsAvailable) + ' seconds'
    }
  }
  draw() {
    const p = this.p
    if (!p.me || !p.voice) return
    this.library?.tick()
    this.drawQueue()
    this.drawVoice()
    this.drawReplay()
    this.drawChecks()
    this.drawCaptions()
    const names = [...p.people.values()]
      .filter((x) => x.typingUntil && x.typingUntil > performance.now())
      .map((x) => x.name)
    const typing =
      names.length > 2
        ? 'Several people are typing…'
        : names.length
          ? names.join(' and ') + (names.length === 1 ? ' is' : ' are') + ' typing…'
          : ''
    text('typing', typing)
    $('typing').title = typing
    this.updateWake()
    if (panelVisible('preferences')) text('wakeState', 'Screen wake lock · ' + this.wake.state)
    const resume = this.library?.resumeAt ?? 0
    show('resume', !!resume && !!p.info && !p.active && !p.loading && resume < p.info.duration - 2)
    text('resume', 'Resume at ' + clock(resume))
  }
  message(line: Line) {
    if (
      !line.name ||
      line.mine ||
      !field('showChat').checked ||
      !$('stage').matches(':fullscreen,.expanded')
    )
      return
    const box = $('overlayChat')
    const item = tag('div', '')
    item.append(tag('b', line.name), tag('span', line.text))
    box.append(item)
    if (box.children.length > 3) box.firstElementChild?.remove()
    dismiss(item, 5400)
  }
  reaction(emoji: string, who: string) {
    if (!field('showReactions').checked) return
    const layer = $('reactionLayer')
    const item = tag('span', '')
    item.append(tag('span', emoji), tag('bdi', who))
    item.title = who
    layer.append(item)
    if (layer.children.length > 3) layer.firstElementChild?.remove()
    dismiss(item, 2500)
  }
  close() {
    this.events.abort()
    this.library?.close()
    this.wake.update(false)
    window.clearTimeout(this.lastTyping)
    for (const id of [
      'queueItems',
      'reactions',
      'overlayChat',
      'reactionLayer',
      'track',
      'subtitleTrack',
    ])
      $(id).replaceChildren()
    for (const id of ['queueUrl', 'queueFiles', 'subtitleFile']) field(id).value = ''
    for (const id of ['upNext', 'permission', 'voiceBar', 'resume', 'queueCount', 'subtitles'])
      show(id, false)
    text('currentTitle', '')
    text('typing', '')
    text('subtitles', '')
    button('voice', 'Join voice')
    $('side').classList.remove('withVoice')
    $('voice').classList.remove('selected')
  }
}
