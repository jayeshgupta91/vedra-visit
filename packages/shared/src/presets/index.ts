/**
 * @file presets/index.ts
 * @module shared/presets
 *
 * Industry presets (SYSTEM_DESIGN §5.10, ROADMAP Step 7, ADR-034): ready-made configuration
 * bundles a new client starts from ("choose a preset, then adjust"). Each preset is a
 * {@link ConfigBundleInput}; `POST /admin/presets/:code/apply` imports it with the same planner
 * as a bundle import (upsert by natural key, never delete). Keep presets small and generic:
 * visitor types + forms, approval policies, lookup lists and a few settings. Notification rules
 * and badge templates come from the tenant seed and are not repeated here.
 */
import {
  CONFIG_BUNDLE_FORMAT,
  CONFIG_BUNDLE_VERSION,
  type ConfigBundleInput,
} from '../contracts/bundles.js';

const CONSENT =
  'I agree that my details and photo are recorded for security purposes and kept as per the visitor policy.';

/** A preset: code, display name, description and its bundle. */
export interface ConfigPreset {
  /** Stable code used in the URL (`office`, `factory`, `hospital`). */
  code: string;
  name: string;
  description: string;
  bundle: ConfigBundleInput;
}

const HOST_APPROVAL = {
  name: 'Host approval',
  priority: 100,
  onFinalTimeout: 'WAIT' as const,
  definition: { mode: 'ESCALATION' as const, when: null, autoApproveIf: null, steps: [{ approvers: ['HOST'], timeoutMinutes: 5 }] },
};

const office: ConfigPreset = {
  code: 'office',
  name: 'Corporate office',
  description: 'Guests, interviews, vendors and deliveries; host approval for guests and interviews.',
  bundle: {
    format: CONFIG_BUNDLE_FORMAT,
    version: CONFIG_BUNDLE_VERSION,
    description: 'Corporate office preset',
    settings: [
      { key: 'visit.overstayGraceMinutes', value: 15 },
      { key: 'approval.callHostAfterSeconds', value: 120 },
    ],
    approvalPolicies: [
      HOST_APPROVAL,
      {
        name: 'Host, then reception',
        priority: 110,
        onFinalTimeout: 'GUARD_OVERRIDE',
        definition: {
          mode: 'ESCALATION',
          when: null,
          autoApproveIf: null,
          steps: [
            { approvers: ['HOST'], timeoutMinutes: 5 },
            { approvers: ['HOST_MANAGER'], timeoutMinutes: 5 },
          ],
        },
      },
    ],
    visitorTypes: [
      {
        code: 'GUEST',
        name: 'Guest',
        color: '#1677ff',
        requiresApproval: true,
        maxDurationMinutes: 240,
        sortOrder: 10,
        approvalPolicy: 'Host approval',
        form: {
          fields: [{ key: 'company', label: 'Company', type: 'text', required: false, maxLength: 100 }],
          consentText: CONSENT,
        },
      },
      {
        code: 'INTERVIEW',
        name: 'Interview candidate',
        color: '#722ed1',
        requiresApproval: true,
        maxDurationMinutes: 180,
        sortOrder: 20,
        approvalPolicy: 'Host, then reception',
        form: {
          fields: [{ key: 'position', label: 'Position applied for', type: 'text', required: false, maxLength: 100 }],
          consentText: CONSENT,
        },
      },
      {
        code: 'VENDOR',
        name: 'Vendor',
        color: '#fa8c16',
        requiresApproval: false,
        maxDurationMinutes: 240,
        sortOrder: 30,
        form: {
          fields: [
            { key: 'company', label: 'Company', type: 'text', required: true, maxLength: 100 },
            { key: 'poNumber', label: 'PO / work order no.', type: 'text', required: false, maxLength: 40 },
          ],
          consentText: CONSENT,
        },
      },
      {
        code: 'DELIVERY',
        name: 'Delivery',
        color: '#52c41a',
        requiresApproval: false,
        photoRequired: false,
        maxDurationMinutes: 30,
        sortOrder: 40,
        form: {
          fields: [{ key: 'courier', label: 'Courier / company', type: 'text', required: false, maxLength: 60 }],
          consentText: CONSENT,
        },
      },
    ],
    lookups: [
      {
        code: 'PURPOSE',
        name: 'Purpose of visit',
        items: [
          { code: 'MEETING', label: 'Meeting', sortOrder: 10 },
          { code: 'INTERVIEW', label: 'Interview', sortOrder: 20 },
          { code: 'DELIVERY', label: 'Delivery', sortOrder: 30 },
          { code: 'MAINTENANCE', label: 'Maintenance', sortOrder: 40 },
        ],
      },
    ],
  },
};

const factory: ConfigPreset = {
  code: 'factory',
  name: 'Factory / plant',
  description: 'Contractors, material deliveries and drivers; safety induction field; two-step approval for contractors.',
  bundle: {
    format: CONFIG_BUNDLE_FORMAT,
    version: CONFIG_BUNDLE_VERSION,
    description: 'Factory preset',
    settings: [{ key: 'visit.overstayGraceMinutes', value: 30 }],
    approvalPolicies: [
      HOST_APPROVAL,
      {
        name: 'Contractor: host then safety',
        priority: 100,
        onFinalTimeout: 'AUTO_REJECT',
        definition: {
          mode: 'SEQUENTIAL',
          when: null,
          autoApproveIf: null,
          steps: [
            { approvers: ['HOST'], timeoutMinutes: 10 },
            { approvers: ['ROLE:SECURITY_ADMIN'], fallback: 'HOST_MANAGER', timeoutMinutes: 15 },
          ],
        },
      },
    ],
    visitorTypes: [
      {
        code: 'CONTRACTOR',
        name: 'Contractor',
        color: '#d4380d',
        requiresApproval: true,
        maxDurationMinutes: 600,
        sortOrder: 10,
        approvalPolicy: 'Contractor: host then safety',
        form: {
          fields: [
            { key: 'company', label: 'Contractor company', type: 'text', required: true, maxLength: 100 },
            { key: 'workPermitNo', label: 'Work permit no.', type: 'text', required: true, maxLength: 40 },
            { key: 'safetyInduction', label: 'Safety induction done', type: 'boolean', required: true },
          ],
          consentText: CONSENT,
        },
      },
      {
        code: 'MATERIAL',
        name: 'Material delivery',
        color: '#389e0d',
        requiresApproval: false,
        photoRequired: false,
        maxDurationMinutes: 120,
        sortOrder: 20,
        form: {
          fields: [
            { key: 'vehicleNo', label: 'Vehicle no.', type: 'text', required: true, maxLength: 15 },
            { key: 'challanNo', label: 'Challan / invoice no.', type: 'text', required: false, maxLength: 40 },
          ],
          consentText: CONSENT,
        },
      },
      {
        code: 'GUEST',
        name: 'Guest',
        color: '#1677ff',
        requiresApproval: true,
        maxDurationMinutes: 240,
        sortOrder: 30,
        approvalPolicy: 'Host approval',
        form: { fields: [], consentText: CONSENT },
      },
    ],
    lookups: [
      {
        code: 'VEHICLE_TYPE',
        name: 'Vehicle type',
        items: [
          { code: 'TRUCK', label: 'Truck', sortOrder: 10 },
          { code: 'TEMPO', label: 'Tempo', sortOrder: 20 },
          { code: 'BIKE', label: 'Two-wheeler', sortOrder: 30 },
        ],
      },
    ],
  },
};

const hospital: ConfigPreset = {
  code: 'hospital',
  name: 'Hospital',
  description: 'Patient attendants, visitors in visiting hours, vendors; no approval for attendants.',
  bundle: {
    format: CONFIG_BUNDLE_FORMAT,
    version: CONFIG_BUNDLE_VERSION,
    description: 'Hospital preset',
    settings: [{ key: 'visit.overstayGraceMinutes', value: 10 }],
    approvalPolicies: [HOST_APPROVAL],
    visitorTypes: [
      {
        code: 'ATTENDANT',
        name: 'Patient attendant',
        color: '#13c2c2',
        requiresApproval: false,
        maxDurationMinutes: 720,
        sortOrder: 10,
        form: {
          fields: [
            { key: 'patientUhid', label: 'Patient UHID / bed no.', type: 'text', required: true, maxLength: 30 },
            { key: 'ward', label: 'Ward', type: 'text', required: false, maxLength: 40 },
          ],
          consentText: CONSENT,
        },
      },
      {
        code: 'VISITOR',
        name: 'Visitor',
        color: '#1677ff',
        requiresApproval: false,
        maxDurationMinutes: 60,
        sortOrder: 20,
        form: {
          fields: [{ key: 'ward', label: 'Ward', type: 'text', required: false, maxLength: 40 }],
          consentText: CONSENT,
        },
      },
      {
        code: 'VENDOR',
        name: 'Vendor',
        color: '#fa8c16',
        requiresApproval: true,
        maxDurationMinutes: 240,
        sortOrder: 30,
        approvalPolicy: 'Host approval',
        form: {
          fields: [{ key: 'company', label: 'Company', type: 'text', required: true, maxLength: 100 }],
          consentText: CONSENT,
        },
      },
    ],
  },
};

/** Every preset, in display order. */
export const CONFIG_PRESETS: readonly ConfigPreset[] = [office, factory, hospital];

/**
 * @param code - Preset code.
 * @returns The preset or undefined.
 */
export function findPreset(code: string): ConfigPreset | undefined {
  return CONFIG_PRESETS.find((p) => p.code === code);
}
