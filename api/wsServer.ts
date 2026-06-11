import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'node:http';
import { CollaborationService } from './services/CollaborationService.js';

export function startWsServer(httpServer: ReturnType<typeof createServer>): CollaborationService {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/collab' });
  const collabService = new CollaborationService();
  collabService.start();

  wss.on('connection', (ws: WebSocket) => {
    const clientId = collabService.registerClient(ws);

    ws.on('message', (raw: Buffer | string) => {
      collabService.handleMessage(clientId, raw);
    });

    ws.on('close', () => {
      collabService.handleDisconnect(clientId);
    });

    ws.on('error', () => {
      collabService.handleDisconnect(clientId);
    });
  });

  wss.on('error', (err) => {
    console.error('WebSocket server error:', err.message);
  });

  return collabService;
}
