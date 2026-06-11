import { useEffect, useRef } from 'react';
import type { CursorPosition } from '../types';

interface CursorOverlayProps {
  cursors: Map<string, CursorPosition>;
  paragraphElements: Map<string, HTMLElement | null>;
}

export function CursorOverlay({ cursors, paragraphElements }: CursorOverlayProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;

    container.innerHTML = '';

    for (const cursor of cursors.values()) {
      const paragraphEl = paragraphElements.get(cursor.paragraphId);
      if (!paragraphEl) continue;

      const containerRect = container.getBoundingClientRect();
      const paraRect = paragraphEl.getBoundingClientRect();

      const relativeTop = paraRect.top - containerRect.top + 4;
      const label = document.createElement('div');
      label.className = 'cursor-label';
      label.style.cssText = `
        position: absolute;
        top: ${relativeTop - 20}px;
        left: 8px;
        background: ${cursor.color};
        color: white;
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 3px 3px 3px 0;
        white-space: nowrap;
        pointer-events: none;
        z-index: 20;
        font-family: system-ui, sans-serif;
        line-height: 1.4;
      `;
      label.textContent = cursor.name;

      const line = document.createElement('div');
      line.style.cssText = `
        position: absolute;
        top: ${relativeTop}px;
        left: 4px;
        width: 2px;
        height: ${Math.min(paraRect.height, 20)}px;
        background: ${cursor.color};
        border-radius: 1px;
        pointer-events: none;
        z-index: 20;
        animation: cursor-blink 1.2s ease-in-out infinite;
      `;

      container.appendChild(label);
      container.appendChild(line);
    }
  }, [cursors, paragraphElements]);

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    />
  );
}
