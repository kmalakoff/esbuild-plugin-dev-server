import type { Server } from 'http';
import { WebSocket, WebSocketServer } from 'ws';

export default function socketServer(server: Server) {
  const wss = new WebSocketServer({ server, path: '/esbuild' });
  // a socket error is followed by close, which removes the client from wss.clients
  wss.on('connection', (socket) => socket.on('error', () => {}));

  return function write(result: unknown): void {
    const message = JSON.stringify(result);
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) client.send(message);
    });
  };
}
