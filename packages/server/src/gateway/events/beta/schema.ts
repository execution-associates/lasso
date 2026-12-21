/**
 * Events extension wire types for specification/beta/events/events.mdx.
 * The released specification remains normative.
 * `npm run check:schema` validates the specification's JSON examples and
 * field tables against these declarations.
 */

import type {
  Error,
  JSONRPCNotification,
  JSONRPCRequest,
  JSONRPCResultResponse,
  MetaObject,
  NotificationMetaObject,
  NotificationParams,
  PaginatedRequest,
  PaginatedRequestParams,
  PaginatedResult,
  RequestId,
  RequestParams,
  Result,
  ResultMetaObject,
  SubscriptionFilter,
} from "./spec.types.js";

/* Capability */

/**
 * The server's settings object for `io.modelcontextprotocol/events` in
 * `capabilities.extensions`. A client declares the same identifier with an
 * empty object.
 */
export interface EventsCapability {
  /**
   * Whether the server sends `notifications/events/list_changed`.
   *
   * @default false
   */
  listChanged?: boolean;
}

/**
 * The `notifications` filter of `subscriptions/listen`, with the field this
 * extension adds.
 */
export interface EventsSubscriptionFilter extends SubscriptionFilter {
  /**
   * If true, receive notifications/events/list_changed.
   */
  eventsListChanged?: boolean;
}

/* Event types */

/**
 * A way an event type can be delivered.
 */
export type EventDeliveryMode = "poll" | "push" | "webhook";

/**
 * An event type a server offers, as returned by `events/list`.
 */
export interface EventType {
  /** Event type name. */
  name: string;

  /** Human-readable name for display. Clients SHOULD display `name` when it is absent. */
  title?: string;

  /** What the event is and when it fires. */
  description: string;

  /**
   * The delivery modes the event type supports: any non-empty subset.
   *
   * @minItems 1
   */
  delivery: EventDeliveryMode[];

  /**
   * JSON Schema for valid subscription arguments. A property MAY carry an
   * `x-mcp-header` annotation, as on tools.
   */
  inputSchema: { $schema?: string; type: "object"; [key: string]: unknown };

  /** JSON Schema for `data` in delivered events. */
  payloadSchema: { $schema?: string; [key: string]: unknown };

  _meta?: MetaObject;
}

export interface ListEventsRequestParams extends PaginatedRequestParams {}

export interface ListEventsRequest extends PaginatedRequest {
  method: "events/list";
}

export interface ListEventsResult extends PaginatedResult {
  events: EventType[];
}

export interface ListEventsResultResponse extends JSONRPCResultResponse {
  result: ListEventsResult;
}

export interface EventListChangedNotification extends JSONRPCNotification {
  method: "notifications/events/list_changed";
  params?: NotificationParams;
}

/* Occurrences and cursors */

/**
 * A subscription position. `null` means "now": nothing is replayed, and an
 * event type that does not support replay always reports `null`.
 */
export type EventCursor = string | null;

/**
 * One occurrence of an event.
 */
export interface EventOccurrence {
  /** Stable identifier of the upstream event, for deduplication within a subscription. */
  eventId: string;

  /** Event type name. */
  name: string;

  /**
   * When the event occurred.
   *
   * @format date-time
   */
  timestamp: string;

  /** Payload that conforms to the event type's `payloadSchema`. */
  data: { [key: string]: unknown };

  /**
   * Subscription position after this event. Push and webhook only; poll
   * carries the cursor at the response level.
   */
  cursor?: EventCursor;

  /** Reserved for protocol and extension metadata. Not governed by `payloadSchema`. */
  _meta?: MetaObject;
}

/**
 * The fields that identify a subscription and where it starts, common to
 * `events/poll`, `events/stream` and `events/subscribe`.
 */
export interface EventSubscriptionParams extends RequestParams {
  /** Event type name. */
  name: string;

  /** Subscription arguments, valid against the event type's `inputSchema`. */
  arguments?: { [key: string]: unknown };

  /** Where to start. Absent is the same as `null`: start from now. */
  cursor?: EventCursor;

  /**
   * Do not replay events older than this many milliseconds. Ignored when
   * `cursor` is `null`.
   *
   * @minimum 0
   */
  maxAgeMs?: number;
}

/* Poll */

export interface PollEventsRequestParams extends EventSubscriptionParams {
  /**
   * Cap on the number of events returned.
   *
   * @minimum 1
   */
  maxEvents?: number;
}

export interface PollEventsRequest extends JSONRPCRequest {
  method: "events/poll";
  params: PollEventsRequestParams;
}

export interface PollEventsResult extends Result {
  events: EventOccurrence[];

  /** The position after the returned events. The client persists it. */
  cursor: EventCursor;

  /** True when delivery started later than the supplied cursor: events were skipped. */
  truncated: boolean;

  /** True when more events are available now: poll again immediately. */
  hasMore: boolean;

  /**
   * Suggested wait before the next poll, in milliseconds, when `hasMore` is false.
   *
   * @minimum 0
   */
  nextPollMs: number;
}

export interface PollEventsResultResponse extends JSONRPCResultResponse {
  result: PollEventsResult;
}

/* Push */

export interface StreamEventsRequestParams extends EventSubscriptionParams {
  /**
   * Suggested heartbeat interval in milliseconds. The server's grant on
   * `notifications/events/active` is authoritative.
   *
   * @minimum 1
   */
  heartbeatMs?: number;
}

export interface StreamEventsRequest extends JSONRPCRequest {
  method: "events/stream";
  params: StreamEventsRequestParams;
}

/**
 * `_meta` on every push notification and on the stream's final result.
 */
export interface EventStreamMetaObject extends NotificationMetaObject {
  /** The JSON-RPC ID of the `events/stream` request. */
  "io.modelcontextprotocol/subscriptionId": RequestId;
}

export interface StreamEventsResultMetaObject extends ResultMetaObject {
  "io.modelcontextprotocol/subscriptionId": RequestId;
}

/**
 * The empty final frame of an `events/stream` request. Clients MUST NOT
 * depend on receiving it.
 */
export interface StreamEventsResult extends Result {
  _meta: StreamEventsResultMetaObject;
}

export interface StreamEventsResultResponse extends JSONRPCResultResponse {
  result: StreamEventsResult;
}

export interface EventsActiveNotificationParams extends NotificationParams {
  /** The position delivery starts from. */
  cursor: EventCursor;

  /** True when delivery started later than the supplied cursor. */
  truncated: boolean;

  /**
   * The granted heartbeat interval in milliseconds.
   *
   * @minimum 1
   */
  heartbeatMs: number;

  _meta: EventStreamMetaObject;
}

/**
 * Confirms a push subscription. Sent first, and again after a gap.
 */
export interface EventsActiveNotification extends JSONRPCNotification {
  method: "notifications/events/active";
  params: EventsActiveNotificationParams;
}

export interface EventNotificationParams extends EventOccurrence {
  _meta: EventStreamMetaObject;
}

/** One occurrence on a push stream. */
export interface EventNotification extends JSONRPCNotification {
  method: "notifications/events/event";
  params: EventNotificationParams;
}

export interface EventsHeartbeatNotificationParams extends NotificationParams {
  /** The position the server has checked up to. */
  cursor: EventCursor;
  _meta: EventStreamMetaObject;
}

/** Keepalive on a push stream; it also advances the client's cursor. */
export interface EventsHeartbeatNotification extends JSONRPCNotification {
  method: "notifications/events/heartbeat";
  params: EventsHeartbeatNotificationParams;
}

export interface EventsErrorNotificationParams extends NotificationParams {
  error: Error;
  _meta: EventStreamMetaObject;
}

/** A recoverable error on a push stream. The stream stays open. */
export interface EventsErrorNotification extends JSONRPCNotification {
  method: "notifications/events/error";
  params: EventsErrorNotificationParams;
}

/** The subscription has ended. Same shape as `notifications/events/error`. */
export interface EventsTerminatedNotification extends JSONRPCNotification {
  method: "notifications/events/terminated";
  params: EventsErrorNotificationParams;
}

/* Webhook */

/**
 * A webhook callback for `events/subscribe`.
 */
export interface WebhookDelivery {
  mode: "webhook";

  /**
   * The callback URL. MUST be `https`.
   *
   * @format uri
   * @pattern ^https://
   */
  url: string;

  /**
   * Standard Webhooks signing secret: `whsec_` and the base64 of 24 to 64 random bytes.
   *
   * @pattern ^whsec_[A-Za-z0-9+/]{32,86}={0,2}$
   */
  secret: string;
}

export interface SubscribeEventsRequestParams extends EventSubscriptionParams {
  delivery: WebhookDelivery;

  /**
   * Suggested lifetime in milliseconds. Absent: the server's default.
   * `null`: request no expiry.
   *
   * @minimum 1
   */
  ttlMs?: number | null;
}

export interface SubscribeEventsRequest extends JSONRPCRequest {
  method: "events/subscribe";
  params: SubscribeEventsRequestParams;
}

/**
 * Why webhook deliveries to an endpoint failed. Also `data.reason` on
 * `CallbackEndpointError`.
 */
export type WebhookErrorCategory =
  | "connection_refused"
  | "timeout"
  | "tls_error"
  | "http_4xx"
  | "http_5xx"
  | "challenge_failed";

/**
 * The health of webhook delivery, returned on a refresh.
 */
export interface DeliveryStatus {
  /** Whether the server is currently delivering events. */
  active: boolean;

  /**
   * When an event was last delivered.
   *
   * @format date-time
   */
  lastDeliveryAt?: string | null;

  /** The last delivery failure's category, or `null`. */
  lastError: WebhookErrorCategory | null;

  /**
   * Since when deliveries have been failing.
   *
   * @format date-time
   */
  failedSince?: string;

  /** True while the server is rate-limiting deliveries (delayed, not failing). */
  throttled?: boolean;

  /**
   * How long the throttling is expected to last, in milliseconds.
   *
   * @minimum 0
   */
  retryAfterMs?: number;
}

export interface SubscribeEventsResult extends Result {
  /** Server-derived, stable for (principal, url, name, arguments). */
  id: string;

  /**
   * When the subscription expires unless refreshed, or `null` for no expiry.
   *
   * @format date-time
   */
  refreshBefore: string | null;

  /** A safe-to-persist position. */
  cursor: EventCursor;

  /** True when delivery started later than the supplied cursor. */
  truncated: boolean;

  deliveryStatus?: DeliveryStatus;
}

export interface SubscribeEventsResultResponse extends JSONRPCResultResponse {
  result: SubscribeEventsResult;
}

export interface UnsubscribeEventsRequestParams extends RequestParams {
  name: string;
  arguments?: { [key: string]: unknown };
  delivery: {
    /** @format uri */
    url: string;
  };
}

export interface UnsubscribeEventsRequest extends JSONRPCRequest {
  method: "events/unsubscribe";
  params: UnsubscribeEventsRequestParams;
}

/**
 * The body of a webhook POST: an event occurrence, or a control envelope.
 */
export type WebhookBody =
  | EventOccurrence
  | WebhookGapEnvelope
  | WebhookTerminatedEnvelope
  | WebhookVerificationEnvelope;

/** Events were skipped between refreshes. Treat as `truncated: true`. */
export interface WebhookGapEnvelope {
  type: "gap";
  cursor: EventCursor;
}

/** The subscription has ended and no longer exists on the server. */
export interface WebhookTerminatedEnvelope {
  type: "terminated";
  error: Error;
}

/** Sent before activating delivery to an unverified endpoint, which echoes `challenge`. */
export interface WebhookVerificationEnvelope {
  type: "verification";
  challenge: string;
}

/* Errors */

/** An unknown event name, or no subscription that matches on `events/unsubscribe`. */
export const NOT_FOUND = -32023;
/** The principal is not permitted for this event and arguments, or its access was revoked. */
export const FORBIDDEN = -32024;
/** A server-imposed limit or quota was reached. */
export const RESOURCE_EXHAUSTED = -32025;
/** A requested capability or option is not supported here. */
export const UNSUPPORTED = -32026;
/** A webhook callback endpoint failed verification or could not be reached. */
export const CALLBACK_ENDPOINT_ERROR = -32027;

export interface NotFoundError extends Error {
  code: typeof NOT_FOUND;
  data?: { kind?: "event" | "subscription"; [key: string]: unknown };
}

export interface ForbiddenError extends Error {
  code: typeof FORBIDDEN;
}

export interface ResourceExhaustedError extends Error {
  code: typeof RESOURCE_EXHAUSTED;
  data: { limit: string; max?: number; [key: string]: unknown };
}

export interface UnsupportedError extends Error {
  code: typeof UNSUPPORTED;
  data: { feature: string; value?: unknown; [key: string]: unknown };
}

export interface CallbackEndpointError extends Error {
  code: typeof CALLBACK_ENDPOINT_ERROR;
  data: { reason: WebhookErrorCategory; [key: string]: unknown };
}
