import { createServer } from 'node:http';
import { PamAuthenticator } from './auth/pam.js';
import { UserSessionManager } from './server/user-session-manager.js';
import { VimoWebSocketServer } from './server/websocket-server.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const allowedOrigins = (
  process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173'
)
  .split(',')
  .filter(Boolean);
const server = createServer((request, response) => {
  if (request.url === '/healthz') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  response.writeHead(404);
  response.end();
});

const sessions = new UserSessionManager();
const websocket = new VimoWebSocketServer({
  server,
  authenticator: new PamAuthenticator(),
  sessions,
  allowedOrigins,
});

server.listen(port, host, () => {
  process.stdout.write(`Vimo listening on http://${host}:${port}\n`);
});

const shutdown = async () => {
  websocket.close();
  await sessions.close();
  server.close(() => process.exit(0));
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
