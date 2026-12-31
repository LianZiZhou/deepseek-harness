/** Fixture process that owns a listening socket and passes every unread connection to its parent. */

import { createServer, type AddressInfo } from 'node:net'

const server = createServer({ pauseOnConnect: true, noDelay: true }, (socket) => {
  process.send?.({ type: 'socket' }, socket)
})
server.listen(0, '127.0.0.1', () => {
  process.send?.({ type: 'bound', port: (server.address() as AddressInfo).port })
})
process.once('disconnect', () => { process.exit() })
