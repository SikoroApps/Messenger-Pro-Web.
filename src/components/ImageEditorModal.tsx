import React, { useEffect, useRef, useState } from 'react';
import { Crop, EyeOff, RotateCw, SlidersHorizontal, Upload, X } from 'lucide-react';

interface ImageEditorModalProps {
  file: File;
  defaultLowData?: boolean;
  onCancel: () => void;
  onConfirm: (processedFile: File, viewOnce: boolean) => void;
}

type CropAspect = 'original' | 'square' | 'wide';
type QualityPreset = 'low' | 'standard' | 'original';

export const ImageEditorModal: React.FC<ImageEditorModalProps> = ({
  file,
  defaultLowData = false,
  onCancel,
  onConfirm,
}) => {
  const [rotation, setRotation] = useState(0);
  const [aspect, setAspect] = useState<CropAspect>('original');
  const [quality, setQuality] = useState<QualityPreset>(defaultLowData ? 'low' : 'standard');
  const [viewOnce, setViewOnce] = useState(false);
  const [previewDimensions, setPreviewDimensions] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [processing, setProcessing] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      imageRef.current = img;
      renderPreview(img, rotation, aspect);
    };
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const computeCropAndOutput = (img: HTMLImageElement, rotDeg: number, cropMode: CropAspect) => {
    const swapped = rotDeg % 180 !== 0;
    const rawW = swapped ? img.naturalHeight : img.naturalWidth;
    const rawH = swapped ? img.naturalWidth : img.naturalHeight;

    let targetW = rawW;
    let targetH = rawH;
    if (cropMode === 'square') {
      const side = Math.min(rawW, rawH);
      targetW = side;
      targetH = side;
    } else if (cropMode === 'wide') {
      targetW = rawW;
      targetH = Math.min(rawH, Math.round((rawW * 9) / 16));
      if (targetH > rawH) {
        targetH = rawH;
        targetW = Math.round((rawH * 16) / 9);
      }
    }
    return { targetW, targetH, rawW, rawH };
  };

  const renderPreview = (img: HTMLImageElement, rotDeg: number, cropMode: CropAspect) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { targetW, targetH } = computeCropAndOutput(img, rotDeg, cropMode);
    const maxDim = 1280;
    const scale = quality === 'original' ? 1 : Math.min(1, maxDim / Math.max(targetW, targetH));
    const outW = Math.max(1, Math.round(targetW * scale));
    const outH = Math.max(1, Math.round(targetH * scale));
    canvas.width = outW;
    canvas.height = outH;
    setPreviewDimensions({ w: outW, h: outH });

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, outW, outH);
    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
    ctx.restore();
  };

  useEffect(() => {
    if (imageRef.current) {
      renderPreview(imageRef.current, rotation, aspect);
    }
  }, [rotation, aspect, quality]);

  const handleConfirm = async () => {
    const canvas = canvasRef.current;
    if (!canvas) {
      onConfirm(file, viewOnce);
      return;
    }
    if (quality === 'original' && rotation === 0 && aspect === 'original') {
      onConfirm(file, viewOnce);
      return;
    }
    setProcessing(true);
    const jpegQuality = quality === 'low' ? 0.58 : quality === 'standard' ? 0.82 : 0.96;
    const targetMime = file.type === 'image/png' && quality === 'original' ? 'image/png' : 'image/jpeg';
    const ext = targetMime === 'image/png' ? 'png' : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '');
    canvas.toBlob(
      (blob) => {
        setProcessing(false);
        if (!blob) {
          onConfirm(file, viewOnce);
          return;
        }
        const edited = new File([blob], `${baseName}_edited.${ext}`, { type: targetMime });
        onConfirm(edited, viewOnce);
      },
      targetMime,
      jpegQuality
    );
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Image Compression and Crop Studio" className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-bold">Image Prep Studio</h2>
            <p className="text-xs text-slate-500 font-mono">
              {file.name} · {previewDimensions.w}×{previewDimensions.h}px
            </p>
          </div>
          <button type="button" onClick={onCancel} aria-label="Cancel image upload">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="bg-slate-950 rounded-xl p-3 flex items-center justify-center max-h-72 overflow-hidden">
          <canvas ref={canvasRef} className="max-h-64 max-w-full object-contain rounded-lg" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="space-y-1.5">
            <span className="font-semibold flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <Crop className="w-3.5 h-3.5 text-blue-600" /> Crop & Rotate
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RotateCw className="w-3.5 h-3.5" /> Rotate 90°
              </button>
              {(['original', 'square', 'wide'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setAspect(mode)}
                  className={`px-2.5 py-1.5 rounded-lg border capitalize ${
                    aspect === mode ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {mode === 'wide' ? '16:9' : mode}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="font-semibold flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" /> Compression Quality
            </span>
            <div className="flex flex-wrap gap-1.5">
              {([
                { id: 'low', label: 'Low-Data (58%)' },
                { id: 'standard', label: 'Balanced (82%)' },
                { id: 'original', label: 'Original' },
              ] as const).map((q) => (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setQuality(q.id)}
                  className={`px-2.5 py-1.5 rounded-lg border ${
                    quality === q.id ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer text-xs">
          <div className="flex items-center gap-2">
            <EyeOff className="w-4 h-4 text-amber-600" />
            <div>
              <div className="font-semibold">Send as View-Once Media</div>
              <div className="text-slate-500">Attachment expires automatically after the recipient opens it once.</div>
            </div>
          </div>
          <input type="checkbox" checked={viewOnce} onChange={(e) => setViewOnce(e.target.checked)} />
        </label>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={processing}
            onClick={handleConfirm}
            className="min-h-[40px] px-5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{processing ? 'Preparing...' : 'Attach Image'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
