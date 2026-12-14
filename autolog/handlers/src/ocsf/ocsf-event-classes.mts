export const SUPPORTED_OCSF_EVENT_CLASSES = [
  'APPLICATION_LIFECYCLE',
  'API_ACTIVITY',
] as const;

export type OcsfEventClass = (typeof SUPPORTED_OCSF_EVENT_CLASSES)[number];

export const DEFAULT_OCSF_EVENT_CLASS: OcsfEventClass = 'APPLICATION_LIFECYCLE';

export function isSupportedOcsfEventClass(
  value: string,
): value is OcsfEventClass {
  return (SUPPORTED_OCSF_EVENT_CLASSES as readonly string[]).includes(value);
}

// Matches the Glue table naming used in ocsf-glue-tables.ts and the
// Security Lake custom-source partitioning convention (lowercase class name).
export function glueTableNameFor(eventClass: OcsfEventClass): string {
  return eventClass.toLowerCase();
}
