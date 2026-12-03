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

export function isCloudWatchLogsEnvelope(
  parsed: unknown,
): parsed is CloudWatchLogsEnvelope {
  // JSON.parse('null') and JSON.parse('42') both succeed, so this can't
  // assume parsed is an object before checking its shape.
  if (typeof parsed !== 'object' || parsed === null) {
    return false;
  }
  const candidate = parsed as Partial<CloudWatchLogsEnvelope>;
  return (
    typeof candidate.messageType === 'string' &&
    Array.isArray(candidate.logEvents)
  );
}

export function decodeFirehoseRecordPayload(base64Data: string): string {
  return Buffer.from(base64Data, 'base64')
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\0+$/, '')
    .trim();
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
