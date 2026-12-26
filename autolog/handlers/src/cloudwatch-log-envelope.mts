export interface CloudWatchLogEvent {
  readonly id: string;
  readonly timestamp: number;
  readonly message: string;
}

export interface CloudWatchLogsEnvelope {
  readonly messageType: string;
  readonly owner: string;
  readonly logGroup: string;
  readonly logStream: string;
  readonly subscriptionFilters: string[];
  readonly logEvents: CloudWatchLogEvent[];
}

export interface UnwrappedLogEvent extends CloudWatchLogEvent {
  readonly logGroup: string;
  readonly logStream: string;
  readonly logGroupArn: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isLogEvent(value: unknown): value is CloudWatchLogEvent {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    Number.isFinite(value.timestamp) &&
    typeof value.message === 'string'
  );
}

// CloudWatch Logs sends these to check that the destination is reachable. They
// carry no log data, so only the type is checked.
export function isControlMessage(parsed: unknown): boolean {
  return isObject(parsed) && parsed.messageType === 'CONTROL_MESSAGE';
}

export function isCloudWatchLogsEnvelope(
  parsed: unknown,
): parsed is CloudWatchLogsEnvelope {
  return (
    isObject(parsed) &&
    parsed.messageType === 'DATA_MESSAGE' &&
    typeof parsed.owner === 'string' &&
    typeof parsed.logGroup === 'string' &&
    typeof parsed.logStream === 'string' &&
    Array.isArray(parsed.logEvents) &&
    parsed.logEvents.every(isLogEvent)
  );
}

export function unwrapLogEvents(
  envelope: CloudWatchLogsEnvelope,
  region: string,
): UnwrappedLogEvent[] {
  const logGroupArn = `arn:aws:logs:${region}:${envelope.owner}:log-group:${envelope.logGroup}`;
  return envelope.logEvents.map((logEvent) => ({
    ...logEvent,
    message: logEvent.message.replace(/\0+$/, ''),
    logGroup: envelope.logGroup,
    logStream: envelope.logStream,
    logGroupArn,
  }));
}
