// Request/response shapes between browser and server. Types only.
import type { DocKind, FormSnapshot, StepNo } from './form.ts';

export type DeviceLabel = 'Phone' | 'Laptop' | 'Tablet' | 'Desktop';
export const DEVICE_LABELS: readonly DeviceLabel[] = ['Phone', 'Laptop', 'Tablet', 'Desktop'];

export interface IstTime {
  iso: string;
  /** "05 Dec 2026, 23:41:07 IST" */
  full: string;
  /** "23:41:07 IST" */
  time: string;
}

export interface CreateSandboxResponse {
  applicationNo: string;
  maskedMobile: string;
}

export interface OtpResponse {
  maskedMobile: string;
  /** Only in demo mode: the OTP is shown on screen instead of sent by SMS. */
  demoOtp: string | null;
  expiresInSec: number;
}

export interface MeResponse {
  applicationNo: string;
  device: { id: string; label: DeviceLabel };
  demoMode: boolean;
}

export interface FieldState {
  value: string;
  version: number;
}

export interface DocMeta {
  sha256: string;
  mime: string;
  size: number;
}

export interface Receipt {
  receiptNo: string;
  submittedAt: IstTime;
  deviceLabel: string;
  intentId: string;
}

export interface ApplicationDto {
  applicationNo: string;
  epoch: number;
  status: 'draft' | 'submitted';
  currentStep: StepNo;
  deadline: IstTime & { passed: boolean };
  fields: Record<string, FieldState>;
  documents: Record<DocKind, DocMeta | null>;
  receipt: Receipt | null;
}

export interface FieldEdit {
  field: string;
  value: string;
  /** The version this edit was based on (M2 uses it to detect conflicts). */
  baseVersion: number;
}

export interface SaveFieldsResponse {
  fields: Record<string, FieldState>;
  savedAt: IstTime;
}

export interface SubmitRequest {
  hash: string;
  snapshot: FormSnapshot;
}

/** What the server says about one Final Submit attempt. Same intent, same answer. */
export type SubmitResult =
  | { outcome: 'reached'; receipt: Receipt }
  /** The application was already submitted by a different attempt (e.g. another device). */
  | { outcome: 'already_submitted'; receipt: Receipt }
  | { outcome: 'rejected'; reason: string; step: StepNo | null; field: string | null };

export type AttemptStatus =
  | ({ intent: 'known' } & SubmitResult & { epoch: number })
  | { intent: 'unknown'; epoch: number; receipt: Receipt | null };

export interface DemoState {
  dropNextReply: boolean;
  loseNextRequest: boolean;
}

export interface AuditEntry {
  at: IstTime;
  actor: string;
  action: string;
  detail: string | null;
}

export interface ServerRecord {
  submission: Receipt | null;
  attempts: {
    intentShort: string;
    outcome: string;
    receivedAt: IstTime;
    deviceLabel: string;
    reason: string | null;
  }[];
  audit: AuditEntry[];
  demo: DemoState;
}

export interface ApiError {
  error: string;
  message: string;
}

// --- Café handoff ------------------------------------------------------------

/** What the student approves, word for word. */
export const CAFE_SCOPE_TEXT = 'Print only · Bank and Aadhaar hidden · 15 minutes';

/** The only application data a café ever receives: built on the server from an
 * allowlist, with bank, Aadhaar and mobile reduced to their last 4 digits. */
export interface CafeProjection {
  applicationNo: string;
  scheme: string;
  status: 'draft' | 'submitted';
  receiptNo: string | null;
  submittedAt: IstTime | null;
  /** Every form step, all locked for the café. */
  steps: { n: number; title: string }[];
  fields: { label: string; value: string }[];
  documents: { label: string; attached: boolean }[];
}

export type HandoffEndReason = 'printed' | 'revoked' | 'expired' | 'declined' | 'closed' | 'reset' | 'code_expired' | 'unknown';

/** POST /api/cafe/handoffs: the café screen's new pairing. */
export interface CafeCreateResponse {
  /** Bearer token for this café tab only (kept in sessionStorage). */
  token: string;
  /** 6 digits, shown on the café screen and inside the QR link. */
  code: string;
  cafeName: string;
  codeSecondsLeft: number;
}

/** GET /api/cafe/session: polled every 3 s by the café (and pushed by socket). */
export type CafeSession =
  | { status: 'waiting'; cafeName: string; codeSecondsLeft: number }
  | { status: 'approved'; cafeName: string; approvedBy: string; expiresAt: IstTime; secondsLeft: number; printUsed: boolean }
  | { status: 'ended'; reason: HandoffEndReason; message: string };

/** POST /api/cafe/print: the print data, served once per session. */
export interface CafePrint {
  cafeName: string;
  fetchedAt: IstTime;
  view: CafeProjection;
}

/** POST /api/handoffs/lookup: the phone's approve screen. */
export interface HandoffPreview {
  handoffId: string;
  cafeName: string;
  scopeText: string;
  durationMin: number;
  codeSecondsLeft: number;
  /** Exactly what the café will receive if approved. */
  preview: CafeProjection;
}

/** GET /api/handoffs: this application's café sessions, newest first. */
export interface HandoffSummary {
  id: string;
  cafeName: string;
  status: 'waiting' | 'approved' | 'ended';
  endReason: HandoffEndReason | null;
  expiresAt: IstTime | null;
  secondsLeft: number;
  events: { at: IstTime; text: string }[];
}

// --- Photo crop draft ----------------------------------------------------------

/** Crop box in the working copy's pixel coordinates, plus the zoom it was made at. */
export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
  zoom: number;
}

/** The live size readout ("23 KB → 19 KB · target 20 KB"). */
export interface CropReadout {
  /** Bytes at the top quality (0.92), before fitting. */
  firstBytes: number;
  /** Bytes of the fitted JPEG. */
  finalBytes: number;
  quality: number;
  /** 1 unless the quality search had to shrink the output. */
  scale: number;
}

export interface PhotoDraftMeta {
  working: { sha256: string; size: number; width: number; height: number } | null;
  crop: CropBox | null;
  readout: CropReadout | null;
  updatedAt: IstTime | null;
}

/** GET /api/cafe/view: the café screen once approved. */
export interface CafeViewResponse {
  session: CafeSession;
  view: CafeProjection;
}
