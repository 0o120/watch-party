import { mapDisplay, hdrLabel, type Processing } from './hdr'
import type { Info } from './protocol'
import { ToneMapper } from './tone-map'

export function pictureControls(video: HTMLVideoElement) {
  const canvas = document.querySelector<HTMLCanvasElement>('#mappedVideo')!
  const panel = document.getElementById('tuning')!
  const button = document.getElementById('adjust')!
  const status = document.getElementById('localColor')!
  const sliders = Array.from(panel.querySelectorAll('input'))
  const screen = matchMedia('(dynamic-range: high)')
  let source: Info | undefined
  let selection: Processing = 'auto'
  let renderer: ToneMapper | undefined
  let callback = 0
  let failed = false

  function adjust() {
    const [brightness, contrast, shadows] = sliders.map((s) => s.valueAsNumber)
    for (const slider of sliders)
      document.getElementById(slider.id + 'Value')!.textContent = slider.value + '%'
    const filters = []
    if (shadows) {
      // Lift or deepen dark tones while pinning black, white and bright details.
      const table = Array.from({ length: 33 }, (_, i) => {
        const x = i / 32
        return (x + shadows * 0.017 * x * (1 - x) ** 3).toFixed(5)
      }).join(' ')
      for (const channel of document.querySelectorAll('#shadowCurve feComponentTransfer > *'))
        channel.setAttribute('tableValues', table)
      filters.push('url(#shadowCurve)')
    }
    if (contrast !== 100) filters.push('contrast(' + contrast + '%)')
    if (brightness !== 100) filters.push('brightness(' + brightness + '%)')
    video.style.filter = canvas.style.filter = filters.join(' ')
  }
  function reset() {
    for (const slider of sliders) slider.value = slider.defaultValue
    adjust()
  }
  function toggle(open: boolean) {
    button.setAttribute('aria-expanded', String(open))
    panel.hidden = !open
  }
  for (const slider of sliders) slider.oninput = adjust
  document.getElementById('resetPicture')!.onclick = reset
  button.onclick = () => toggle(!!panel.hidden)
  document.addEventListener('pointerdown', (e) => {
    const target = e.target as Node
    if (!panel.hidden && !button.contains(target) && !panel.contains(target)) toggle(false)
  })
  document.addEventListener('keydown', (e) => {
    if (!panel.hidden && e.key === 'Escape') {
      toggle(false)
      button.focus()
    }
  })
  function release() {
    if (callback) video.cancelVideoFrameCallback(callback)
    callback = 0
    renderer?.close()
    renderer = undefined
    canvas.hidden = true
    canvas.width = canvas.height = 1
  }
  function draw() {
    const hdr = source?.hdr
    if (!hdr || failed || video.readyState < 2 || !mapDisplay(selection, screen.matches)) return
    try {
      renderer ??= new ToneMapper(canvas, hdr)
      const scale = Math.min(
        1,
        (Math.max(1, video.clientWidth) * devicePixelRatio) / video.videoWidth,
        (Math.max(1, video.clientHeight) * devicePixelRatio) / video.videoHeight,
      )
      const w = Math.max(1, Math.round(video.videoWidth * scale)),
        h = Math.max(1, Math.round(video.videoHeight * scale))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const frame = new VideoFrame(video)
      try {
        renderer.draw(frame)
      } finally {
        frame.close()
      }
      canvas.hidden = false
      if (video.requestVideoFrameCallback && !callback)
        callback = video.requestVideoFrameCallback(() => {
          callback = 0
          draw()
        })
    } catch {
      failed = true
      release()
      status.textContent = hdrLabel(hdr) + ' · Browser rendering (GPU mapping unavailable)'
    }
  }
  function refresh() {
    release()
    failed = false
    if (!source) {
      toggle(false)
      reset()
      return
    }
    status.textContent = source.hdr
      ? hdrLabel(source.hdr) +
        (mapDisplay(selection, screen.matches) ? ' → SDR on this screen' : ' · Native playback')
      : source.mapped
        ? hdrLabel(source.mapped) + ' → SDR by host'
        : 'SDR'
    draw()
  }
  screen.addEventListener('change', refresh)
  video.addEventListener('emptied', release)
  for (const event of ['loadeddata', 'seeked', 'playing']) video.addEventListener(event, draw)
  video.addEventListener('timeupdate', () => {
    if (!video.requestVideoFrameCallback) draw()
  })
  new ResizeObserver(draw).observe(video)
  return {
    update(info: Info | undefined, mode: Processing) {
      if (info === source && mode === selection) return
      selection = mode
      source = info
      refresh()
    },
    reset() {
      source = undefined
      refresh()
    },
    get label() {
      return status.textContent ?? '—'
    },
  }
}
