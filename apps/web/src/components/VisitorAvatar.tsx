/**
 * @file components/VisitorAvatar.tsx
 * @module web/components
 *
 * The visitor's photo (protected file, fetched with the token) in a rounded frame, with initials
 * while it loads or when there is no photo. With `zoomable`, a tap opens the photo full screen
 * (PhotoViewer); without a photo there is nothing to open. No
 * permission of its own: the API checks `visit.view` / `approval.decide` on the file.
 */
import { Suspense, lazy, useState, type ReactNode } from 'react';
import { Avatar, Skeleton } from 'antd';
import { useFileUrl } from '@/api/useFileUrl';
import { useLabels } from '@/i18n/labels';
import { initials } from '@/lib/format';

const PhotoViewer = lazy(() => import('./PhotoViewer'));

/** Props of {@link VisitorAvatar}. */
export interface VisitorAvatarProps {
  fileId: string | null | undefined;
  name: string;
  size?: number;
  shape?: 'circle' | 'square';
  /** Tap to see the photo full screen. */
  zoomable?: boolean;
  /** Layer of the full-screen view: above drawers, below the ring screen (2000) by default. */
  zoomZIndex?: number;
}

/** Photo or initials avatar. */
export function VisitorAvatar({
  fileId,
  name,
  size = 56,
  shape = 'circle',
  zoomable = false,
  zoomZIndex = 1100,
}: VisitorAvatarProps) {
  const url = useFileUrl(fileId);
  if (url === undefined) return <Skeleton.Avatar active size={size} shape={shape} />;
  const avatar = (
    <Avatar size={size} shape={shape} src={url ?? undefined} alt={name}>
      {initials(name)}
    </Avatar>
  );
  if (!zoomable || !url) return avatar;
  return (
    <ZoomableAvatar url={url} name={name} zIndex={zoomZIndex}>
      {avatar}
    </ZoomableAvatar>
  );
}

/** The avatar as a button, plus the viewer once it was opened. */
function ZoomableAvatar(props: { url: string; name: string; zIndex: number; children: ReactNode }) {
  const t = useLabels();
  // null = never opened: the viewer's code is not loaded yet.
  const [open, setOpen] = useState<boolean | null>(null);
  return (
    // Some rows open the visit when tapped. React events of the viewer pass through here too, so
    // tapping or closing the photo must not reach the row.
    <span
      style={{ display: 'inline-flex', flex: 'none' }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Only the keys that press the row: Escape must reach the viewer to close it.
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
    >
      <button
        type="button"
        aria-label={t('photo.zoom', { name: props.name })}
        onClick={() => setOpen(true)}
        style={{
          display: 'inline-flex',
          padding: 0,
          border: 0,
          background: 'none',
          cursor: 'zoom-in',
        }}
      >
        {props.children}
      </button>
      {open !== null && (
        <Suspense fallback={null}>
          <PhotoViewer
            url={props.url}
            name={props.name}
            open={open}
            onClose={() => setOpen(false)}
            zIndex={props.zIndex}
          />
        </Suspense>
      )}
    </span>
  );
}
