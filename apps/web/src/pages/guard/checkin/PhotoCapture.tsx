/**
 * @file pages/guard/checkin/PhotoCapture.tsx
 * @module web/pages/guard/checkin
 *
 * The photo step: live camera (`getUserMedia`, front camera on a tablet), a big Capture button,
 * then Retake / Use photo. The captured frame is compressed to a ~640 px JPEG in the browser
 * (lib/imageCompress.ts). If the camera is blocked or missing, a file-input fallback opens the
 * device camera app instead. The component only produces a Blob; the check-in page uploads it.
 * Governing permission: visit.checkin (route). Config: the visitor type decides whether the step
 * can be skipped (`photoRequired`), handled by the parent.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Typography } from 'antd';
import { CameraOutlined, RedoOutlined, UploadOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';
import { compressFile, compressToJpeg } from '@/lib/imageCompress';

/** Props of {@link PhotoCapture}. */
export interface PhotoCaptureProps {
  /** Called with the compressed JPEG once the guard accepts it. */
  onAccept: (blob: Blob) => void;
  /** True while the parent uploads the accepted photo. */
  uploading?: boolean;
  /** Message to show when the last upload failed. */
  error?: string;
}

/** Camera capture with retake and a file fallback. */
export function PhotoCapture({ onAccept, uploading, error }: PhotoCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState(false);
  const [ready, setReady] = useState(false);
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);
  const capture = useLabel('photo.capture');
  const retake = useLabel('photo.retake');
  const use = useLabel('photo.use');
  const noCamera = useLabel('photo.noCamera');
  const fromFile = useLabel('photo.fromFile');
  const hint = useLabel('photo.hint');
  const fileRef = useRef<HTMLInputElement>(null);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
        setReady(true);
      }
    } catch {
      setCameraError(true);
    }
  }, []);

  // Start the camera when the step opens and always release it when leaving (the camera light
  // must go off and the next screen must not hold the device).
  useEffect(() => {
    // Starting the camera syncs with an external device; state is only set after awaits.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!shot) void start();
    return stop;
  }, [shot, start, stop]);

  useEffect(() => {
    if (!shot) return undefined;
    const url = shot.url;
    return () => URL.revokeObjectURL(url);
  }, [shot]);

  const take = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const blob = await compressToJpeg(video, video.videoWidth, video.videoHeight);
    stop();
    setShot({ blob, url: URL.createObjectURL(blob) });
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const blob = await compressFile(file);
    stop();
    setShot({ blob, url: URL.createObjectURL(blob) });
  };

  return (
    <Flex vertical gap={16} align="center">
      <div
        style={{
          width: '100%',
          maxWidth: 560,
          aspectRatio: '4 / 3',
          background: '#000',
          borderRadius: 16,
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {shot ? (
          <img
            src={shot.url}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <video
            ref={videoRef}
            playsInline
            muted
            aria-label={capture}
            style={{ width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)' }}
          />
        )}
      </div>

      {cameraError && !shot && <Alert type="warning" showIcon title={noCamera} />}
      {error && <Alert type="error" showIcon title={error} />}
      {!shot && !cameraError && <Typography.Text type="secondary">{hint}</Typography.Text>}

      {shot ? (
        <Flex gap={12} wrap justify="center">
          <Button
            size="large"
            icon={<RedoOutlined />}
            style={{ minHeight: 64, minWidth: 160 }}
            onClick={() => {
              setReady(false);
              setCameraError(false);
              setShot(null);
            }}
          >
            {retake}
          </Button>
          <Button
            type="primary"
            size="large"
            loading={uploading}
            style={{ minHeight: 64, minWidth: 200 }}
            onClick={() => onAccept(shot.blob)}
          >
            {use}
          </Button>
        </Flex>
      ) : (
        <Flex gap={12} wrap justify="center">
          <Button
            type="primary"
            size="large"
            icon={<CameraOutlined />}
            disabled={!ready}
            style={{ minHeight: 64, minWidth: 220, fontSize: 20 }}
            onClick={() => void take()}
          >
            {capture}
          </Button>
          <Button
            size="large"
            icon={<UploadOutlined />}
            style={{ minHeight: 64 }}
            onClick={() => fileRef.current?.click()}
          >
            {fromFile}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="user"
            hidden
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </Flex>
      )}
    </Flex>
  );
}
