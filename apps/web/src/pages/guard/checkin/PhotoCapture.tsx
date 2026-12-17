/**
 * @file pages/guard/checkin/PhotoCapture.tsx
 * @module web/pages/guard/checkin
 *
 * The photo step: live camera (`getUserMedia`), a Switch camera button (front/back; phones start on
 * the back camera, tablets on the front one; the choice is remembered per device), a big Capture button,
 * then Retake / Use photo. The captured frame is compressed to a ~640 px JPEG in the browser
 * (lib/imageCompress.ts). If the camera is blocked or missing, a file-input fallback opens the
 * device camera app instead. The component only produces a Blob; the check-in page uploads it.
 * Governing permission: visit.checkin (route). Config: the visitor type decides whether the step
 * can be skipped (`photoRequired`), handled by the parent.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Typography } from 'antd';
import { CameraOutlined, RedoOutlined, SwapOutlined, UploadOutlined } from '@ant-design/icons';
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

/** Which camera to use: `user` = front (selfie), `environment` = back. */
type Facing = 'user' | 'environment';

const FACING_KEY = 'eg.camera.facing';

/**
 * The camera to open first: the device's last choice, else the back camera on a phone (the guard
 * points it at the visitor) and the front camera on a tablet/desktop (fixed at the gate, facing the
 * visitor).
 */
function initialFacing(): Facing {
  try {
    const stored = localStorage.getItem(FACING_KEY);
    if (stored === 'user' || stored === 'environment') return stored;
  } catch {
    // Storage blocked (private mode): fall through to the default.
  }
  return window.matchMedia?.('(max-width: 767px)').matches ? 'environment' : 'user';
}

/** Camera capture with front/back switch, retake and a file fallback. */
export function PhotoCapture({ onAccept, uploading, error }: PhotoCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState(false);
  const [ready, setReady] = useState(false);
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);
  const [facing, setFacing] = useState<Facing>(initialFacing);
  // Only offer the switch when the device really has more than one camera (known after permission).
  const [cameraCount, setCameraCount] = useState(0);
  const capture = useLabel('photo.capture');
  const retake = useLabel('photo.retake');
  const use = useLabel('photo.use');
  const noCamera = useLabel('photo.noCamera');
  const fromFile = useLabel('photo.fromFile');
  const hint = useLabel('photo.hint');
  const switchCamera = useLabel('photo.switchCamera');
  const fileRef = useRef<HTMLInputElement>(null);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // `ideal`, not `exact`: a device with one camera still opens it instead of failing.
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = stream;
      // Device labels/count are only reliable once permission is granted, i.e. now.
      void navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => setCameraCount(devices.filter((d) => d.kind === 'videoinput').length))
        .catch(() => undefined);
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
        setReady(true);
      }
    } catch {
      setCameraError(true);
    }
  }, [facing]);

  const flip = () => {
    const next: Facing = facing === 'user' ? 'environment' : 'user';
    try {
      localStorage.setItem(FACING_KEY, next);
    } catch {
      // Not remembered; the switch still works for this session.
    }
    stop();
    setReady(false);
    setFacing(next); // `start` changes, so the effect below reopens the camera.
  };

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
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              // Mirror only the front camera, like a selfie; the back camera shows the scene as is.
              transform: facing === 'user' ? 'scaleX(-1)' : undefined,
            }}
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
          {cameraCount > 1 && !cameraError && (
            <Button size="large" icon={<SwapOutlined />} style={{ minHeight: 64 }} onClick={flip}>
              {switchCamera}
            </Button>
          )}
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
            capture={facing}
            hidden
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </Flex>
      )}
    </Flex>
  );
}
