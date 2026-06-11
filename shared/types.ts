export type FileType = 'markdown' | 'docx';
export type ParagraphType = 'heading' | 'paragraph' | 'list' | 'code' | 'quote' | 'table';
export type AnnotationType = 'comment' | 'suggestion';
export type AnnotationStatus = 'pending' | 'accepted' | 'rejected';

export interface DocumentMeta {
  id: string;
  title: string;
  originalFileName: string;
  fileType: FileType;
  createdAt: string;
  updatedAt: string;
  shareToken?: string;
  sharePassword?: string | null;
  shareExpiresAt?: string | null;
  annotationCount: number;
  reviewerCount: number;
}

export interface Paragraph {
  id: string;
  index: number;
  type: ParagraphType;
  level?: number;
  content: string;
  rawHtml?: string;
}

export interface ParsedDocument {
  docId: string;
  paragraphs: Paragraph[];
}

export interface Annotation {
  id: string;
  docId: string;
  paragraphId: string;
  type: AnnotationType;
  reviewerName: string;
  reviewerEmail?: string;
  content: string;
  suggestedText?: string;
  originalText?: string;
  status: AnnotationStatus;
  ownerNote?: string;
  createdAt: string;
  updatedAt: string;
}

export type CollabEventType = 'annotation_add' | 'annotation_update' | 'annotation_delete' | 'paragraph_update' | 'paragraph_delete' | 'cursor_move';

export interface CollabUser {
  userId: string;
  name: string;
  email?: string;
  color: string;
  cursorParagraphId?: string;
  cursorOffset?: number;
  lastActiveAt: number;
}

export interface CollabOperation {
  id: string;
  type: CollabEventType;
  docId: string;
  userId: string;
  timestamp: number;
  lamportClock: number;
  payload: Record<string, unknown>;
}

export interface CollabConflict {
  id: string;
  docId: string;
  operationA: CollabOperation;
  operationB: CollabOperation;
  resolved: boolean;
  resolution?: 'keep_a' | 'keep_b' | 'merge';
}

export interface WsMessage {
  type: 'join' | 'leave' | 'op' | 'sync' | 'cursor' | 'heartbeat' | 'heartbeat_ack' | 'conflict' | 'conflict_resolve' | 'presence' | 'reconnect' | 'full_sync';
  roomId: string;
  userId: string;
  timestamp: number;
  data?: unknown;
}

export interface RoomState {
  roomId: string;
  docId: string;
  users: CollabUser[];
  operations: CollabOperation[];
  lastModified: number;
}

export interface CursorPosition {
  userId: string;
  paragraphId: string;
  offset: number;
  color: string;
  name: string;
}

export interface ReviewSummary {
  docId: string;
  totalAnnotations: number;
  pendingCount: number;
  acceptedCount: number;
  rejectedCount: number;
  commentCount: number;
  suggestionCount: number;
  byReviewer: { name: string; count: number }[];
  byParagraph: { paragraphId: string; count: number }[];
}
