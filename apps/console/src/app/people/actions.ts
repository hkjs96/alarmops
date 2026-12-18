"use server";
import { revalidatePath } from "next/cache";
import { getApi } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { ApiError } from "@/lib/api/client";
import { assertId, InvalidInputError } from "@/lib/validate";
import type { ContactRecord, NewStaffContactInput, StaffContactPatch } from "@/lib/api/types";
import { fail, type ActionResult } from "@/lib/action-result";
import { failFields } from "@/lib/field-failure";
import { requireAllCustomersAdmin } from "./staff-access";

/**
 * People › Add staff member (API-CONTRACT 8.4 POST /contacts, kind INTERNAL, D-41): ADMIN only. Session first, then the role, then the input,
 * then the API. A value left empty is not sent at all (the API refuses e-mail "" with 400), and no customerId is ever sent. The answer carries
 * masked values only. A failure carries only the `fields` of this form.
 */
const KEYS = ["name", "email", "phone", "slackUserId"] as const;
const CONTROL = /[\u0000-\u001f\u007f]/;

export async function addStaffContact(input: { name: string; email?: string; phone?: string; slackUserId?: string }): Promise<ActionResult<ContactRecord>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const o = (input ?? {}) as unknown as Record<string, unknown>;
    if (typeof o !== "object" || Array.isArray(o) || Object.keys(o).some((k) => !(KEYS as readonly string[]).includes(k))) throw new InvalidInputError("Invalid input.");
    const text = (k: (typeof KEYS)[number]): string => {
      const v = o[k];
      if (v === undefined || v === null) return "";
      if (typeof v !== "string") throw new InvalidInputError("Invalid input.");
      return v.trim();
    };
    const name = text("name");
    if (!name || name.length > 80 || CONTROL.test(name)) throw new InvalidInputError("Enter a name of 1 to 80 characters.");
    const email = text("email");
    const phone = text("phone");
    const slackUserId = text("slackUserId");
    const bad: { field: string; message: string }[] = [];
    for (const [field, v, max] of [["email", email, 254], ["phone", phone, 32], ["slackUserId", slackUserId, 32]] as const) {
      if (v.length > max) bad.push({ field, message: `Use at most ${max} characters.` });
      else if (CONTROL.test(v)) bad.push({ field, message: "Remove the control characters." });
    }
    if (bad.length > 0) throw new ApiError(400, "VALIDATION_FAILED", "Check the highlighted fields.", "", { fields: bad });
    if (!email && !phone && !slackUserId) throw new InvalidInputError("Enter an e-mail, a phone number or a Slack user id.");
    const body: NewStaffContactInput = { kind: "INTERNAL", name, ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(slackUserId ? { slackUserId } : {}) };
    const data = await (await getApi()).createContact(body);
    revalidatePath("/people");
    revalidatePath("/settings/users");
    return { ok: true, data };
  } catch (e) {
    return failFields(e, KEYS);
  }
}

const HIDDEN_CHARS = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/;

/**
 * People › "Mark e-mail verified…" (API-CONTRACT 8.4 POST /contacts/{id}/verify { channel: "EMAIL", method: "manual", note? }, #282): ADMIN only.
 * Session first, then the role, then the input (id, an optional note of at most 300 characters), then the API, which repeats the rule (MSP ADMIN only)
 * and writes the history and the audit row. The answer is `{ verified: true }`: no address, masked or not, comes back.
 */
export async function markStaffEmailVerified(contactId: string, note?: string): Promise<ActionResult<{ verified: true }>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const id = assertId(contactId, "person");
    if (note !== undefined && typeof note !== "string") throw new InvalidInputError("Invalid input.");
    const n = (note ?? "").trim();
    if (n.length > 300) throw new InvalidInputError("The note is at most 300 characters.");
    if (CONTROL.test(n) || HIDDEN_CHARS.test(n)) throw new InvalidInputError("The note has characters that cannot be seen.");
    await (await getApi()).verifyContact(id, { channel: "EMAIL", method: "manual", ...(n ? { note: n } : {}) });
    revalidatePath("/people");
    revalidatePath("/settings/users");
    return { ok: true, data: { verified: true } };
  } catch (e) {
    return fail(e);
  }
}

type EditKey = "name" | "email" | "phone" | "slackUserId";
const EDIT_KEYS: readonly EditKey[] = ["name", "email", "phone", "slackUserId"];
const REMOVABLE = ["email", "phone", "slackUserId"] as const;
const EDIT_MAX: Record<EditKey, number> = { name: 80, email: 254, phone: 32, slackUserId: 32 };

/**
 * People › "Edit…" of a staff row (#306; API-CONTRACT 8.4 PATCH /contacts/{id}): an ADMIN with access to all customers only. Order: session, role,
 * the all-customers probe (GET /users), the id, the input, the API. A value left empty is not sent; `remove` sends null (e-mail "" is a 400).
 * `verificationReset` is read from the API's answer: a channel that got a new value and is not VERIFIED now (the same value keeps its check).
 * Neither the input nor any stored value is logged or returned. A failure carries only the `fields` of this form.
 */
export async function updateStaffContact(
  contactId: string,
  input: { name?: string; email?: string; phone?: string; slackUserId?: string; remove?: ("email" | "phone" | "slackUserId")[] },
): Promise<ActionResult<{ verificationReset: ("EMAIL" | "SMS" | "SLACK")[] }>> {
  try {
    await requireSession();
    const api = await getApi();
    await requireAllCustomersAdmin(api);
    const id = assertId(contactId, "person");
    const o = input as unknown as Record<string, unknown>;
    if (o === null || typeof o !== "object" || Array.isArray(o) || Object.keys(o).some((k) => k !== "remove" && !(EDIT_KEYS as readonly string[]).includes(k))) throw new InvalidInputError("Invalid input.");
    const text = (k: EditKey): string => {
      const v = o[k];
      if (v === undefined) return "";
      if (typeof v !== "string") throw new InvalidInputError("Invalid input.");
      return v.trim();
    };
    const value = { name: text("name"), email: text("email"), phone: text("phone"), slackUserId: text("slackUserId") };
    const rm = o.remove;
    if (rm !== undefined && (!Array.isArray(rm) || rm.some((x) => !(REMOVABLE as readonly unknown[]).includes(x)))) throw new InvalidInputError("Invalid input.");
    const remove = new Set<string>(rm as string[] | undefined);
    for (const k of REMOVABLE) if (value[k] && remove.has(k)) throw new InvalidInputError("Invalid input.");
    if (!value.name && !value.email && !value.phone && !value.slackUserId && remove.size === 0) throw new InvalidInputError("Nothing to change.");
    const bad: { field: string; message: string }[] = [];
    for (const k of EDIT_KEYS) {
      if (value[k].length > EDIT_MAX[k]) bad.push({ field: k, message: `Use at most ${EDIT_MAX[k]} characters.` });
      else if (CONTROL.test(value[k])) bad.push({ field: k, message: "Remove the control characters." });
    }
    if (bad.length > 0) throw new ApiError(400, "VALIDATION_FAILED", "Check the highlighted fields.", "", { fields: bad });
    const body: StaffContactPatch = {
      ...(value.name ? { name: value.name } : {}),
      ...(value.email ? { email: value.email } : remove.has("email") ? { email: null } : {}),
      ...(value.phone ? { phone: value.phone } : remove.has("phone") ? { phone: null } : {}),
      ...(value.slackUserId ? { slackUserId: value.slackUserId } : remove.has("slackUserId") ? { slackUserId: null } : {}),
    };
    const rec = await api.updateContact(id, body);
    revalidatePath("/people");
    revalidatePath("/settings/users");
    const notVerified = (key: "SLACK" | "EMAIL" | "SMS") => rec.channels?.[key]?.status !== "VERIFIED";
    const verificationReset: ("EMAIL" | "SMS" | "SLACK")[] = [];
    if (value.slackUserId && notVerified("SLACK")) verificationReset.push("SLACK");
    if (value.email && notVerified("EMAIL")) verificationReset.push("EMAIL");
    if (value.phone && notVerified("SMS")) verificationReset.push("SMS");
    return { ok: true, data: { verificationReset } };
  } catch (e) {
    return failFields(e, EDIT_KEYS);
  }
}

/**
 * People › "Mark Slack verified…" (#306; POST /contacts/{id}/verify { channel: "SLACK", method: "manual", note? }): like markStaffEmailVerified, for an
 * ADMIN with access to all customers only. The answer is `{ verified: true }`: no Slack id comes back.
 */
export async function markStaffSlackVerified(contactId: string, note?: string): Promise<ActionResult<{ verified: true }>> {
  try {
    await requireSession();
    const api = await getApi();
    await requireAllCustomersAdmin(api);
    const id = assertId(contactId, "person");
    if (note !== undefined && typeof note !== "string") throw new InvalidInputError("Invalid input.");
    const n = (note ?? "").trim();
    if (n.length > 300) throw new InvalidInputError("The note is at most 300 characters.");
    if (CONTROL.test(n) || HIDDEN_CHARS.test(n)) throw new InvalidInputError("The note has characters that cannot be seen.");
    await api.verifyContact(id, { channel: "SLACK", method: "manual", ...(n ? { note: n } : {}) });
    revalidatePath("/people");
    revalidatePath("/settings/users");
    return { ok: true, data: { verified: true } };
  } catch (e) {
    return fail(e);
  }
}

/**
 * People › "Find in Slack…" (#398; POST /staff/{id}/slack-lookup): an ADMIN with access to all customers only. Order: session, role, the all-customers probe,
 * the id, the API. The answer is `{ result, reason }` and nothing else: no Slack id, e-mail or profile comes back. Never sent twice by the console (a BUSY
 * comes after the DM).
 */
export async function findStaffInSlack(contactId: string): Promise<ActionResult<{ result: "LINKED" | "NOT_LINKED"; reason: string | null }>> {
  try {
    await requireSession();
    const api = await getApi();
    await requireAllCustomersAdmin(api);
    const id = assertId(contactId, "person");
    const r = await api.slackLookupStaff(id);
    revalidatePath("/people");
    revalidatePath("/settings/users");
    return { ok: true, data: { result: r.result === "LINKED" ? "LINKED" : "NOT_LINKED", reason: typeof r.reason === "string" ? r.reason : null } };
  } catch (e) {
    return fail(e);
  }
}
