import type { WsMessage, CollabUser, CollabOperation, RoomState } from '../../shared/types.js';
import { randomUUID } from 'node:crypto';
import pako from 'pako';

interface ClientInfo {
  ws: import('ws').WebSocket;
  userId: string;
  name: string;
  email?: string;
  color: string;
  roomId: string | null;
  lastHeartbeat: number;
  subscribedRooms: Set<string>;
  cursorParagraphId?: string;
  cursorOffset?: number;
}

const CURSOR_COLORS = [
  '#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4',
  '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#f43f5e',
];

export class CollaborationService {
  private clients = new Map<string, ClientInfo>();
  private rooms = new Map<string, RoomState>();
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private static readonly HEARTBEAT_TIMEOUT = 30000;
  private static readonly HEARTBEAT_INTERVAL = 10000;
  private static readonly CLEANUP_INTERVAL = 60000;
  private static readonly MAX_OPS_PER_ROOM = 500;

  start(): void {
    this.heartbeatInterval = setInterval(() => this.checkHeartbeats(), CollaborationService.HEARTBEAT_INTERVAL);
    this.cleanupInterval = setInterval(() => this.cleanupStaleRooms(), CollaborationService.CLEANUP_INTERVAL);
  }

  stop(): void {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
  }

  private checkHeartbeats(): void {
    const now = Date.now();
    for (const [clientId, client] of this.clients) {
      if (now - client.lastHeartbeat > CollaborationService.HEARTBEAT_TIMEOUT) {
        this.handleDisconnect(clientId);
      }
    }
  }

  private cleanupStaleRooms(): void {
    for (const [roomId, room] of this.rooms) {
      if (room.users.length === 0 && Date.now() - room.lastModified > 3600000) {
        this.rooms.delete(roomId);
      }
    }
  }

  registerClient(ws: import('ws').WebSocket): string {
    const userId = randomUUID();
    const color = CURSOR_COLORS[this.clients.size % CURSOR_COLORS.length];
    this.clients.set(userId, {
      ws,
      userId,
      name: `用户${userId.slice(0, 4)}`,
      color,
      roomId: null,
      lastHeartbeat: Date.now(),
      subscribedRooms: new Set(),
    });
    return userId;
  }

  handleMessage(clientId: string, raw: Buffer | string): void {
    try {
      let data: Uint8Array;
      if (typeof raw === 'string') {
        data = new TextEncoder().encode(raw);
      } else {
        data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      }

      let msg: WsMessage;
      try {
        const decompressed = pako.inflate(data, { to: 'string' });
        msg = JSON.parse(decompressed);
      } catch {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
      }

      const client = this.clients.get(clientId);
      if (!client) return;

      client.lastHeartbeat = Date.now();

      switch (msg.type) {
        case 'join':
          this.handleJoin(clientId, msg);
          break;
        case 'leave':
          this.handleLeave(clientId, msg.roomId);
          break;
        case 'op':
          this.handleOperation(clientId, msg);
          break;
        case 'cursor':
          this.handleCursor(clientId, msg);
          break;
        case 'heartbeat':
          this.sendToClient(clientId, {
            type: 'heartbeat_ack',
            roomId: msg.roomId,
            userId: clientId,
            timestamp: Date.now(),
          });
          break;
        case 'reconnect':
          this.handleReconnect(clientId, msg);
          break;
        case 'conflict_resolve':
          this.handleConflictResolve(clientId, msg);
          break;
        default:
          break;
      }
    } catch {
      console.error('Failed to handle message');
    }
  }

  handleDisconnect(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    if (client.roomId) {
      this.handleLeave(clientId, client.roomId);
    }

    for (const roomId of client.subscribedRooms) {
      const room = this.rooms.get(roomId);
      if (room) {
        room.users = room.users.filter((u) => u.userId !== clientId);
        this.broadcastToRoom(roomId, {
          type: 'presence',
          roomId,
          userId: clientId,
          timestamp: Date.now(),
          data: { users: room.users },
        }, clientId);
      }
    }

    try {
      client.ws.close();
    } catch { /* already closed */ }
    this.clients.delete(clientId);
  }

  private handleJoin(clientId: string, msg: WsMessage): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    if (client.roomId && client.roomId !== msg.roomId) {
      this.handleLeave(clientId, client.roomId);
    }

    const roomId = msg.roomId;
    const joinData = msg.data as { name?: string; email?: string; docId?: string } | undefined;

    if (joinData?.name) {
      client.name = joinData.name;
    }
    if (joinData?.email) {
      client.email = joinData.email;
    }

    client.roomId = roomId;
    client.subscribedRooms.add(roomId);

    if (!this.rooms.has(roomId)) {
      this.rooms.set(roomId, {
        roomId,
        docId: joinData?.docId || roomId,
        users: [],
        operations: [],
        lastModified: Date.now(),
      });
    }

    const room = this.rooms.get(roomId)!;
    const user: CollabUser = {
      userId: clientId,
      name: client.name,
      email: client.email,
      color: client.color,
      lastActiveAt: Date.now(),
    };

    if (!room.users.find((u) => u.userId === clientId)) {
      room.users.push(user);
    }

    this.sendToClient(clientId, {
      type: 'full_sync',
      roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: {
        operations: room.operations,
        users: room.users,
        lamportClock: room.operations.length,
      },
    });

    this.broadcastToRoom(roomId, {
      type: 'presence',
      roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: { users: room.users },
    }, clientId);

    this.broadcastToRoom(roomId, {
      type: 'join',
      roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: { user },
    }, clientId);
  }

  private handleLeave(clientId: string, roomId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    const room = this.rooms.get(roomId);
    if (room) {
      room.users = room.users.filter((u) => u.userId !== clientId);
      this.broadcastToRoom(roomId, {
        type: 'leave',
        roomId,
        userId: clientId,
        timestamp: Date.now(),
      }, clientId);

      if (room.users.length === 0 && Date.now() - room.lastModified > 1800000) {
        this.rooms.delete(roomId);
      }
    }

    client.roomId = null;
    client.subscribedRooms.delete(roomId);
  }

  private handleOperation(clientId: string, msg: WsMessage): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    const room = this.rooms.get(msg.roomId);
    if (!room) return;

    const op = msg.data as CollabOperation;
    if (!op) return;

    room.operations.push(op);
    room.lastModified = Date.now();

    if (room.operations.length > CollaborationService.MAX_OPS_PER_ROOM) {
      room.operations = room.operations.slice(-CollaborationService.MAX_OPS_PER_ROOM);
    }

    this.broadcastToRoom(msg.roomId, {
      type: 'op',
      roomId: msg.roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: op,
    }, clientId);
  }

  private handleCursor(clientId: string, msg: WsMessage): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    const cursorData = msg.data as { paragraphId: string; offset: number } | undefined;
    if (!cursorData) return;

    client.cursorParagraphId = cursorData.paragraphId;
    client.cursorOffset = cursorData.offset;

    const room = this.rooms.get(msg.roomId);
    if (room) {
      const user = room.users.find((u) => u.userId === clientId);
      if (user) {
        user.cursorParagraphId = cursorData.paragraphId;
        user.cursorOffset = cursorData.offset;
        user.lastActiveAt = Date.now();
      }
    }

    this.broadcastToRoom(msg.roomId, {
      type: 'cursor',
      roomId: msg.roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: {
        userId: clientId,
        paragraphId: cursorData.paragraphId,
        offset: cursorData.offset,
        color: client.color,
        name: client.name,
      },
    }, clientId);
  }

  private handleReconnect(clientId: string, msg: WsMessage): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    const roomId = msg.roomId;
    const room = this.rooms.get(roomId);
    if (!room) return;

    const lastClock = (msg.data as { lastLamportClock?: number })?.lastLamportClock || 0;
    const missedOps = room.operations.filter((op) => op.lamportClock > lastClock);

    client.roomId = roomId;
    client.subscribedRooms.add(roomId);

    const user: CollabUser = {
      userId: clientId,
      name: client.name,
      email: client.email,
      color: client.color,
      lastActiveAt: Date.now(),
    };

    if (!room.users.find((u) => u.userId === clientId)) {
      room.users.push(user);
    }

    this.sendToClient(clientId, {
      type: 'sync',
      roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: {
        missedOperations: missedOps,
        users: room.users,
        currentLamportClock: room.operations.length,
      },
    });

    this.broadcastToRoom(roomId, {
      type: 'presence',
      roomId,
      userId: clientId,
      timestamp: Date.now(),
      data: { users: room.users },
    }, clientId);
  }

  private handleConflictResolve(_clientId: string, msg: WsMessage): void {
    const room = this.rooms.get(msg.roomId);
    if (!room) return;

    this.broadcastToRoom(msg.roomId, {
      type: 'conflict_resolve',
      roomId: msg.roomId,
      userId: msg.userId,
      timestamp: Date.now(),
      data: msg.data,
    });
  }

  private broadcastToRoom(roomId: string, msg: WsMessage, excludeClientId?: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    for (const user of room.users) {
      if (user.userId === excludeClientId) continue;

      const client = this.clients.get(user.userId);
      if (!client) continue;

      if (!client.subscribedRooms.has(roomId)) continue;

      this.sendToClient(user.userId, msg);
    }
  }

  private sendToClient(clientId: string, msg: WsMessage): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    try {
      const json = JSON.stringify(msg);
      const compressed = pako.deflate(json);
      client.ws.send(compressed);
    } catch {
      console.error(`Failed to send to client ${clientId}`);
    }
  }

  getRoomState(roomId: string): RoomState | undefined {
    return this.rooms.get(roomId);
  }

  getOnlineCount(roomId: string): number {
    return this.rooms.get(roomId)?.users.length ?? 0;
  }
}
