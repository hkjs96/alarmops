/**
 * Settings › Users: the rules the screen shows before a click, and the words for what the API answers (API-CONTRACT
 * §8.4 "구현 메모 #69", D-55). The API stays the authority: these checks only keep the buttons honest and the messages
 * plain. No server-only imports: the page, the client component and the tests all use this file.
 */
import type { Role, UserItem, UserKind, UserStatus } from "./api/types";
import { errorLine, type Failure } from "./errors";

export const ROLE_LABEL: Record<Role, string> = { ADMIN: "Admin", OPERATOR: "Operator", VIEWER: "Viewer" };
export const ROLE_HELP: Record<Role, string> = {
  ADMIN: "Can change settings, call orders and users.",
  OPERATOR: "Can acknowledge, escalate and resolve incidents.",
  VIEWER: "Can only read.",
};
export const STATUS_LABEL: Record<UserStatus, string> = { ACTIVE: "Active", DISABLED: "Disabled", PENDING: "Pending" };
/** a shape next to the text: the status never relies on colour */
export const STATUS_MARK: Record<UserStatus, string> = { ACTIVE: "✓", DISABLED: "⊘", PENDING: "◔" };

export const NAME_MAX = 80;
const CONTROL = /[\u0000-\u001f\u007f]/;
/** the same address check the API makes (packages/api usersApi.ts), so a form never offers what the API will refuse */
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?=.{3,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const normalizeEmail = (raw: string): string | null => { const e = raw.trim().toLowerCase(); return e.length <= 254 && EMAIL_RE.test(e) ? e : null; };
export const emailDomain = (email: string): string => email.slice(email.lastIndexOf("@") + 1);

/**
 * The staff sign-in fence the console knows from its configuration (`SSO_ALLOWED_DOMAINS`, plain, not a secret). The
 * exception list (`SSO_ALLOWED_EMAILS`) is not sent to the browser, so the screen can only say "outside the allowed
 * domains" and "unless the address is on the exception list".
 */
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);
export function staffFenceDomains(env: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = [];
  for (const d of (env.SSO_ALLOWED_DOMAINS ?? "").split(",").map((s) => s.trim().toLowerCase())) if (d && d.length <= 253 && DOMAIN_RE.test(d) && !out.includes(d)) out.push(d);
  return out;
}
export const outsideFence = (email: string, domains: readonly string[]): boolean => domains.length > 0 && !domains.includes(emailDomain(email));

export interface NewUserDraft { kind: UserKind; email: string; name: string; role: Role | ""; customerId: string }
/** what blocks the Add button, in the order the form asks for it; empty = the API can accept it */
export function newUserProblems(d: NewUserDraft): { email?: string; name?: string; role?: string; customerId?: string } {
  const p: { email?: string; name?: string; role?: string; customerId?: string } = {};
  if (d.email.trim() === "") p.email = "Enter an e-mail address.";
  else if (!normalizeEmail(d.email)) p.email = "This does not look like an e-mail address. Use the address of the Google account, such as name@example.com.";
  const name = d.name.trim();
  if (!name) p.name = "Enter a name.";
  else if (name.length > NAME_MAX) p.name = `Use at most ${NAME_MAX} characters.`;
  else if (CONTROL.test(name)) p.name = "Use plain characters only.";
  if (d.kind === "INTERNAL" && !d.role) p.role = "Choose a role.";
  if (d.kind === "CUSTOMER" && !d.customerId) p.customerId = "Choose the customer this person belongs to.";
  return p;
}

export interface RowContext { meId: string; /** ACTIVE staff ADMINs with all customers, whatever the list filter shows */ activeAdmins: number }
export interface RowRules {
  /** reason a control is off, or null when it is offered */
  role: string | null; status: string | null; move: string | null; google: string | null;
  /** short, shown under the row when something is off */
  notes: string[];
}
const SELF = "You can't change your own role or status, or clear your own Google link. Ask another admin.";
const LAST = "This is the last active admin with access to all customers. Make another admin first.";

/** The rules of PATCH /users/{id} as the page can know them before the click. The API repeats every one of them. */
export function rowRules(u: UserItem, c: RowContext): RowRules {
  const self = u.id === c.meId;
  const lastAdmin = u.kind === "INTERNAL" && u.role === "ADMIN" && u.status === "ACTIVE" && c.activeAdmins <= 1;
  const rules: RowRules = { role: null, status: null, move: null, google: null, notes: [] };
  if (u.kind === "CUSTOMER") rules.role = "Portal users always have the read-only Viewer role.";
  else if (self) rules.role = SELF;
  else if (lastAdmin) rules.role = LAST;
  if (u.status === "ACTIVE" && self) rules.status = SELF;
  else if (u.status === "ACTIVE" && lastAdmin) rules.status = LAST;
  if (u.kind !== "CUSTOMER") rules.move = "Staff see every customer. Only a portal user belongs to one customer.";
  if (!u.googleBound) rules.google = "No Google account is linked yet: the first sign-in links one.";
  else if (self) rules.google = SELF;
  // the one-line explanation under the row: why something is off that the person might expect to work
  if (self) rules.notes.push(SELF);
  else if (lastAdmin) rules.notes.push(LAST);
  return rules;
}

/**
 * The warning in the "Acts as" cell of an ACTIVE staff login that has no active staff Contact (#281). Only what is true (services/monitor digest.ts
 * pickEmailRecipients, recipients.ts resolveTargets): the summary e-mail copy goes to an active staff Contact with a verified e-mail that an ACTIVE login is
 * linked to, and the watcher's fallback for admins picks admins the same way. It does NOT say "no alerts": a Contact put on an MSP rotation directly is paged
 * whatever any login says. null = no warning (not staff, not active, linked to an active Contact, or an older server that sends neither field).
 */
export function notLinkedWarning(u: Pick<UserItem, "kind" | "status" | "role" | "contactId" | "contactActive">): string | null {
  if (u.kind !== "INTERNAL" || u.status !== "ACTIVE") return null;
  const linked = typeof u.contactId === "string";
  if (linked && u.contactActive !== false) return null;
  if (!linked && u.contactId === undefined) return null;
  const effect = u.role === "ADMIN" ? "no summary e-mail, and not an alert fallback for admins" : "no summary e-mail";
  return `${linked ? "Linked staff member is deactivated" : "No staff member linked"}: ${effect}. Use Link… to fix this.`;
}

/** What Add user says when the API refuses the staff member that was to be made with the user: nobody was added. null = not one of these. */
export function addStaffContactErrorText(f: Failure): { text: string; peopleLink: boolean } | null {
  const fields = Array.isArray(f.details?.fields) ? (f.details!.fields as { field?: unknown }[]) : [];
  const on = (name: string) => fields.some((x) => x.field === name);
  if (f.code === "ALREADY_EXISTS" && on("email")) return { text: "A staff member with this e-mail already exists. Nobody was added. Find them on People, add the user without “Also add them as a staff member”, then use Link… in this list.", peopleLink: true };
  if (f.code === "ALREADY_EXISTS" && on("slackUserId")) return { text: "This Slack user is already a staff member's. Check the Slack member ID, or leave it empty. Nobody was added.", peopleLink: false };
  if (f.code === "VALIDATION_FAILED" && on("slackUserId")) return { text: `${SLACK_ID_BAD} Nobody was added.`, peopleLink: false };
  return null;
}

export interface UserErrorContext { what: string; name?: string }
/**
 * Plain words for what the API refused, with the next step. Codes of this screen first (LAST_ADMIN, CONTACT_LINKED,
 * ALREADY_EXISTS, FORBIDDEN = your own account here), the shared wording for the rest.
 */
export function userErrorText(f: Failure, ctx: UserErrorContext): string {
  switch (f.code) {
    case "LAST_ADMIN": return `Nothing was changed. ${ctx.name ?? "This user"} is the last active admin with access to all customers. Make another user an admin first, then try again.`;
    case "CONTACT_LINKED": return `Nothing was changed. ${ctx.name ?? "This person"} is linked to a contact of the current customer, so they can't be moved. Unlink the contact first, or add a new portal user under the other customer.`;
    case "ALREADY_EXISTS": return "A user with this e-mail address already exists. Search for it in the list below: if it is disabled, enable it instead of adding it again.";
    case "FORBIDDEN": return "Nothing was changed. You can't change your own role or status, or clear your own Google link. Ask another admin to do it.";
    case "NOT_FOUND": return "This user was not found any more. Reload the list.";
    case "VALIDATION_FAILED": {
      const fields = Array.isArray(f.details?.fields) ? (f.details!.fields as { field?: unknown; message?: unknown }[]) : [];
      const first = fields[0];
      return first && typeof first.message === "string" && first.message ? `${first.message} Nothing was changed.` : "A value is not valid. Nothing was changed.";
    }
    default: return errorLine(f, { what: ctx.what });
  }
}

/** The Slack user id a staff member is created with: starts with U (a workspace member id), optional. Same shape as the API's SLACK_ID_RE. */
export const SLACK_ID_RE = /^[UW][A-Z0-9]{2,20}$/;
export const SLACK_ID_HELP = "In Slack, open their profile, choose ⋮ → Copy member ID. It starts with U, like U01ABCDEF.";
export const SLACK_ID_BAD = "Enter a Slack member ID that starts with U, like U01ABCDEF, or leave it empty.";

/**
 * The words for what the API refused when creating a staff member from a login (POST /users/{id}/staff-contact). `slackTaken`: a 409 whose
 * field is slackUserId (the Slack user is already a contact); a 409 without it means a staff member with the same e-mail exists (the page adds a People link).
 */
export function createContactErrorText(f: Failure): { text: string; peopleLink: boolean } {
  const fields = Array.isArray(f.details?.fields) ? (f.details!.fields as { field?: unknown }[]) : [];
  const onSlack = fields.some((x) => x.field === "slackUserId");
  switch (f.code) {
    case "ALREADY_EXISTS":
      return onSlack
        ? { text: "This Slack user is already a staff member's. Check the Slack member ID, or leave it empty. Nothing was created.", peopleLink: false }
        : { text: "A staff member with this e-mail already exists. Link that one instead: choose them in the list above. If they are greyed out in the list, they already have another sign-in: unlink that sign-in first.", peopleLink: true };
    case "VALIDATION_FAILED": return { text: onSlack ? SLACK_ID_BAD : "This sign-in can't get a staff member. Nothing was created.", peopleLink: false };
    case "USER_INACTIVE": return { text: "This sign-in is disabled. Enable it first, then create the staff member. Nothing was created.", peopleLink: false };
    case "ALREADY_LINKED": return { text: "This sign-in is already linked to a staff member. Reload the list. Nothing was created.", peopleLink: false };
    case "FORBIDDEN": return { text: "You can't link or unlink your own sign-in. Ask another admin. Nothing was created.", peopleLink: false };
    case "NOT_FOUND": return { text: "This user was not found any more. Reload the list.", peopleLink: false };
    default: return { text: errorLine(f, { what: "Creating the staff member" }), peopleLink: false };
  }
}

/**
 * The words of the Link / Unlink confirmation (API-CONTRACT 직원-Contact 연결, D-35, D-50). A link is a permission input: an OPERATOR or ADMIN
 * who acts as a person may open the contact numbers of the customers that person is a Responder of; a VIEWER never may (D-50), and the words
 * must not promise it. An unlink says only that the standing ends.
 */
export function linkConfirmText(role: Role, userName: string, contactName: string): string {
  const head = `${userName} will act as ${contactName}: ${contactName}'s shifts show as their own`;
  return role === "VIEWER"
    ? `${head}. As a Viewer they still cannot open contact numbers.`
    : `${head}, and they can open the contact numbers of the customers ${contactName} is a responder for.`;
}
export function unlinkConfirmText(userName: string, contactName: string): string {
  return `Unlink ${userName} from ${contactName}? ${userName} will no longer act as ${contactName}: their shifts and responder rights end on their next page load.`;
}
/** the words for what the API refused when linking (the dialog shows them where the focus goes) */
export function linkErrorText(f: Failure): string {
  switch (f.code) {
    case "ALREADY_EXISTS": return "This person is already linked to another sign-in. Nothing was changed.";
    case "VALIDATION_FAILED": return "This person can't be linked (inactive or not MSP staff). Nothing was changed.";
    case "FORBIDDEN": return "You can't link or unlink your own sign-in. Ask another admin. Nothing was changed.";
    case "NOT_FOUND": return "This user was not found any more. Reload the list.";
    default: return errorLine(f, { what: "Linking a login" });
  }
}
