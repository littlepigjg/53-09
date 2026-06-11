import { useState } from 'react';
import { AlertTriangle, Check, X, GitMerge } from 'lucide-react';
import type { CollabConflict } from '../types';

interface ConflictResolutionDialogProps {
  conflicts: CollabConflict[];
  onResolve: (conflictId: string, resolution: 'keep_a' | 'keep_b' | 'merge') => void;
  onDismiss?: (conflictId: string) => void;
}

export function ConflictResolutionDialog({ conflicts, onResolve, onDismiss }: ConflictResolutionDialogProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (conflicts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2" style={{ maxWidth: 420 }}>
      {conflicts.map((conflict) => {
        const isExpanded = expandedId === conflict.id;

        return (
          <div
            key={conflict.id}
            className="rounded-xl border border-amber-200 bg-amber-50 shadow-lg"
          >
            <div
              className="flex cursor-pointer items-center gap-2 px-4 py-3"
              onClick={() => setExpandedId(isExpanded ? null : conflict.id)}
            >
              <AlertTriangle size={16} className="shrink-0 text-amber-600" />
              <span className="text-sm font-medium text-amber-800">
                操作冲突（{conflict.operationA.type.replace(/_/g, ' ')}）
              </span>
              <span className="ml-auto text-xs text-amber-600">
                {isExpanded ? '收起' : '展开'}
              </span>
            </div>

            {isExpanded && (
              <div className="border-t border-amber-200 px-4 py-3">
                <div className="mb-3 space-y-2">
                  <div className="rounded-lg bg-white p-2.5 shadow-sm">
                    <p className="mb-1 text-xs font-medium text-slate-500">操作 A</p>
                    <p className="text-xs text-slate-700">
                      类型: {conflict.operationA.type.replace(/_/g, ' ')}
                    </p>
                    <p className="text-xs text-slate-500">
                      来自: {conflict.operationA.userId.slice(0, 8)}…
                    </p>
                  </div>
                  <div className="rounded-lg bg-white p-2.5 shadow-sm">
                    <p className="mb-1 text-xs font-medium text-slate-500">操作 B</p>
                    <p className="text-xs text-slate-700">
                      类型: {conflict.operationB.type.replace(/_/g, ' ')}
                    </p>
                    <p className="text-xs text-slate-500">
                      来自: {conflict.operationB.userId.slice(0, 8)}…
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onResolve(conflict.id, 'keep_a');
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    <Check size={12} /> 保留 A
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onResolve(conflict.id, 'keep_b');
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                  >
                    <Check size={12} /> 保留 B
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onResolve(conflict.id, 'merge');
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-700"
                  >
                    <GitMerge size={12} /> 合并
                  </button>
                  {onDismiss && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDismiss(conflict.id);
                      }}
                      className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-slate-500 hover:bg-white"
                    >
                      <X size={12} /> 稍后处理
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
