"use server";
import { revalidatePath } from "next/cache";
import { getApi } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { assertId, assertVersion, InvalidInputError } from "@/lib/validate";
import { MEMBERS_MAX, NAME_MAX } from "@/lib/rotations";
import type { OverrideRequestInput, OverrideResult, RotationChange, RotationInput, RotationPreview, RotationSaveResult, RotationSummary } from "@/lib/api/types";
import { fail, type ActionResult } from "@/lib/action-result";

/**
 * Call order › Rotations writes (API-CONTRACT §8.3, D-41): ADMIN only. Session first, then the role, then the input, then the API
 * call (which sends a 503 BUSY once more). The API checks again — all-customer range, the name, who may be a member, the version, the
 * preview hash — and what it answers wins. Reading is done by the page on the server, not here, so Viewer and Operator can read.
 */
async function run<T>(fn: () => Promise<T>, o: { writes: boolean } = { writes: true }): Promise<ActionResult<T>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const data = await fn();
    // Only a write changes what the pages show. A preview writes nothing: if it revalidated, the page props would be renewed under an
    // editor that is open (a newer version made the panel start again, and the "Someone else changed this" check never saw the conflict).
    if (o.writes) {
      revalidatePath("/call-order/rotations");
      // the call order list and the panels show who is on shift and next
      revalidatePath("/", "layout");
    }
    return { ok: true, data };
  } catch (e) {
    return fail(e);
  }
}

const name = (v: unknown): string => {
  const n = typeof v === "string" ? v.trim() : "";
  if (!n || n.length > NAME_MAX) throw new InvalidInputError(`Enter a name of 1 to ${NAME_MAX} characters.`);
  return n;
};
const members = (v: unknown): string[] => {
  if (!Array.isArray(v) || v.length < 1 || v.length > MEMBERS_MAX) throw new InvalidInputError(`A rotation has 1 to ${MEMBERS_MAX} people.`);
  return v.map((m) => assertId(m, "person"));
};
const handover = (v: unknown): { minute: number; dow?: number } => {
  const o = (v ?? {}) as Record<string, unknown>;
  if (Object.keys(o).some((k) => !["minute", "dow"].includes(k))) throw new InvalidInputError("Invalid input.");
  const minute = o.minute;
  if (typeof minute !== "number" || !Number.isInteger(minute) || minute < 0 || minute > 1439) throw new InvalidInputError("Choose a handover time.");
  if (o.dow === undefined) return { minute };
  if (typeof o.dow !== "number" || !Number.isInteger(o.dow) || o.dow < 0 || o.dow > 6) throw new InvalidInputError("Choose a weekday.");
  return { minute, dow: o.dow };
};
/** only name, members, handover: an unknown key and a `cadence` are refused here (a cadence never changes) */
function change(v: unknown): RotationChange {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(o).some((k) => !["name", "members", "handover"].includes(k))) throw new InvalidInputError("Invalid input.");
  if (o.name === undefined && o.members === undefined && o.handover === undefined) throw new InvalidInputError("Nothing to change.");
  return {
    ...(o.name !== undefined ? { name: name(o.name) } : {}),
    ...(o.members !== undefined ? { members: members(o.members) } : {}),
    ...(o.handover !== undefined ? { handover: handover(o.handover) } : {}),
  };
}
const hash = (v: unknown): string => {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) throw new InvalidInputError("Preview the change first.");
  return v;
};

/** POST /rotations: a shared rotation. A new one is used by no call order yet, so there is no preview. */
export async function createRotation(input: unknown): Promise<ActionResult<RotationSummary>> {
  return run(async () => {
    const o = (input ?? {}) as Record<string, unknown>;
    if (typeof input !== "object" || input === null || Object.keys(o).some((k) => !["scope", "name", "cadence", "handover", "members"].includes(k))) throw new InvalidInputError("Invalid input.");
    if (o.scope !== "MSP") throw new InvalidInputError("Invalid input.");
    if (o.cadence !== "DAILY" && o.cadence !== "WEEKLY") throw new InvalidInputError("Choose daily or weekly.");
    const body: RotationInput = { scope: "MSP", name: name(o.name), cadence: o.cadence, handover: handover(o.handover), members: members(o.members) };
    return (await getApi()).createRotation(body);
  });
}

/** POST /rotations/{id}/preview: nothing is written */
export async function previewRotation(id: string, c: unknown): Promise<ActionResult<RotationPreview>> {
  return run(async () => (await getApi()).previewRotation(assertId(id, "rotation"), change(c)), { writes: false });
}

/** PATCH /rotations/{id}: `version` is the If-Match, `previewHash` the one of the preview of exactly this change */
export async function saveRotation(id: string, c: unknown, version: number, previewHash: string): Promise<ActionResult<RotationSaveResult>> {
  return run(async () => (await getApi()).saveRotation(assertId(id, "rotation"), change(c), { version: assertVersion(version), previewHash: hash(previewHash) }));
}

/** DELETE /rotations/{id}: 409 IN_USE (with the customers and steps) while a call order names it */
export async function deleteRotation(id: string, version: number): Promise<ActionResult<{ id: string; deleted: true }>> {
  return run(async () => (await getApi()).deleteRotation(assertId(id, "rotation"), { version: assertVersion(version) }));
}

// ---- cover and swap requests (API-CONTRACT §8.3 `/rotations/{id}/overrides…`, D-41 exception) -------------------------------------------
// OPERATOR is the lowest role that may ask; whether the caller is a party (the person on shift, the person asked) is the API's call (403 NOT_PARTY),
// not guessed here. The console never sends `fromContactId`: the server takes it from the shift.
/** Same steps as `run`, with the lower role: session, then OPERATOR, then the input, then the API. Always a write. */
async function runOverride<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    await requireSession();
    await requireRole("OPERATOR");
    const data = await fn();
    revalidatePath("/call-order/rotations");
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    return fail(e);
  }
}
const REQUEST_KEYS = ["kind", "startAt", "endAt", "toContactId", "swapStartAt", "swapEndAt", "reason"];
const TEXT_MAX = 500;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const iso = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) throw new InvalidInputError(`Choose a valid ${name}.`);
  return v;
};
const text = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > TEXT_MAX || CONTROL_RE.test(v)) throw new InvalidInputError(`${name} is at most ${TEXT_MAX} characters, on one line.`);
  return v;
};
function overrideBody(v: unknown): OverrideRequestInput {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(o).some((k) => !REQUEST_KEYS.includes(k))) throw new InvalidInputError("Invalid input.");
  if (o.kind !== "COVER" && o.kind !== "SWAP") throw new InvalidInputError("Choose cover or swap.");
  const swap = o.swapStartAt !== undefined || o.swapEndAt !== undefined;
  const reason = text(o.reason, "The reason");
  return {
    kind: o.kind, startAt: iso(o.startAt, "start"), endAt: iso(o.endAt, "end"), toContactId: assertId(o.toContactId, "person"),
    ...(swap ? { swapStartAt: iso(o.swapStartAt, "start of their shift"), swapEndAt: iso(o.swapEndAt, "end of their shift") } : {}),
    ...(reason !== undefined && reason !== "" ? { reason } : {}),
  };
}

/** POST /rotations/{id}/overrides: ask someone to cover a shift or to swap shifts. The request is PENDING until the person asked accepts. */
export async function requestOverride(rotationId: string, input: unknown): Promise<ActionResult<OverrideResult>> {
  return runOverride(async () => {
    const id = assertId(rotationId, "rotation");
    const body = overrideBody(input);
    return (await getApi()).requestOverride(id, body);
  });
}

/** POST /rotations/{id}/overrides/{oid}/accept */
export async function acceptOverride(rotationId: string, overrideId: string): Promise<ActionResult<OverrideResult>> {
  return runOverride(async () => (await getApi()).acceptOverride(assertId(rotationId, "rotation"), assertId(overrideId, "request")));
}

/** POST /rotations/{id}/overrides/{oid}/decline: `note` (optional) is shown to the requester */
export async function declineOverride(rotationId: string, overrideId: string, note?: string): Promise<ActionResult<OverrideResult>> {
  return runOverride(async () => {
    const id = assertId(rotationId, "rotation");
    const oid = assertId(overrideId, "request");
    const n = text(note, "The note");
    return (await getApi()).declineOverride(id, oid, n !== undefined && n !== "" ? { note: n } : {});
  });
}
