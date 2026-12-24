/**
 * @file components/PhotoViewer.tsx
 * @module web/components
 *
 * A visitor photo full screen. Zoom with pinch, double tap / double click or the mouse wheel, and drag to move. Close with the X, a tap beside the photo, or Escape. A file of its own because
 * `VisitorAvatar` loads it on the first tap: the guard route stays inside its size budget. It shows
 * the photo the avatar already fetched, so there is no second (audited) download.
 */
import type { CSSProperties } from 'react';
import { Image } from 'antd';
import { CloseOutlined } from '@ant-design/icons';

/** Dark disc with a white ring, whatever the theme: it must stand out on a light and a dark photo. */
const CLOSE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 48,
  height: 48,
  fontSize: 22,
  color: '#fff',
  background: 'rgba(0,0,0,0.8)',
  border: '2px solid #fff',
  borderRadius: '50%',
};

/** Props of {@link PhotoViewer}. */
export interface PhotoViewerProps {
  /** Object URL of the photo. */
  url: string;
  /** Visitor name, for screen readers. */
  name: string;
  open: boolean;
  onClose: () => void;
  zIndex: number;
}

/** Full-screen photo with zoom. */
export default function PhotoViewer({ url, name, open, onClose, zIndex }: PhotoViewerProps) {
  return (
    <Image
      src={url}
      alt={name}
      // Only the full-screen view is wanted; the avatar is the small picture.
      styles={{
        root: { display: 'none' },
        // Darker than the default, so the photo and the close button stand out from the page.
        popup: { mask: { background: 'rgba(0,0,0,0.88)' } },
      }}
      preview={{
        open,
        zIndex,
        // Photos are at most 640 px: more than 6x only shows blur.
        maxScale: 6,
        onOpenChange: (next) => {
          if (!next) onClose();
        },
        // No button bar (owner's choice): the photo itself is zoomed.
        actionsRender: () => null,
        closeIcon: (
          <span style={CLOSE}>
            <CloseOutlined />
          </span>
        ),
      }}
    />
  );
}
