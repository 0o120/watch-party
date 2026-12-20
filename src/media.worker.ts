// Independent worker instances share one build so their on-demand codecs
// have the same cacheable URL. Only the encoder receives an output profile.
self.onmessage = async (event) => {
  try {
    const { handle } = event.data.profile
      ? await import('./encode.worker')
      : await import('./pack.worker')
    self.onmessage = handle
    await handle(event)
  } catch {
    self.postMessage({
      error: 'Could not load video processing. Refresh the page and try again.',
      actionable: true,
    })
  }
}
