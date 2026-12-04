// Sync: the edit log, conflicts, and what each device reports about itself.
//
// Every edit a device sends carries an id made on that device, the field, the
// value, the field version it was made on, and when. In one transaction under
// the application's row lock (the same lock as Final Submit):
//
//   id seen before                      -> its recorded outcome, nothing applied again
//   value equals the server's           -> "same": nothing to do, never a conflict
//   made on the current version, or
//   only THIS device wrote since        -> "applied": version + 1
//   another device wrote since, and
//   the values differ                   -> "conflict": held, the form keeps the
//                                          server's value until the student chooses
//
// Both values of a conflict stay in the database; the choice is logged.

import { randomUUID } from 'node:crypto';
import type {
  DevicePresence,
  DeviceLabel,
  DevicesResponse,
  EditOp,
  EditOutcome,
  EditResult,
  FieldState,
  HeartbeatRequest,
  ResolveConflictResponse,
  SaveEditsResponse,
  ScreenSnapshot,
} from '../../../../shared/api.ts';
import { DOCS, fieldDef, isFieldId, normalizeValue, displayValue, validateDraft } from '../../../../shared/form.ts';
import { istTime } from '../../../../shared/time.ts';
import { audit } from './audit.ts';
import { currentSide, openConflicts, recentlyClosed, sideText } from './conflict-view.ts';
import type { Db, DbOrTx, Tx } from './db-types.ts';
import { isUuid } from './ids.ts';
import { ServiceError } from './sandbox.ts';

export const MAX_EDITS_PER_SYNC = 500;
export const MAX_VALUE_CHARS = 500;
/** A device not heard from for this long is "silent": it may have changes we cannot see. */
export const SILENT_AFTER_MS = 25_000;
/** A photo waiting longer than this is reported as stuck. */
const PHOTO_STUCK_MS = 30_000;
/** Device clocks are not trusted beyond this far back. */
const MAX_EDIT_AGE_MS = 48 * 60 * 60 * 1000;

export interface SyncCtx {
  sandboxId: string;
  applicationId: string;
  deviceId: string;
  deviceLabel: string;
}

/** A field version as stored (Postgres int4). 1e308 is an "integer" to JS too. */
export const isVersion = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= -1 && (v as number) <= 2_147_483_647;

/** Postgres text cannot hold NUL. A refused edit is still written to the log,
 * so whatever a device sent must be storable (valid values never contain it). */
// eslint-disable-next-line no-control-regex
export const pgSafe = (s: string) => s.replace(/\u0000/g, '\uFFFD');

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An op as received: malformed ones (a client bug, a corrupted outbox) are
 * answered "invalid" one by one instead of failing the whole batch. */
export type IncomingEdit = EditOp & { malformed?: true };

/**
 * Body shape checks. Per-edit problems (malformed, unknown field, too long)
 * become an "invalid" outcome for that edit only, so one bad op never
 * blocks or drops the student's other edits. Device times are moved onto
 * the server's clock using the batch's `sentAt` (device clock at send).
 */
export function parseEdits(raw: unknown, now: Date): { epoch: number; edits: IncomingEdit[] } {
  if (!isObj(raw) || !Array.isArray(raw.edits) || !Number.isInteger(raw.epoch)) {
    throw new ServiceError(400, 'bad_request', 'Expected { epoch, edits: [...] }.');
  }
  if (raw.edits.length === 0 || raw.edits.length > MAX_EDITS_PER_SYNC) {
    throw new ServiceError(400, 'bad_edits', `Send between 1 and ${MAX_EDITS_PER_SYNC} edits.`);
  }
  const skew = skewOf(raw.sentAt, now);
  const edits = raw.edits.map((e): IncomingEdit => {
    const id = isObj(e) && typeof e.id === 'string' ? e.id.slice(0, 64) : '';
    const field = isObj(e) && typeof e.field === 'string' ? e.field.slice(0, 64) : '';
    if (
      !isObj(e) ||
      !isUuid(id) ||
      typeof e.value !== 'string' ||
      !isVersion(e.baseVersion) ||
      typeof e.madeAt !== 'number' ||
      !Number.isFinite(e.madeAt)
    ) {
      return { id, field, value: '', baseVersion: 0, madeAt: now.getTime(), offline: false, malformed: true };
    }
    return {
      id: id.toLowerCase(),
      field,
      value: e.value,
      baseVersion: Math.max(0, e.baseVersion as number),
      madeAt: e.madeAt + skew,
      offline: e.offline === true,
    };
  });
  return { epoch: raw.epoch as number, edits };
}

/** Server time minus the device's clock, from a `sentAt` the device stamped
 * just before sending (0 when absent). Device times are only shown and
 * compared after adding this, so devices with wrong clocks still agree. */
export function skewOf(sentAt: unknown, now: Date): number {
  return typeof sentAt === 'number' && Number.isFinite(sentAt) ? now.getTime() - sentAt : 0;
}

const clampTime = (ms: number, now: Date) => new Date(Math.min(now.getTime(), Math.max(now.getTime() - MAX_EDIT_AGE_MS, ms)));

/** Masked where the form masks it (Aadhaar, account, mobile), for logs. */
function logValue(field: string, value: string): string {
  const def = fieldDef(field);
  const shown = def ? displayValue(def, value) : value;
  return shown === '' ? '(empty)' : shown.length > 60 ? `${shown.slice(0, 57)}…` : shown;
}
const labelOf = (field: string) => fieldDef(field)?.label ?? field;

/** Did a device other than this one write the field after `base`? */
async function othersWroteSince(tx: Tx, applicationId: string, field: string, base: number, deviceId: string): Promise<boolean> {
  const n = await tx.edit.count({
    where: { applicationId, field, resultVersion: { gt: base }, outcome: { in: ['applied', 'resolved'] }, deviceId: { not: deviceId } },
  });
  return n > 0;
}

export interface SaveEditsOutcome {
  response: SaveEditsResponse;
  /** Field states that changed (for the push to other devices). */
  changed: Record<string, FieldState>;
  /** Conflicts were opened, updated or closed. */
  conflictsChanged: boolean;
}

export async function saveEdits(db: Db, ctx: SyncCtx, epoch: number, ops: IncomingEdit[], now: Date): Promise<SaveEditsOutcome> {
  const locked = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${ctx.applicationId} FOR UPDATE`;
      const app = await tx.application.findUniqueOrThrow({ where: { id: ctx.applicationId }, include: { submission: true } });
      if (app.epoch !== epoch) {
        throw new ServiceError(409, 'stale_epoch', 'These changes belong to an earlier demo take. The application was reset.');
      }

      const prior = new Map(
        (await tx.edit.findMany({ where: { id: { in: ops.filter((o) => !o.malformed).map((o) => o.id) } } })).map((e) => [e.id, e]),
      );
      const results: EditResult[] = [];
      const seen = new Map<string, EditResult>();
      const replayOf = (op: IncomingEdit): EditResult | null => {
        if (op.malformed) return { id: op.id, field: op.field, outcome: 'invalid', replay: false, version: null };
        const p = prior.get(op.id);
        if (p) {
          const mine = p.applicationId === ctx.applicationId;
          return { id: op.id, field: p.field, outcome: mine ? (p.outcome as EditOutcome) : 'invalid', replay: true, version: mine ? p.resultVersion : null };
        }
        const s = seen.get(op.id);
        return s ? { ...s, replay: true } : null;
      };
      const record = (op: EditOp, value: string, outcome: EditOutcome, resultVersion: number | null, conflictId: string | null = null) =>
        tx.edit.create({
          data: {
            id: op.id,
            applicationId: ctx.applicationId,
            field: pgSafe(op.field),
            value: pgSafe(value),
            baseVersion: op.baseVersion,
            deviceId: ctx.deviceId,
            deviceLabel: ctx.deviceLabel,
            madeAt: clampTime(op.madeAt, now),
            offline: op.offline,
            receivedAt: now,
            outcome,
            resultVersion,
            conflictId,
          },
        });

      // After Final Submit nothing changes, but every edit that arrives is
      // still written down, so nothing a device sent disappears silently.
      if (app.status === 'submitted') {
        for (const op of ops) {
          if (op.malformed || replayOf(op)) continue;
          await record(op, op.value.slice(0, MAX_VALUE_CHARS), 'locked', null);
          seen.set(op.id, { id: op.id, field: op.field, outcome: 'locked', replay: false, version: null });
        }
        await audit(tx, ctx.sandboxId, ctx.deviceLabel, `${ops.length} change(s) arrived after Final Submit: not applied, kept in the log`, undefined, now);
        const when = app.submission ? istTime(app.submission.submittedAt).time : 'earlier';
        return when;
      }

      const touched = [...new Set(ops.map((o) => o.field).filter(isFieldId))];
      const cur = new Map(
        (await tx.fieldValue.findMany({ where: { applicationId: ctx.applicationId, field: { in: touched } } })).map((f) => [f.field, { value: f.value, version: f.version }]),
      );
      const changed: Record<string, FieldState> = {};
      const conflictIds = new Set<string>();
      let conflictsChanged = false;

      for (const op of ops) {
        const again = replayOf(op);
        if (again) {
          results.push(again);
          continue;
        }
        const def = fieldDef(op.field);
        const value = def ? normalizeValue(def, op.value) : op.value;
        let result: EditResult;
        // Unknown or read-only field, or a value that can never become valid
        // (letters in the Aadhaar, 13 digits, a control character, too long).
        if (!def || def.readOnly || value.length > MAX_VALUE_CHARS || validateDraft(def, value) !== null) {
          await record(op, value.slice(0, MAX_VALUE_CHARS), 'invalid', null);
          result = { id: op.id, field: op.field, outcome: 'invalid', replay: false, version: null };
        } else {
          const c = cur.get(op.field) ?? { value: '', version: 0 };
          if (value === c.value) {
            await record(op, value, 'same', c.version);
            result = { id: op.id, field: op.field, outcome: 'same', replay: false, version: c.version };
          } else if (op.baseVersion >= c.version || !(await othersWroteSince(tx, ctx.applicationId, op.field, op.baseVersion, ctx.deviceId))) {
            const version = c.version + 1;
            await tx.fieldValue.upsert({
              where: { applicationId_field: { applicationId: ctx.applicationId, field: op.field } },
              create: { applicationId: ctx.applicationId, field: op.field, value, version, updatedByDeviceId: ctx.deviceId, updatedAt: now },
              update: { value, version, updatedByDeviceId: ctx.deviceId, updatedAt: now },
            });
            cur.set(op.field, { value, version });
            changed[op.field] = { value, version };
            await record(op, value, 'applied', version);
            result = { id: op.id, field: op.field, outcome: 'applied', replay: false, version };
            // This device typed a new value on top of the version it was shown
            // after its earlier edit was held: that hold is superseded. Close
            // it (the held value stays in the log) so the prompt never asks
            // "Laptop or Laptop?".
            const mine = await tx.conflict.findFirst({
              where: { applicationId: ctx.applicationId, field: op.field, heldDeviceId: ctx.deviceId, status: 'open' },
            });
            if (mine) {
              await tx.conflict.update({
                where: { id: mine.id },
                data: {
                  status: 'resolved',
                  resolvedAt: now,
                  resolvedBy: ctx.deviceLabel,
                  kept: 'current',
                  keptValue: value,
                  losingValue: mine.heldValue,
                  losingDevice: sideText({ deviceLabel: mine.heldDeviceLabel, at: istTime(mine.heldMadeAt), offline: mine.heldOffline }),
                },
              });
              conflictsChanged = true;
              await audit(
                tx,
                ctx.sandboxId,
                ctx.deviceLabel,
                `Conflict on ${labelOf(op.field)} closed: ${ctx.deviceLabel} typed a new value (${logValue(op.field, value)}). Not used, kept in the log: ${logValue(op.field, mine.heldValue)}`,
                { conflictId: mine.id },
                now,
              );
            }
          } else {
            // Another device changed this field after the version this edit was
            // made on, and the values differ: hold it until the student chooses.
            // A device that keeps typing in a held field updates its own hold.
            const held = {
              heldEditId: op.id,
              heldValue: value,
              heldDeviceLabel: ctx.deviceLabel,
              heldMadeAt: clampTime(op.madeAt, now),
              heldOffline: op.offline,
            };
            const existing = await tx.conflict.findFirst({
              where: { applicationId: ctx.applicationId, field: op.field, heldDeviceId: ctx.deviceId, status: 'open' },
            });
            const conflictId = existing?.id ?? randomUUID();
            if (existing) await tx.conflict.update({ where: { id: existing.id }, data: held });
            else {
              await tx.conflict.create({
                data: { id: conflictId, applicationId: ctx.applicationId, field: op.field, heldDeviceId: ctx.deviceId, createdAt: now, ...held },
              });
            }
            conflictIds.add(conflictId);
            conflictsChanged = true;
            await record(op, value, 'conflict', null, conflictId);
            result = { id: op.id, field: op.field, outcome: 'conflict', replay: false, version: c.version };
          }
        }
        seen.set(op.id, result);
        results.push(result);
      }

      // "4 other changes merged on their own": the other fields of this sync
      // that went in (or were already there).
      for (const id of conflictIds) {
        const c = await tx.conflict.findUniqueOrThrow({ where: { id } });
        const others = new Set(results.filter((r) => !r.replay && (r.outcome === 'applied' || r.outcome === 'same') && r.field !== c.field).map((r) => r.field));
        await tx.conflict.update({ where: { id }, data: { mergedOthers: others.size } });
        const current = await currentSide(tx, ctx.applicationId, c.field);
        await audit(
          tx,
          ctx.sandboxId,
          ctx.deviceLabel,
          `Two devices changed ${labelOf(c.field)}: held ${logValue(c.field, c.heldValue)} (${sideText({ deviceLabel: c.heldDeviceLabel, at: istTime(c.heldMadeAt), offline: c.heldOffline })}); ` +
            `the form keeps ${logValue(c.field, current.value)} (${sideText(current)}) until the student chooses`,
          { conflictId: id, mergedOthers: others.size },
          now,
        );
      }

      // A held value that the form now has anyway is no longer a conflict.
      const stillOpen = await tx.conflict.findMany({ where: { applicationId: ctx.applicationId, status: 'open', field: { in: touched } } });
      for (const c of stillOpen) {
        if (cur.get(c.field)?.value !== c.heldValue) continue;
        await tx.conflict.update({
          where: { id: c.id },
          data: { status: 'resolved', resolvedAt: now, resolvedBy: ctx.deviceLabel, kept: 'same', keptValue: c.heldValue },
        });
        conflictsChanged = true;
        await audit(tx, ctx.sandboxId, ctx.deviceLabel, `Conflict on ${labelOf(c.field)} closed: both devices now have the same value`, { conflictId: c.id }, now);
      }

      const fresh = results.filter((r) => !r.replay);
      const applied = new Set(fresh.filter((r) => r.outcome === 'applied').map((r) => r.field)).size;
      const offline = ops.some((o) => o.offline);
      if (applied > 0 && (offline || ops.length > 1)) {
        const held = fresh.filter((r) => r.outcome === 'conflict').length;
        await audit(
          tx,
          ctx.sandboxId,
          ctx.deviceLabel,
          `Synced ${applied} change${applied === 1 ? '' : 's'}${offline ? ' made offline' : ''}${held ? `; ${held} held as a conflict` : ''}`,
          undefined,
          now,
        );
      }

      const fields: Record<string, FieldState> = {};
      for (const f of touched) {
        const c = cur.get(f);
        if (c) fields[f] = c;
      }
      const response: SaveEditsResponse = {
        results,
        fields,
        conflicts: await openConflicts(tx, ctx.applicationId),
        closedConflicts: await recentlyClosed(tx, ctx.applicationId, now),
        savedAt: istTime(now),
      };
      return { response, changed, conflictsChanged };
    },
    { timeout: 15_000 },
  );
  if (typeof locked === 'string') throw new ServiceError(423, 'locked', `Application submitted at ${locked}, now locked.`);
  return locked;
}

export async function resolveConflict(
  db: Db,
  ctx: SyncCtx,
  conflictId: string,
  body: unknown,
  now: Date,
): Promise<{ response: ResolveConflictResponse; changed: Record<string, FieldState> }> {
  const b = isObj(body) ? body : {};
  const keep = b.keep;
  if ((keep !== 'held' && keep !== 'current') || !Number.isInteger(b.currentVersion)) {
    throw new ServiceError(400, 'bad_request', 'Expected { keep: "held" | "current", currentVersion }.');
  }
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Application" WHERE id = ${ctx.applicationId} FOR UPDATE`;
    const app = await tx.application.findUniqueOrThrow({ where: { id: ctx.applicationId }, include: { submission: true } });
    if (app.status === 'submitted') {
      const when = app.submission ? istTime(app.submission.submittedAt).time : 'earlier';
      throw new ServiceError(423, 'locked', `Application submitted at ${when}, now locked.`);
    }
    const c = await tx.conflict.findUnique({ where: { id: conflictId } });
    if (!c || c.applicationId !== ctx.applicationId) throw new ServiceError(404, 'not_found', 'No such conflict.');
    if (c.status !== 'open') {
      const by = c.resolvedBy ? ` on ${c.resolvedBy}` : '';
      throw new ServiceError(409, 'already_resolved', `This was already settled${by}: ${labelOf(c.field)} is ${logValue(c.field, c.keptValue ?? '')}.`);
    }
    const current = await currentSide(tx, ctx.applicationId, c.field);
    if (current.version !== b.currentVersion) {
      throw new ServiceError(409, 'conflict_changed', `${labelOf(c.field)} changed again while you were choosing. Look at both values again.`);
    }
    const heldSide = { deviceLabel: c.heldDeviceLabel, at: istTime(c.heldMadeAt), offline: c.heldOffline };
    const changed: Record<string, FieldState> = {};
    let kept = keep;
    let keptValue = current.value;
    let losing: { value: string; who: string } | null = { value: c.heldValue, who: sideText(heldSide) };
    if (keep === 'held') {
      keptValue = c.heldValue;
      if (c.heldValue === current.value) {
        kept = 'same';
        losing = null;
      } else {
        const version = current.version + 1;
        await tx.fieldValue.update({
          where: { applicationId_field: { applicationId: ctx.applicationId, field: c.field } },
          data: { value: c.heldValue, version, updatedByDeviceId: ctx.deviceId, updatedAt: now },
        });
        await tx.edit.create({
          data: {
            id: randomUUID(),
            applicationId: ctx.applicationId,
            field: c.field,
            value: c.heldValue,
            baseVersion: current.version,
            deviceId: ctx.deviceId,
            deviceLabel: ctx.deviceLabel,
            madeAt: now,
            offline: false,
            receivedAt: now,
            outcome: 'resolved',
            resultVersion: version,
            conflictId: c.id,
          },
        });
        changed[c.field] = { value: c.heldValue, version };
        losing = { value: current.value, who: sideText(current) };
      }
    }
    await tx.conflict.update({
      where: { id: c.id },
      data: {
        status: 'resolved',
        resolvedAt: now,
        resolvedBy: ctx.deviceLabel,
        kept,
        keptValue,
        losingValue: losing?.value ?? null,
        losingDevice: losing?.who ?? null,
      },
    });
    const label = labelOf(c.field);
    const keptWho = keep === 'held' ? sideText(heldSide) : sideText(current);
    const message = losing
      ? `Kept ${logValue(c.field, keptValue)} (${keptWho}). Not used, kept in the log: ${logValue(c.field, losing.value)} (${losing.who}).`
      : `Both devices have ${logValue(c.field, keptValue)}.`;
    await audit(tx, ctx.sandboxId, ctx.deviceLabel, `Conflict on ${label} settled: ${message}`, { conflictId: c.id, kept }, now);
    const fv = await tx.fieldValue.findUniqueOrThrow({ where: { applicationId_field: { applicationId: ctx.applicationId, field: c.field } } });
    return {
      response: {
        fields: { [c.field]: { value: fv.value, version: fv.version } },
        conflicts: await openConflicts(tx, ctx.applicationId),
        closedConflicts: await recentlyClosed(tx, ctx.applicationId, now),
        message,
      },
      changed,
    };
  });
}

// --- Devices: presence, unsynced reports, screen state ------------------------

export function parseScreen(raw: unknown): ScreenSnapshot | null {
  if (!isObj(raw)) return null;
  const step = raw.step;
  if (!Number.isInteger(step) || (step as number) < 1 || (step as number) > 6) return null;
  const focus = typeof raw.focus === 'string' && isFieldId(raw.focus) ? raw.focus : null;
  const caret = Number.isInteger(raw.caret) && (raw.caret as number) >= 0 && (raw.caret as number) <= MAX_VALUE_CHARS ? (raw.caret as number) : null;
  const preview = DOCS.some((d) => d.kind === raw.preview) ? (raw.preview as ScreenSnapshot['preview']) : null;
  const panel = raw.panel === 'crop' ? 'crop' : null;
  return { step: step as number, focus, caret: focus ? caret : null, preview, panel };
}

export function parseHeartbeat(raw: unknown, now: Date): HeartbeatRequest {
  const b = isObj(raw) ? raw : {};
  const skew = skewOf(b.sentAt, now);
  const pending = Number.isInteger(b.pending) ? Math.min(10_000, Math.max(0, b.pending as number)) : 0;
  const ms = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? clampTime(v + skew, now).getTime() : null);
  return {
    pending,
    pendingSince: pending > 0 ? ms(b.pendingSince) : null,
    note: b.note === 'photo' ? 'photo' : null,
    screen: parseScreen(b.screen),
    screenAt: ms(b.screenAt),
    sentAt: null,
  };
}

interface DeviceRow {
  id: string;
  label: string;
  createdAt: Date;
  lastSeenAt: Date;
  goneAt: Date | null;
  pendingCount: number;
  pendingSince: Date | null;
  pendingNote: string | null;
  reportedAt: Date | null;
  screen: unknown;
  screenAt: Date | null;
}

export function isOnline(d: Pick<DeviceRow, 'lastSeenAt' | 'goneAt'>, now: Date): boolean {
  if (now.getTime() - d.lastSeenAt.getTime() > SILENT_AFTER_MS) return false;
  return !(d.goneAt && d.goneAt.getTime() >= d.lastSeenAt.getTime());
}

function presence(d: DeviceRow, me: string, now: Date): DevicePresence {
  const online = isOnline(d, now);
  const screen = parseScreen(d.screen);
  const note =
    d.pendingNote === 'photo'
      ? d.pendingSince && now.getTime() - d.pendingSince.getTime() > PHOTO_STUCK_MS
        ? 'photo upload stuck'
        : 'photo upload waiting'
      : null;
  return {
    id: d.id,
    label: d.label as DeviceLabel,
    me: d.id === me,
    online,
    lastSeen: istTime(d.goneAt && d.goneAt > d.lastSeenAt ? d.goneAt : d.lastSeenAt),
    // A count is only reported for a device that is still talking to us.
    pending:
      online && d.pendingCount > 0 && d.reportedAt
        ? { count: d.pendingCount, since: d.pendingSince ? istTime(d.pendingSince) : null, reportedAt: istTime(d.reportedAt), note }
        : null,
    editing: d.pendingCount > 0 || !!screen?.focus || !!screen?.panel,
  };
}

/** A running app reports in at once after its login (heartbeat, socket).
 * A login that has not, this long after, never opened on any screen. */
export const NEVER_OPENED_AFTER_MS = 2 * 60 * 1000;

/** Heard from at least once since its login: a heartbeat, a socket, a disconnect. */
function heardFrom(d: Pick<DeviceRow, 'createdAt' | 'lastSeenAt' | 'goneAt' | 'reportedAt'>): boolean {
  return d.reportedAt !== null || d.goneAt !== null || d.lastSeenAt.getTime() > d.createdAt.getTime();
}

/** The application's devices that are still logged in, plus the newest screen state of another one.
 * A login whose page never opened (it failed right after the server said
 * yes, or the tab was closed at once) is left out after a short while: it is
 * nobody's screen. It shows up again if it ever reports in. */
export async function devicesView(db: DbOrTx, ctx: { sandboxId: string; deviceId: string }, now: Date): Promise<DevicesResponse> {
  const all: DeviceRow[] = await db.device.findMany({
    where: { sandboxId: ctx.sandboxId, sessions: { some: { expiresAt: { gt: now } } } },
    // Login order; the id only settles a tie, so the order never flips between reads.
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const rows = all.filter((d) => d.id === ctx.deviceId || heardFrom(d) || now.getTime() - d.createdAt.getTime() < NEVER_OPENED_AFTER_MS);
  let resume: DevicesResponse['resume'] = null;
  // Offer another device's screen only if it moved more recently than this
  // one did. Both times are on the server's clock (device skew removed).
  const mineAt = rows.find((d) => d.id === ctx.deviceId)?.screenAt?.getTime() ?? 0;
  for (const d of rows) {
    if (d.id === ctx.deviceId || !d.screenAt || d.screenAt.getTime() <= mineAt) continue;
    const screen = parseScreen(d.screen);
    if (!screen) continue;
    if (!resume || d.screenAt.getTime() > Date.parse(resume.at.iso)) {
      resume = { deviceId: d.id, deviceLabel: d.label as DeviceLabel, at: istTime(d.screenAt), screen };
    }
  }
  return { devices: rows.map((d) => presence(d, ctx.deviceId, now)), resume };
}

const sameScreen = (a: unknown, b: ScreenSnapshot | null) => JSON.stringify(parseScreen(a)) === JSON.stringify(b);
/** The caret moves on every keystroke; only the resume card needs it, so a
 * caret-only change is stored but never pushed to the other devices. */
const sameIgnoringCaret = (a: unknown, b: ScreenSnapshot | null) => {
  const x = parseScreen(a);
  return JSON.stringify(x && { ...x, caret: null }) === JSON.stringify(b && { ...b, caret: null });
};

/**
 * A device's heartbeat: it is alive, this many changes are waiting on it
 * (and since when), and this is where it is in the form. Returns whether
 * anything the other devices show has changed (then they are told).
 */
export async function heartbeat(db: Db, ctx: { sandboxId: string; deviceId: string }, hb: HeartbeatRequest, now: Date): Promise<boolean> {
  const d = await db.device.findUnique({ where: { id: ctx.deviceId } });
  if (!d) return false;
  const screenChanged = hb.screen !== null && !sameScreen(d.screen, hb.screen);
  const material =
    !isOnline(d, now) ||
    d.pendingCount !== hb.pending ||
    d.pendingNote !== hb.note ||
    (d.pendingSince?.getTime() ?? null) !== hb.pendingSince ||
    (hb.screen !== null && !sameIgnoringCaret(d.screen, hb.screen));
  await db.device.update({
    where: { id: ctx.deviceId },
    data: {
      lastSeenAt: now,
      goneAt: null,
      pendingCount: hb.pending,
      pendingSince: hb.pendingSince === null ? null : new Date(hb.pendingSince),
      pendingNote: hb.note,
      reportedAt: now,
      ...(screenChanged ? { screen: hb.screen as object, screenAt: new Date(hb.screenAt ?? now.getTime()) } : {}),
    },
  });
  return material;
}

/** Socket connected: the device is here. Returns true if it had been away. */
export async function deviceConnected(db: DbOrTx, deviceId: string, now: Date): Promise<boolean> {
  const d = await db.device.findUnique({ where: { id: deviceId }, select: { lastSeenAt: true, goneAt: true } });
  if (!d) return false;
  await db.device.update({ where: { id: deviceId }, data: { lastSeenAt: now, goneAt: null } });
  return !isOnline(d, now);
}

/** Its last live connection closed (tab closed, lid shut, network gone) at
 * `at`. Ignored if the device was heard from since (a quick reconnect or a
 * heartbeat that raced this write). */
export async function deviceGone(db: DbOrTx, deviceId: string, at: Date): Promise<void> {
  await db.device.updateMany({ where: { id: deviceId, lastSeenAt: { lte: at } }, data: { goneAt: at } });
}
