// Intercept only Nostr signaling in Playwright. Peers still perform the full
// Trystero handshake, ICE negotiation and room traffic over real data channels.
export function localRelay() {
  const clients = new Map()
  return async (context) =>
    context.routeWebSocket(/^wss:\/\//, (ws) => {
      let sub = ''
      ws.onClose(() => clients.delete(ws))
      ws.onMessage((raw) => {
        const [kind, arg, filter] = JSON.parse(String(raw))
        if (kind === 'REQ') {
          sub = arg
          clients.set(ws, { sub, topics: filter['#x'] })
          ws.send(JSON.stringify(['EOSE', sub]))
        } else if (kind === 'EVENT') {
          for (const [other, c] of clients)
            if (other !== ws && other.url() === ws.url() && c.topics.includes(arg.tags[0][1]))
              other.send(JSON.stringify(['EVENT', c.sub, arg]))
          ws.send(JSON.stringify(['OK', arg.id, true, '']))
        } else if (kind === 'CLOSE') clients.delete(ws)
      })
    })
}
