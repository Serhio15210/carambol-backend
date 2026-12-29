import { INestApplication } from '@nestjs/common';
import { AddressInfo } from 'net';
import { io, Socket } from 'socket.io-client';

// Sockets need a real port (supertest works in memory): listen on a free one, once per test file.
export async function listenOnFreePort(app: INestApplication): Promise<string> {
  await app.listen(0);
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://localhost:${port}`;
}

// A client of the /admin namespace. reconnection: false, so a refused socket stays closed in tests.
// origin: pretend to be a browser page on that site (a browser always sends its Origin).
export function adminSocket(baseUrl: string, token?: string, origin?: string): Socket {
  return io(`${baseUrl}/admin`, {
    auth: token ? { token } : {},
    extraHeaders: origin ? { Origin: origin } : {},
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

// Resolves 'connected', or 'disconnected' when the server closes the socket right after connecting.
export function connectionOutcome(socket: Socket): Promise<'connected' | 'disconnected'> {
  return new Promise((resolve) => {
    socket.on('disconnect', () => resolve('disconnected'));
    socket.on('connect_error', () => resolve('disconnected'));
    socket.on('connect', () => {
      // The server may accept the transport and then disconnect in handleConnection: wait a moment.
      setTimeout(() => resolve(socket.connected ? 'connected' : 'disconnected'), 200);
    });
  });
}
