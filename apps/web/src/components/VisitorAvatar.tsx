/**
 * @file components/VisitorAvatar.tsx
 * @module web/components
 *
 * The visitor's photo (protected file, fetched with the token) in a rounded frame, with initials
 * while it loads or when there is no photo. Props: `fileId`, `name`, `size` (px), optional
 * `shape`. No permission of its own: the API checks `visit.view` / `approval.decide` on the file.
 */
import { Avatar, Skeleton } from 'antd';
import { useFileUrl } from '@/api/useFileUrl';
import { initials } from '@/lib/format';

/** Props of {@link VisitorAvatar}. */
export interface VisitorAvatarProps {
  fileId: string | null | undefined;
  name: string;
  size?: number;
  shape?: 'circle' | 'square';
}

/** Photo or initials avatar. */
export function VisitorAvatar({ fileId, name, size = 56, shape = 'circle' }: VisitorAvatarProps) {
  const url = useFileUrl(fileId);
  if (url === undefined) return <Skeleton.Avatar active size={size} shape={shape} />;
  return (
    <Avatar size={size} shape={shape} src={url ?? undefined} alt={name}>
      {initials(name)}
    </Avatar>
  );
}
