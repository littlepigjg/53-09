import { create } from 'zustand';
import type { CollabUser, CollabOperation, CollabConflict, CursorPosition, WsMessage, Annotation } from '../types';
import { WsClient } from '../services/wsClient';
import { CRDTEngine } from '../services/crdt';
import { OperationBuffer } from '../services/operationBuffer';
import { nanoid } from 'nanoid';

interface CollaborationState {
  connected: boolean;
  currentRoomId: string | null;
  currentDocId: string | null;
  collaborators: CollabUser[];
  cursors: Map<string, CursorPosition>;
  pendingConflicts: CollabConflict[];
  wsClient: WsClient | null;
  crdt: CRDTEngine | null;
  operationBuffer: OperationBuffer | null;
  localAnnotations: Map<string, Annotation>;

  initCollaboration: (docId: string, userName: string, userEmail?: string) => void;
  destroyCollaboration: () => void;
  sendAnnotationAdd: (annotation: Annotation) => void;
  sendAnnotationUpdate: (annotation: Annotation) => void;
  sendAnnotationDelete: (annotationId: string) => void;
  sendParagraphUpdate: (paragraphId: string, data: unknown) => void;
  sendParagraphDelete: (paragraphId: string) => void;
  sendCursorMove: (paragraphId: string, offset: number) => void;
  resolveConflict: (conflictId: string, resolution: 'keep_a' | 'keep_b' | 'merge') => void;
  applyRemoteAnnotationAdd: (annotation: Annotation) => void;
  applyRemoteAnnotationUpdate: (annotation: Annotation) => void;
  applyRemoteAnnotationDelete: (annotationId: string) => void;
}

function getWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/collab`;
}

export const useCollaborationStore = create<CollaborationState>((set, get) => ({
  connected: false,
  currentRoomId: null,
  currentDocId: null,
  collaborators: [],
  cursors: new Map(),
  pendingConflicts: [],
  wsClient: null,
  crdt: null,
  operationBuffer: null,
  localAnnotations: new Map(),

  initCollaboration: (docId: string, userName: string, userEmail?: string) => {
    const state = get();
    if (state.wsClient) {
      state.destroyCollaboration();
    }

    const userId = nanoid(12);
    const crdt = new CRDTEngine(userId);
    const roomId = `doc_${docId}`;

    const wsClient = new WsClient(getWsUrl(), userId);
    wsClient.setUserInfo(userName, userEmail);

    const operationBuffer = new OperationBuffer((ops: CollabOperation[]) => {
      for (const op of ops) {
        wsClient.sendOperation(op);
      }
    });

    wsClient.onMessage((msg: WsMessage) => {
      handleIncomingMessage(msg, set, get);
    });

    wsClient.onConnectionChange((connected: boolean) => {
      set({ connected });
    });

    wsClient.connect();
    wsClient.joinRoom(roomId, docId);

    set({
      currentRoomId: roomId,
      currentDocId: docId,
      wsClient,
      crdt,
      operationBuffer,
      connected: false,
      collaborators: [],
      cursors: new Map(),
      pendingConflicts: [],
      localAnnotations: new Map(),
    });
  },

  destroyCollaboration: () => {
    const { wsClient, operationBuffer } = get();
    if (operationBuffer) operationBuffer.destroy();
    if (wsClient) wsClient.disconnect();
    set({
      connected: false,
      currentRoomId: null,
      currentDocId: null,
      collaborators: [],
      cursors: new Map(),
      pendingConflicts: [],
      wsClient: null,
      crdt: null,
      operationBuffer: null,
      localAnnotations: new Map(),
    });
  },

  sendAnnotationAdd: (annotation: Annotation) => {
    const { crdt, operationBuffer } = get();
    if (!crdt || !operationBuffer) return;

    const op = createOperation(crdt, 'annotation_add', get().currentDocId || '', annotation.id, { data: annotation });
    crdt.applyOperation(op);
    operationBuffer.push(op);
  },

  sendAnnotationUpdate: (annotation: Annotation) => {
    const { crdt, operationBuffer } = get();
    if (!crdt || !operationBuffer) return;

    const op = createOperation(crdt, 'annotation_update', get().currentDocId || '', annotation.id, { data: annotation });
    crdt.applyOperation(op);
    operationBuffer.push(op);
  },

  sendAnnotationDelete: (annotationId: string) => {
    const { crdt, operationBuffer } = get();
    if (!crdt || !operationBuffer) return;

    const op = createOperation(crdt, 'annotation_delete', get().currentDocId || '', annotationId, {});
    crdt.applyOperation(op);
    operationBuffer.push(op);
  },

  sendParagraphUpdate: (paragraphId: string, data: unknown) => {
    const { crdt, operationBuffer } = get();
    if (!crdt || !operationBuffer) return;

    const op = createOperation(crdt, 'paragraph_update', get().currentDocId || '', paragraphId, { data });
    crdt.applyOperation(op);
    operationBuffer.push(op);
  },

  sendParagraphDelete: (paragraphId: string) => {
    const { crdt, operationBuffer } = get();
    if (!crdt || !operationBuffer) return;

    const op = createOperation(crdt, 'paragraph_delete', get().currentDocId || '', paragraphId, {});
    crdt.applyOperation(op);
    operationBuffer.push(op);
  },

  sendCursorMove: (paragraphId: string, offset: number) => {
    const { wsClient } = get();
    if (!wsClient) return;
    wsClient.sendCursor(paragraphId, offset);
  },

  resolveConflict: (conflictId: string, resolution: 'keep_a' | 'keep_b' | 'merge') => {
    const { crdt, wsClient } = get();
    if (!crdt || !wsClient) return;
    crdt.resolveConflict(conflictId, resolution);
    wsClient.sendConflictResolve(conflictId, resolution);
    set({ pendingConflicts: crdt.getPendingConflicts() });
  },

  applyRemoteAnnotationAdd: (annotation: Annotation) => {
    set((s) => {
      const updated = new Map(s.localAnnotations);
      updated.set(annotation.id, annotation);
      return { localAnnotations: updated };
    });
  },

  applyRemoteAnnotationUpdate: (annotation: Annotation) => {
    set((s) => {
      const updated = new Map(s.localAnnotations);
      updated.set(annotation.id, annotation);
      return { localAnnotations: updated };
    });
  },

  applyRemoteAnnotationDelete: (annotationId: string) => {
    set((s) => {
      const updated = new Map(s.localAnnotations);
      updated.delete(annotationId);
      return { localAnnotations: updated };
    });
  },
}));

function createOperation(
  crdt: CRDTEngine,
  type: CollabOperation['type'],
  docId: string,
  targetId: string,
  payload: Record<string, unknown>
): CollabOperation {
  const lamportClock = crdt.tick();
  return {
    id: `op_${nanoid(10)}`,
    type,
    docId,
    userId: '',
    timestamp: Date.now(),
    lamportClock,
    payload: { ...payload, targetId },
  };
}

function handleIncomingMessage(
  msg: WsMessage,
  set: (partial: Partial<CollaborationState> | ((s: CollaborationState) => Partial<CollaborationState>)) => void,
  get: () => CollaborationState
): void {
  const state = get();
  const crdt = state.crdt;

  switch (msg.type) {
    case 'full_sync': {
      const data = msg.data as { operations: CollabOperation[]; users: CollabUser[]; lamportClock: number };
      if (crdt && data?.operations) {
        crdt.mergeSnapshot(data.operations, data.lamportClock || 0);
      }
      set({ collaborators: data?.users || [] });
      break;
    }

    case 'sync': {
      const data = msg.data as { missedOperations: CollabOperation[]; users: CollabUser[]; currentLamportClock: number };
      if (crdt && data?.missedOperations) {
        const conflicts = crdt.mergeSnapshot(data.missedOperations, data.currentLamportClock || 0);
        if (conflicts.length > 0) {
          set({ pendingConflicts: [...state.pendingConflicts, ...conflicts] });
        }
      }
      set({ collaborators: data?.users || [] });
      break;
    }

    case 'presence': {
      const data = msg.data as { users: CollabUser[] };
      set({ collaborators: data?.users || [] });
      break;
    }

    case 'join': {
      const data = msg.data as { user: CollabUser };
      if (data?.user) {
        set((s) => ({
          collaborators: [...s.collaborators.filter((u) => u.userId !== data.user.userId), data.user],
        }));
      }
      break;
    }

    case 'leave': {
      set((s) => ({
        collaborators: s.collaborators.filter((u) => u.userId !== msg.userId),
        cursors: new Map([...s.cursors].filter(([id]) => id !== msg.userId)),
      }));
      break;
    }

    case 'op': {
      const op = msg.data as CollabOperation;
      if (!crdt || !op) break;

      const conflict = crdt.applyOperation(op);
      if (conflict) {
        set((s) => ({
          pendingConflicts: [...s.pendingConflicts, conflict],
        }));
      }

      applyOperationToLocalState(op, set);
      break;
    }

    case 'cursor': {
      const cursorData = msg.data as CursorPosition;
      if (!cursorData) break;
      set((s) => {
        const updated = new Map(s.cursors);
        updated.set(cursorData.userId, cursorData);
        return { cursors: updated };
      });
      break;
    }

    case 'conflict_resolve': {
      const data = msg.data as { conflictId: string; resolution: 'keep_a' | 'keep_b' | 'merge' };
      if (data && crdt) {
        crdt.resolveConflict(data.conflictId, data.resolution);
        set({ pendingConflicts: crdt.getPendingConflicts() });
      }
      break;
    }

    default:
      break;
  }
}

function applyOperationToLocalState(
  op: CollabOperation,
  set: (partial: Partial<CollaborationState> | ((s: CollaborationState) => Partial<CollaborationState>)) => void
): void {
  const payload = op.payload as Record<string, unknown>;
  const data = payload.data as Annotation | undefined;
  const targetId = payload.targetId as string | undefined;

  switch (op.type) {
    case 'annotation_add':
      if (data && targetId) {
        set((s) => {
          const updated = new Map(s.localAnnotations);
          updated.set(targetId, data as Annotation);
          return { localAnnotations: updated };
        });
      }
      break;
    case 'annotation_update':
      if (data && targetId) {
        set((s) => {
          const updated = new Map(s.localAnnotations);
          updated.set(targetId, data as Annotation);
          return { localAnnotations: updated };
        });
      }
      break;
    case 'annotation_delete':
      if (targetId) {
        set((s) => {
          const updated = new Map(s.localAnnotations);
          updated.delete(targetId);
          return { localAnnotations: updated };
        });
      }
      break;
    default:
      break;
  }
}
