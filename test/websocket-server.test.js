import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import WebSocket from 'ws';
import { VimoWebSocketServer } from '../src/server/websocket-server.js';

class FakeNeovim extends EventEmitter {
  commands = [];
  inputs = [];

  async getState() {
    return {
      mode: { mode: 'n', blocking: false },
      buffers: [],
      currentBuffer: 1,
      cursor: [1, 0],
      lines: ['test'],
    };
  }

  async command(command) {
    this.commands.push(command);
  }

  async input(keys) {
    this.inputs.push(keys);
  }
}

async function createTestServer({ validPassword = true } = {}) {
  const server = createServer();
  const nvim = new FakeNeovim();
  const authenticationCalls = [];
  const websocket = new VimoWebSocketServer({
    server,
    authenticator: {
      async authenticate(...args) {
        authenticationCalls.push(args);
        return validPassword;
      },
    },
    sessions: {
      async connect() {
        return { nvim };
      },
    },
    allowedOrigins: ['http://vimo.test'],
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return {
    nvim,
    authenticationCalls,
    url: `ws://127.0.0.1:${address.port}/api/session`,
    async close() {
      websocket.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function createMessageReader(socket) {
  const messages = [];
  const waiters = [];
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const resolve = waiters.shift();
    if (resolve) resolve(message);
    else messages.push(message);
  });
  return () => {
    if (messages.length) return Promise.resolve(messages.shift());
    return new Promise((resolve) => waiters.push(resolve));
  };
}

test('authenticates over WebSocket and forwards commands and input to Neovim', async () => {
  const server = await createTestServer();
  const socket = new WebSocket(server.url, { origin: 'http://vimo.test' });
  const opened = once(socket, 'open');
  const nextMessage = createMessageReader(socket);
  try {
    await opened;
    socket.send(
      JSON.stringify({
        type: 'authenticate',
        username: 'alice',
        password: 'secret',
      }),
    );
    assert.equal((await nextMessage(socket)).type, 'authenticated');
    assert.equal((await nextMessage(socket)).type, 'state');
    assert.equal(server.authenticationCalls[0][0], 'alice');
    assert.equal(server.authenticationCalls[0][1], 'secret');
    assert.ok(server.authenticationCalls[0][2]);

    socket.send(JSON.stringify({ type: 'input', requestId: 'i1', keys: 'iX' }));
    socket.send(
      JSON.stringify({ type: 'command', requestId: 'c1', command: 'write' }),
    );
    assert.equal((await nextMessage()).type, 'state');
    assert.deepEqual(await nextMessage(), {
      type: 'input_result',
      requestId: 'i1',
      ok: true,
    });
    assert.equal((await nextMessage()).type, 'state');
    assert.deepEqual(await nextMessage(), {
      type: 'command_result',
      requestId: 'c1',
      ok: true,
    });
    assert.deepEqual(server.nvim.inputs, ['iX']);
    assert.deepEqual(server.nvim.commands, ['write']);
  } finally {
    socket.close();
    await server.close();
  }
});

test('rejects WebSocket connections from untrusted origins', async () => {
  const server = await createTestServer();
  const socket = new WebSocket(server.url, { origin: 'http://attacker.test' });
  try {
    const [code] = await once(socket, 'close');
    assert.equal(code, 1008);
  } finally {
    await server.close();
  }
});

test('rejects invalid Linux credentials', async () => {
  const server = await createTestServer({ validPassword: false });
  const socket = new WebSocket(server.url, { origin: 'http://vimo.test' });
  const opened = once(socket, 'open');
  const nextMessage = createMessageReader(socket);
  try {
    await opened;
    const closed = once(socket, 'close');
    socket.send(
      JSON.stringify({
        type: 'authenticate',
        username: 'alice',
        password: 'incorrect',
      }),
    );
    const [code] = await closed;
    assert.equal(code, 1008);
  } finally {
    await server.close();
  }
});
