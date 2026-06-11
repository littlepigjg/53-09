import type { CollabOperation, CollabConflict } from '../types';

interface LWWRegister<T> {
  value: T;
  timestamp: number;
  lamportClock: number;
  userId: string;
}

interface CRDTNode {
  id: string;
  register: LWWRegister<unknown>;
  deleted: boolean;
  deletedAt?: number;
  deletedBy?: string;
  children: Map<string, CRDTNode>;
}

export class CRDTEngine {
  private root: Map<string, CRDTNode> = new Map();
  private lamportClock = 0;
  private userId: string;
  private pendingConflicts: CollabConflict[] = [];
  private operationLog: CollabOperation[] = [];
  private maxLogSize = 1000;

  constructor(userId: string) {
    this.userId = userId;
  }

  getLamportClock(): number {
    return this.lamportClock;
  }

  tick(): number {
    this.lamportClock++;
    return this.lamportClock;
  }

  mergeRemoteClock(remoteClock: number): void {
    this.lamportClock = Math.max(this.lamportClock, remoteClock) + 1;
  }

  applyOperation(op: CollabOperation): CollabConflict | null {
    this.mergeRemoteClock(op.lamportClock);
    this.operationLog.push(op);
    if (this.operationLog.length > this.maxLogSize) {
      this.operationLog = this.operationLog.slice(-this.maxLogSize);
    }

    const conflict = this.detectConflict(op);
    if (conflict) {
      if (this.tryAutoResolve(conflict)) {
        return null;
      }
      this.pendingConflicts.push(conflict);
      return conflict;
    }

    this.executeOperation(op);
    return null;
  }

  private detectConflict(incoming: CollabOperation): CollabConflict | null {
    const targetId = (incoming.payload as Record<string, unknown>)?.targetId as string | undefined;
    if (!targetId) return null;

    const recent = this.operationLog.filter(
      (op) =>
        op.id !== incoming.id &&
        (op.payload as Record<string, unknown>)?.targetId === targetId &&
        Math.abs(op.timestamp - incoming.timestamp) < 3000 &&
        op.userId !== incoming.userId
    );

    if (recent.length === 0) return null;

    return {
      id: `conflict_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      docId: incoming.docId,
      operationA: incoming,
      operationB: recent[recent.length - 1],
      resolved: false,
    };
  }

  private tryAutoResolve(conflict: CollabConflict): boolean {
    const { operationA, operationB } = conflict;

    if (operationA.type === 'cursor_move' || operationB.type === 'cursor_move') {
      return true;
    }

    if (operationA.type === operationB.type) {
      if (operationA.lamportClock > operationB.lamportClock) {
        this.executeOperation(operationA);
        return true;
      }
      if (operationB.lamportClock > operationA.lamportClock) {
        this.executeOperation(operationB);
        return true;
      }
      if (operationA.timestamp <= operationB.timestamp) {
        this.executeOperation(operationA);
        return true;
      }
      this.executeOperation(operationB);
      return true;
    }

    const priorityOrder: Record<string, number> = {
      paragraph_delete: 3,
      paragraph_update: 2,
      annotation_delete: 3,
      annotation_update: 2,
      annotation_add: 1,
      cursor_move: 0,
    };
    const priA = priorityOrder[operationA.type] ?? 0;
    const priB = priorityOrder[operationB.type] ?? 0;

    if (priA !== priB) {
      const winner = priA > priB ? operationA : operationB;
      this.executeOperation(winner);
      return true;
    }

    return false;
  }

  resolveConflict(conflictId: string, resolution: 'keep_a' | 'keep_b' | 'merge'): void {
    const idx = this.pendingConflicts.findIndex((c) => c.id === conflictId);
    if (idx === -1) return;

    const conflict = this.pendingConflicts[idx];
    conflict.resolved = true;
    conflict.resolution = resolution;

    if (resolution === 'keep_a') {
      this.executeOperation(conflict.operationA);
    } else if (resolution === 'keep_b') {
      this.executeOperation(conflict.operationB);
    } else {
      this.executeOperation(conflict.operationA);
      this.executeOperation(conflict.operationB);
    }

    this.pendingConflicts.splice(idx, 1);
  }

  getPendingConflicts(): CollabConflict[] {
    return [...this.pendingConflicts];
  }

  private executeOperation(op: CollabOperation): void {
    const payload = op.payload as Record<string, unknown>;
    const targetId = payload.targetId as string | undefined;

    switch (op.type) {
      case 'annotation_add': {
        if (targetId) {
          this.upsertNode(targetId, payload.data, op.timestamp, op.lamportClock, op.userId);
        }
        break;
      }
      case 'annotation_update': {
        if (targetId) {
          const existing = this.findNode(targetId);
          if (existing && !existing.deleted) {
            if (op.lamportClock >= existing.register.lamportClock) {
              this.upsertNode(targetId, payload.data, op.timestamp, op.lamportClock, op.userId);
            }
          }
        }
        break;
      }
      case 'annotation_delete': {
        if (targetId) {
          this.deleteNode(targetId, op.timestamp, op.userId);
        }
        break;
      }
      case 'paragraph_update': {
        if (targetId) {
          this.upsertNode(targetId, payload.data, op.timestamp, op.lamportClock, op.userId);
        }
        break;
      }
      case 'paragraph_delete': {
        if (targetId) {
          this.deleteNode(targetId, op.timestamp, op.userId);
        }
        break;
      }
      case 'cursor_move': {
        break;
      }
    }
  }

  private upsertNode(
    id: string,
    value: unknown,
    timestamp: number,
    lamportClock: number,
    userId: string
  ): void {
    const existing = this.findNode(id);
    if (existing) {
      if (
        lamportClock > existing.register.lamportClock ||
        (lamportClock === existing.register.lamportClock && timestamp >= existing.register.timestamp)
      ) {
        existing.register = { value, timestamp, lamportClock, userId };
        existing.deleted = false;
        existing.deletedAt = undefined;
        existing.deletedBy = undefined;
      }
    } else {
      const node: CRDTNode = {
        id,
        register: { value, timestamp, lamportClock, userId },
        deleted: false,
        children: new Map(),
      };
      this.root.set(id, node);
    }
  }

  private deleteNode(id: string, timestamp: number, userId: string): void {
    const existing = this.findNode(id);
    if (existing) {
      existing.deleted = true;
      existing.deletedAt = timestamp;
      existing.deletedBy = userId;
    }
  }

  private findNode(id: string): CRDTNode | undefined {
    return this.root.get(id);
  }

  getNodeValue<T = unknown>(id: string): T | undefined {
    const node = this.findNode(id);
    if (!node || node.deleted) return undefined;
    return node.register.value as T;
  }

  isDeleted(id: string): boolean {
    const node = this.findNode(id);
    return node?.deleted ?? false;
  }

  getAllActive(): Map<string, unknown> {
    const result = new Map<string, unknown>();
    for (const [id, node] of this.root) {
      if (!node.deleted) {
        result.set(id, node.register.value);
      }
    }
    return result;
  }

  getOperationLog(): CollabOperation[] {
    return [...this.operationLog];
  }

  getOperationsSince(lamportClock: number): CollabOperation[] {
    return this.operationLog.filter((op) => op.lamportClock > lamportClock);
  }

  getStateSnapshot(): { operations: CollabOperation[]; lamportClock: number } {
    return {
      operations: [...this.operationLog],
      lamportClock: this.lamportClock,
    };
  }

  mergeSnapshot(operations: CollabOperation[], remoteLamportClock: number): CollabConflict[] {
    const conflicts: CollabConflict[] = [];
    this.mergeRemoteClock(remoteLamportClock);

    for (const op of operations) {
      if (!this.operationLog.find((existing) => existing.id === op.id)) {
        const conflict = this.applyOperation(op);
        if (conflict) {
          conflicts.push(conflict);
        }
      }
    }

    return conflicts;
  }
}
