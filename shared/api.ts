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
  /** Open conflicts: an edit made on an old version, held until the student chooses. */
  conflicts: ConflictDto[];
  /** Conflicts settled in the last 30 minutes (a late, older list must not bring them back). */
  closedConflicts: string[];
}

/** The M1/M2 save shape (PATCH /api/application/fields), kept for tabs that
 * still run an older build during a deploy. New clients send EditOps. */
export interface FieldEdit {
  field: string;
  value: string;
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

// --- Sync: the edit log, conflicts, devices -----------------------------------

/** One field edit as a device made it. The id is made on the device, so a
 * replayed edit is recognised and never applied twice. */
export interface EditOp {
  id: string;
  field: string;
  value: string;
  /** The field version the device had when the edit was made. */
  baseVersion: number;
  /** When it was made (device clock, ms since epoch). */
  madeAt: number;
  /** Made while the device was offline or could not reach the server. */
  offline: boolean;
}

/** POST /api/application/edits */
export interface SaveEditsRequest {
  /** The demo take the edits were made in; edits from an older take are refused. */
  epoch: number;
  edits: EditOp[];
  /** This device's clock when sending: the server uses it to put madeAt on its own clock. */
  sentAt?: number;
}

export type EditOutcome = 'applied' | 'same' | 'conflict' | 'invalid' | 'locked';

export interface EditResult {
  id: string;
  field: string;
  outcome: EditOutcome;
  /** This id had been received before: this is its original outcome, nothing was applied again. */
  replay: boolean;
  /** The version it produced (applied) or found (same). */
  version: number | null;
}

export interface SaveEditsResponse {
  results: EditResult[];
  /** Current state of every field these edits touched. */
  fields: Record<string, FieldState>;
  /** All open conflicts of the application. */
  conflicts: ConflictDto[];
  closedConflicts: string[];
  savedAt: IstTime;
}

export interface ConflictSide {
  value: string;
  deviceLabel: string;
  at: IstTime;
  offline: boolean;
}

export interface ConflictDto {
  id: string;
  field: string;
  /** The held edit: made on a version that another device has since changed. */
  held: ConflictSide;
  /** What the server holds now (the form shows this until the student chooses). */
  current: ConflictSide & { version: number };
  /** Other changes in the same sync that merged on their own. */
  mergedOthers: number;
}

/** POST /api/application/conflicts/:id/resolve */
export interface ResolveConflictRequest {
  keep: 'held' | 'current';
  /** The current version the student saw; if it moved, they are asked again. */
  currentVersion: number;
}

export interface ResolveConflictResponse {
  fields: Record<string, FieldState>;
  conflicts: ConflictDto[];
  closedConflicts: string[];
  /** "Kept DEMO0004821. Not used (kept in the log): DEMO0004812 from Tablet, 23:52 IST." */
  message: string;
}

/** Pushed to the application's other devices ('application:changed'). */
export interface ApplicationChanged {
  /** Field states that changed, with who changed them. */
  fields: Record<string, FieldState>;
  by: string;
  /** The device that made the change (it may get this push too, e.g. right after reconnecting). */
  byDeviceId: string;
  at: IstTime;
  conflicts: ConflictDto[];
  closedConflicts: string[];
}

/** Where a device is in the form: restored after a crash, and offered to the
 * student's other devices as "Resume where you were?". */
export interface ScreenSnapshot {
  step: number;
  /** Field id of the focused input (scroll goes to the field, never a pixel). */
  focus: string | null;
  /** Caret position inside that field. */
  caret: number | null;
  /** Document whose large preview is open. */
  preview: DocKind | null;
  /** An open working panel (the photo crop editor). */
  panel: 'crop' | null;
}

/** POST /api/devices/heartbeat: small, every 10 s and soon after a screen change. */
export interface HeartbeatRequest {
  /** Changes on this device that the server does not have yet. */
  pending: number;
  /** When the oldest of them was made (ms since epoch). */
  pendingSince: number | null;
  /** Something besides form edits is waiting: the photo (crop or working copy). */
  note: 'photo' | null;
  screen: ScreenSnapshot | null;
  /** When the screen state last changed (ms since epoch). */
  screenAt: number | null;
  /** This device's clock when sending (the server corrects the times above with it). */
  sentAt?: number | null;
}

export interface DevicePresence {
  id: string;
  label: DeviceLabel;
  me: boolean;
  /** Heard from recently and its connection is open. */
  online: boolean;
  lastSeen: IstTime;
  /** Its last report of changes waiting there. Only while it is online: for a
   * silent device nobody can know the count. */
  pending: { count: number; since: IstTime | null; reportedAt: IstTime; note: string | null } | null;
  /** When last heard from, it was editing (a field, the crop, or unsent changes). */
  editing: boolean;
}

export interface ResumeOffer {
  deviceId: string;
  deviceLabel: DeviceLabel;
  at: IstTime;
  screen: ScreenSnapshot;
}

/** GET /api/devices and the heartbeat's reply. */
export interface DevicesResponse {
  devices: DevicePresence[];
  /** The most recent screen state of another device of this application. */
  resume: ResumeOffer | null;
}
