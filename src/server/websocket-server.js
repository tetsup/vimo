import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

const send = (socket, type, payload = {}) => {
  if (socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ type, ...payload }));
};

export class VimoWebSocketServer {
  constructor({ server, authenticator, sessions, allowedOrigins = [] }) {
    this.authenticator = authenticator;
    this.sessions = sessions;
    this.allowedOrigins = new Set(allowedOrigins);
    this.wss = new WebSocketServer({
      server,
      path: '/api/session',
      maxPayload: 1024 * 1024,
    });
    this.wss.on('connection', (socket, request) =>
      this.#handle(socket, request),
    );
  }

  async #handle(socket, request) {
    const origin = request.headers.origin;
    if (!origin || !this.allowedOrigins.has(origin)) {
      socket.close(1008, 'Origin not allowed');
      return;
    }

    let authenticating = false;
    const authTimeout = setTimeout(
      () => socket.close(1008, 'Authentication timeout'),
      10_000,
    );
    authTimeout.unref?.();
    const authenticate = async (message) => {
      if (authenticating) return;
      authenticating = true;
      if (
        message.type !== 'authenticate' ||
        typeof message.username !== 'string' ||
        !/^[a-z_][a-z0-9_.-]{0,31}$/.test(message.username) ||
        typeof message.password !== 'string'
      ) {
        socket.close(1008, 'Authentication required');
        return;
      }
      try {
        const valid = await this.authenticator.authenticate(
          message.username,
          message.password,
          request.socket.remoteAddress,
        );
        if (!valid) {
          socket.close(1008, 'Authentication failed');
          return;
        }
        clearTimeout(authTimeout);
        socket.off('message', onMessage);
        await this.#openSession(socket, message.username);
      } catch {
        socket.close(1011, 'Session startup failed');
      }
    };
    const onMessage = (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        socket.close(1007, 'Invalid JSON');
        return;
      }
      void authenticate(message);
    };
    socket.on('message', onMessage);
  }

  async #openSession(socket, username) {
    const { nvim } = await this.sessions.connect(username, socket);
    const onNotification = async () => {
      try {
        send(socket, 'state', await nvim.getState());
      } catch (error) {
        send(socket, 'error', { message: error.message });
      }
    };
    nvim.on('notification', onNotification);
    socket.once('close', () => nvim.off('notification', onNotification));
    socket.once('error', () => nvim.off('notification', onNotification));
    send(socket, 'authenticated', { sessionId: randomUUID() });
    send(socket, 'state', await nvim.getState());

    let messageQueue = Promise.resolve();
    socket.on('message', (data) => {
      messageQueue = messageQueue
        .then(() => this.#handleClientMessage(socket, nvim, data))
        .catch((error) => send(socket, 'error', { message: error.message }));
    });
  }

  async #handleClientMessage(socket, nvim, data) {
    let message;
    try {
      message = JSON.parse(data.toString());
      if (message.type === 'command' && typeof message.command === 'string') {
        await nvim.command(message.command);
        send(socket, 'state', await nvim.getState());
        send(socket, 'command_result', {
          requestId: message.requestId,
          ok: true,
        });
      } else if (message.type === 'input' && typeof message.keys === 'string') {
        await nvim.input(message.keys);
        send(socket, 'state', await nvim.getState());
        send(socket, 'input_result', {
          requestId: message.requestId,
          ok: true,
        });
      } else if (message.type === 'get_state') {
        send(socket, 'state', {
          requestId: message.requestId,
          ...(await nvim.getState()),
        });
      } else {
        send(socket, 'error', {
          requestId: message.requestId,
          message: 'Unsupported message',
        });
      }
    } catch (error) {
      send(socket, 'error', {
        requestId: message?.requestId,
        message: error.message,
      });
    }
  }

  close() {
    for (const socket of this.wss.clients)
      socket.close(1001, 'Server shutting down');
    this.wss.close();
  }
}
