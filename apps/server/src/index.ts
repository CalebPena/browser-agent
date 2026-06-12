import { WebSocketServer } from 'ws'
import { attachClient } from './ws-router.js'
import { getServerPort } from './config.js'

const PORT = getServerPort()
const HOST = '127.0.0.1'

const server = new WebSocketServer({ host: HOST, port: PORT })

server.on('connection', (ws, req) => {
  const remote = req.socket.remoteAddress
  if (remote && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
    ws.close(1008, 'local connections only')
    return
  }
  attachClient(ws)
})

server.on('listening', () => {
  console.log(`Browser Agent server listening on ws://${HOST}:${PORT}`)
})
