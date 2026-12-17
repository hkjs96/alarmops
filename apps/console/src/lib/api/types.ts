/**
 * Console REST types for docs/API-CONTRACT.md §8.1 (Incidents & alerts).
 * Field names follow DATA-MODEL.md (Incident, IncidentEvent, NotificationLog, Alert).
 * Every field here is in the contract (§8.0–§8.4, "콘솔 응답 모양"); fields the API does not send yet are optional and
 * say so (the console shows "—" or leaves the line out).
 */
import type { ScopeCustomerNode, Severity, ThresholdSource } from "@alarmops/design-system";

export type { Severity };
export type IncidentStatus = "TRIGGERED" | "ACKNOWLEDGED" | "RESOLVED";
export type AlertSource = "CLOUDWATCH" | "PROMETHEUS" | "GRAFANA";
export type StepTargetType = "PERSON" | "ROTATION" | "ALL_RESPONDERS";
export type Channel = "SLACK_BOT" | "SLACK_DM" | "EMAIL" | "SMS" | "VOICE";

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown>; requestId: string };
}
/**
 * Error codes of API-CONTRACT §2 the console knows how to word (lib/errors.ts). Anything else is shown with the
 * server's own message.
 */
export type ApiErrorCode =
  | "VALIDATION_FAILED" | "UNAUTHENTICATED" | "FORBIDDEN" | "ROLE_REQUIRED" | "PORTAL_GRANT_REQUIRED" | "CAPABILITY_DISABLED" | "NOT_FOUND" | "NOT_A_RESPONDER"
  | "EMERGENCY_REASON_REQUIRED" | "VERSION_CONFLICT" | "ALREADY_EXISTS" | "INVALID_TRANSITION" | "TAG_WINS" | "PAYLOAD_TOO_LARGE" | "ROLE_UPDATE_REQUIRED"
  | "MUTED_BY_MAINTENANCE" | "SEND_CAP_EXCEEDED" | "RESPONDER_LIMIT_EXCEEDED" | "IDEMPOTENCY_KEY_REUSED" | "CROSS_CUSTOMER" | "NOT_PAGEABLE" | "RATE_LIMITED" | "NOT_CONFIGURED";

export interface OrgRef {
  id: string;
  name: string;
  /** URL-safe name used in `?customer=&project=&service=` and `/c/<customer>/<project>/<service>/…` (API-CONTRACT §8.0: required, only sent inside the caller's scope) */
  slug: string;
}

/** service › project › customer resolution result shown as the org chain. */
export interface OrgChain {
  customer: OrgRef | null;
  project: OrgRef | null;
  service: OrgRef | null;
}

/** Portal (customer) users get `{ name }` only — no ids, no `via` (API-CONTRACT §8.1 "포털 사용자 응답 모양", D-36). */
export interface PersonRef {
  contactId?: string;
  name: string;
  /** e.g. "on shift in MSP night desk" */
  via?: string;
}

/** Incident.assignmentSnapshot.steps[] (DATA-MODEL oncall R3-1) */
export interface SnapshotStep {
  index: number;
  atMin: number;
  targetType: StepTargetType;
  /** absent for portal users */
  targetId?: string;
  resolved: PersonRef[];
  channels: StepChannel[];
  /** label for ALL_RESPONDERS / ROTATION, e.g. "everyone in Responders (5)" */
  label?: string;
}

export interface AssignmentSnapshot {
  capturedAt: string;
  /** absent for portal users */
  pagingConfigId?: string | null;
  /** the server's wording, e.g. "Custom steps · Urgent (edited)". The console words it itself (lib/call-order/plan-label.ts) so both screens say the same. */
  planLabel?: string;
  level: "SERVICE" | "PROJECT" | "CUSTOMER" | "MSP";
  steps: SnapshotStep[];
  repeatCount: number;
}

/** Why paging is or is not going on (API-CONTRACT §8.1 `escalation.state`) */
export type EscalationState = "PAGING" | "MUTED" | "STOPPED_ACKED" | "STOPPED_RESOLVED" | "STOPPED_EXHAUSTED" | "NEVER_ESCALATING" | "UNREACHABLE";
/** `escalation` of an incident. Always an object: an incident nobody is paged for has `state: "NEVER_ESCALATING"`. */
export interface EscalationProgress {
  state: EscalationState;
  step: number; // 0-based index of the last step that fired
  /** steps that have fired in this pass */
  firedSteps: number;
  totalSteps: number;
  repeat: number; // Incident.escalationRepeat
  repeatCount: number;
  nextAt: string | null;
  doneAt: string | null;
  /** what happens at nextAt, e.g. "Step 2 · call Yuna Seo (Mirae Pay)" */
  nextLabel: string | null;
  /** when the current step started (Incident.escalationBaseAt) */
  baseAt: string | null;
  /** when paging stopped (acknowledged, resolved or out of steps) */
  stoppedAt: string | null;
  /** when the reminder after an acknowledgement is due */
  renotifyAt: string | null;
  mutedByMaintenance: boolean;
}

/** API-CONTRACT 8.1 `pagingSuppressed` */
export type PagingSuppressed = null | "CUSTOMER_SUSPENDED" | "CUSTOMER_TERMINATED";

export interface IncidentListItem {
  id: string;
  number: number;
  /** display key e.g. INC-20261109-0312-7F3A (§8.1) */
  key: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  /** TRIGGERED and at least one escalation step fired without ack → shown as "Escalated" (§8.1) */
  escalated: boolean;
  org: OrgChain;
  unmapped: boolean;
  awsAccountIds: string[];
  resourceTypes: string[];
  source: AlertSource;
  env?: string;
  memberCount: number;
  assignee: PersonRef | null;
  /** second line under the assignee: "next: Junho Park", "ack'd 02:58" */
  assigneeNote?: string;
  escalation: EscalationProgress;
  triggeredAt: string;
  acknowledgedAt: string | null;
  /** DATA-MODEL Incident.acknowledgedBy, resolved to a name for "Paging stopped at 03:16 — acknowledged by Haeun" */
  acknowledgedBy?: PersonRef | null;
  resolvedAt: string | null;
  resolvedVia?: "MANUAL" | "AUTO" | "RECONCILE";
  /** D-43: the customer was suspended or terminated when this incident opened (or was found), so nobody is paged for it. Kept after the customer returns to ACTIVE. */
  pagingSuppressed?: PagingSuppressed;
  version: number;
}

/** `counts` on GET /incidents — same filter basis as items (known-bugs 9-5). */
export interface IncidentCounts {
  triggered: number;
  escalated: number;
  acknowledged: number;
  resolved24h: number;
  muted: number;
  /**
   * Open = TRIGGERED (escalated included), nobody has acknowledged it. The one meaning of "open" on every screen:
   * the menu badge, the tree, the tiles, the "Outside this view" line. API-CONTRACT §8.0: counts.open + outside.open = the badge.
   */
  open: number;
  /** Tile sub-lines (§8.1 `counts.meta`): optional, the API does not send them yet — a tile line without its value shows "—", never 0 */
  meta?: {
    triggeredSev1: number;
    oldestTriggeredAt: string | null;
    medianAckSec: number | null;
    resolvedAuto: number;
    resolvedManual: number;
    maintenanceWindows: number;
    escalatedNext?: string | null;
  };
}

export interface UnmappedSummary {
  awsAccountId: string;
  alertCount: number;
}

/**
 * API-CONTRACT §8.0: incidents the scope filter hides, over all customers the user may see. Scope filter only
 * (customer/project/service or mine); status, severity and search do not change it.
 * Invariant: open incidents in the filtered list + `open` = the nav badge.
 */
export interface OutsideCounts {
  /** triggered or escalated, nobody acknowledged; includes `unmapped` */
  open: number;
  /** of `open`: from an AWS account that is not assigned to a customer */
  unmapped: number;
  acknowledged: number;
}

export interface IncidentListResponse extends Paginated<IncidentListItem> {
  counts: IncidentCounts;
  /** unmapped-account banner source (INTERNAL users only) */
  unmapped: UnmappedSummary[];
  /** null when no scope filter is set */
  outside: OutsideCounts | null;
}

export interface IncidentListQuery {
  /** "active" = not resolved (open + acknowledged): the default list. "open" is never used for this (see IncidentCounts.open). */
  status?: "active" | IncidentStatus;
  severity?: Severity;
  customerId?: string;
  /** Scope filter by slug (API-CONTRACT §2). project needs customer, service needs project. Unknown or out-of-scope slug → 404. */
  customer?: string;
  project?: string;
  service?: string;
  /** only customers the signed-in user is a responder for (plus unmapped accounts); the server works it out from the session */
  mine?: boolean;
  assignee?: "me";
  unmapped?: boolean;
  source?: AlertSource;
  q?: string;
  limit?: number;
  cursor?: string;
}

export interface AlertMember {
  id: string;
  fingerprint: string;
  title: string;
  status: "FIRING" | "ACKNOWLEDGED" | "RESOLVED" | "INSUFFICIENT_DATA";
  severity: Severity;
  metricKey: string | null;
  resourceId: string | null;
  value: number | null;
  threshold: number | null;
  eventCount: number;
  lastEventAt: string;
}

export interface WhyItFired {
  metricKey: string;
  statistic: string;
  periodLabel: string;
  current: string;
  threshold: string;
  thresholdSource: ThresholdSource;
  thresholdSourceNote: string;
  evaluation: string;
  evaluationSource: ThresholdSource;
  evaluationNote: string;
  reason: string;
  /** sparkline values, oldest first */
  series: number[];
  seriesThreshold: number;
  seriesLabels: [string, string, string];
  resourceId: string | null;
}

export type RemediationStage = "NOTIFIED" | "PENDING_APPROVAL" | "APPROVED" | "EXECUTING" | "SUCCEEDED" | "REJECTED" | "EXPIRED";

export interface RemediationSummary {
  id: string;
  mode: "NOTIFY_ONLY" | "APPROVAL";
  action: string;
  target: string;
  trigger: string;
  stage: RemediationStage;
  notifiedAt: string;
  expiresAt: string | null;
  approvers: string[];
  slackThreadUrl: string | null;
  slackChannel: string | null;
}

export interface SuppressionDecision {
  at: string;
  alertId: string;
  reason: string;
  detail: string;
}

export interface IncidentDetail extends IncidentListItem {
  region?: string;
  alerts: AlertMember[];
  assignmentSnapshot: AssignmentSnapshot | null;
  why: WhyItFired | null;
  suppression: SuppressionDecision[];
  remediation: RemediationSummary | null;
  /** D-14: placeholder only */
  rcaPlaceholder: { availableAfterPoc: true };
  details: { source: string; resource: string; alarm: string; runbookUrl?: string; runbookLabel?: string; lastTime?: string };
  /** "Paged" line in hero (§8.1) */
  paged: { label: string; at: string; done: boolean }[];
  notificationCount: number;
}

export type IncidentEventKind =
  | "TRIGGERED" | "MERGED" | "ACKED" | "RESOLVED" | "ESCALATED" | "NOTIFIED" | "RENOTIFIED" | "SUPPRESSED" | "MUTED" | "REMEDIATION" | "NOTE";

export interface IncidentEvent {
  id: string;
  at: string;
  kind: IncidentEventKind;
  actorType: "USER" | "CONTACT" | "SYSTEM" | "PROVIDER";
  actorId: string | null;
  message: string;
  detail?: string;
}

export interface NotificationLogEntry {
  id: string;
  at: string;
  channel: Channel;
  status: "SENT" | "FAILED";
  targetSummary: string;
  escalationStep: number;
  /** why it failed, for every audience; null when it did not */
  reason: NotificationFailReason | null;
  attempt: number;
  /** the provider's own words (redacted): internal OPERATOR and ADMIN only; null for an internal VIEWER, absent for portal users */
  error?: string | null;
  /** internal users only */
  providerMessageId?: string | null;
  warnings?: string[];
}
export type NotificationFailReason = "TIMEOUT" | "INVALID_DESTINATION" | "RATE_LIMITED" | "PROVIDER_REJECTED" | "PROVIDER_ERROR" | "NOT_CONFIGURED" | "GAVE_UP";

export type ResolveKind = "RESTART" | "CONFIG" | "AUTO" | "OTHER";

export interface BulkPreview {
  action: "ack" | "resolve";
  targets: { id: string; key: string; title: string; status: IncidentStatus }[];
  /** `reason` is a code: VERSION_CONFLICT, NOT_FOUND, INVALID_TRANSITION */
  skipped: { id: string; reason: string }[];
}

/** One target of POST /incidents/bulk: the id and the version the user saw (security R-3). */
export interface BulkItem {
  id: string;
  version: number;
}

/** POST /incidents/bulk (preview:false) — API-CONTRACT §8.1 */
export interface BulkResult {
  done: string[];
  /** skipped: the version moved on (VERSION_CONFLICT), not visible (NOT_FOUND), or not in a state the action applies to */
  conflicts: { id: string; code: string }[];
  undoToken: string;
}

/** POST /incidents/{id}/ack — the token goes to /incidents/bulk/undo (5 min, the person who acknowledged) */
export interface AckResult {
  incident: IncidentDetail;
  undoToken: string;
}

/** POST /incidents/bulk/undo: what went back, and what did not because someone touched it since (VERSION_CONFLICT) */
export interface UndoResult {
  restored: string[];
  skipped: { id: string; code: string }[];
}

export type Role = "VIEWER" | "OPERATOR" | "ADMIN";
/** GET /me — the session's user. The console reads `role` to decide what to offer; the server decides what is allowed. */
export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** INTERNAL = MSP staff, CUSTOMER = portal user (GET /me, API-CONTRACT 8). Absent = staff. */
  kind?: "INTERNAL" | "CUSTOMER";
  /** the person (Contact) this login is linked to; null = not linked, so the user holds no shifts. Absent = an older server. */
  contactId?: string | null;
  /** range is MSP-wide = not a narrowed staff member; portal = false (GET /me, API-CONTRACT). Separate from the role: MSP-wide changes (templates, create customer, MSP channels, users) need mspWide === true AND role ADMIN. Absent = an older server: treat as false. */
  mspWide?: boolean;
}

/**
 * GET /scope-tree (API-CONTRACT §8.0) — customer › project › service with what the tree shows per node:
 * openIncidents (same definition as the nav badge), callHealth (customer level, D-32 paging-health level),
 * ownSteps (project/service has a paging override), mine (signed-in user is a responder). slug is unique within its parent.
 */
export type ScopeTreeCustomer = ScopeCustomerNode;
export interface ScopeTreeResponse {
  customers: ScopeTreeCustomer[];
}

/* ------------------------------------------------------------------------------------------------------------------
 * Call order (API-CONTRACT §8.3, D-30 · D-32).
 * ---------------------------------------------------------------------------------------------------------------- */
export type PagingStyle = "ALL_AT_ONCE" | "CUSTOMER_ROTATION" | "SHARED_ROTATION" | "CUSTOM";
export type PagingPlan = "STANDARD" | "URGENT" | "QUIET";
/** channels a paging step can use (DATA-MODEL EscalationStep.channels). SLACK_CHANNEL is the customer's channel, the others go to the person. */
export type StepChannel = "SLACK_CHANNEL" | "SLACK_DM" | "SMS" | "VOICE" | "EMAIL";
export type ScopeLevelName = "CUSTOMER" | "PROJECT" | "SERVICE";
export interface LevelRef { level: ScopeLevelName; id: string; name: string }

/** One step as it is stored: PUT /customers/{id}/paging and /paging-overrides bodies */
export interface PagingStep {
  atMin: number;
  targetType: StepTargetType;
  /** PERSON → contactId, ROTATION → rotationId, ALL_RESPONDERS → absent */
  targetId?: string;
  channels: StepChannel[];
}

/** Body of PUT /customers/{id}/paging and PUT /customers/{id}/paging-overrides/{scopeType}/{scopeId} */
export interface PagingConfigInput {
  style: PagingStyle;
  plan: PagingPlan;
  sharedRotationId?: string;
  steps: PagingStep[];
  repeatCount: number;
}

/** What one incident would send with these steps and today's responders, against the limits (API-CONTRACT §2 "한도", D-38) */
export interface SendCap {
  perCycle: number;
  perHour: number;
  limits: { perCycle: number; perHour: number; allResponders: number };
  /** null, or the code a PUT of these same steps would get today */
  exceeded: "SEND_CAP_EXCEEDED" | "RESPONDER_LIMIT_EXCEEDED" | null;
}
/**
 * Response of GET/PUT /customers/{id}/paging (and the override PUT). A customer with no steps saved yet answers GET
 * with `id: null`, `version: 0`, `steps: []`; the first PUT goes with `If-Match: 0` and is answered 201.
 */
export interface PagingConfig extends PagingConfigInput {
  id: string | null;
  customerId: string;
  scopeType: ScopeLevelName;
  scopeId: string;
  edited: boolean;
  version: number;
  /** DATA-MODEL PagingConfig.updatedBy as a name, for "edited by Junho Park, Oct 29". Optional: not sent yet (§8.3) */
  updatedByName?: string | null;
  updatedAt?: string | null;
  sentence: string;
  sendCap?: SendCap;
  /** GET only: the project / service levels of this customer that have their own steps */
  overrides?: { scopeType: "PROJECT" | "SERVICE"; scopeId: string; name: string; id: string; version: number; style: PagingStyle; plan: PagingPlan; edited: boolean }[];
}

/** A step of GET /oncall/paging-path: the stored step plus who it reaches right now */
export interface PagingPathStep extends PagingStep {
  /** contacts this step reaches now (Leave and Override applied) */
  nowIds: string[];
  names: string[];
  /** name of the rotation (ROTATION) or the person (PERSON) the step names (§8.3) */
  targetName?: string;
  /** the named person is a customer person, shown as "Yuna Seo (Mirae Pay)" */
  targetIsCustomerPerson?: boolean;
}

/** GET /oncall/paging-path */
export interface PagingPath {
  path: LevelRef[];
  customer: { id: string; name: string };
  /** the level whose steps apply. Equal to the asked level when it has its own steps. null: nothing is configured anywhere up the chain (`warning: "NO_CALL_ORDER"`) */
  inheritedFrom: LevelRef | null;
  /** true when the asked level itself holds the steps */
  own: boolean;
  style: PagingStyle | null;
  plan: PagingPlan | null;
  edited: boolean;
  pagingConfigId: string | null;
  /** 0 when nothing is saved yet: the If-Match of the first PUT */
  version: number;
  /** NO_CALL_ORDER: no steps anywhere up the chain. NOBODY_REACHABLE: steps exist and reach nobody right now */
  warning?: "NO_CALL_ORDER" | "NOBODY_REACHABLE";
  /** SHARED_ROTATION: the rotation, needed to send the config back unchanged in a PUT */
  sharedRotationId?: string;
  steps: PagingPathStep[];
  repeatCount: number;
  stopAtMin: number;
  sentence: string;
  customerNotified: { contactId: string; name: string; scope: LevelRef }[];
  /** who last changed the steps that apply. Optional: not sent yet (§8.3) */
  updatedByName?: string | null;
  updatedAt?: string | null;
}

/** GET /oncall/paging-path by scope slugs (§8.3) */
export interface PagingPathQuery { customer: string; project?: string; service?: string }

export type PagingProblemCode = "NO_PAGEABLE_RESPONDER" | "NO_VERIFIED_PHONE" | "STEP_UNVERIFIED_ONLY" | "ROTATION_GAP" | "SEND_CAP_EXCEEDED";
export interface PagingProblem {
  code: PagingProblemCode;
  stepIndex?: number;
  contactIds: string[];
  rotationId?: string;
  from?: string;
  to?: string;
  message: string;
  /** NO_VERIFIED_PHONE: the SMS / call of this step to these people is not sent */
  skipped?: boolean;
}
/** GET /customers/{id}/paging-health (D-32) */
export interface PagingHealth { level: "OK" | "AT_RISK" | "UNREACHABLE"; problems: PagingProblem[] }

/** Verification state per channel (§8.3 Responders). Never the address itself. The API sends VERIFIED / UNVERIFIED / NOT_SET. */
export type ChannelState = "VERIFIED" | "UNVERIFIED" | "EXPIRED" | "LINK_SENT" | "NOT_SET";
export type ContactChannelKey = "SLACK" | "EMAIL" | "SMS" | "VOICE";
/**
 * Display fields on responders (§8.3): a name, the channel states for the D-32 checks and the masked contact
 * (D-35 — full values only through POST /contacts/{id}/reveal, which this screen does not call yet).
 */
export interface ResponderDisplay {
  name: string;
  title?: string;
  channels: Partial<Record<ContactChannelKey, ChannelState>>;
  emailMasked?: string;
  phoneMasked?: string;
  /** D-35: whether the caller may open the full value (POST /contacts/{id}/reveal) and whether that needs a typed reason (ADMIN emergency) */
  canReveal?: boolean;
  revealRequiresReason?: boolean;
}
export interface StaffResponder extends ResponderDisplay { contactId: string; source: "TEMPLATE" | "DIRECT"; templateId?: string; templateName?: string }
export type CustomerPersonRole = "PAGEABLE" | "NOTIFY_ONLY";
export interface CustomerPersonResponder extends ResponderDisplay {
  contactId: string;
  role: CustomerPersonRole;
  extras: ("APPROVER" | "PORTAL_USER")[];
  scope: LevelRef;
}
/**
 * GET /customers/{id}/responders.
 * `version` (§8.3, security review 권고 2): the list has a version like the steps have. POST / PATCH / DELETE send it
 * as If-Match and answer 409 VERSION_CONFLICT when someone else changed the Responders meanwhile; each write returns
 * the new version. `slackChannel`: whether the customer's Slack channel is connected (VERIFIED) or not (NOT_SET),
 * which is what a SLACK_CHANNEL step needs.
 */
export interface RespondersResponse { staff: StaffResponder[]; people: CustomerPersonResponder[]; templateId: string | null;
  /** name of that template; null together with templateId (API-CONTRACT §8.3, D-64) */
  templateName: string | null; version: number; slackChannel?: ChannelState }
/** POST /contacts/{id}/reveal (D-35). The value is shown for a moment and never kept. */
export type RevealChannel = "PHONE" | "EMAIL" | "SLACK";
export interface RevealResult { channel: RevealChannel; value: string; mode: "NORMAL" | "EMERGENCY"; revealedAt: string; auditId: string }
/** GET /contact-reveals item (D-35 review list). Never a contact value. */
export interface ContactRevealEntry {
  id: string;
  at: string;
  mode: "NORMAL" | "EMERGENCY";
  actor: { id: string; name: string };
  contact: { id: string; name: string };
  org: { customer: { id: string; name: string; slug: string } | null };
  channel: RevealChannel;
  reason: string | null;
  notified: { contactId: string; name: string }[];
}
export interface ContactRevealQuery { mode?: "NORMAL" | "EMERGENCY"; customer?: string; actorUserId?: string; contactId?: string; from?: string; to?: string; cursor?: string }
/** GET /user-contact-links item (D-35 ⑤, #221): who linked or unlinked a login and a staff member. Never a contact value. */
export interface UserContactLinkSide { id: string; name: string | null }
export interface UserContactLinkEntry {
  id: string;
  at: string;
  action: "LINK" | "UNLINK";
  /** kind is USER or SYSTEM; other values may come */
  actor: { kind: string; id: string | null; name: string | null };
  user: UserContactLinkSide;
  before: UserContactLinkSide | null;
  after: UserContactLinkSide | null;
}
export interface UserContactLinkQuery { action?: "LINK" | "UNLINK"; userId?: string; contactId?: string; actorUserId?: string; from?: string; to?: string; limit?: number; cursor?: string }
/** Answer of the Responders writes: the new version of the list (§8.3) */
export interface RespondersWriteResult { contactId: string; version: number }
/**
 * §8.3 (security review 권고 6): a change that would leave the customer UNREACHABLE is refused with 409
 * `WOULD_BE_UNREACHABLE` unless the request says the user was told (`confirmUnreachable: true`).
 */
export interface ResponderWriteOptions { version: number; confirmUnreachable?: boolean }
/** POST /customers/{id}/responders: an existing staff contact, or a new customer person */
export type AddResponderInput =
  | { contactId: string; role?: CustomerPersonRole }
  | { name: string; email?: string; phone?: string; role: CustomerPersonRole; extras?: ("APPROVER" | "PORTAL_USER")[] };

/** one person of a rotation; `kind` and `role` are added by the Rotations page for a customer's people (from Responders), not by GET /rotations */
export interface RotationMember { contactId: string; name: string; kind?: "STAFF" | "CUSTOMER"; role?: CustomerPersonRole }
export type RotationCadence = "DAILY" | "WEEKLY";
export interface RotationHandover { minute: number; dow?: number }

/** GET /rotations and the `rotations[]` of GET /oncall/now (API-CONTRACT §8.3). */
export interface RotationSummary {
  id: string;
  scope: "MSP" | "CUSTOMER";
  customerId?: string;
  name: string;
  cadence: RotationCadence;
  /** KST minute of the day (and the weekday for WEEKLY: 0 = Sunday) */
  handover: RotationHandover;
  /** If-Match of PATCH and DELETE */
  version: number;
  /** in the saved order */
  members: RotationMember[];
  /** `channels`: the D-32 checks in the editor need to know whether the person on shift can be reached */
  onShift: { contactId: string; name: string; until: string; channels?: Partial<Record<ContactChannelKey, ChannelState>> } | null;
  next?: string | null;
}

/** what PATCH /rotations/{id} and POST …/preview take: only what changes (the cadence never changes) */
export interface RotationChange { name?: string; members?: string[]; handover?: RotationHandover }
/** POST /rotations (a shared, MSP rotation) */
export interface RotationInput { scope: "MSP"; name: string; cadence: RotationCadence; handover: RotationHandover; members: string[] }

export interface RotationPreviewRow { start: string; end: string; before: string | null; after: string | null; kept: boolean; changed: boolean }
export interface RotationPin { contactId: string; startAt: string; endAt: string; reason: "CURRENT_SHIFT" | "KEEP_OVERRIDE" }
/** POST /rotations/{id}/preview */
export interface RotationPreview {
  rotationId: string;
  version: number;
  handover: RotationHandover;
  anchorAt: string;
  rows: RotationPreviewRow[];
  nextShift: { before: string | null; after: string | null };
  pins: RotationPin[];
  customers: { id: string; name: string }[];
  totals: { customers: number; changedRows: number; pins: number };
  previewHash: string;
}
/** One request for cover or swap on a shifts row. A SWAP has two: `side` MAIN (the person asked takes the requester's shift) and SWAP (the requester takes theirs). */
export interface RotationShiftOverride {
  /** the id of the request: the second row of a SWAP carries the id of the main row */
  id: string;
  /** who holds the range if the request is accepted: the person asked (MAIN) or the requester (SWAP) */
  contactId: string; name: string;
  fromContactId: string | null;
  startAt: string; endAt: string; kind: string | null; status: "PENDING" | "ACCEPTED";
  /** a PENDING request stops counting here; null = an older request that never expires */
  expiresAt: string | null;
  side: "MAIN" | "SWAP";
  /** the person asked: always the contactId of the main row */
  toContactId: string;
  requester: { contactId: string; name: string } | null;
}
/** who is on in one part of a row (null = nobody) */
export interface RotationHolder { contactId: string | null; name: string | null; start: string; end: string }
export interface RotationShiftRow {
  start: string; end: string; contactId: string | null; name: string | null; scheduled: { contactId: string; name: string } | null; pinned: boolean;
  overrides: RotationShiftOverride[];
  /** who is on in each part of the row once pins, accepted requests and leave are applied. Absent = a server without cover and swap. */
  holders?: RotationHolder[];
  leave?: { startDate: string; endDate: string; replacement: { contactId: string; name: string } | null };
}
/** POST /rotations/{id}/overrides body. `fromContactId` is never sent: the server works out who gives the shift up. */
export interface OverrideRequestInput { kind: "COVER" | "SWAP"; startAt: string; endAt: string; toContactId: string; swapStartAt?: string; swapEndAt?: string; reason?: string }
/** the request as the API answers it (201 / 200) */
export interface OverrideResult { id: string; status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED" | "EXPIRED"; kind?: "COVER" | "SWAP"; startAt?: string; endAt?: string; expiresAt?: string | null }
/** GET /rotations/{id}/shifts */
export interface RotationShifts { rotationId: string; version: number; cadence: string; handover: RotationHandover; from: string; to: string; rows: RotationShiftRow[] }
export interface RotationUsageStep { pagingConfigId: string; /** CUSTOMER, PROJECT or SERVICE */ level: string; scopeId: string; stepIndex: number; shared: boolean }
export interface RotationUsageCustomer { id: string; name: string; slug: string; status: string; steps: RotationUsageStep[] }
/** GET /rotations/{id}/usage */
export interface RotationUsage { rotationId: string; customers: RotationUsageCustomer[] }
/** PATCH /rotations/{id}: the rotation as saved and how many customers it reached */
export type RotationSaveResult = RotationSummary & { affected: number };

/** GET /staff?q= (People) — the minimum the "add staff" picker needs */
export interface StaffSummary { contactId: string; name: string; title?: string; /** as on responders */ channels?: Partial<Record<ContactChannelKey, ChannelState>> }

/**
 * One row of the Call order list (§8.3 GET /oncall/now): a row per customer, per project/service with own steps,
 * and a row for the asked node (§8.0), already resolved.
 */
export interface CallOrderRow {
  /** "<customer>/<project>/<service>" slugs of the row's scope */
  key: string;
  org: OrgChain;
  level: ScopeLevelName;
  /** the row's scope has its own steps (customer rows: always) */
  own: boolean;
  inheritedFrom: LevelRef | null;
  style: PagingStyle;
  plan: PagingPlan;
  edited: boolean;
  steps: PagingPathStep[];
  repeatCount: number;
  responderCount: number;
  /** customer level only (Q-API-10) */
  health: { level: PagingHealth["level"]; problems: number; first?: string } | null;
}
export interface CallOrderListQuery { customer?: string; project?: string; service?: string; mine?: boolean; onlyProblems?: boolean }
/** GET /oncall/now */
export interface CallOrderListResponse { rotations: RotationSummary[]; rows: CallOrderRow[] }

/* ------------------------------------------------------------------------------------------------------------------
 * Customer status and offboarding (API-CONTRACT 8.4, D-42 / D-43 / D-45). ADMIN only.
 * ---------------------------------------------------------------------------------------------------------------- */
export type CustomerStatusValue = "ACTIVE" | "SUSPENDED" | "TERMINATED";
/** GET /customers/{id}/status; `version` is the ETag and the If-Match of PATCH */
export interface CustomerStatusResponse { status: CustomerStatusValue; statusChangedAt: string | null; version: number }
/** PATCH /customers/{id}/status body */
export interface CustomerStatusInput { status: CustomerStatusValue; reason: string; confirmName?: string }
/** PATCH answer: the new state, and for a termination what was sent to the alarm engine */
export interface CustomerStatusChange extends CustomerStatusResponse { offboardingId?: string; commandsSent?: number; commandsFailed?: string[] }

export type OffboardStepKey = "PAGING_STOPPED" | "ALARMS_DELETED" | "CUSTOMER_STACK_REMOVED" | "ACCOUNTS_DISABLED" | "BUS_ALLOWLIST_REMOVED";
export type OffboardStepState = "DONE" | "PENDING" | "MANUAL";
export interface OffboardStep { key: OffboardStepKey; state: OffboardStepState; at?: string; byUserId?: string; detail?: string }
/** GET and PATCH /customers/{id}/offboarding */
export interface Offboarding {
  id: string; startedAt: string; completedAt: string | null; reason: string;
  steps: OffboardStep[];
  /** events that still arrive from a terminated customer ("Cleanup needed") */
  residual: { lastEventAt?: string; count: number };
}

/* ------------------------------------------------------------------------------------------------------------------
 * Retention (API-CONTRACT 8.4, D-45) and the business-hours digest (D-46)
 * ---------------------------------------------------------------------------------------------------------------- */
/** `legalHold` of PUT / DELETE /customers/{id}/legal-hold and of GET purge-log. `byUserId` is an id: the console does not resolve it to a name. */
export interface LegalHold { active: boolean; at?: string; byUserId?: string; reason?: string }
export type PurgeStage = "CONNECTIONS" | "RETURN_PERIOD" | "AUDIT_EXPIRY" | "SLA_EXPIRY" | "LEGAL_HOLD_SET" | "LEGAL_HOLD_RELEASED";
export interface PurgeLogEntry { id: string; at: string; stage: PurgeStage; counts: Record<string, number>; /** 'system' (the daily job) or a user id */ actor: string }
export interface RetentionSchedule { returnPeriodEndsAt: string; auditExpiresAt: string; slaExpiresAt: string; returnDays: number; auditDays: number; slaDays: number }
/** GET /customers/{id}/purge-log */
export interface PurgeLog {
  customer: { id: string; name: string; status: CustomerStatusValue; statusChangedAt: string | null };
  legalHold: LegalHold;
  entries: PurgeLogEntry[];
  schedule: RetentionSchedule | null;
}
export interface DigestSuspendedRow { customerId: string; customerName: string; incidents: number; firstAt: string; lastAt: string }
export interface DigestResidualRow { customerId: string; customerName: string; sources: number; lastEventAt: string; totalEvents: number }
/** GET /digests/latest (MSP staff, scoped to the customers the user may see) */
export interface Digest {
  businessDay: string; digestAt: string; from: string; to: string;
  suspended: DigestSuspendedRow[]; terminatedResiduals: DigestResidualRow[];
  totals: { suspendedIncidents: number; suspendedCustomers: number; residualCustomers: number };
  empty: boolean;
}
/** The one number of "Business-hours summary: N": incidents of suspended customers plus terminated customers still sending events. */
export const digestCount = (d: Digest): number => d.totals.suspendedIncidents + d.totals.residualCustomers;

/* ---- Settings › Users (API-CONTRACT §8.4 "구현 메모 #69", D-55) ---- */
export type UserKind = "INTERNAL" | "CUSTOMER";
export type UserStatus = "PENDING" | "ACTIVE" | "DISABLED";
/** One row of GET /users. The e-mail is always masked; the Google account id is never sent (only whether one is bound). */
export interface UserItem {
  id: string; name: string; kind: UserKind; customerId: string | null; role: Role; status: UserStatus;
  emailMasked: string; googleBound: boolean; lastLoginAt: string | null; createdAt: string;
  /** the person (Contact) this login acts as; always null for a portal user, absent from an older server. Linking is an ADMIN action (API-CONTRACT 직원-Contact 연결, #209). */
  contactId?: string | null; contactName?: string | null;
  /** true only when a Contact is linked and active (GET /users `contactActive`); absent from an older server, and then no claim is made */
  contactActive?: boolean;
}
export interface UserListQuery { kind?: UserKind; customerId?: string; status?: UserStatus; role?: Role; q?: string }
/** POST /users: staff = kind INTERNAL + role; portal user = kind CUSTOMER + customerId (role is always VIEWER). */
/** `staffContact` (staff only): also make a linked staff Contact in the same step; `false` or absent = do not. */
export interface NewUserInput { email: string; name: string; kind: UserKind; role?: Role; customerId?: string; staffContact?: { slackUserId?: string } | false }
/** PATCH /users/{id}: at least one field. `clearGoogleSub` can only be true. */
export interface UserPatchInput { role?: Role; status?: "ACTIVE" | "DISABLED"; customerId?: string; clearGoogleSub?: true; /** link (a staff Contact id) or unlink (null); sent alone */ contactId?: string | null }
/** POST /users/{id}/staff-contact body: only the Slack user id (starts with U), optional. The name and e-mail come from the login on the server. */
export interface UserStaffContactInput { slackUserId?: string }
/** 201: the new Contact (already linked) and whether its e-mail is verified (true when the login is bound to a Google account). */
export interface UserStaffContactResult { contactId: string; emailVerified: boolean }
/* ---- Settings › Integrations: MSP shared Slack channels (API-CONTRACT "구현 메모 #39 MSP 공용 채널") ---- */
/** One row of GET /notification-channels?scope=MSP. Never deleted: switching it off is the end state. */
export interface MspChannel { id: string; scope: "MSP"; kind: "SLACK_BOT"; slackChannelId: string; enabled: boolean; verifiedAt: string | null }
/** PATCH body: at least one. A new slackChannelId resets verifiedAt and switches the channel off; enabled:true needs verifiedAt (409 NOT_VERIFIED). */
export interface MspChannelPatch { slackChannelId?: string; enabled?: boolean }
/** POST /{id}/test: 200 either way. `reason` is a code only (INVALID_DESTINATION, NOT_CONFIGURED, RATE_LIMITED, PROVIDER_REJECTED, PROVIDER_ERROR, TIMEOUT, CHANGED). */
export type MspChannelTest = { ok: true; verifiedAt: string } | { ok: false; reason: string };
/* ----------------------------------------------------------------------------------------------------------------
 * Customer onboarding (API-CONTRACT 8.4 "구현 메모 #62 / #69", D-07, D-29, D-30, D-47, D-55)
 * ---------------------------------------------------------------------------------------------------------------- */
/** POST / GET /customers, GET /customers/{id} */
export interface CustomerRecord { id: string; name: string; slug: string; status: CustomerStatusValue; loginDomains: string[]; createdAt: string }
export interface ProjectRecord { id: string; customerId: string; name: string; slug: string; serviceCount: number }
export interface ServiceRecord { id: string; customerId: string; projectId: string; name: string; slug: string }
export type AccountEnvironment = "PRD" | "STG" | "DEV";
export type AccountRoleKey = "reader" | "eventForwarder" | "alarmWriter" | "tagWriter" | "remediator";
/** The three optional capabilities (D-15: all off by default) */
export interface AccountCapabilities { alarmWriterEnabled: boolean; tagWriterEnabled: boolean; remediatorEnabled: boolean }
/** POST body of /customers/{id}/accounts. The ExternalId and the role ARNs are made by the server (400 when sent). */
export interface NewAccountInput extends Partial<AccountCapabilities> {
  awsAccountId: string; alias?: string; environment?: AccountEnvironment; regions?: string[]; serviceId?: string;
}
/** Account as the API answers an ADMIN: `externalId` is there only for ADMIN and only in these responses (Cache-Control: no-store). */
export type BusAllowlistState = "ALLOWED" | "ADD_FAILED" | "REMOVE_PENDING" | "REMOVED" | "NONE";
/** API-CONTRACT "busAllowlistStatus" (D-68): what the engine recorded, not the live bus policy. `code` is from a fixed list or OTHER. */
export interface BusAllowlistStatus { state: BusAllowlistState; code: string | null; at: string | null }
export interface AccountRecord extends AccountCapabilities {
  id: string; customerId: string; serviceId: string | null; awsAccountId: string; alias: string | null; environment: AccountEnvironment | null; regions: string[];
  externalId?: string; stackVersion: string | null; disabled: boolean; lastCheckedAt: string | null; createdAt: string;
  /** missing when an older server answers: the console shows Unknown */
  busAllowlistStatus?: BusAllowlistStatus;
}
export type RoleCheckStatus = "UNKNOWN" | "OK" | "DENIED" | "MISSING";
export interface AccountRoleStatus { key: AccountRoleKey; required: boolean; enabled: boolean; status: RoleCheckStatus; basis: "CHECK" | "EVENTS" }
/** GET /accounts/{id}/status */
export interface AccountStatus {
  accountId: string; customerId: string; awsAccountId: string; roles: AccountRoleStatus[];
  lastCheckedAt: string | null; firstEventAt: string | null; lastEventAt: string | null; stackVersion: string | null; disabled: boolean;
  busAllowlistStatus?: BusAllowlistStatus;
}
export type VerifyChannel = "EMAIL" | "SMS" | "SLACK";
export interface ContactChannelInfo { status: ChannelState; via: string | null; at: string | null; expiresAt: string | null }
/** GET /contacts item. Phone and e-mail are always masked; the full value only through /contacts/{id}/reveal (D-35). */
export interface ContactRecord {
  id: string; kind: "INTERNAL" | "CUSTOMER"; name: string; active: boolean; emailMasked: string | null; phoneMasked: string | null; hasSlack: boolean;
  channels: Record<ContactChannelKey, ContactChannelInfo>; needsAction: boolean; canReveal: boolean; revealRequiresReason: boolean;
  /** kind INTERNAL only: the number of customers this person is a Responder of */
  customerCount?: number;
}
export interface NewContactInput { customerId: string; name: string; email?: string; phone?: string }
/** POST /contacts with kind INTERNAL (ADMIN with all customers). No customerId. At least one of email, phone, slackUserId. */
export interface NewStaffContactInput { kind: "INTERNAL"; name: string; email?: string; phone?: string; slackUserId?: string }
/** PATCH /contacts/{id} for an MSP staff contact (#306). null clears e-mail, phone or Slack ('' is a 400 for e-mail). The server resets the check of a value that changed. */
export interface StaffContactPatch { name?: string; email?: string | null; phone?: string | null; slackUserId?: string | null }
/** GET /contacts: one customer's people, or the MSP staff */
export type ContactListQuery = { customerId: string; needsAction?: boolean } | { kind: "INTERNAL"; limit?: number; cursor?: string };
export interface VerifyContactInput { channel: VerifyChannel; method: "link" | "manual"; note?: string }
/** 202 (link) or 200 (manual) */
export interface VerifyContactResult { status?: "LINK_SENT"; verified?: boolean; channel: VerifyChannel; method: "link" | "manual"; expiresAt?: string }
export interface VerifyBulkResult { sent: number; notSet: { contactId: string; channel: VerifyChannel }[]; throttled: number; failed: number }
/** GET /verify/{token}: channel only, never the address */
export interface VerifyPeek { pending: true; channel: VerifyChannel }
export interface VerifyDone { verified: true; channel: VerifyChannel }

/* ------------------------------------------------------------------------------------------------------------------
 * Monitoring (API-CONTRACT 8.5, D-16, D-33). Fields below are the ones docs/ui/screens/monitoring.md and the issue
 * (#139) agree with the backend; anything the API may not send yet is optional.
 * -------------------------------------------------------------------------------------------------------------- */
export type MonitoringState = "MONITORED" | "NEEDS_REVIEW" | "NOT_MONITORED" | "DELETED";
export type MonitoringAction = "stop" | "keep" | "tag_on";
export interface ResourceItem {
  id: string;
  name: string;
  resourceKey: string;
  resourceType: string;
  region: string;
  /** the AWS account the resource lives in. `tagWriterEnabled` decides whether Re-tag is offered (D-07, D-16). */
  account: { id?: string; awsAccountId: string | null; alias?: string | null; alarmWriterEnabled?: boolean; tagWriterEnabled?: boolean } | null;
  org: OrgChain;
  monitoringState: MonitoringState;
  needsReviewSince: string | null;
  needsReviewReason: string | null;
  alarmCount: number;
  lastSeenAt: string | null;
}
/** `outside` is null when no scope filter is on (API-CONTRACT 8.0 "필터 밖 수치") */
export interface MonitoringOutside { needsReview: number; inAlarm: number }
export interface ResourceListResponse extends Paginated<ResourceItem> { outside: MonitoringOutside | null }
export interface ResourceListQuery {
  customer?: string; project?: string; service?: string; mine?: boolean; type?: string; monitoringState?: MonitoringState; limit?: number; cursor?: string;
}
export type AlarmState = "OK" | "ALARM" | "INSUFFICIENT_DATA";
export interface ManagedAlarmItem {
  id: string;
  resourceId: string;
  resourceName: string;
  resourceType: string;
  /** the metric, e.g. CPUUtilization */
  metricKey: string;
  threshold: number | null;
  thresholdSource?: ThresholdSource | null;
  /** null when the alarm has not reported yet */
  state: AlarmState | null;
  severity: Severity;
  org: OrgChain;
}
export interface ManagedAlarmListResponse extends Paginated<ManagedAlarmItem> { outside: MonitoringOutside | null }
/** POST /resources/{id}/monitoring → 202 */
export interface MonitoringCommandResult { commandId: string; status: "queued" }

/* ---- Responder templates (API-CONTRACT §8.3 "Responder 템플릿", D-64) ---- */
export interface ResponderTemplate {
  id: string;
  name: string;
  /** the If-Match of PATCH */
  version: number;
  updatedAt: string;
  updatedByName?: string;
  members: { contactId: string; name: string }[];
  /** the customers that use it (not terminated ones) */
  customers: { id: string; name: string }[];
}
export type TemplateEffectKind = "JOINS" | "LEAVES" | "STAYS_DIRECT" | "ALREADY_DIRECT" | "STEP_NAMES";
export interface TemplateEffect { kind: TemplateEffectKind; contactId: string; name: string; /** STEP_NAMES: 1-based */ stepIndex?: number }
export type TemplateBlockReason = "UNREACHABLE" | "RESPONDER_LIMIT_EXCEEDED" | "SEND_CAP_EXCEEDED";
export interface TemplateBlocking { customerId: string; reason: TemplateBlockReason }
/** the proposal of a preview or a save: what to change (at least one) */
export interface TemplateProposal { name?: string; members?: string[] }
export interface TemplatePreview {
  templateId: string;
  version: number;
  customers: { id: string; name: string; effects: TemplateEffect[] }[];
  totals: { customers: number; affected: number; joins: number; leaves: number; warnings: number };
  blocking: TemplateBlocking[];
  previewHash: string;
}
export type TemplateSaveResult = ResponderTemplate & { affected: number };
export interface CustomerTemplatePreview {
  customerId: string;
  /** the version of the customer's Responders: the If-Match of the PUT */
  version: number;
  from: { id: string; name: string } | null;
  to: { id: string; name: string } | null;
  effects: TemplateEffect[];
  /** inactive staff of the template that are skipped, by name: nobody is added for them (11/27) */
  skippedInactive: SkippedInactive[];
  totals: { joins: number; leaves: number; warnings: number };
  blocking: TemplateBlocking[];
  previewHash: string;
}
export interface SkippedInactive { contactId: string; name: string }
export interface CustomerTemplateResult { customerId: string; templateId: string | null; version: number; joins: number; leaves: number; skippedInactive: SkippedInactive[] }
