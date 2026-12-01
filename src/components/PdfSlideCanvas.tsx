import React, { useEffect, useRef, useState } from 'react';
import { FileText, AlertTriangle } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { ensurePdfWorkerConfigured, pdfjsLib } from '../utils/pdfTools';
import { TvSlideFitMode } from '../types/bell';

interface PdfSlideCanvasProps {
  url: string;
  pageNumber: number;
  fitMode?: TvSlideFitMode;
  className?: string;
  compact?: boolean;
}

export const PdfSlideCanvas: React.FC<PdfSlideCanvasProps> = ({
  url,
  pageNumber,
  fitMode = 'contain',
  className = '',
  compact = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<{ url: string; doc: PDFDocumentProxy } | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });

  // Measure container cleanly so PDF renders sharply at display resolution
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Cleanup cached PDF doc when unmounting
  useEffect(() => {
    return () => {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
      }
      if (pdfDocRef.current) {
        try {
          void pdfDocRef.current.doc.loadingTask.destroy();
        } catch {}
        pdfDocRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const renderPage = async () => {
      try {
        ensurePdfWorkerConfigured();
        setError(null);

        let doc: PDFDocumentProxy;
        if (pdfDocRef.current && pdfDocRef.current.url === url) {
          doc = pdfDocRef.current.doc;
        } else {
          setIsLoading(true);
          if (pdfDocRef.current) {
            try {
              await pdfDocRef.current.doc.loadingTask.destroy();
            } catch {}
            pdfDocRef.current = null;
          }
          const task = pdfjsLib.getDocument({ url });
          doc = await task.promise;
          if (cancelled) {
            try {
              await task.destroy();
            } catch {}
            return;
          }
          pdfDocRef.current = { url, doc };
        }

        const safePageNum = Math.min(Math.max(1, pageNumber), doc.numPages || 1);
        const page = await doc.getPage(safePageNum);
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
        const targetW = Math.max(240, containerSize.w);
        const targetH = Math.max(135, containerSize.h);

        const scaleX = targetW / baseViewport.width;
        const scaleY = targetH / baseViewport.height;
        const fitScale = fitMode === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
        const renderScale = Math.max(0.15, fitScale * dpr);

        const viewport = page.getViewport({ scale: renderScale });

        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {}
        }

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);

        const renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });
        renderTaskRef.current = renderTask;
        await renderTask.promise;

        if (!cancelled) {
          setIsLoading(false);
        }
      } catch (err: any) {
        if (err?.name === 'RenderingCancelledException' || cancelled) return;
        setError('Nie udało się wyrenderować strony PDF.');
        setIsLoading(false);
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
      }
    };
  }, [url, pageNumber, fitMode, containerSize.w, containerSize.h]);

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full flex items-center justify-center overflow-hidden ${className}`}
    >
      {error ? (
        <div className="flex flex-col items-center justify-center gap-3 p-6 text-center text-slate-300">
          <AlertTriangle className="w-10 h-10 text-amber-400" />
          <div className="text-base font-semibold">{error}</div>
        </div>
      ) : (
        <>
          <canvas
            ref={canvasRef}
            className={`w-full h-full block ${
              fitMode === 'cover' ? 'object-cover' : 'object-contain'
            }`}
          />
          {isLoading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/60 backdrop-blur-xs text-slate-300">
              <FileText className={`${compact ? 'w-5 h-5' : 'w-8 h-8'} text-amber-400 animate-pulse`} />
              {!compact && (
                <span className="text-xs font-mono">Ładowanie strony PDF {pageNumber}...</span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
