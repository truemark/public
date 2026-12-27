import {join} from 'node:path';

/**
 * Conformance packs bundled with this library, mapped to their template files
 * in resources/conformance-packs.
 *
 * Keys are used as AWS Config pack names, which allow only letters, numbers and
 * hyphens. AWS splits FedRAMP High into two packs; both are needed for full
 * coverage.
 */
export const CONFORMANCE_PACK_TEMPLATES = {
  'aws-well-architected-security':
    'Operational-Best-Practices-for-AWS-Well-Architected-Security-Pillar.yaml',
  'cis-aws-v1-4-level1':
    'Operational-Best-Practices-for-CIS-AWS-v1.4-Level1.yaml',
  'cis-aws-v1-4-level2':
    'Operational-Best-Practices-for-CIS-AWS-v1.4-Level2.yaml',
  'cmmc-2-0-level1': 'Operational-Best-Practices-for-CMMC-2.0-Level-1.yaml',
  'cmmc-2-0-level2': 'Operational-Best-Practices-for-CMMC-2.0-Level-2.yaml',
  'fedramp-high-part1': 'Operational-Best-Practices-for-FedRAMP-HighPart1.yaml',
  'fedramp-high-part2': 'Operational-Best-Practices-for-FedRAMP-HighPart2.yaml',
  'fedramp-low': 'Operational-Best-Practices-for-FedRAMP-Low.yaml',
  'fedramp-moderate': 'Operational-Best-Practices-for-FedRAMP-Moderate.yaml',
  hipaa: 'Operational-Best-Practices-for-HIPAA-Security.yaml',
  'nist-800-171': 'Operational-Best-Practices-for-NIST-800-171.yaml',
  'nist-800-53-rev5': 'Operational-Best-Practices-for-NIST-800-53-rev-5.yaml',
  'nist-csf': 'Operational-Best-Practices-for-NIST-CSF.yaml',
  'pci-dss-4-0-with-global':
    'Operational-Best-Practices-for-PCI-DSS-v4.0-including-global-resourcetypes.yml',
  'pci-dss-4-0-without-global':
    'Operational-Best-Practices-for-PCI-DSS-v4.0-excluding-global-resourcetypes.yml',
} as const;

/**
 * Name of a conformance pack bundled with this library.
 */
export type BundledConformancePackName =
  keyof typeof CONFORMANCE_PACK_TEMPLATES;

/**
 * Returns the local path of a bundled conformance pack template.
 *
 * @param packName the name of the bundled conformance pack
 */
export function getConformancePackTemplatePath(packName: string): string {
  if (!Object.hasOwn(CONFORMANCE_PACK_TEMPLATES, packName)) {
    throw new Error(
      `Unknown conformance pack: ${packName}. Provide templateBody or templateS3Uri, or use one of: ${Object.keys(CONFORMANCE_PACK_TEMPLATES).join(', ')}`,
    );
  }
  return join(
    __dirname,
    '../../../resources/conformance-packs',
    CONFORMANCE_PACK_TEMPLATES[packName as BundledConformancePackName],
  );
}
