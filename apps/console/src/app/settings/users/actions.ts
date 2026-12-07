"use server";
import { revalidatePath } from "next/cache";
import { getApi } from "@/lib/api";
import { requireSession } from "@/lib/auth";
import { requireRole } from "@/lib/auth/role";
import { assertId, InvalidInputError } from "@/lib/validate";
import type { NewUserInput, UserItem, UserPatchInput, UserStaffContactResult } from "@/lib/api/types";
import { fail, type ActionResult } from "@/lib/action-result";
import { failFields } from "@/lib/field-failure";
import { NAME_MAX, SLACK_ID_BAD, SLACK_ID_RE, normalizeEmail } from "@/lib/users";

/**
 * Settings › Users writes (API-CONTRACT 8.4 #69, D-55): ADMIN only. Session first, then the role (a portal user and a
 * lower role are refused here, before input is looked at), then the input, then the API call. The API checks again —
 * all-customer ADMIN, your own account, the last admin, a linked contact — and what it answers wins.
 * Nothing here logs or returns an e-mail address: the answer carries the masked one.
 */
async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const data = await fn();
    revalidatePath("/settings/users");
    return { ok: true, data };
  } catch (e) {
    return fail(e);
  }
}

const ROLES = ["ADMIN", "OPERATOR", "VIEWER"] as const;
const isRole = (v: unknown): v is (typeof ROLES)[number] => typeof v === "string" && (ROLES as readonly string[]).includes(v);

/** POST /users. Staff: kind INTERNAL + role. Portal user: kind CUSTOMER + customerId (always read-only, no role is sent). */
export async function addUserAccount(input: NewUserInput): Promise<ActionResult<UserItem>> {
  return run(async () => {
    const o = (input ?? {}) as unknown as Record<string, unknown>;
    const extra = Object.keys(o).filter((k) => !["email", "name", "kind", "role", "customerId", "staffContact"].includes(k));
    if (extra.length) throw new InvalidInputError("Invalid input.");
    // staffContact: staff only, `{ slackUserId? }` or false/absent; the Slack id is checked here as in the Link dialog (the API repeats it)
    const sc = o.staffContact;
    let staffContact: { slackUserId?: string } | undefined;
    if (sc !== undefined && sc !== null && sc !== false) {
      if (o.kind !== "INTERNAL") throw new InvalidInputError("Only staff can be added as a staff member.");
      if (typeof sc !== "object" || Array.isArray(sc) || Object.keys(sc as object).some((k) => k !== "slackUserId")) throw new InvalidInputError("Invalid input.");
      const sl = (sc as { slackUserId?: unknown }).slackUserId;
      if (sl !== undefined && typeof sl !== "string") throw new InvalidInputError(SLACK_ID_BAD);
      const slack = (sl ?? "").trim();
      if (slack && !SLACK_ID_RE.test(slack)) throw new InvalidInputError(SLACK_ID_BAD);
      staffContact = slack ? { slackUserId: slack } : {};
    }
    const email = typeof o.email === "string" ? normalizeEmail(o.email) : null;
    if (!email) throw new InvalidInputError("Enter a valid e-mail address.");
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name || name.length > NAME_MAX) throw new InvalidInputError(`Enter a name of 1 to ${NAME_MAX} characters.`);
    if (o.kind === "INTERNAL") {
      if (!isRole(o.role)) throw new InvalidInputError("Choose a role: Admin, Operator or Viewer.");
      if (o.customerId !== undefined && o.customerId !== "") throw new InvalidInputError("Staff are not tied to a customer.");
      return (await getApi()).createUser({ email, name, kind: "INTERNAL", role: o.role, ...(staffContact ? { staffContact } : {}) });
    }
    if (o.kind === "CUSTOMER") {
      const customerId = assertId(o.customerId, "customer");
      if (o.role !== undefined && o.role !== "" && o.role !== "VIEWER") throw new InvalidInputError("Portal users are always read-only (Viewer).");
      return (await getApi()).createUser({ email, name, kind: "CUSTOMER", customerId });
    }
    throw new InvalidInputError("Choose staff or portal user.");
  });
}

/** PATCH /users/{id}: role, status (ACTIVE = enable, DISABLED = disable), customer (portal user), or clear the Google link. */
export async function changeUserAccount(userId: string, patch: UserPatchInput): Promise<ActionResult<UserItem>> {
  return run(async () => {
    const id = assertId(userId, "user");
    const o = (patch ?? {}) as unknown as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined);
    if (keys.length !== 1 || !["role", "status", "customerId", "clearGoogleSub"].includes(keys[0]!)) throw new InvalidInputError("Change one thing at a time.");
    const body: UserPatchInput = {};
    if (keys[0] === "role") { if (!isRole(o.role)) throw new InvalidInputError("Choose a role: Admin, Operator or Viewer."); body.role = o.role; }
    else if (keys[0] === "status") { if (o.status !== "ACTIVE" && o.status !== "DISABLED") throw new InvalidInputError("Status is Active or Disabled."); body.status = o.status; }
    else if (keys[0] === "customerId") body.customerId = assertId(o.customerId, "customer");
    else { if (o.clearGoogleSub !== true) throw new InvalidInputError("Invalid input."); body.clearGoogleSub = true; }
    return (await getApi()).patchUser(id, body);
  });
}

/**
 * POST /users/{id}/staff-contact { slackUserId? }: the API makes a staff Contact from the login's name and e-mail and links it (201).
 * Same order as the link action: session, ADMIN, input, API. Only `slackUserId` may be sent; the name and e-mail never leave the server.
 * The answer is `{ contactId, emailVerified }` only. A failure carries only `fields` entries about slackUserId.
 */
export async function createStaffContactForUser(userId: string, input?: { slackUserId?: string }): Promise<ActionResult<UserStaffContactResult>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const id = assertId(userId, "user");
    const o = (input ?? {}) as Record<string, unknown>;
    if (Object.keys(o).some((k) => k !== "slackUserId" && o[k] !== undefined)) throw new InvalidInputError("Invalid input.");
    const raw = o.slackUserId;
    if (raw !== undefined && typeof raw !== "string") throw new InvalidInputError(SLACK_ID_BAD);
    const slack = (raw ?? "").trim();
    if (slack && !SLACK_ID_RE.test(slack)) throw new InvalidInputError(SLACK_ID_BAD);
    const r = await (await getApi()).createUserStaffContact(id, slack ? { slackUserId: slack } : {});
    revalidatePath("/settings/users");
    revalidatePath("/people");
    return { ok: true, data: { contactId: r.contactId, emailVerified: r.emailVerified === true } };
  } catch (e) {
    return failFields(e, ["slackUserId"]);
  }
}

/**
 * PATCH /users/{id} { contactId }: link a login to an MSP staff Contact, or unlink (null). A permission input (D-35, D-50): the API repeats
 * every rule (your own login 403, a portal user or an inactive / customer Contact 400, a Contact another login has 409). Sent alone.
 * A failure carries only `fields` entries about contactId.
 */
export async function linkUserContact(userId: string, contactId: string | null): Promise<ActionResult<UserItem>> {
  try {
    await requireSession();
    await requireRole("ADMIN");
    const id = assertId(userId, "user");
    const contact = contactId === null ? null : assertId(contactId, "person");
    const user = await (await getApi()).patchUser(id, { contactId: contact });
    revalidatePath("/settings/users");
    revalidatePath("/people");
    return { ok: true, data: user };
  } catch (e) {
    return failFields(e, ["contactId"]);
  }
}
