/**
 * @file api/badgeTemplate.ts
 * @module web/api
 *
 * The badge template to print for a visitor type (`GET /badge-template`, needs visit.checkin or
 * visit.view): the type's own template, else the organisation's default. Kept apart from the admin
 * hooks in `configStudio.ts`, so the gate does not download those. A saved template refreshes it
 * through the live stream (`LiveSync`).
 */
import { useQuery } from '@tanstack/react-query';
import type { PrintBadgeTemplate } from '@entrygate/shared';
import { apiRequest } from './client';

/**
 * @param visitorTypeId - Type of the visit; undefined while the visit is loading.
 */
export function usePrintTemplate(visitorTypeId: string | undefined) {
  return useQuery({
    queryKey: ['badge-template', visitorTypeId],
    queryFn: ({ signal }) =>
      apiRequest<PrintBadgeTemplate>(`/badge-template?visitorTypeId=${visitorTypeId}`, { signal }),
    enabled: !!visitorTypeId,
    // Asked again for every pass, so a missed live update cannot print an old design.
    staleTime: 0,
    // The gate is waiting: after one retry the standard pass is offered.
    retry: 1,
  });
}
