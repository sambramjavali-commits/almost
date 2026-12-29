import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  Loader2,
  ScanText,
  Upload,
  X,
} from 'lucide-react';
import { normalizeVehicleNo } from '../../store';
import { Badge, Button, Input } from '../ui';

const STANDARD_PLATE_RE = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/;
const BH_PLATE_RE = /^\d{2}BH\d{4}[A-Z]{1,2}$/;

const DIGIT_FIX_MAP: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  B: '8',
  G: '6',
};

const ALPHA_FIX_MAP: Record<string, string> = {
  '0': 'O',
  '1': 'I',
  '2': 'Z',
  '5': 'S',
  '6': 'G',
  '8': 'B',
};

function fixChars(text: string, mode: 'alpha' | 'digit'): string {
  const map = mode === 'alpha' ? ALPHA_FIX_MAP : DIGIT_FIX_MAP;
  return text
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('');
}

function tryCoercePlate(token: string): string | null {
  const clean = normalizeVehicleNo(token).replace(/[^A-Z0-9]/g, '');
  if (clean.length < 6 || clean.length > 12) return null;

  if (STANDARD_PLATE_RE.test(clean) || BH_PLATE_RE.test(clean)) {
    return clean;
  }

  // Try coercing standard Indian plate pattern: SS DD SSS DDDD
  const match = clean.match(/^([A-Z0-9]{2})([A-Z0-9]{1,2})([A-Z0-9]{0,3})([A-Z0-9]{4})$/);
  if (match) {
    const [, state, rto, series, number] = match;
    const candidate = `${fixChars(state, 'alpha')}${fixChars(rto, 'digit')}${series}${fixChars(
      number,
      'digit'
    )}`;
    if (STANDARD_PLATE_RE.test(candidate)) {
      return candidate;
    }
  }

  // Try coercing BH series: YY BH DDDD AA
  const bhMatch = clean.match(/^([A-Z0-9]{2})([A-Z0-9]{2})([A-Z0-9]{4})([A-Z0-9]{1,2})$/);
  if (bhMatch) {
    const [, yy, bh, digits, suffix] = bhMatch;
    const candidate = `${fixChars(yy, 'digit')}${fixChars(bh, 'alpha')}${fixChars(
      digits,
      'digit'
    )}${fixChars(suffix, 'alpha')}`;
    if (BH_PLATE_RE.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

function extractPlateCandidates(rawText: string): string[] {
  const cleanedLines = rawText
    .toUpperCase()
    .split(/\r?\n/)
    .map((line) => line.replace(/[^A-Z0-9\s-]/g, ' ').trim())
    .filter(Boolean);

  const candidates = new Set<string>();

  for (const line of cleanedLines) {
    const fullLineCandidate = tryCoercePlate(line);
    if (fullLineCandidate) candidates.add(fullLineCandidate);

    const words = line.split(/[\s-]+/).filter(Boolean);
    for (let start = 0; start < words.length; start += 1) {
      let joined = '';
      for (let len = 1; len <= 4 && start + len <= words.length; len += 1) {
        joined += words[start + len - 1];
        const candidate = tryCoercePlate(joined);
        if (candidate) candidates.add(candidate);
      }
    }
  }

  // Fallback: match embedded plate-like sequences inside collapsed text
  const collapsed = normalizeVehicleNo(rawText).replace(/[^A-Z0-9]/g, '');
  const embeddedMatches = collapsed.match(
    /(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})/g
  );
  if (embeddedMatches) {
    for (const m of embeddedMatches) {
      candidates.add(m);
    }
  }

  return Array.from(candidates);
}

function formatReadablePlate(normalized: string): string {
  const std = normalized.match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{4})$/);
  if (std) {
    return [std[1], std[2], std[3], std[4]].filter(Boolean).join('-');
  }
  const bh = normalized.match(/^(\d{2})(BH)(\d{4})([A-Z]{1,2})$/);
  if (bh) {
    return `${bh[1]}-${bh[2]}-${bh[3]}-${bh[4]}`;
  }
  return normalized;
}

async function preprocessPlateImage(file: File): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        const maxWidth = 1400;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const data = imageData.data;

        // Grayscale + gentle contrast boost for plate legibility
        const contrast = 1.45;
        for (let i = 0; i < data.length; i += 4) {
          const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const adjusted = Math.max(0, Math.min(255, (gray - 128) * contrast + 128));
          data[i] = adjusted;
          data[i + 1] = adjusted;
          data[i + 2] = adjusted;
        }
        ctx.putImageData(imageData, 0, 0);

        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            resolve(blob ?? file);
          },
          'image/png',
          0.95
        );
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode the selected image. Try a JPG or PNG photo.'));
    };

    img.src = objectUrl;
  });
}

type OcrWorker = {
  setParameters: (params: Record<string, string>) => Promise<unknown>;
  recognize: (image: Blob | File | string) => Promise<{ data: { text: string } }>;
  terminate: () => Promise<unknown>;
};

export interface PlateOcrPanelProps {
  onApplyPlate: (plate: string) => void;
}

export function PlateOcrPanel({ onApplyPlate }: PlateOcrPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [rawText, setRawText] = useState('');
  const [candidates, setCandidates] = useState<string[]>([]);
  const [editablePlate, setEditablePlate] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [appliedNotice, setAppliedNotice] = useState('');

  const workerRef = useRef<OcrWorker | null>(null);
  const cancelledRef = useRef(false);
  const runIdRef = useRef(0);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (workerRef.current) {
        void workerRef.current.terminate().catch(() => {});
        workerRef.current = null;
      }
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopWorker = async () => {
    const active = workerRef.current;
    workerRef.current = null;
    if (active) {
      await active.terminate().catch(() => {});
    }
  };

  const handleCancel = async () => {
    cancelledRef.current = true;
    runIdRef.current += 1;
    setScanning(false);
    setProgress(0);
    setStage('Scan cancelled');
    await stopWorker();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|bmp)$/i.test(file.name)) {
      setError('Please choose an image file (JPG, PNG, or WebP) of the number plate.');
      return;
    }

    setExpanded(true);
    setError('');
    setRawText('');
    setCandidates([]);
    setEditablePlate('');
    setAppliedNotice('');
    setScanning(true);
    setProgress(5);
    setStage('Preparing image...');

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    const nextPreview = URL.createObjectURL(file);
    setPreviewUrl(nextPreview);

    const currentRun = ++runIdRef.current;
    cancelledRef.current = false;

    try {
      const processedBlob = await preprocessPlateImage(file);
      if (cancelledRef.current || runIdRef.current !== currentRun) return;

      setStage('Loading OCR engine...');
      setProgress(15);

      // Lazy-load Tesseract.js only when an officer explicitly scans a plate
      const tesseract = await import('tesseract.js');
      if (cancelledRef.current || runIdRef.current !== currentRun) return;

      const worker = (await tesseract.createWorker('eng', 1, {
        logger: (message: { status?: string; progress?: number }) => {
          if (cancelledRef.current || runIdRef.current !== currentRun) return;
          if (message.status) {
            setStage(message.status.replace(/^\w/, (c) => c.toUpperCase()));
          }
          if (typeof message.progress === 'number') {
            setProgress(Math.min(98, Math.max(15, Math.round(message.progress * 100))));
          }
        },
      })) as unknown as OcrWorker;

      if (cancelledRef.current || runIdRef.current !== currentRun) {
        await worker.terminate().catch(() => {});
        return;
      }

      workerRef.current = worker;

      await worker.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789- ',
      });

      const result = await worker.recognize(processedBlob);
      if (cancelledRef.current || runIdRef.current !== currentRun) return;

      const text = result.data.text?.trim() ?? '';
      setRawText(text);
      const found = extractPlateCandidates(text);
      setCandidates(found);
      if (found.length > 0) {
        setEditablePlate(formatReadablePlate(found[0]));
      } else {
        setEditablePlate(normalizeVehicleNo(text.replace(/[^A-Za-z0-9]/g, '')).slice(0, 12));
        setError(
          'No clear Indian plate pattern was detected. Edit the text below or enter the vehicle number manually.'
        );
      }
      setProgress(100);
      setStage('Scan complete — confirm before using');
    } catch (err) {
      if (cancelledRef.current || runIdRef.current !== currentRun) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'OCR failed to load or read the image.';
      setError(
        `Unable to scan plate on this device: ${msg}. Manual entry remains available above.`
      );
      setStage('');
      setProgress(0);
    } finally {
      await stopWorker();
      if (runIdRef.current === currentRun) {
        setScanning(false);
      }
    }
  };

  const handleConfirmPlate = () => {
    const cleaned = normalizeVehicleNo(editablePlate);
    if (!cleaned) {
      setError('Enter or correct the plate number before applying.');
      return;
    }
    const formatted = formatReadablePlate(cleaned);
    onApplyPlate(formatted);
    setAppliedNotice(`Applied ${formatted} to Vehicle Number. Please double-check it.`);
    setError('');
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-start gap-2 min-w-0">
          <ScanText className="h-4 w-4 text-navy-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-navy-900">
                Optional Number Plate Scan (OCR)
              </p>
              <Badge variant="neutral" dot={false}>
                Lazy-loaded • Client-side
              </Badge>
            </div>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Assists reading only. Does <strong>not</strong> verify registration with any government database. Always confirm manually.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-navy-900 hover:bg-navy-50 hover:border-navy-600 transition-colors cursor-pointer">
            <Camera className="h-4 w-4 text-navy-700" aria-hidden="true" />
            <span>Capture plate</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              disabled={scanning}
              onChange={(e) => void handleFileChange(e)}
            />
          </label>
          <label className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 hover:border-slate-400 transition-colors cursor-pointer">
            <Upload className="h-4 w-4 text-slate-700" aria-hidden="true" />
            <span>Upload photo</span>
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={scanning}
              onChange={(e) => void handleFileChange(e)}
            />
          </label>
        </div>
      </div>

      {expanded && (previewUrl || scanning || error || rawText || appliedNotice) && (
        <div className="space-y-3 pt-2 border-t border-slate-200">
          {scanning && (
            <div className="space-y-2 rounded-lg border border-navy-100 bg-navy-50 px-3.5 py-3">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-navy-900">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-navy-700" aria-hidden="true" />
                  {stage || 'Scanning number plate...'}
                </span>
                <span className="font-mono">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white border border-navy-100">
                <div
                  className="h-full bg-navy-800 transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-[44px] sm:min-h-[36px]"
                leftIcon={<X className="h-3.5 w-3.5" />}
                onClick={() => void handleCancel()}
              >
                Cancel scan
              </Button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
              <p>{error}</p>
            </div>
          )}

          {appliedNotice && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900"
            >
              <Check className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
              <span>{appliedNotice}</span>
            </div>
          )}

          {!scanning && (previewUrl || rawText) && (
            <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3 items-start">
              {previewUrl && (
                <img
                  src={previewUrl}
                  alt="Scanned number plate preview"
                  className="h-24 w-full sm:w-[140px] rounded-lg border border-slate-200 object-cover bg-slate-900"
                />
              )}
              <div className="space-y-2.5 min-w-0">
                {candidates.length > 1 && (
                  <div className="space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                      Detected candidates (tap to select)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {candidates.map((cand) => (
                        <button
                          key={cand}
                          type="button"
                          onClick={() => setEditablePlate(formatReadablePlate(cand))}
                          className="min-h-[36px] rounded-md border border-navy-200 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-navy-900 hover:bg-navy-50 cursor-pointer"
                        >
                          {formatReadablePlate(cand)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <Input
                    label="Confirm or correct plate"
                    value={editablePlate}
                    onChange={(e) => {
                      setEditablePlate(e.target.value);
                      setAppliedNotice('');
                    }}
                    placeholder="e.g. KA-14-MC-4821"
                    wrapperClassName="flex-1"
                    className="min-h-[44px] font-mono uppercase tracking-wide"
                  />
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    leftIcon={<Check className="h-4 w-4" />}
                    onClick={handleConfirmPlate}
                  >
                    Use this number
                  </Button>
                </div>

                {rawText && (
                  <p className="text-[11px] text-slate-500 break-words">
                    Raw OCR text: <span className="font-mono">{rawText}</span>
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
