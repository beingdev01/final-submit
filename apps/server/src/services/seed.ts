import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DocKind } from '../../../../shared/form.ts';

// Rohit's application, all fictional. Fields left '' are the ones the visitor
// fills in during the demo (the form shows Rohit's value as a hint).
export const SEED_FIELDS: Record<string, string> = {
  fullName: 'Rohit Verma',
  fatherName: 'Suresh Verma',
  dob: '2006-03-14',
  gender: 'Male',
  // Starts with 1: no real Aadhaar does, so this can never belong to anyone.
  aadhaar: '149273657316',
  // Shown masked everywhere: a 10-digit number starting 6-9 could be someone's.
  mobile: '9000000001',
  address: 'House 12, Gandhi Nagar, near Kotwali',
  district: 'Sitapur',
  pincode: '261001',
  institution: 'Western UP Institute of Technology (demo)',
  course: 'B.Tech Computer Science & Engineering',
  yearOfStudy: '2',
  rollNo: 'WUIT/CSE/2024/117',
  lastExamPercent: '',
  category: 'OBC',
  annualIncome: '',
  incomeCertNo: 'DEMO-INC-2026-004821',
  casteCertNo: 'DEMO-OBC-2026-007316',
  accountHolder: 'Rohit Verma',
  bankName: 'Demo Gramin Bank',
  accountNo: '30210004821',
  ifsc: '',
};

export interface SeedDoc {
  kind: DocKind;
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
  size: number;
  sha256: string;
}

const seedDir = path.resolve(import.meta.dirname, '../../seed');

function load(kind: DocKind, file: string): SeedDoc {
  const buf = readFileSync(path.join(seedDir, file));
  const bytes = new Uint8Array(buf);
  return {
    kind,
    mime: 'image/svg+xml',
    bytes,
    size: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

/** Sample certificates, watermarked "SAMPLE — NOT A REAL DOCUMENT". The photo starts empty. */
export const SEED_DOCS: readonly SeedDoc[] = [
  load('incomeCert', 'income-certificate.svg'),
  load('casteCert', 'caste-certificate.svg'),
];

export const SANDBOX_TTL_MS = 48 * 60 * 60 * 1000;
export const DEADLINE_MS = 2 * 60 * 60 * 1000;
export const MAX_ACTIVE_SANDBOXES = 500;
