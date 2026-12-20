import { $, field, show, text, button, tag, clock, label } from './dom'
import { sizes, isSize, avatarText, type Access } from './room-options'
import { recentReport, formatPing, formatBytes } from './diagnostics'
import type { Party } from './party'

const dialog = $<HTMLDialogElement>('dialog')
const select = (id: string) => $<HTMLSelectElement>(id)
const visible = (id: string) => dialog.open && !$(id).hidden
const disable = (id: string, on: boolean) => ($<HTMLButtonElement>(id).disabled = on)
const btn = (name: string, action: () => void) => {
  const b = tag('button', name) as HTMLButtonElement
  b.type = 'button'
  b.onclick = action
  return b
}
type VideoWithPiP = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: string) => boolean
  webkitPresentationMode?: string
  webkitSetPresentationMode?: (mode: string) => void
}

export class Dashboard {
  private events = new AbortController()
  private tab = 'participants'
  private userKey = ''
  private sizeKey = ''
  private voiceKey = ''
  private chapterKey = ''
  private pollKey = ''
  private action?: () => void
  private lastGraph = new Map<string, unknown>()
  private tap?: { at: number; side: number; x: number; y: number }
  private feedback = 0
  private roomVolume: number
  private timer: number
  private ducked = false
  private talkUntil = 0
  private lastLink = ''
  private firstMessage = ''
  constructor(
    private p: Party,
    private panel: (id: string, title: string) => void,
  ) {
    this.lastLink = p.link
    const options = { signal: this.events.signal }
    const click = (id: string, fn: () => void) => $(id).addEventListener('click', fn, options)
    const change = (id: string, fn: () => void) => $(id).addEventListener('change', fn, options)
    this.roomVolume = p.video.volume
    this.timer = window.setInterval(() => this.mix(), 85)
    select('bufferTarget').value = '0'
    select('pictureSize').value = 'fit'
    field('breakTime').value = '300'
    click('dashboardButton', () => this.open('participants'))
    click('moreQualities', () => this.open('streams'))
    for (const tab of document.querySelectorAll<HTMLButtonElement>('#dashTabs button')) {
      tab.addEventListener('click', () => this.setTab(tab.dataset.tab!), options)
    }
    change('lockRoom', () => p.setLock(field('lockRoom').checked))
    change('duck', () => p.setDucking(field('duck').checked))
    change('bufferTarget', () => p.setBuffer(Number(select('bufferTarget').value)))
    click('newLink', () =>
      this.confirm(
        'Replace the invite? Connected viewers will reconnect. Older links will stop working.',
        () => {
          void p.regenerate()
        },
      ),
    )
    click('cancelAction', () => this.clearConfirm())
    click('confirmAction', () => {
      const fn = this.action
      this.clearConfirm()
      fn?.()
    })
    click('takeBreak', () => {
      if (!p.breakSeconds && !field('breakTime').reportValidity()) return
      p.takeBreak(p.breakSeconds ? 0 : Number(field('breakTime').value))
      dialog.close()
    })
    click('finishBreak', () => p.takeBreak(0))
    const vote = () => {
      this.panel('ballot', 'Room poll')
      this.drawPoll()
    }
    click('voteButton', vote)
    click('viewPoll', vote)
    click('closePoll', () => {
      const closed = !!p.poll?.closed
      p.endPoll(closed)
      if (closed) dialog.close()
    })
    $('pollForm').addEventListener(
      'submit',
      (e) => {
        e.preventDefault()
        if (!p.startPoll(field('question').value, field('choices').value.split('\n'))) {
          text(
            'dashMessage',
            'Enter a question and 2 to 6 different choices, each up to 60 characters.',
          )
          return
        }
        field('question').value = field('choices').value = ''
        dialog.close()
        if (p.host) vote()
      },
      options,
    )
    for (const id of ['viewerStream', 'myStream']) {
      change(id, () => {
        const value = select(id).value
        p.watch(isSize(value) ? value : undefined)
      })
    }
    click('watchMenu', () => {
      this.drawPlayback()
      panel('playback', 'Playback options')
    })
    change('pictureSize', () => {
      $('stage').dataset.sizing = select('pictureSize').value
    })
    click('pip', () => void this.pictureInPicture())
    const picture = document.querySelector<HTMLElement>('#stage .picture')!
    picture.addEventListener(
      'pointerup',
      (e) => {
        if (
          e.pointerType !== 'touch' ||
          !e.isPrimary ||
          !p.canControl ||
          !p.info ||
          p.loading ||
          (e.target as Element).closest('button,input,select')
        )
          return
        const box = picture.getBoundingClientRect()
        const fraction = (e.clientX - box.x) / box.width
        const side = fraction < 0.38 ? -1 : fraction > 0.62 ? 1 : 0
        const prev = this.tap
        const at = performance.now()
        this.tap = { at, side, x: e.clientX, y: e.clientY }
        if (
          !side ||
          !prev ||
          prev.side !== side ||
          at - prev.at > 350 ||
          Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 65
        )
          return
        this.tap = undefined
        p.seek(p.position + side * 10)
        this.talkUntil = at + 600
        const toast = $('tapFeedback')
        toast.textContent = side === 1 ? '+10 s' : '−10 s'
        toast.style.left = side === 1 ? '77%' : '23%'
        show('tapFeedback')
        clearTimeout(this.feedback)
        this.feedback = window.setTimeout(() => show('tapFeedback', false), 650)
      },
      options,
    )
    picture.addEventListener(
      'dblclick',
      (e) => {
        if (performance.now() < this.talkUntil) {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
      },
      { ...options, capture: true },
    )
  }
  get volume() {
    return this.roomVolume
  }
  set volume(v: number) {
    this.roomVolume = v
    this.p.video.volume = v * (this.ducked ? 0.28 : 1)
  }
  private mix() {
    const next = this.p.ducking && this.p.voice.speaking()
    if (!this.ducked && !next) {
      this.roomVolume = this.p.video.volume
      return
    }
    if (next !== this.ducked) {
      this.ducked = next
      $('stage').classList.toggle('ducked', next)
    }
    const target = this.roomVolume * (next ? 0.28 : 1)
    if (Math.abs(this.p.video.volume - target) > 0.001) this.p.video.volume = target
  }
  private setTab(tab: string) {
    this.tab = tab
    this.clearConfirm()
    text('dashMessage', '')
    for (const b of document.querySelectorAll<HTMLButtonElement>('#dashTabs button')) {
      b.setAttribute('aria-pressed', String(b.dataset.tab === tab))
      b.hidden = b.dataset.tab === 'streams' && !this.p.host
      show(b.dataset.tab!, b.dataset.tab === tab)
    }
    this.draw()
  }
  private open(tab: string) {
    if (!this.p.manages) return
    this.panel('dashboard', this.p.host ? 'Host dashboard' : 'Co-host dashboard')
    this.setTab(tab)
  }
  private confirm(message: string, action: () => void) {
    this.action = action
    text('confirmText', message)
    show('dashConfirm')
    $('cancelAction').focus()
  }
  private clearConfirm() {
    this.action = undefined
    show('dashConfirm', false)
  }
  private drawPeople() {
    const p = this.p
    const people = [...p.people].filter(([id]) => id !== p.admin)
    const identity = JSON.stringify([
      people.map(([id, v]) => [id, v.name, v.avatar, p.access.role(id)]),
      p.state?.moderators,
      ...p.access.banned,
    ])
    field('lockRoom').checked = p.locked
    show('newLink', p.host)
    disable('newLink', p.rotating)
    show('banHint', p.host)
    text(
      'accessHint',
      p.locked
        ? 'Locked. Only current participants can reconnect.'
        : p.host
          ? 'Use Room default to follow Allow viewer controls. Co-hosts can control playback, run polls, start breaks, lock the room and remove viewers.'
          : 'You can control playback, run polls, start breaks, lock the room and remove viewers.',
    )
    const items = $('memberList')
    if (this.userKey !== identity) {
      this.userKey = identity
      items.replaceChildren()
      if (!people.length) items.append(tag('p', 'Invite someone to start watching together.'))
      for (const [id, user] of people) {
        const section = tag('div', '', 'member')
        const who = tag('div', '', 'memberName')
        who.append(tag('span', avatarText(user.name, user.avatar), 'avatar'), tag('b', user.name))
        const stats = tag('small', '', 'memberStats')
        const actions = tag('div', '', 'memberActions')
        const moderator = p.state?.moderators?.includes(id)
        if (p.host) {
          const role = document.createElement('select')
          role.setAttribute('aria-label', 'Permission for ' + user.name)
          for (const [value, name] of [
            ['default', 'Room default'],
            ['watch', 'Watch only'],
            ['control', 'Playback control'],
            ['cohost', 'Co-host'],
          ])
            role.add(new Option(name, value))
          role.value = p.access.role(id)
          role.onchange = () => p.setRole(id, role.value as Access)
          actions.append(role)
        }
        if (!p.host && moderator) actions.append(tag('span', 'Co-host', 'badge'))
        else {
          const kick = btn('Kick', () =>
            this.confirm(
              'Remove ' +
                user.name +
                '? They can use the invite to return if the room is unlocked.',
              () => p.removeUser(id),
            ),
          )
          kick.setAttribute('aria-label', 'Kick ' + user.name)
          actions.append(kick)
          if (p.host) {
            const ban = btn('Ban', () =>
              this.confirm(
                'Ban ' +
                  user.name +
                  ' and replace the invite? Other viewers will reconnect automatically.',
                () => p.removeUser(id, true),
              ),
            )
            ban.setAttribute('aria-label', 'Ban ' + user.name)
            actions.append(ban)
          }
        }
        section.append(who, stats, actions)
        items.append(section)
      }
      const bans = $('bannedList')
      bans.replaceChildren()
      if (p.access.banned.size) bans.append(tag('h3', 'Banned identities'))
      for (const [id, name] of p.access.banned) {
        const row = tag('div', '', 'accessTools')
        row.append(
          tag('span', name),
          btn('Unban', () => {
            p.unban(id)
            this.drawPeople()
          }),
        )
        bans.append(row)
      }
    }
    people.forEach(([id, person], i) => {
      const report = recentReport(person.report, performance.now())
      const size = p.qualityFor(id)
      const stat = [
        report?.label ?? 'Measuring',
        formatPing(report?.ping ?? null),
        report?.buffer !== undefined ? report.buffer.toFixed(1) + ' s buffered' : '',
        p.active && p.host ? (size ? size + 'p' : p.primaryLabel) : '',
        p.preflight.results.get(id)?.mbps?.toFixed(1)
          ? p.preflight.results.get(id)!.mbps!.toFixed(1) + ' Mbps'
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
      const el = items.children[i]?.querySelector('.memberStats')
      if (el && el.textContent !== stat) el.textContent = stat
    })
  }
  private drawStreams() {
    const p = this.p
    const enabled =
      !!p.info &&
      !p.loading &&
      typeof VideoEncoder !== 'undefined' &&
      typeof VideoDecoder !== 'undefined'
    text(
      'streamHint',
      p.info
        ? 'Main · ' + p.primaryLabel + '. Select additional choices to offer viewers.'
        : 'Select a video to enable more qualities.',
    )
    const list = $('streamToggles')
    if (!list.children.length)
      for (const size of sizes) {
        const label = tag('label', size + 'p', 'check')
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.value = size
        input.onchange = () => {
          p.setExtra(size, input.checked)
          this.drawStreams()
        }
        label.prepend(input)
        list.append(label)
      }
    for (const box of list.querySelectorAll('input')) {
      if (!isSize(box.value)) continue
      const main = p.quality.mode === box.value
      box.checked = main || p.extra.has(box.value)
      box.disabled = !enabled || main
    }
    field('duck').checked = p.ducking
    const rows = p.performance.map(({ name, encoder }, idx) => {
      const state = encoder
        ? encoder.acceleration +
          ' · ' +
          encoder.speed.toFixed(2) +
          '× · ' +
          encoder.average.toFixed(2) +
          ' Mbps'
        : idx === 0 && p.quality.mode === 'original'
          ? 'Video passthrough'
          : 'Standby'
      return name + ' · ' + state
    })
    text('encoderStats', rows.join('\n'))
  }
  private drawPoll() {
    const p = this.p,
      q = p.poll
    show('voteButton', !!q)
    show('viewPoll', !!q)
    show('pollForm', !q)
    if (!q) {
      if (visible('ballot')) dialog.close()
      this.pollKey = ''
      return
    }
    text('voteButton', (q.closed ? 'Results · ' : 'Vote · ') + q.question)
    text('viewPoll', q.closed ? 'View results' : 'View current poll')
    const key = JSON.stringify([q, p.manages])
    if (key === this.pollKey) return
    this.pollKey = key
    text('pollTitle', q.question)
    const total = q.totals.reduce((a, b) => a + b, 0)
    const votes = $('votes')
    votes.replaceChildren()
    q.choices.forEach((option, i) => {
      const b = btn('', () => p.vote(i))
      b.append(tag('span', option), tag('b', String(q.totals[i])))
      b.setAttribute('aria-pressed', String(i === q.mine))
      b.disabled = q.closed
      b.style.setProperty('--vote', (100 * q.totals[i]) / Math.max(1, total) + '%')
      votes.append(b)
    })
    text(
      'pollCount',
      total +
        (total === 1 ? ' vote' : ' votes') +
        (q.closed ? ' · Closed' : ' · One vote per person. You can change yours.'),
    )
    show('closePoll', p.manages)
    text('closePoll', q.closed ? 'Dismiss results' : 'End voting')
  }
  private drawPlayback() {
    const p = this.p
    const video = p.video as VideoWithPiP
    const supported =
      !!(document.pictureInPictureEnabled && video.requestPictureInPicture) ||
      !!video.webkitSupportsPresentationMode?.('picture-in-picture')
    disable('pip', !supported)
    button(
      'pip',
      document.pictureInPictureElement === video ||
        video.webkitPresentationMode === 'picture-in-picture'
        ? 'Exit picture-in-picture'
        : 'Picture-in-picture',
    )
    text(
      'pipNote',
      supported
        ? 'The floating window shows the video without chat or page overlays.'
        : 'Picture-in-picture is unavailable in this browser.',
    )
    show('chapterBox', !!p.chapters.length)
    const key = JSON.stringify([p.chapters, p.canControl])
    if (this.chapterKey === key) return
    this.chapterKey = key
    const list = $('chapterList')
    list.replaceChildren()
    for (const c of p.chapters) {
      const b = btn('', () => {
        p.seek(c.t)
        dialog.close()
      })
      b.append(tag('span', c.title), tag('small', clock(Math.round(c.t))))
      b.disabled = !p.canControl
      list.append(b)
    }
  }
  private async pictureInPicture() {
    const video = this.p.video as VideoWithPiP
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture()
      else if (document.pictureInPictureEnabled && video.requestPictureInPicture)
        await video.requestPictureInPicture()
      else
        video.webkitSetPresentationMode?.(
          video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture',
        )
      dialog.close()
    } catch {
      text(
        'pipNote',
        'The browser declined picture-in-picture. Try again while the movie is playing.',
      )
    }
  }
  private drawVoices() {
    const voice = this.p.voice
    const ids = [...voice.members].filter((id) => this.p.people.has(id))
    const key = JSON.stringify(ids)
    if (key === this.voiceKey) return
    this.voiceKey = key
    const list = $('voiceLevels')
    list.replaceChildren()
    if (!ids.length) return
    list.append(tag('h3', 'Individual volume'))
    for (const id of ids) {
      const user = this.p.people.get(id)!
      const label = tag('label', user.name)
      const level = document.createElement('input')
      const value = tag('output', '')
      level.type = 'range'
      level.min = '0'
      level.max = '100'
      level.value = String(voice.volume(id) * 100)
      value.textContent = level.value + '%'
      level.oninput = () => {
        voice.setVolume(id, Number(level.value) / 100)
        value.textContent = level.value + '%'
      }
      label.append(value, level)
      list.append(label)
    }
  }
  private graphs(id: string) {
    const data = this.p.history
    const last = data.at(-1)
    if (this.lastGraph.has(id) && this.lastGraph.get(id) === last) return
    this.lastGraph.set(id, last)
    const box = $(id)
    box.replaceChildren()
    for (const [k, title, unit] of [
      ['up', 'Upload', 'Mbps'],
      ['down', 'Download', 'Mbps'],
      ['ping', 'Ping', 'ms'],
      ['buffer', 'Buffer', 's'],
    ] as const) {
      const cell = tag('div', '', 'chart')
      const v = last?.[k]
      cell.append(
        tag('small', title),
        tag('strong', v == null ? '—' : v.toFixed(k === 'ping' ? 0 : 1) + ' ' + unit),
      )
      const canvas = document.createElement('canvas')
      canvas.width = 500
      canvas.height = 92
      canvas.setAttribute('aria-hidden', 'true')
      const ctx = canvas.getContext('2d')
      if (ctx) {
        const max = Math.max(1, ...data.map((x) => x[k] ?? 0))
        ctx.strokeStyle = '#34343a'
        ctx.lineWidth = 1
        for (const y of [8, 48, 88]) {
          ctx.beginPath()
          ctx.moveTo(0, y)
          ctx.lineTo(500, y)
          ctx.stroke()
        }
        ctx.strokeStyle = k === 'up' || k === 'ping' ? '#ff8b7b' : '#80e2b7'
        ctx.lineWidth = 4
        ctx.lineJoin = 'round'
        ctx.beginPath()
        let gap = true
        data.forEach((row, i) => {
          const x = ((60 - data.length + i) * 498) / 59
          const value = row[k]
          if (value === null) {
            gap = true
            return
          }
          const y = 88 - (80 * value) / max
          if (gap) {
            ctx.moveTo(x - 3, y)
            gap = false
          }
          ctx.lineTo(x, y)
        })
        ctx.stroke()
      }
      cell.append(canvas)
      box.append(cell)
    }
  }
  draw() {
    const p = this.p
    if (!p.me || !p.voice) return
    show('dashboardButton', p.manages)
    label('dashboardButton', p.host ? 'Host dashboard' : 'Co-host dashboard')
    const enabled = !p.host && p.active && !!p.available.length
    show('viewerStreamRow', enabled)
    show('qualityChoice', enabled)
    const key = JSON.stringify([p.primaryLabel, p.available, p.state?.variant])
    if (this.sizeKey !== key) {
      this.sizeKey = key
      for (const id of ['myStream', 'viewerStream']) {
        const menu = select(id)
        menu.replaceChildren(new Option(p.primaryLabel + ' · Main', ''))
        for (const option of p.available) menu.add(new Option(option + 'p', option))
        menu.value = p.state?.variant ?? ''
      }
    }
    if (p.host)
      button(
        'moreQualities',
        p.available.length
          ? 1 + p.available.length + ' broadcast qualities'
          : 'Manage broadcast qualities',
      )
    const remaining = p.breakSeconds
    show('intermission', remaining > 0)
    show('finishBreak', p.manages)
    text('remaining', clock(remaining))
    this.drawPoll()
    if (visible('voicePanel')) this.drawVoices()
    if ($<HTMLDetailsElement>('details').open) this.graphs('graphs')
    if (p.link !== this.lastLink) {
      this.lastLink = p.link
      this.firstMessage = 'Invite replaced. Use Copy invite in the room header.'
      if (visible('manual')) dialog.close()
    }
    if (!visible('dashboard')) return
    if (!p.manages || (!p.host && this.tab === 'streams')) {
      dialog.close()
      return
    }
    const count = Math.max(0, p.people.size - 1)
    text(
      'dashSummary',
      count +
        (count === 1 ? ' viewer' : ' viewers') +
        ' · ' +
        (p.locked ? 'Locked' : 'Open') +
        ' · ' +
        (p.active ? p.mode : 'No broadcast'),
    )
    if (p.rotating || this.firstMessage) {
      text('dashMessage', p.rotating ? 'Replacing invite…' : this.firstMessage)
      this.firstMessage = ''
    }
    if (this.tab === 'participants') this.drawPeople()
    if (this.tab === 'streams') this.drawStreams()
    if (this.tab === 'network') {
      this.graphs('dashGraphs')
      text(
        'dashNetwork',
        'Path · ' +
          p.path +
          '   |   Cached · ' +
          formatBytes(p.cached) +
          '   |   Sent · ' +
          formatBytes(p.uploaded) +
          '   |   Retries · ' +
          p.transfer.retries,
      )
    }
    if (this.tab === 'activities') {
      text('takeBreak', remaining ? 'End break · ' + clock(remaining) : 'Start break')
      disable('takeBreak', !p.active)
    }
  }
  close() {
    this.events.abort()
    clearInterval(this.timer)
    clearTimeout(this.feedback)
    this.p.video.volume = this.roomVolume
    if (document.pictureInPictureElement === this.p.video)
      void document.exitPictureInPicture().catch(() => {})
    $('stage').classList.remove('ducked')
    delete $('stage').dataset.sizing
    for (const id of [
      'memberList',
      'bannedList',
      'encoderStats',
      'graphs',
      'dashGraphs',
      'voiceLevels',
      'chapterList',
      'votes',
      'streamToggles',
    ])
      $(id).replaceChildren()
    for (const id of [
      'intermission',
      'viewerStreamRow',
      'voteButton',
      'tapFeedback',
      'dashboardButton',
    ])
      show(id, false)
    field('question').value = field('choices').value = ''
    text('pollTitle', '')
    text('voteButton', '')
    this.clearConfirm()
  }
}
