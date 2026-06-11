import pako from 'pako';
import type { WsMessage, CollabOperation } from '../types';

type WsClientCallback = (msg: WsMessage) => void;

const OFFLINE_QUEUE_KEY = 'collab_offline_queue';
const WS_RECONNECT_BASE_DELAY = 1000;
const WS_RECONNECT_MAX_DELAY = 30000;
const WS_HEARTBEAT_INTERVAL = 15000;
const WS_HEARTBEAT_TIMEOUT = 35000;

export class WsClient {
  private ws: WebSocket | null = null;
  private url: string;
  private userId: string;
  private roomId: string | null = null;
  private docId: string | null = null;
  private userName = '';
  private userEmail = '';

  private connected = false;
  private connecting = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHeartbeatAck = 0;
  private lastLamportClock = 0;

  private onMessageCallbacks: WsClientCallback[] = [];
  private onConnectionChangeCallbacks: ((connected: boolean) => void)[] = [];

  constructor(url: string, userId: string) {
    this.url = url;
    this.userId = userId;
  }

  setUserInfo(name: string, email?: string): void {
    this.userName = name;
    this.userEmail = email || '';
  }

  onMessage(cb: WsClientCallback): () => void {
    this.onMessageCallbacks.push(cb);
    return () => {
      this.onMessageCallbacks = this.onMessageCallbacks.filter((c) => c !== cb);
    };
  }

  onConnectionChange(cb: (connected: boolean) => void): () => void {
    this.onConnectionChangeCallbacks.push(cb);
    return () => {
      this.onConnectionChangeCallbacks = this.onConnectionChangeCallbacks.filter((c) => c !== cb);
    };
  }

  connect(): void {
    if (this.connected || this.connecting) return;
    this.connecting = true;

    try {
      this.ws = new WebSocket(this.url);
      this.ws.binaryType = 'arraybuffer';

      this.ws.onopen = () => {
        this.connecting = false;
        this.connected = true;
        this.reconnectAttempts = 0;
        this.notifyConnectionChange(true);
        this.startHeartbeat();

        if (this.roomId) {
          if (this.reconnectAttempts > 0) {
            this.sendReconnect();
          } else {
            this.sendJoin();
          }
        }

        this.flushOfflineQueue();
      };

      this.ws.onmessage = (event) => {
        try {
          let msg: WsMessage;
          if (event.data instanceof ArrayBuffer) {
            const decompressed = pako.inflate(new Uint8Array(event.data), { to: 'string' });
            msg = JSON.parse(decompressed);
          } else {
            msg = JSON.parse(event.data as string);
          }
          this.handleMessage(msg);
        } catch {
          console.error('Failed to parse ws message');
        }
      };

      this.ws.onclose = () => {
        this.connecting = false;
        this.connected = false;
        this.stopHeartbeat();
        this.notifyConnectionChange(false);
        this.scheduleReconnect();
      };

      this.ws.onerror = () => {
        this.connecting = false;
      };
    } catch {
      this.connecting = false;
      this.scheduleReconnect();
    }
  }

  disconnect(): void {
    if (this.roomId) {
      this.send({
        type: 'leave',
        roomId: this.roomId,
        userId: this.userId,
        timestamp: Date.now(),
      });
    }
    this.stopHeartbeat();
    this.clearReconnectTimer();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
    this.notifyConnectionChange(false);
  }

  joinRoom(roomId: string, docId: string): void {
    this.roomId = roomId;
    this.docId = docId;
    if (this.connected) {
      this.sendJoin();
    }
  }

  leaveRoom(): void {
    if (this.roomId) {
      this.send({
        type: 'leave',
        roomId: this.roomId,
        userId: this.userId,
        timestamp: Date.now(),
      });
      this.roomId = null;
      this.docId = null;
    }
  }

  sendOperation(op: CollabOperation): void {
    const msg: WsMessage = {
      type: 'op',
      roomId: this.roomId || '',
      userId: this.userId,
      timestamp: Date.now(),
      data: op,
    };

    if (this.connected) {
      this.send(msg);
    } else {
      this.enqueueOffline(msg);
    }
  }

  sendCursor(paragraphId: string, offset: number): void {
    if (!this.connected || !this.roomId) return;
    this.send({
      type: 'cursor',
      roomId: this.roomId,
      userId: this.userId,
      timestamp: Date.now(),
      data: { paragraphId, offset },
    });
  }

  sendConflictResolve(conflictId: string, resolution: 'keep_a' | 'keep_b' | 'merge'): void {
    if (!this.connected || !this.roomId) return;
    this.send({
      type: 'conflict_resolve',
      roomId: this.roomId,
      userId: this.userId,
      timestamp: Date.now(),
      data: { conflictId, resolution },
    });
  }

  isConnected(): boolean {
    return this.connected;
  }

  getUserId(): string {
    return this.userId;
  }

  getLastLamportClock(): number {
    return this.lastLamportClock;
  }

  private sendJoin(): void {
    if (!this.roomId) return;
    this.send({
      type: 'join',
      roomId: this.roomId,
      userId: this.userId,
      timestamp: Date.now(),
      data: {
        name: this.userName,
        email: this.userEmail,
        docId: this.docId,
      },
    });
  }

  private sendReconnect(): void {
    if (!this.roomId) return;
    this.send({
      type: 'reconnect',
      roomId: this.roomId,
      userId: this.userId,
      timestamp: Date.now(),
      data: { lastLamportClock: this.lastLamportClock },
    });
  }

  private send(msg: WsMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (msg.type === 'op') {
        this.enqueueOffline(msg);
      }
      return;
    }

    try {
      const json = JSON.stringify(msg);
      const compressed = pako.deflate(json);
      this.ws.send(compressed);
    } catch {
      if (msg.type === 'op') {
        this.enqueueOffline(msg);
      }
    }
  }

  private handleMessage(msg: WsMessage): void {
    switch (msg.type) {
      case 'heartbeat_ack':
        this.lastHeartbeatAck = Date.now();
        this.resetHeartbeatTimeout();
        break;
      case 'full_sync': {
        const syncData = msg.data as { operations: CollabOperation[]; lamportClock: number };
        if (syncData?.operations) {
          this.lastLamportClock = syncData.lamportClock || 0;
        }
        break;
      }
      case 'sync': {
        const syncMsg = msg.data as { currentLamportClock?: number };
        if (syncMsg?.currentLamportClock) {
          this.lastLamportClock = syncMsg.currentLamportClock;
        }
        break;
      }
      case 'op': {
        const op = msg.data as CollabOperation;
        if (op?.lamportClock) {
          this.lastLamportClock = Math.max(this.lastLamportClock, op.lamportClock);
        }
        break;
      }
      default:
        break;
    }

    for (const cb of this.onMessageCallbacks) {
      cb(msg);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastHeartbeatAck = Date.now();

    this.heartbeatTimer = setInterval(() => {
      if (!this.connected) return;
      this.send({
        type: 'heartbeat',
        roomId: this.roomId || '',
        userId: this.userId,
        timestamp: Date.now(),
      });
      this.resetHeartbeatTimeout();
    }, WS_HEARTBEAT_INTERVAL);

    this.resetHeartbeatTimeout();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.heartbeatTimeoutTimer) {
      clearTimeout(this.heartbeatTimeoutTimer);
      this.heartbeatTimeoutTimer = null;
    }
  }

  private resetHeartbeatTimeout(): void {
    if (this.heartbeatTimeoutTimer) {
      clearTimeout(this.heartbeatTimeoutTimer);
    }
    this.heartbeatTimeoutTimer = setTimeout(() => {
      if (this.connected && Date.now() - this.lastHeartbeatAck > WS_HEARTBEAT_TIMEOUT) {
        console.warn('Heartbeat timeout, reconnecting...');
        this.forceReconnect();
      }
    }, WS_HEARTBEAT_TIMEOUT);
  }

  private forceReconnect(): void {
    this.connected = false;
    this.stopHeartbeat();
    this.notifyConnectionChange(false);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(
      WS_RECONNECT_BASE_DELAY * Math.pow(2, this.reconnectAttempts),
      WS_RECONNECT_MAX_DELAY
    );
    const jitter = delay * 0.2 * Math.random();
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay + jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private enqueueOffline(msg: WsMessage): void {
    try {
      const queue = this.getOfflineQueue();
      queue.push({ msg, enqueuedAt: Date.now() });
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
    } catch { /* storage unavailable */ }
  }

  private getOfflineQueue(): { msg: WsMessage; enqueuedAt: number }[] {
    try {
      const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item: { msg: WsMessage; enqueuedAt: number }) => Date.now() - item.enqueuedAt < 86400000
      );
    } catch {
      return [];
    }
  }

  private flushOfflineQueue(): void {
    const queue = this.getOfflineQueue();
    if (queue.length === 0) return;

    localStorage.removeItem(OFFLINE_QUEUE_KEY);

    for (const item of queue) {
      if (Date.now() - item.enqueuedAt > 86400000) continue;
      if (item.msg.type === 'op') {
        this.send(item.msg);
      }
    }
  }

  private notifyConnectionChange(connected: boolean): void {
    for (const cb of this.onConnectionChangeCallbacks) {
      cb(connected);
    }
  }
}
