import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  Video,
} from 'lucide-react';
import { formatFileSize, getMediaFile, type StoredMediaRecord } from '../../lib/mediaDb';
import { backendApi, getBackendToken } from '../../lib/backendApi';
import { Badge, Modal } from '../ui';

interface ResolvedMediaItem {
  id: string;
  status: 'loading' | 'ready' | 'missing' | 'error';
  record?: StoredMediaRecord;
  url?: string;
  error?: string;
}

export interface MediaEvidenceListProps {
  title?: string;
  mediaIds?: string[];
  legacyDataUrls?: string[];
  kindHint?: 'document' | 'vehicle_photo' | 'video';
  compact?: boolean;
}

/**
 * Loads media files stored in this browser's IndexedDB via mediaDb helpers.
 * Gracefully explains when an ID belongs to another device/browser or was cleared.
 */
export function MediaEvidenceList({
  title,
  mediaIds = [],
  legacyDataUrls = [],
  kindHint,
  compact = false,
}: MediaEvidenceListProps) {
  const [items, setItems] = useState<ResolvedMediaItem[]>([]);
  const [preview, setPreview] = useState<{
    title: string;
    url: string;
    size?: number;
  } | null>(null);

  const idsKey = mediaIds.join('|');

  useEffect(() => {
    let active = true;
    const createdUrls: string[] = [];

    if (mediaIds.length === 0) {
      setItems([]);
      return () => {
        active = false;
      };
    }

    setItems(
      mediaIds.map((id) => ({
        id,
        status: 'loading',
      }))
    );

    void Promise.all(
      mediaIds.map(async (id): Promise<ResolvedMediaItem> => {
        try {
          if (getBackendToken()) {
            try {
              const dl = await backendApi.getEvidenceDownloadUrl(id);
              const inferredKind: StoredMediaRecord['kind'] =
                kindHint ??
                (dl.mimeType.startsWith('video/')
                  ? 'video'
                  : dl.mimeType === 'application/pdf'
                    ? 'document'
                    : 'vehicle_photo');
              const record: StoredMediaRecord = {
                id: dl.displayId ?? dl.id,
                kind: inferredKind,
                name: dl.fileName,
                mimeType: dl.mimeType,
                size: dl.sizeBytes,
                blob: new Blob(),
                durationSec: dl.durationSec,
                createdAt: new Date().toISOString(),
              };
              return { id, status: 'ready', record, url: dl.url };
            } catch {
              // Fall back to local IndexedDB for unsynced offline/demo items
            }
          }
          const record = await getMediaFile(id);
          if (!record) {
            return { id, status: 'missing' };
          }
          const url = URL.createObjectURL(record.blob);
          createdUrls.push(url);
          return { id, status: 'ready', record, url };
        } catch (err) {
          return {
            id,
            status: 'error',
            error:
              err instanceof Error
                ? err.message
                : 'Unable to read file from local browser storage.',
          };
        }
      })
    ).then((results) => {
      if (!active) {
        for (const url of createdUrls) URL.revokeObjectURL(url);
        return;
      }
      setItems(results);
    });

    return () => {
      active = false;
      for (const url of createdUrls) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  if (mediaIds.length === 0 && legacyDataUrls.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      {title && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            {title}
          </p>
          <Badge variant="neutral" dot={false}>
            {getBackendToken() ? 'Private Cloud Storage' : 'Device-local IndexedDB'}
          </Badge>
        </div>
      )}

      {/* Legacy inline SVG / data URL sample attachments */}
      {legacyDataUrls.length > 0 && (
        <div
          className={
            compact
              ? 'flex flex-wrap gap-2'
              : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3'
          }
        >
          {legacyDataUrls.map((url, idx) => (
            <button
              key={`${idx}-${url.slice(0, 32)}`}
              type="button"
              onClick={() =>
                setPreview({
                  title: `Sample Attachment ${idx + 1} (Simulated)`,
                  url,
                })
              }
              className="group overflow-hidden rounded-lg border border-slate-200 bg-slate-900/5 text-left hover:border-navy-600 transition-colors cursor-pointer"
            >
              <img
                src={url}
                alt={`Sample attachment ${idx + 1}`}
                className={compact ? 'h-16 w-28 object-cover' : 'aspect-video w-full object-cover'}
              />
              {!compact && (
                <div className="px-2.5 py-1.5 bg-white text-[11px] font-medium text-slate-700">
                  Simulated sample image #{idx + 1}
                </div>
              )}
            </button>
          ))}
        </div>
      )}

      {/* IndexedDB media records */}
      {items.length > 0 && (
        <div
          className={
            compact
              ? 'flex flex-wrap gap-2'
              : kindHint === 'video'
                ? 'space-y-3 max-w-lg'
                : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3'
          }
        >
          {items.map((item) => {
            if (item.status === 'loading') {
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600"
                >
                  <Loader2 className="h-4 w-4 animate-spin text-navy-700 shrink-0" />
                  <span>Loading local evidence...</span>
                </div>
              );
            }

            if (item.status === 'missing') {
              return (
                <div
                  key={item.id}
                  className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold">File not available on this device</p>
                    <p className="text-[11px] text-amber-900">
                      This attachment is stored in IndexedDB on the browser where it was uploaded.
                    </p>
                    <p className="font-mono text-[10px] text-amber-800 break-all">
                      ID: {item.id}
                    </p>
                  </div>
                </div>
              );
            }

            if (item.status === 'error' || !item.record || !item.url) {
              return (
                <div
                  key={item.id}
                  className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-700 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold">Could not load local file</p>
                    <p className="text-[11px] text-red-800">{item.error}</p>
                    <p className="font-mono text-[10px] text-red-700 break-all">
                      ID: {item.id}
                    </p>
                  </div>
                </div>
              );
            }

            const { record, url } = item;
            const isImage = record.mimeType.startsWith('image/');
            const isVideo = record.mimeType.startsWith('video/') || record.kind === 'video';

            if (isVideo) {
              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2"
                >
                  <video
                    src={url}
                    controls
                    preload="metadata"
                    className="w-full rounded-lg bg-slate-900 max-h-60"
                  />
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Video className="h-3.5 w-3.5 text-navy-700 shrink-0" aria-hidden="true" />
                      <span className="truncate font-medium text-slate-900">
                        {record.name}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-600 whitespace-nowrap">
                      {record.durationSec !== undefined
                        ? `${record.durationSec.toFixed(1)}s • `
                        : ''}
                      {formatFileSize(record.size)}
                    </span>
                  </div>
                </div>
              );
            }

            if (isImage) {
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    setPreview({ title: record.name, url, size: record.size })
                  }
                  className="group overflow-hidden rounded-lg border border-slate-200 bg-white text-left hover:border-navy-600 transition-colors cursor-pointer"
                >
                  <img
                    src={url}
                    alt={record.name}
                    className={compact ? 'h-16 w-24 object-cover' : 'aspect-video w-full object-cover bg-slate-100'}
                  />
                  {!compact && (
                    <div className="flex items-center gap-1.5 px-2.5 py-2">
                      <ImageIcon className="h-3.5 w-3.5 text-navy-700 shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-slate-900">
                          {record.name}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {formatFileSize(record.size)}
                        </p>
                      </div>
                    </div>
                  )}
                </button>
              );
            }

            return (
              <a
                key={item.id}
                href={url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-2.5 hover:border-navy-600 hover:bg-navy-50/40 transition-colors min-h-[44px]"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-slate-200 bg-slate-50 text-navy-700">
                  <FileText className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-slate-900">
                    {record.name}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {formatFileSize(record.size)}
                  </p>
                </div>
                <ExternalLink className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
              </a>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={preview?.title}
        description={preview?.size !== undefined ? formatFileSize(preview.size) : undefined}
        size="lg"
      >
        {preview && (
          <div className="flex items-center justify-center rounded-lg bg-slate-900/5 p-2">
            <img
              src={preview.url}
              alt={preview.title}
              className="max-h-[70vh] w-auto rounded object-contain"
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
