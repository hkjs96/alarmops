// The expected privileges of the three login roles of db/sql/roles.sql, in one place (#346).
// Read by db/scripts/test-roles.mjs (CI db job, against a real database) and by .github/scripts/dev-roles.mjs (the dev-db
// workflow asks the dev database the questions of the test-roles.mjs attribute tests (flags, membership, schema, tables, columns) after it ran roles.sql). Keep in step with db/sql/roles.sql.
// Pure ESM, no dependencies.

export const ENGINE = 'alarmops_engine';
export const INGEST = 'alarmops_ingest';
export const MONITOR = 'alarmops_monitor'; // D-56 12/3 addendum (#39): the D-44 watcher and the D-46 digest Lambda

// Tables with ANY privilege, per role. Keep in step with db/sql/roles.sql.
export const EXPECTED = {
  [ENGINE]: ['AlarmSyncRun', 'AuditLog', 'CloudAccount', 'Customer', 'CustomerOffboarding', 'ManagedAlarm', 'RemediationPolicy', 'RemediationRequest', 'Resource', 'ThresholdChange', 'ThresholdDefault'],
  [INGEST]: ['Alert', 'AlertGroup', 'CloudAccount', 'Customer', 'IngestRejection', 'IntegrationSource', 'MaintenanceWindow', 'OffboardResidual', 'RawEvent', 'SeverityMapping', 'SuppressionPolicy'],
};

// D-68 / #328: the five columns of CloudAccount the engine writes for the bus allow list, and the nine of AuditLog it may INSERT.
// Not among them (so denied): AuditLog before, requestId, ip, userAgent; no SELECT, UPDATE, DELETE on AuditLog at all.
export const BUS_COLUMNS = ['busAllowedAt', 'busRemovedAt', 'busLastFailedAt', 'busFailAuditedAt', 'busLastCode'];
export const AUDIT_INSERT_COLUMNS = ['id', 'at', 'customerId', 'actorType', 'actorId', 'action', 'targetType', 'targetId', 'after'];

// Exact column-level privileges per role: table -> { select | insert | update: 'all' or [columns] }. 'all' = every column.
// Keep in step with db/sql/roles.sql; the test compares them with has_column_privilege for EVERY column of EVERY table.
export const ALL = 'all';
export const SPEC = {
  [ENGINE]: {
    Customer: { select: ALL }, CloudAccount: { select: ALL, update: ['readerStatus', 'alarmWriterStatus', 'tagWriterStatus', 'remediatorStatus', 'lastCheckedAt', 'updatedAt', 'firstEventAt', 'lastEventAt', ...BUS_COLUMNS] },
    Resource: { select: ALL, insert: ALL, update: ['resourceArn', 'name', 'tags', 'monitoringTag', 'monitoringState', 'needsReviewSince', 'needsReviewReason', 'monitoringTagSetBy', 'lastSeenAt', 'discoveryRunId', 'updatedAt'] },
    ManagedAlarm: { select: ALL, insert: ALL, update: ['alarmName', 'alarmArn', 'region', 'severity', 'severityManual', 'threshold', 'thresholdSource', 'consoleThreshold', 'evalM', 'evalN', 'evalSource', 'comparison', 'statistic', 'period', 'treatMissingData', 'driftStatus', 'driftDetail', 'lastSyncedAt', 'version'] },
    ThresholdDefault: { select: ALL }, ThresholdChange: { select: ALL, update: ['applyStatus', 'error'] },
    AlarmSyncRun: { select: ALL, insert: ALL, update: ['status', 'heartbeatAt', 'counts', 'error', 'finishedAt'] },
    RemediationPolicy: { select: ALL },
    RemediationRequest: { select: ALL, insert: ['id', 'customerId', 'cloudAccountId', 'resourceId', 'trigger', 'action', 'status', 'requestedAt', 'expiresAt'], update: ['status', 'result', 'version', 'executedAt'] },
    CustomerOffboarding: { select: ALL, update: ['steps', 'completedAt'] },
    AuditLog: { insert: AUDIT_INSERT_COLUMNS },
  },
  [INGEST]: {
    Customer: { select: ['id', 'status'] }, CloudAccount: { select: ['id', 'customerId', 'awsAccountId', 'disabled', 'connectionPurgedAt', 'firstEventAt', 'lastEventAt'], update: ['firstEventAt', 'lastEventAt'] },
    IntegrationSource: { select: ALL, update: ['lastReceivedAt'] }, SeverityMapping: { select: ALL }, SuppressionPolicy: { select: ALL }, MaintenanceWindow: { select: ALL },
    IngestRejection: { insert: ALL }, OffboardResidual: { select: ALL, insert: ALL, update: ['firstAt', 'lastAt', 'count'] },
    RawEvent: { select: ALL, insert: ALL, update: ['decision', 'decisionReason', 'groupId'] },
    Alert: { select: ALL, insert: ALL, update: ['fingerprintVersion', 'sourceId', 'awsAccountId', 'region', 'resourceType', 'metricKey', 'namespace', 'title', 'status', 'severity', 'severityRaw', 'value', 'threshold', 'comparison', 'lastNotifiedAt', 'episodeOpen', 'episodeStartedAt', 'episodeNotified', 'recentEpisodes', 'quarantinedUntil', 'fireCount', 'lastEventAt', 'version'] },
    AlertGroup: { select: ALL, insert: ALL, update: ['status', 'closedAt', 'sweptReason', 'version', 'deliveredAt'] },
  },
};

// Tables on which a role holds a whole-table DELETE (everything else: none). roles.sql: GRANT DELETE ON "ManagedAlarm" TO alarmops_engine.
export const DELETE_TABLES = { [ENGINE]: ['ManagedAlarm'], [INGEST]: [], [MONITOR]: [] };

export const MONITOR_TABLES = ['Contact', 'Customer', 'CustomerOffboarding', 'DigestDelivery', 'Incident', 'Leave', 'MonitorAlertState', 'NotificationChannel', 'OffboardResidual', 'Override', 'Rotation', 'RotationMember', 'RotationPin', 'TickHeartbeat', 'User'];
export const MONITOR_SPEC = {
  TickHeartbeat: { select: ['name', 'lastStatus', 'consecutiveFailures', 'lastFinishedAt', 'lastStartedAt'] },
  NotificationChannel: { select: ['id', 'customerId', 'kind', 'slackChannelId', 'enabled'] },
  Contact: { select: ['id', 'kind', 'customerId', 'userId', 'email', 'slackUserId', 'emailVerifiedAt', 'slackVerifiedAt', 'active'] },
  User: { select: ['id', 'customerId', 'role', 'status'] },
  Rotation: { select: ['id', 'scope', 'customerId', 'cadence', 'anchorAt'] },
  RotationMember: { select: ['rotationId', 'contactId', 'order'] },
  RotationPin: { select: ['rotationId', 'contactId', 'startAt', 'endAt'] },
  Leave: { select: ['contactId', 'replacementId', 'startDate', 'endDate', 'cancelledAt'] },
  Override: { select: ['id', 'rotationId', 'contactId', 'startAt', 'endAt', 'kind', 'status', 'fromContactId', 'expiresAt', 'pairId'] },
  Customer: { select: ['id', 'name'] },
  // #328b: the digest's "해지 체크리스트 ④ 지연" section. Four columns; NOT reason, NOT startedByUserId (a person's id).
  CustomerOffboarding: { select: ['customerId', 'startedAt', 'completedAt', 'steps'] },
  Incident: { select: ['customerId', 'triggeredAt', 'pagingSuppressed'] },
  OffboardResidual: { select: ['customerId', 'lastAt', 'count'] },
  MonitorAlertState: { select: ALL, insert: ALL, update: ['state', 'openedAt', 'lastSentAt'] },
  DigestDelivery: { select: ALL, insert: ALL, update: ['status', 'slackTs', 'providerMessageId', 'sentAt'] },
};

// Role attributes the three login roles have after db/sql/roles.sql (ALTER ROLE ... LOGIN NOCREATEDB ... CONNECTION LIMIT 20).
// Read by test-roles.mjs and by .github/scripts/dev-roles.mjs (#349). Keep in step with db/sql/roles.sql.
export const ROLE_ATTRS = { canlogin: true, createdb: false, connlimit: 20 };

// Database privileges of the three roles. CONNECT and TEMP come from PUBLIC (roles.sql neither grants nor revokes them); CREATE is
// not here: test-roles.mjs pins it to false.
export const DATABASE_PRIVS = { CONNECT: true, TEMP: true };
