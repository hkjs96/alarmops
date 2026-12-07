"use server";
import { revalidatePath } from "next/cache";
import { getApi } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { ApiError } from "@/lib/api/client";
import { assertId, InvalidInputError } from "@/lib/validate";
import type { ContactRecord, NewStaffContactInput } from "@/lib/api/types";
import { fail, type ActionResult } from "@/lib/action-result";
import { failFields } from "@/lib/field-failure";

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
