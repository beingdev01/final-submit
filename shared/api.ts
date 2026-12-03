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
