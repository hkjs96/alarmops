"use server";
import { revalidatePath } from "next/cache";
import { getApi } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { assertId, assertVersion, InvalidInputError } from "@/lib/validate";
import { MEMBERS_MAX, NAME_MAX } from "@/lib/rotations";
import type { RotationChange, RotationInput, RotationPreview, RotationSaveResult, RotationSummary } from "@/lib/api/types";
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
