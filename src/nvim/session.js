import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

export class NeovimSession extends EventEmitter {
  #process;
  #nvim;
  #closed = false;

  constructor({
    username,
    executable = '/usr/sbin/runuser',
    nvimPath = 'nvim',
  }) {
    super();
    this.username = username;
    this.executable = executable;
    this.nvimPath = nvimPath;
  }

  async start() {
    if (this.#process) throw new Error('Neovim session already started');

    this.#process = spawn(
      this.executable,
      [
        '-u',
        this.username,
        '--',
        this.nvimPath,
        '--headless',
        '--embed',
        '--cmd',
        'cd ~',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.#process.stderr.on('data', (chunk) =>
      this.emit('stderr', chunk.toString()),
    );
    this.#process.once('error', (error) => this.#fail(error));
    this.#process.once('exit', (code, signal) => {
      this.#closed = true;
      this.emit('exit', { code, signal });
    });

    const { attach } = await import('neovim');
    this.#nvim = attach({ proc: this.#process });
    await this.#nvim.apiInfo;
    this.#nvim.on('notification', (method, args) => {
      this.emit('notification', { method, args });
    });
    this.emit('ready');
    return this;
  }

  async command(command) {
    this.#assertAvailable();
    return this.#nvim.command(command);
  }

  async input(keys) {
    this.#assertAvailable();
    return this.#nvim.lua('return vim.api.nvim_input(...)', [keys]);
  }

  async getState() {
    this.#assertAvailable();
    return this.#nvim.lua(`
      local current_buffer = vim.api.nvim_get_current_buf()
      local buffers = {}
      for _, buffer in ipairs(vim.api.nvim_list_bufs()) do
        vim.api.nvim_buf_attach(buffer, false, {})
        table.insert(buffers, {
          id = buffer,
          name = vim.api.nvim_buf_get_name(buffer),
          loaded = vim.api.nvim_buf_is_loaded(buffer),
          modified = vim.api.nvim_get_option_value('modified', { buf = buffer }),
        })
      end
      return {
        mode = vim.api.nvim_get_mode(),
        buffers = buffers,
        currentBuffer = current_buffer,
        cursor = vim.api.nvim_win_get_cursor(0),
        lines = vim.api.nvim_buf_get_lines(current_buffer, 0, -1, false),
      }
    `);
  }

  async stop() {
    if (this.#closed) return;
    try {
      await this.command('qa!');
    } finally {
      this.#process?.kill();
      this.#closed = true;
    }
  }

  #assertAvailable() {
    if (!this.#nvim || this.#closed)
      throw new Error('Neovim session is not available');
  }

  #fail(error) {
    this.#closed = true;
    this.emit('failure', error);
  }
}
