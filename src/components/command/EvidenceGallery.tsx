import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Video,
} from 'lucide-react';
import { Badge, Modal } from '../ui';
import { formatFileSize, getMediaFile, type StoredMediaRecord } from '../../lib/mediaDb';
import { backendApi, getBackendToken } from '../../lib/backendApi';
import type { Incident, Inspection } from '../../types';
import {
  DOC_TYPE_LABELS,
  extractMediaIdsFromText,
  isRenderableImageUrl,
} from './commandUtils';

interface MediaDescriptor {
  id: string;
  label: string;
  expectedKind: 'document' | 'vehicle_photo' | 'video' | 'unknown';
}

interface ResolvedMediaItem {
  descriptor: MediaDescriptor;
  status: 'loading' | 'ready' | 'missing' | 'error';
  record?: StoredMediaRecord;
  url?: string;
  errorMessage?: string;
}

export interface EvidenceGalleryProps {
  incident: Incident;
  inspection?: Inspection;
}

export function EvidenceGallery({ incident, inspection }: EvidenceGalleryProps) {
  const [resolvedMap, setResolvedMap] = useState<Record<string, ResolvedMediaItem>>({});
  const [previewModal, setPreviewModal] = useState<{
    title: string;
    url: string;
    subtitle?: string;
    mimeType: string;
  } | null>(null);

  const objectUrlsRef = useRef<Set<string>>(new Set());

  const mediaDescriptors = useMemo<MediaDescriptor[]>(() => {
    const map = new Map<string, MediaDescriptor>();

    const register = (
      id: string,
      label: string,
      expectedKind: MediaDescriptor['expectedKind']
    ) => {
      if (!id || map.has(id)) return;
      map.set(id, { id, label, expectedKind });
    };

    if (inspection) {
      for (const doc of inspection.documents) {
        const docLabel = DOC_TYPE_LABELS[doc.type] ?? doc.type;
        for (const attId of doc.attachmentIds ?? []) {
          register(attId, `${docLabel} attachment`, 'document');
        }
      }
      for (const [idx, photoId] of (inspection.photoIds ?? []).entries()) {
        register(photoId, `Vehicle photo ${idx + 1}`, 'vehicle_photo');
      }
      if (inspection.videoId) {
        register(inspection.videoId, 'Inspection video', 'video');
      }
    }

    for (const evidenceLine of incident.evidence) {
      const ids = extractMediaIdsFromText(evidenceLine);
      for (const id of ids) {
        const expectedKind: MediaDescriptor['expectedKind'] = id.includes('-vid-')
          ? 'video'
          : id.includes('-pho-')
            ? 'vehicle_photo'
            : id.includes('-doc-')
              ? 'document'
              : 'unknown';
        register(id, evidenceLine, expectedKind);
      }
    }

    return Array.from(map.values());
  }, [incident.evidence, inspection]);

  const legacyPhotos = useMemo(() => {
    if (!inspection) return [];
    return inspection.photos.filter((p) => isRenderableImageUrl(p));
  }, [inspection]);

  const textEvidenceItems = useMemo(() => {
    return incident.evidence.filter((line) => extractMediaIdsFromText(line).length === 0);
  }, [incident.evidence]);

  const descriptorKey = useMemo(
    () => mediaDescriptors.map((d) => d.id).join('|'),
    [mediaDescriptors]
  );

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  useEffect(() => {
    if (mediaDescriptors.length === 0) {
      setResolvedMap({});
      return;
    }

    let cancelled = false;
    const createdUrlsThisRun: string[] = [];

    const initial: Record<string, ResolvedMediaItem> = {};
    for (const descriptor of mediaDescriptors) {
      initial[descriptor.id] = { descriptor, status: 'loading' };
    }
    setResolvedMap(initial);

    void Promise.all(
      mediaDescriptors.map(async (descriptor) => {
        try {
          if (getBackendToken()) {
            try {
              const dl = await backendApi.getEvidenceDownloadUrl(descriptor.id);
              if (cancelled) return;
              const record: StoredMediaRecord = {
                id: dl.id,
                kind:
                  descriptor.expectedKind === 'unknown'
                    ? 'document'
                    : descriptor.expectedKind,
                name: dl.fileName,
                mimeType: dl.mimeType,
                size: dl.sizeBytes,
                blob: new Blob(),
                durationSec: dl.durationSec,
                createdAt: new Date().toISOString(),
              };
              setResolvedMap((prev) => ({
                ...prev,
                [descriptor.id]: {
                  descriptor,
                  status: 'ready',
                  record,
                  url: dl.url,
                },
              }));
              return;
            } catch {
              // Fall back to local IndexedDB for unsynced offline files
            }
          }
          const record = await getMediaFile(descriptor.id);
          if (cancelled) return;
          if (!record) {
            setResolvedMap((prev) => ({
              ...prev,
              [descriptor.id]: {
                descriptor,
                status: 'missing',
              },
            }));
            return;
          }
          const url = URL.createObjectURL(record.blob);
          objectUrlsRef.current.add(url);
          createdUrlsThisRun.push(url);

          setResolvedMap((prev) => ({
            ...prev,
            [descriptor.id]: {
              descriptor,
              status: 'ready',
              record,
              url,
            },
          }));
        } catch (err) {
          if (cancelled) return;
          setResolvedMap((prev) => ({
            ...prev,
            [descriptor.id]: {
              descriptor,
              status: 'error',
              errorMessage:
                err instanceof Error
                  ? err.message
                  : 'Unable to access local browser storage (IndexedDB).',
            },
          }));
        }
      })
    );

    return () => {
      cancelled = true;
      for (const url of createdUrlsThisRun) {
        URL.revokeObjectURL(url);
        objectUrlsRef.current.delete(url);
      }
    };
  }, [descriptorKey, mediaDescriptors]);

  const hasAnyEvidence =
    mediaDescriptors.length > 0 ||
    legacyPhotos.length > 0 ||
    textEvidenceItems.length > 0;

  if (!hasAnyEvidence) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
        <Paperclip className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
        <p className="mt-2 text-sm font-medium text-slate-700">
          No evidence items attached
        </p>
        <p className="mt-0.5 text-xs text-slate-500">
          No photos, documents, videos, or log references were recorded for this incident.
        </p>
      </div>
    );
  }

  const resolvedList = mediaDescriptors.map(
    (d) => resolvedMap[d.id] ?? { descriptor: d, status: 'loading' as const }
  );
  const missingCount = resolvedList.filter((i) => i.status === 'missing').length;

  return (
    <div className="space-y-5">
      {/* Device-local storage notice when IndexedDB items exist or are missing */}
      {missingCount > 0 && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
        >
          <HardDrive className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">
              {missingCount} evidence file{missingCount === 1 ? ' is' : 's are'} unavailable on this device
            </p>
            <p className="mt-0.5 text-amber-900">
              In this frontend prototype, uploaded files are stored in the uploader&apos;s browser IndexedDB. Only file IDs sync across tabs; backend object storage is required for cross-device evidence access.
            </p>
          </div>
        </div>
      )}

      {/* IndexedDB Media Items (images, PDFs, videos) */}
      {resolvedList.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
              Uploaded Evidence Media ({resolvedList.length})
            </h3>
            <Badge variant="neutral" dot={false}>
              Local IndexedDB
            </Badge>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {resolvedList.map((item) => {
              const { descriptor } = item;

              if (item.status === 'loading') {
                return (
                  <div
                    key={descriptor.id}
                    className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600"
                  >
                    <Loader2 className="h-4 w-4 animate-spin text-navy-700 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="font-medium text-slate-800 truncate">{descriptor.label}</p>
                      <p className="font-mono text-[11px] text-slate-500 truncate">{descriptor.id}</p>
                    </div>
                  </div>
                );
              }

              if (item.status === 'missing') {
                return (
                  <div
                    key={descriptor.id}
                    className="rounded-xl border border-dashed border-amber-300 bg-amber-50/50 p-4 space-y-2"
                  >
                    <div className="flex items-center gap-2 text-amber-800">
                      <HardDrive className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="text-xs font-semibold">Unavailable on this device</span>
                    </div>
                    <p className="text-xs text-slate-700 break-words">{descriptor.label}</p>
                    <p className="font-mono text-[11px] text-slate-500 break-all">
                      ID: {descriptor.id}
                    </p>
                  </div>
                );
              }

              if (item.status === 'error') {
                return (
                  <div
                    key={descriptor.id}
                    className="rounded-xl border border-red-200 bg-red-50/60 p-4 space-y-1.5"
                  >
                    <div className="flex items-center gap-2 text-red-800">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="text-xs font-semibold">Storage read error</span>
                    </div>
                    <p className="text-xs text-red-800">{item.errorMessage}</p>
                    <p className="font-mono text-[11px] text-slate-600 break-all">
                      ID: {descriptor.id}
                    </p>
                  </div>
                );
              }

              const record = item.record!;
              const url = item.url!;
              const isImage = record.mimeType.startsWith('image/');
              const isVideo = record.mimeType.startsWith('video/');

              if (isImage) {
                return (
                  <div
                    key={descriptor.id}
                    className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewModal({
                          title: record.name,
                          subtitle: `${descriptor.label} • ${formatFileSize(record.size)}`,
                          url,
                          mimeType: record.mimeType,
                        })
                      }
                      className="aspect-video w-full bg-slate-100 overflow-hidden cursor-pointer"
                      title="Click to enlarge image"
                    >
                      <img
                        src={url}
                        alt={`${descriptor.label} — ${record.name}`}
                        className="h-full w-full object-cover"
                      />
                    </button>
                    <div className="p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-navy-800">
                          <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Image
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {formatFileSize(record.size)}
                        </span>
                      </div>
                      <p className="truncate text-xs font-medium text-slate-900">{record.name}</p>
                      <p className="truncate text-[11px] text-slate-500">{descriptor.label}</p>
                    </div>
                  </div>
                );
              }

              if (isVideo) {
                return (
                  <div
                    key={descriptor.id}
                    className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col sm:col-span-2 lg:col-span-1"
                  >
                    <video
                      src={url}
                      controls
                      preload="metadata"
                      className="aspect-video w-full bg-slate-900 object-contain"
                    />
                    <div className="p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-navy-800">
                          <Video className="h-3.5 w-3.5" aria-hidden="true" />
                          Video
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {record.durationSec !== undefined ? `${record.durationSec.toFixed(1)}s • ` : ''}
                          {formatFileSize(record.size)}
                        </span>
                      </div>
                      <p className="truncate text-xs font-medium text-slate-900">{record.name}</p>
                      <p className="truncate text-[11px] text-slate-500">{descriptor.label}</p>
                    </div>
                  </div>
                );
              }

              // PDF or other document attachment
              return (
                <div
                  key={descriptor.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-navy-50 border border-navy-100 text-navy-800">
                      <FileText className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate text-xs font-semibold text-slate-900">
                        {record.name}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatFileSize(record.size)} • {record.mimeType === 'application/pdf' ? 'PDF' : 'File'}
                      </p>
                      <p className="truncate text-[11px] text-slate-600">{descriptor.label}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-navy-700 hover:text-navy-900 hover:underline"
                    >
                      Open file
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                    {record.mimeType === 'application/pdf' && (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewModal({
                            title: record.name,
                            subtitle: `${descriptor.label} • ${formatFileSize(record.size)}`,
                            url,
                            mimeType: record.mimeType,
                          })
                        }
                        className="text-xs font-semibold text-slate-600 hover:text-navy-900 cursor-pointer"
                      >
                        Preview
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Legacy sample/inline photos */}
      {legacyPhotos.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
              Inspection Attachment Previews ({legacyPhotos.length})
            </h3>
            <Badge variant="amber" dot={false}>
              Simulated sample attachment
            </Badge>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {legacyPhotos.map((src, idx) => (
              <button
                key={`${src.slice(0, 48)}-${idx}`}
                type="button"
                onClick={() =>
                  setPreviewModal({
                    title: `Inspection Attachment ${idx + 1}`,
                    subtitle: 'Simulated sample attachment stored inline with the inspection record',
                    url: src,
                    mimeType: 'image/svg+xml',
                  })
                }
                className="group overflow-hidden rounded-xl border border-slate-200 bg-slate-900 text-left cursor-pointer"
              >
                <img
                  src={src}
                  alt={`Simulated inspection attachment ${idx + 1}`}
                  className="aspect-video w-full object-cover transition-opacity group-hover:opacity-90"
                />
                <div className="bg-white px-3 py-2 text-xs font-medium text-slate-800 border-t border-slate-200">
                  Attachment {idx + 1} (click to enlarge)
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Text evidence log references */}
      {textEvidenceItems.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            Evidence References & Logs ({textEvidenceItems.length})
          </h3>
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
            {textEvidenceItems.map((entry, idx) => (
              <li key={idx} className="flex items-start gap-2.5 px-3.5 py-2.5 text-sm text-slate-800">
                <Paperclip className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" aria-hidden="true" />
                <span>{entry}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Modal
        open={Boolean(previewModal)}
        onClose={() => setPreviewModal(null)}
        title={previewModal?.title}
        description={previewModal?.subtitle}
        size="xl"
      >
        {previewModal && previewModal.mimeType === 'application/pdf' ? (
          <iframe
            src={previewModal.url}
            title={previewModal.title}
            className="w-full h-[70vh] rounded border border-slate-200 bg-slate-50"
          />
        ) : previewModal ? (
          <div className="flex items-center justify-center rounded-lg bg-slate-900/5 p-2">
            <img
              src={previewModal.url}
              alt={previewModal.title}
              className="max-h-[70vh] w-auto rounded object-contain"
            />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
