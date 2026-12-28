import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { UserSessionManager } from '../src/server/user-session-manager.js';

class FakeSocket extends EventEmitter {
  readyState = 1;

  close(code, reason) {
    this.readyState = 3;
    this.closeInfo = { code, reason };
    this.emit('close');
  }
}

class FakeNeovim extends EventEmitter {
  static starts = 0;
  static stops = 0;

  async start() {
    FakeNeovim.starts += 1;
  }

  async stop() {
    FakeNeovim.stops += 1;
  }
}

test('shares one Neovim process between sessions of the same Linux user', async () => {
  FakeNeovim.starts = 0;
  const manager = new UserSessionManager({
    createNeovim: () => new FakeNeovim(),
  });
  const first = await manager.connect('alice', new FakeSocket());
  const second = await manager.connect('alice', new FakeSocket());
  assert.equal(first.nvim, second.nvim);
  assert.equal(FakeNeovim.starts, 1);
});

test('does not stop the process while another session remains connected', async () => {
  FakeNeovim.stops = 0;
  const manager = new UserSessionManager({
    createNeovim: () => new FakeNeovim(),
    idleTimeoutMs: 5,
  });
  const firstSocket = new FakeSocket();
  const secondSocket = new FakeSocket();
  const first = await manager.connect('alice', firstSocket);
  await manager.connect('alice', secondSocket);
  firstSocket.emit('close');
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(FakeNeovim.stops, 0);
  secondSocket.emit('close');
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(FakeNeovim.stops, 1);
  first.disconnect();
});

test('starts only one Neovim process when sessions connect concurrently', async () => {
  FakeNeovim.starts = 0;
  let releaseStart;
  const startGate = new Promise((resolve) => {
    releaseStart = resolve;
  });
  class DelayedNeovim extends FakeNeovim {
    async start() {
      FakeNeovim.starts += 1;
      await startGate;
    }
  }
  const manager = new UserSessionManager({
    createNeovim: () => new DelayedNeovim(),
  });
  const first = manager.connect('alice', new FakeSocket());
  const second = manager.connect('alice', new FakeSocket());
  assert.equal(FakeNeovim.starts, 1);
  releaseStart();
  const [firstSession, secondSession] = await Promise.all([first, second]);
  assert.equal(firstSession.nvim, secondSession.nvim);
});

test('keeps Neovim processes isolated between Linux users', async () => {
  FakeNeovim.starts = 0;
  const manager = new UserSessionManager({
    createNeovim: () => new FakeNeovim(),
  });
  const alice = await manager.connect('alice', new FakeSocket());
  const bob = await manager.connect('bob', new FakeSocket());
  assert.notEqual(alice.nvim, bob.nvim);
  assert.equal(FakeNeovim.starts, 2);
});

test('waits for a stopping Neovim process before creating its replacement', async () => {
  FakeNeovim.starts = 0;
  let releaseStop;
  const stopGate = new Promise((resolve) => {
    releaseStop = resolve;
  });
  class DelayedStopNeovim extends FakeNeovim {
    async stop() {
      FakeNeovim.stops += 1;
      await stopGate;
    }
  }
  const manager = new UserSessionManager({
    createNeovim: () => new DelayedStopNeovim(),
    idleTimeoutMs: 5,
  });
  const socket = new FakeSocket();
  await manager.connect('alice', socket);
  socket.emit('close');
  await new Promise((resolve) => setTimeout(resolve, 10));

  const reconnect = manager.connect('alice', new FakeSocket());
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(FakeNeovim.starts, 1);
  releaseStop();
  await reconnect;
  assert.equal(FakeNeovim.starts, 2);
});

test('waits for startup to finish before shutting down during server close', async () => {
  FakeNeovim.starts = 0;
  FakeNeovim.stops = 0;
  let releaseStart;
  const startGate = new Promise((resolve) => {
    releaseStart = resolve;
  });
  class DelayedStartNeovim extends FakeNeovim {
    async start() {
      FakeNeovim.starts += 1;
      await startGate;
    }
  }
  const manager = new UserSessionManager({
    createNeovim: () => new DelayedStartNeovim(),
  });
  const pendingConnect = manager.connect('alice', new FakeSocket());
  const shutdown = manager.close();
  releaseStart();
  await shutdown;
  await assert.rejects(
    pendingConnect,
    /WebSocket closed during Neovim startup/,
  );
  assert.equal(FakeNeovim.stops, 1);
});
