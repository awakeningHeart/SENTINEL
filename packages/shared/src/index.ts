// Point d'entrée unique de `@sentinel/shared`.
// Un schéma Zod = une source de vérité, exportée d'ici.
//
// Complété en phase 1 : schémas de trame, codes messages, types partagés.
// Complété en phase 2 : matrice de permissions, politique de mot de passe,
// schémas d'authentification.
//
// Rien de ce qui est exporté ici ne dépend de Node : `apps/web` importe ce
// paquet. Les primitives de hachage vivent derrière `@sentinel/shared/crypto`,
// volontairement à l'écart.

export { parseEnv, EnvError } from './env';

export { ERROR_CODES, errorResponseSchema } from './errors';
export type { ErrorCode, ErrorResponse } from './errors';

export {
  createPositionFrameSchema,
  POSITION_MAX_AGE_MS,
  POSITION_MAX_SKEW_MS,
  POSITION_MAX_SPEED_KMH,
} from './positions';
export type { PositionFrame } from './positions';

export {
  ACTIONS,
  APPLICABLE_ACTIONS,
  PERMISSIONS,
  RESOURCES,
  ROLES,
  can,
  canOpenSession,
} from './permissions';
export type { Action, Actor, Resource, Role, RolePermissions } from './permissions';

export {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_DISTINCT_CHARS,
  PASSWORD_MIN_LENGTH,
  checkPassword,
  createNewPasswordSchema,
  reductions,
  rejectionMessage,
} from './passwords';
export type { PasswordRejection } from './passwords';

export {
  ACCESS_TOKEN_TTL_MINUTES,
  LOCKOUT_MINUTES,
  LOCKOUT_THRESHOLD,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  REFRESH_TOKEN_TTL_DAYS,
  accessClaimsSchema,
  authResponseSchema,
  createChangePasswordSchema,
  loginSchema,
  meResponseSchema,
  refreshClaimsSchema,
  roleSchema,
  sessionUserSchema,
  unitScopeSchema,
} from './auth';
export type {
  AccessClaims,
  AuthResponse,
  LoginInput,
  MeResponse,
  RefreshClaims,
  SessionUser,
  UnitScope,
} from './auth';

export {
  MANAGEABLE_ROLES,
  adminDeviceViewSchema,
  adminUserViewSchema,
  adminVehicleViewSchema,
  assignDeviceSchema,
  createDeviceSchema,
  createUserSchema,
  createVehicleSchema,
  devicesResponseSchema,
  issuedCredentialsSchema,
  issuedDeviceKeySchema,
  unitViewSchema,
  unitsResponseSchema,
  updateUserSchema,
  updateVehicleSchema,
  usersResponseSchema,
  vehiclesResponseSchema,
} from './admin';
export type {
  AdminDeviceView,
  AdminUserView,
  AdminVehicleView,
  AssignDeviceInput,
  CreateDeviceInput,
  CreateUserInput,
  CreateVehicleInput,
  DeviceAssignmentView,
  DevicesResponse,
  IssuedCredentials,
  IssuedDeviceKey,
  UnitView,
  UnitsResponse,
  UpdateUserInput,
  UpdateVehicleInput,
  UsersResponse,
  VehiclesResponse,
} from './admin';

export {
  AUDIT_ACTIONS,
  auditActionSchema,
  auditEntrySchema,
  auditPageSchema,
  auditQuerySchema,
} from './audit';
export type { AuditAction, AuditEntry, AuditPage, AuditQuery } from './audit';

export {
  VEHICLE_LOST_AFTER_MS,
  VEHICLE_STALE_AFTER_MS,
  VEHICLE_STATUSES,
  VEHICLE_TYPES,
  fleetPositionSchema,
  fleetSnapshotSchema,
  fleetVehicleSchema,
  vehicleStatus,
} from './fleet';
export type {
  FleetPosition,
  FleetSnapshot,
  FleetVehicle,
  VehicleStatus,
  VehicleType,
} from './fleet';

export {
  ALERT_RULE_PARAMS,
  ALERT_STATUSES,
  ALERT_TYPES,
  DEFAULT_BATTERY_THRESHOLD_PCT,
  DEFAULT_DEVIATION_TOLERANCE_M,
  DEFAULT_IMMOBILISATION_MINUTES,
  DEFAULT_PERTE_COMM_MINUTES,
  DEFAULT_ZONE_CONFIRMATIONS,
  DEFAULT_ZONE_HYSTERESIS_M,
  alertViewSchema,
  alertsPageSchema,
  alertsQuerySchema,
  createAlertRuleSchema,
  resolveAlertSchema,
  updateAlertRuleSchema,
} from './alerts';
export type {
  AlertRuleParams,
  AlertRuleView,
  AlertStatus,
  AlertType,
  AlertView,
  AlertsPage,
  AlertsQuery,
  CreateAlertRuleInput,
  ResolveAlertInput,
  UpdateAlertRuleInput,
} from './alerts';

// Moteur de règles (ARCHITECTURE.md §5, TASKS.md phase 5). Les règles sont des
// fonctions pures ; leur exécution, leur persistance et l'anti-rebond sont dans
// `apps/api`.
export {
  BATTERIE_FAIBLE_DEFAULTS,
  BATTERY_CRITICAL_PCT,
  EXCES_VITESSE_DEFAULTS,
  IMMOBILISATION_DEFAULTS,
  PERTE_COMM_DEFAULTS,
  POSITION_RULES,
  RULES,
  RULE_ALERT_TYPES,
  SPEEDING_SEVERE_MARGIN_KMH,
  TICK_RULES,
  ZONE_CROSSING_DEFAULTS,
  batterieFaibleRule,
  entreeZoneInterditeRule,
  excesVitesseRule,
  immobilisationRule,
  isRuleAlertType,
  perteCommRule,
  sortieDeZoneRule,
} from './rules/index';
export type {
  AlertDecision,
  AlertEvidence,
  BatterieFaibleParams,
  ExcesVitesseParams,
  ImmobilisationParams,
  PerteCommParams,
  RegisteredRule,
  Rule,
  RuleAlertType,
  RuleContext,
  TrackPoint,
  VehicleFix,
  VehicleIdentity,
  VehicleState,
  VehicleTrack,
  ZoneCrossingParams,
  ZoneReading,
} from './rules/index';

export { createRateLimiter } from './rate-limit';
export type { RateLimitDecision, RateLimiter, RateLimiterOptions } from './rate-limit';

export { DEVICE_SILENT_AFTER_MS, INGEST_RATE_WINDOW_MS } from './health';
export type { HealthReport } from './health';

export { SEVERITIES, severityRank } from './severity';
export type { Severity } from './severity';

export {
  MESSAGE_BODY_MAX,
  MESSAGE_CODES,
  MESSAGE_DIRECTIONS,
  MESSAGE_PRIORITY,
  MESSAGE_STATUSES,
  canTransition,
  createIngestMessageSchema,
  createMessageSchema,
  messageTargetSchema,
  messageViewSchema,
  messagesPageSchema,
  messagesQuerySchema,
  updateMessageStatusSchema,
} from './messages';
export type {
  CreateMessageInput,
  IngestMessageInput,
  MessageCode,
  MessageDirection,
  MessageStatus,
  MessageTarget,
  MessageView,
  MessagesPage,
  MessagesQuery,
  UpdateMessageStatusInput,
} from './messages';

export {
  GLOBAL_ROOM,
  POSITION_BATCH_INTERVAL_MS,
  REALTIME_ERROR_CODES,
  SYNC_MAX_WINDOW_MS,
  SYNC_STATUSES,
  handshakeAuthSchema,
  syncRequestSchema,
  unitRoom,
} from './realtime';
export type {
  AlertEvent,
  AlertStatusEvent,
  ClientToServerEvents,
  HandshakeAuth,
  PositionBatch,
  PositionUpdate,
  PresenceEntry,
  PresenceUpdate,
  RealtimeErrorCode,
  RealtimeErrorData,
  ServerToClientEvents,
  SyncRequest,
  SyncResponse,
  SyncStatus,
} from './realtime';

export {
  ANNOTATION_KINDS,
  ANNOTATION_LABEL_MAX,
  annotationViewSchema,
  annotationsQuerySchema,
  annotationsResponseSchema,
  areaGeometrySchema,
  createAnnotationSchema,
  kindOfGeometry,
  lineGeometrySchema,
  pointGeometrySchema,
  updateAnnotationSchema,
} from './annotations';
export type {
  AnnotationGeometry,
  AnnotationKind,
  AnnotationView,
  AnnotationsQuery,
  AnnotationsResponse,
  AreaGeometry,
  CreateAnnotationInput,
  LineGeometry,
  PointGeometry,
  UpdateAnnotationInput,
} from './annotations';

export {
  GEOFENCE_KINDS,
  GEOFENCE_MAX_RADIUS_M,
  GEOFENCE_MAX_VERTICES,
  GEOFENCE_MIN_RADIUS_M,
  circleSchema,
  createGeofenceSchema,
  geofenceShapeSchema,
  geofenceViewSchema,
  geofencesQuerySchema,
  geofencesResponseSchema,
  polygonSchema,
  positionSchema,
  updateGeofenceSchema,
} from './geofences';
export type {
  CircleShape,
  CreateGeofenceInput,
  GeofenceKind,
  GeofenceShape,
  GeofenceView,
  GeofencesQuery,
  GeofencesResponse,
  PolygonGeometry,
  UpdateGeofenceInput,
} from './geofences';

export {
  EXPORT_FORMATS,
  HISTORY_DEFAULT_WINDOW_MS,
  POSITIONS_PAGE_DEFAULT,
  POSITIONS_PAGE_MAX,
  POSITIONS_SIMPLIFY_THRESHOLD,
  POSITIONS_SIMPLIFY_TOLERANCE_DEG,
  STOP_MAX_SPEED_KMH,
  STOP_MIN_DURATION_MS,
  positionPointSchema,
  positionsExportQuerySchema,
  positionsPageSchema,
  positionsQuerySchema,
  positionsStatsQuerySchema,
  positionsStatsSchema,
  resolveWindow,
  stopSchema,
} from './history';
export type {
  ExportFormat,
  PositionPoint,
  PositionsExportQuery,
  PositionsPage,
  PositionsQuery,
  PositionsStats,
  PositionsStatsQuery,
  Stop,
} from './history';
