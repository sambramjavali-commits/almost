import type { BadgeVariant } from '../ui';
import type {
  CheckPost,
  DocumentType,
  Incident,
  IncidentCategory,
  IncidentStatus,
  InspectionIssueType,
  InspectionResult,
} from '../../types';

export const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

export const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export const SHORT_DATE_TIME = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export const DATE_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

export const CATEGORY_LABELS: Record<IncidentCategory, string> = {
  cash: 'Cash',
  liquor: 'Liquor',
  drugs: 'Drugs',
  weapons: 'Weapons',
  other: 'Other',
};

export const ISSUE_LABELS: Record<InspectionIssueType, string> = {
  document_issue: 'Document issue',
  cash: 'Cash',
  liquor: 'Liquor',
  drugs: 'Drugs',
  weapons: 'Weapons',
  other: 'Other',
};

export const DOC_TYPE_LABELS: Record<DocumentType, string> = {
  rc: 'RC Book',
  licence: 'Driving Licence',
  insurance: 'Insurance',
  other: 'Other Permit',
};

export const INCIDENT_STATUS_META: Record<
  IncidentStatus,
  { label: string; variant: BadgeVariant; order: number }
> = {
  reported: { label: 'Reported', variant: 'reported', order: 0 },
  acknowledged: { label: 'Acknowledged', variant: 'acknowledged', order: 1 },
  investigating: { label: 'Investigating', variant: 'investigating', order: 2 },
  closed: { label: 'Closed', variant: 'closed', order: 3 },
};

export const INSPECTION_RESULT_META: Record<
  InspectionResult,
  { label: string; shortLabel: string; variant: BadgeVariant; color: string }
> = {
  cleared: {
    label: 'Cleared',
    shortLabel: 'Cleared',
    variant: 'cleared',
    color: '#059669',
  },
  document_issue: {
    label: 'Document issue',
    shortLabel: 'Doc issue',
    variant: 'amber',
    color: '#d97706',
  },
  suspected: {
    label: 'Suspected violation',
    shortLabel: 'Suspected',
    variant: 'suspected',
    color: '#dc2626',
  },
};

export const SHIVAMOGGA_CENTER: [number, number] = [13.98, 75.34];
export const SHIVAMOGGA_DEFAULT_ZOOM = 9;

export function formatCurrency(amount: number): string {
  return INR_FORMATTER.format(Number.isFinite(amount) ? amount : 0);
}

export function formatCompactINR(amount: number): string {
  const value = Number.isFinite(amount) ? amount : 0;
  if (value >= 100000) {
    return `₹${(value / 100000).toFixed(2)}L`;
  }
  if (value >= 1000) {
    return `₹${(value / 1000).toFixed(1)}k`;
  }
  return formatCurrency(value);
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return DATE_TIME_FORMATTER.format(d);
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  return DATE_FORMATTER.format(d);
}

export function formatRelativeTime(iso: string, nowMs: number): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return SHORT_DATE_TIME.format(new Date(ts));
}

export function shortPostLabel(post: CheckPost): string {
  const parts = post.name.split(',');
  if (parts.length > 1) {
    return parts[parts.length - 1].trim();
  }
  return (
    post.policeStation.replace(/\s+(Town|Rural|Old Town)?\s*PS$/i, '').trim() ||
    post.name
  );
}

export type DateRangePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

export function isWithinDateRange(
  iso: string,
  fromDate: string,
  toDate: string
): boolean {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return false;

  if (fromDate) {
    const start = new Date(`${fromDate}T00:00:00`).getTime();
    if (!Number.isNaN(start) && ts < start) return false;
  }
  if (toDate) {
    const end = new Date(`${toDate}T23:59:59.999`).getTime();
    if (!Number.isNaN(end) && ts > end) return false;
  }
  return true;
}

export function presetToDateRange(preset: Exclude<DateRangePreset, 'custom'>): {
  from: string;
  to: string;
} {
  if (preset === 'all') return { from: '', to: '' };
  const today = new Date();
  const toIsoDate = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };
  const endStr = toIsoDate(today);
  const start = new Date(today);
  if (preset === '7d') {
    start.setDate(start.getDate() - 6);
  } else if (preset === '30d') {
    start.setDate(start.getDate() - 29);
  }
  return { from: toIsoDate(start), to: endStr };
}

export function escapeCsvCell(value: unknown): string {
  let str = value === undefined || value === null ? '' : String(value);
  // Neutralize spreadsheet formula injection while preserving plain numbers
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvContent(
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][]
): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export function downloadCsv(
  filename: string,
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][]
): void {
  const csv = buildCsvContent(headers, rows);
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const MEDIA_ID_RE = /(?:media-(?:doc|pho|vid)-[a-zA-Z0-9-]+|EVD-\d+)/g;

export function extractMediaIdsFromText(text: string): string[] {
  const matches = text.match(MEDIA_ID_RE);
  return matches ? Array.from(new Set(matches)) : [];
}

export function isRenderableImageUrl(value: string): boolean {
  return (
    value.startsWith('data:image/') ||
    value.startsWith('blob:') ||
    value.startsWith('http://') ||
    value.startsWith('https://')
  );
}

export type ClosureDisposition =
  | 'unconfirmed'
  | 'confirmed_violation'
  | 'referred_action'
  | 'cleared_on_review';

export const CLOSURE_DISPOSITION_LABELS: Record<ClosureDisposition, string> = {
  unconfirmed: 'Suspected — awaiting authorized decision',
  cleared_on_review: 'Not confirmed — cleared on supervisory review',
  referred_action: 'Suspected — referred for formal action',
  confirmed_violation: 'Confirmed violation by authorized officer',
};

export function parseIncidentReviewSummary(incident: Incident): {
  supervisoryNotes: { time: string; userId: string; note: string }[];
  latestClosure: {
    time: string;
    userId: string;
    action: string;
    note?: string;
    disposition: ClosureDisposition;
  } | null;
} {
  const supervisoryNotes: { time: string; userId: string; note: string }[] = [];
  let latestClosure: {
    time: string;
    userId: string;
    action: string;
    note?: string;
    disposition: ClosureDisposition;
  } | null = null;

  for (const entry of incident.timeline) {
    const lowerAction = entry.action.toLowerCase();
    const lowerNote = (entry.note ?? '').toLowerCase();

    if (lowerAction.includes('supervisory review')) {
      if (entry.note) {
        supervisoryNotes.push({
          time: entry.time,
          userId: entry.userId,
          note: entry.note,
        });
      }
    }

    if (lowerAction.includes('status changed to closed') || lowerAction.includes('incident closed')) {
      let disposition: ClosureDisposition = 'unconfirmed';
      if (lowerNote.includes('confirmed violation') || lowerAction.includes('confirmed violation')) {
        disposition = 'confirmed_violation';
      } else if (lowerNote.includes('referred for formal action')) {
        disposition = 'referred_action';
      } else if (
        lowerNote.includes('not confirmed') ||
        lowerNote.includes('no violation confirmed') ||
        lowerNote.includes('cleared on supervisory review')
      ) {
        disposition = 'cleared_on_review';
      }
      latestClosure = {
        time: entry.time,
        userId: entry.userId,
        action: entry.action,
        note: entry.note,
        disposition,
      };
    }
  }

  return { supervisoryNotes, latestClosure };
}
