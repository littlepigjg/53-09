import type { CollabOperation, CollabEventType } from '../types';

interface BufferedOp {
  operation: CollabOperation;
  enqueuedAt: number;
}

const MERGE_WINDOW_MS = 200;
const MAX_BUFFER_SIZE = 50;
const FLUSH_INTERVAL_MS = 100;

export class OperationBuffer {
  private buffer: BufferedOp[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private onFlush: (ops: CollabOperation[]) => void;

  constructor(onFlush: (ops: CollabOperation[]) => void) {
    this.onFlush = onFlush;
  }

  push(op: CollabOperation): void {
    const merged = this.tryMerge(op);
    if (!merged) {
      this.buffer.push({ operation: op, enqueuedAt: Date.now() });
    }

    if (this.buffer.length >= MAX_BUFFER_SIZE) {
      this.flush();
      return;
    }

    this.scheduleFlush();
  }

  flush(): void {
    this.clearFlushTimer();
    if (this.buffer.length === 0) return;

    const ops = this.buffer.map((b) => b.operation);
    this.buffer = [];
    this.onFlush(ops);
  }

  destroy(): void {
    this.clearFlushTimer();
    this.buffer = [];
  }

  getSize(): number {
    return this.buffer.length;
  }

  private tryMerge(incoming: CollabOperation): boolean {
    if (this.buffer.length === 0) return false;

    const last = this.buffer[this.buffer.length - 1];

    if (Date.now() - last.enqueuedAt > MERGE_WINDOW_MS) return false;
    if (last.operation.userId !== incoming.userId) return false;

    const mergeablePairs: Record<string, CollabEventType[]> = {
      annotation_update: ['annotation_update'],
      paragraph_update: ['paragraph_update'],
    };

    const canMerge = mergeablePairs[last.operation.type]?.includes(incoming.type);
    if (!canMerge) return false;

    const lastTargetId = (last.operation.payload as Record<string, unknown>)?.targetId as string;
    const incomingTargetId = (incoming.payload as Record<string, unknown>)?.targetId as string;
    if (lastTargetId !== incomingTargetId) return false;

    last.operation = {
      ...last.operation,
      lamportClock: incoming.lamportClock,
      timestamp: incoming.timestamp,
      payload: incoming.payload,
    };
    last.enqueuedAt = Date.now();
    return true;
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, FLUSH_INTERVAL_MS);
  }

  private clearFlushTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}
