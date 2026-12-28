import { NeovimSession } from '../nvim/session.js';

export class UserSessionManager {
  #users = new Map();

  constructor({
    createNeovim = (options) => new NeovimSession(options),
    idleTimeoutMs = 60_000,
  } = {}) {
    this.createNeovim = createNeovim;
    this.idleTimeoutMs = idleTimeoutMs;
  }

  async connect(username, socket) {
    let entry = this.#users.get(username);
    if (!entry) {
      entry = {
        sessions: new Map(),
        pendingSockets: new Set(),
        startup: null,
        nvim: null,
        idleTimer: null,
        stopping: null,
      };
      this.#users.set(username, entry);
    }

    if (entry.stopping) {
      await entry.stopping;
      if (socket.readyState === 3)
        throw new Error('WebSocket closed during Neovim startup');
      return this.connect(username, socket);
    }

    entry.pendingSockets.add(socket);
    socket.once('close', () => entry.pendingSockets.delete(socket));
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    if (!entry.startup) {
      entry.startup = (async () => {
        const nvim = this.createNeovim({ username });
        await nvim.start();
        entry.nvim = nvim;
        nvim.once('exit', () => this.#dispose(username, entry, true));
        nvim.once('failure', () => this.#dispose(username, entry, true));
      })();
    }

    try {
      await entry.startup;
    } catch (error) {
      entry.pendingSockets.delete(socket);
      if (this.#users.get(username) === entry) this.#users.delete(username);
      throw error;
    }

    if (entry.stopping) {
      await entry.stopping;
      if (socket.readyState === 3)
        throw new Error('WebSocket closed during Neovim startup');
      return this.connect(username, socket);
    }

    entry.pendingSockets.delete(socket);
    if (socket.readyState === 3) {
      entry.idleTimer = setTimeout(
        () => this.#dispose(username, entry),
        this.idleTimeoutMs,
      );
      entry.idleTimer.unref?.();
      throw new Error('WebSocket closed during Neovim startup');
    }

    const sessionId = Symbol(username);
    entry.sessions.set(sessionId, socket);
    const disconnect = () => {
      if (
        !entry.sessions.delete(sessionId) ||
        entry.sessions.size > 0 ||
        this.#users.get(username) !== entry
      )
        return;
      entry.idleTimer = setTimeout(
        () => this.#dispose(username, entry),
        this.idleTimeoutMs,
      );
      entry.idleTimer.unref?.();
    };
    socket.once('close', disconnect);
    socket.once('error', disconnect);
    return { nvim: entry.nvim, disconnect };
  }

  async close() {
    const entries = [...this.#users.entries()];
    await Promise.all(
      entries.map(([username, entry]) => this.#dispose(username, entry, true)),
    );
  }

  async #dispose(username, entry, force = false) {
    if (
      this.#users.get(username) !== entry ||
      (!force && entry.sessions.size > 0)
    )
      return;
    if (entry.stopping) return entry.stopping;

    clearTimeout(entry.idleTimer);
    entry.stopping = (async () => {
      if (force) await entry.startup?.catch(() => {});
      if (force) {
        for (const socket of entry.pendingSockets)
          socket.close?.(1011, 'Server shutting down');
        entry.pendingSockets.clear();
        for (const socket of entry.sessions.values())
          socket.close?.(1011, 'Neovim process exited');
        entry.sessions.clear();
      }
      await entry.nvim?.stop();
      if (this.#users.get(username) === entry) this.#users.delete(username);
    })();
    await entry.stopping;
  }
}
