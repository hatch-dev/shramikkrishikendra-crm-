export type ImportStatus = 'UPLOADED' | 'VALIDATED' | 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type DuplicateAction = 'SKIP' | 'FILL_EMPTY' | 'UPDATE_SELECTED' | 'REVIEW';

export interface ImportJob {
  id: string;
  batchNo: number;
  fileName: string;
  sheetName: string | null;
  status: ImportStatus;
  uploadedByName: string | null;
  headers: string[];
  totalRows: number;
  mapping: Record<string, string>;
  duplicateAction: DuplicateAction;
  updateFields: string[];
  consentStatus: 'UNVERIFIED' | 'OPTED_IN';
  consentEvidence: string | null;
  tagNames: string[];
  validRows: number;
  errorRows: number;
  duplicateRows: number;
  createdCount: number;
  updatedCount: number;
  reviewCount: number;
  skippedCount: number;
  failedCount: number;
  processedRows: number;
  batchSize: number;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  samples: Record<string, string | null>;
  progress: { totalBatches: number; currentBatch: number; percent: number };
  mappingSource?: 'saved' | 'suggested';
}

export type ImportListItem = Pick<
  ImportJob,
  'id' | 'batchNo' | 'fileName' | 'status' | 'uploadedByName' | 'createdAt' | 'totalRows' | 'createdCount' | 'updatedCount' | 'reviewCount' | 'skippedCount' | 'failedCount' | 'processedRows' | 'errorRows' | 'finishedAt'
>;

export interface ImportRow {
  rowNumber: number;
  result: string;
  errors: string[];
  notes: string[];
  raw: Record<string, unknown>;
  fullName: string | null;
  mobile: string | null;
  mobileDisplay: string | null;
  state: string | null;
  pincode: string | null;
  matchedCustomerId: string | null;
}

export interface ImportFields {
  fields: { key: string; label: string; required?: boolean; help?: string }[];
  customFields: { key: string; label: string; type: string }[];
  updatableFields: string[];
}

export interface ExportJob {
  id: string;
  kind: string;
  description: string;
  format: 'CSV' | 'XLSX';
  status: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'EXPIRED';
  rowCount: number | null;
  fileName: string | null;
  requestedBy: string | null;
  error: string | null;
  expiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SyncStatusFull {
  configured: boolean;
  connection: { status: 'healthy' | 'error' | 'untested' | 'not_configured'; message: string; checkedAt: string | null };
  lastSyncAt: string | null;
  lastWebhook: { at: string; topic: string; wooId: number | null } | null;
  queueWaiting: number;
  failed24h: number;
  lastReconciliation: { at: string; status: string; stats: Record<string, unknown>; error: string | null } | null;
  migration: {
    id: string;
    status: string;
    stats: { step?: string; customers?: Progress; products?: Progress; orders?: Progress; errors?: string[] };
    params: { from?: string };
    startedAt: string | null;
    finishedAt: string | null;
    error: string | null;
  } | null;
  lastProductSyncAt: string | null;
  reconciliationSchedule: 'nightly' | 'six_hourly' | 'off';
  migrationFrom: string | null;
}

export interface Progress {
  done: number;
  total: number;
  failed: number;
}

export interface SyncEvent {
  id: string;
  topic: string;
  wooId: number | null;
  deliveryId: string | null;
  status: 'QUEUED' | 'PROCESSED' | 'DUPLICATE_IGNORED' | 'RETRYING' | 'FAILED';
  attempts: number;
  error: string | null;
  note: string | null;
  receivedAt: string;
  processedAt: string | null;
  matchedCustomer: { id: string; fullName: string; code: string } | null;
  payload?: unknown;
  maxAttempts?: number;
}

export interface SyncRun {
  id: string;
  kind: 'MIGRATION' | 'RECONCILIATION' | 'ORDER' | 'RANGE' | 'PRODUCTS';
  status: string;
  params: Record<string, unknown>;
  stats: Record<string, unknown>;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export const ACTION_LABELS: Record<DuplicateAction, string> = {
  SKIP: 'Skip the row',
  FILL_EMPTY: 'Fill empty fields only',
  UPDATE_SELECTED: 'Update selected fields',
  REVIEW: 'Send to duplicate review',
};
