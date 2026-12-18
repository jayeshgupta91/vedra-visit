/**
 * @file features/OfflineEvacuation.tsx
 * @module web/features
 *
 * The saved evacuation list shown from the pre-login "Cannot connect" screen (SYSTEM_DESIGN §9.2
 * "Emergency list offline", ADR-031): the guard's own saved copy of "Inside now", labelled as an
 * offline copy, printable. A lazy chunk of its own: it needs Ant Design Typography and the lazy
 * screen labels, which no other connection screen uses. Props: `copy`, `onBack`.
 * No permission check: there is no session on this screen (see ADR-031 for why that is accepted).
 */
import { EmergencyList } from '@/features/EmergencyList';
// The connection screen renders outside the routes, which normally load the screen labels.
import '@/i18n/screens';
import type { InsideCopy } from '@/offline/insideCopy';

/** Props of {@link OfflineEvacuation}. */
export interface OfflineEvacuationProps {
  /** The saved list. */
  copy: InsideCopy;
  /** Back to the connection screen. */
  onBack: () => void;
}

/** The printable offline evacuation list on a plain padded page. */
export default function OfflineEvacuation({ copy, onBack }: OfflineEvacuationProps) {
  return (
    <div style={{ padding: 16 }}>
      <EmergencyList rows={copy.rows} asOf={copy.savedAt} offline onBack={onBack} />
    </div>
  );
}
