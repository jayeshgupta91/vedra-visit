/**
 * @file auth/RememberArea.tsx
 * @module web/auth
 *
 * Route wrapper that records the area (admin, host, gate, auditor) a signed-in user is in, so
 * reopening the app returns there (storage in auth/lastArea.ts). Mounted by every area route in
 * app/routes.tsx.
 */
import { useEffect } from 'react';
import { useAuth } from './authContext';
import { rememberArea } from './lastArea';
import type { RoleArea } from './roles';

/** Props of {@link RememberArea}. */
export interface RememberAreaProps {
  /** The area this route belongs to. */
  area: RoleArea;
  /** The area's content. */
  children: React.ReactNode;
}

/** Records the current area for the signed-in user whenever an area route is shown. */
export function RememberArea({ area, children }: RememberAreaProps) {
  const { user } = useAuth();
  const userId = user?.id;
  useEffect(() => {
    if (userId) rememberArea(userId, area);
  }, [userId, area]);
  return <>{children}</>;
}
