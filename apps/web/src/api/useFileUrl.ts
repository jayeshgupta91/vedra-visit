/**
 * @file api/useFileUrl.ts
 * @module web/api
 *
 * `useFileUrl(fileId)` turns a protected `/files/:id` image into an object URL. `<img src>` cannot
 * send the Bearer token, so the image is fetched as a blob through the API client. The blob lives
 * only in the in-memory query cache and the object URL is revoked on unmount: photos are personal
 * data and are never written to localStorage or the service-worker cache (SYSTEM_DESIGN §9.2).
 */
import { useQuery } from '@tanstack/react-query';
import { fetchFileBlob } from './visits';

/**
 * @param fileId - File id, or null/undefined for "no photo".
 * @returns The object URL once loaded, `undefined` while loading, `null` when there is no photo or it failed.
 */
export function useFileUrl(fileId: string | null | undefined): string | null | undefined {
  const query = useQuery({
    queryKey: ['file', fileId],
    // The cache owns the object URL (memory only; freed when the page closes or the user logs out).
    queryFn: async ({ signal }) =>
      URL.createObjectURL(await fetchFileBlob(fileId as string, signal)),
    enabled: !!fileId,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    retry: false,
  });
  if (!fileId) return null;
  if (query.isError) return null;
  return query.data;
}
