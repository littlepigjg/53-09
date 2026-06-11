import { User, Wifi, WifiOff } from 'lucide-react';
import type { CollabUser } from '../types';

interface CollaboratorAvatarsProps {
  collaborators: CollabUser[];
  connected: boolean;
  maxVisible?: number;
}

export function CollaboratorAvatars({ collaborators, connected, maxVisible = 5 }: CollaboratorAvatarsProps) {
  const visible = collaborators.slice(0, maxVisible);
  const remaining = collaborators.length - maxVisible;

  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-1 text-xs">
        {connected ? (
          <Wifi size={12} className="text-emerald-500" />
        ) : (
          <WifiOff size={12} className="text-red-400" />
        )}
        <span className={connected ? 'text-emerald-600' : 'text-red-500'}>
          {connected ? '已连接' : '已断开'}
        </span>
      </div>

      <div className="flex -space-x-2">
        {visible.map((user) => (
          <div
            key={user.userId}
            title={`${user.name}${user.email ? ` (${user.email})` : ''}`}
            className="relative inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-xs font-medium text-white shadow-sm transition-transform hover:scale-110 hover:z-10"
            style={{ backgroundColor: user.color }}
          >
            {user.name.slice(0, 1).toUpperCase()}
            <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border border-white bg-emerald-400" />
          </div>
        ))}
        {remaining > 0 && (
          <div className="inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-200 text-[10px] font-medium text-slate-600 shadow-sm">
            +{remaining}
          </div>
        )}
      </div>

      {collaborators.length > 0 && (
        <span className="text-xs text-slate-500">
          <User size={11} className="mr-0.5 inline" />
          {collaborators.length} 人在线
        </span>
      )}
    </div>
  );
}
