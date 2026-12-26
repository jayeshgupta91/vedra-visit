/**
 * @file pages/guard/checkin/PhotoCapture.tsx
 * @module web/pages/guard/checkin
 *
 * The photo step: live camera (`getUserMedia`), a Switch camera button (front/back; phones start on
 * the back camera, tablets on the front one; the choice is remembered per device), a big Capture button,
 * then Retake / Use photo. The captured frame is compressed to a ~640 px JPEG in the browser
 * (lib/imageCompress.ts). If the camera is blocked or missing, a file-input fallback opens the
 * device camera app instead. The component only produces a Blob; the check-in page uploads it.
 * Layout: on a phone the preview is on top with the buttons under it; from 768 px the preview sits
 * on the left and the buttons stack on the right, so the preview is a good size and Capture is
 * visible without scrolling on a landscape tablet.
 * Governing permission: visit.checkin (route). Config: the visitor type decides whether the step
 * can be skipped (`photoRequired`), handled by the parent.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Typography } from 'antd';
import { CameraOutlined, RedoOutlined, SwapOutlined, UploadOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';
import { compressFile, compressToJpeg } from '@/lib/imageCompress';
import { useCheckinLayout } from './useCheckinLayout';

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

/**
 * Why the live camera isn't showing:
 * - `needs-tap`: permission not asked yet; a tap on "Allow camera" asks (browsers prompt more
 *   reliably from a user gesture, and Chrome never re-prompts on its own once dismissed).
 * - `denied`: blocked for this site; only the user can unblock it in the browser, so we show how.
 * - `notfound` / `busy` / `insecure` / `other`: no camera, used by another app, not HTTPS, unknown.
 * In every case "Use camera app" (file input with `capture`) still works: it needs no permission.
 */
type CamProblem = 'needs-tap' | 'denied' | 'notfound' | 'busy' | 'insecure' | 'other';

/** Maps a getUserMedia error to a {@link CamProblem}. */
function problemOf(err: unknown): CamProblem {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'notfound';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'other';
}

/** Camera capture with permission help, front/back switch, retake and a file fallback. */
export function PhotoCapture({ onAccept, uploading, error }: PhotoCaptureProps) {
  const { wide } = useCheckinLayout();
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [problem, setProblem] = useState<CamProblem | null>(null);
  const cameraError = problem !== null;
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
  const allowCamera = useLabel('photo.allow');
  const allowHint = useLabel('photo.allow.hint');
  const tryAgain = useLabel('photo.tryAgain');
  const deniedTitle = useLabel('photo.denied.title');
  const deniedSteps = useLabel('photo.denied.steps');
  const notFound = useLabel('photo.notFound');
  const busy = useLabel('photo.busy');
  const insecure = useLabel('photo.insecure');
  const fileRef = useRef<HTMLInputElement>(null);

  // Counts starts and stops: a camera that arrives after a later one is closed at once.
  const request = useRef(0);

  const stop = useCallback(() => {
    request.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setProblem('insecure');
      return;
    }
    setProblem(null);
    const mine = ++request.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // `ideal`, not `exact`: a device with one camera still opens it instead of failing.
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      // The guard left the step (or took the photo) while the camera was still opening.
      if (mine !== request.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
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
    } catch (err) {
      if (mine === request.current) setProblem(problemOf(err));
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
  // If permission was already granted, open the camera straight away; if it has never been asked,
  // wait for a tap on "Allow camera"; if it is blocked, show how to unblock. Browsers without the
  // Permissions API for the camera (older Safari) just try, and the error tells us the rest.
  // A permission change made in the browser's site settings (e.g. unblocking) reopens the camera.
  useEffect(() => {
    if (shot) return stop;
    let cancelled = false;
    let status: PermissionStatus | null = null;
    const decide = (state: PermissionState | 'unknown') => {
      if (cancelled) return;
      if (state === 'granted' || state === 'unknown') void start();
      else setProblem(state === 'denied' ? 'denied' : 'needs-tap');
    };
    // `in` check: older browsers have no Permissions API at all (the DOM types say it always exists).
    if ('permissions' in navigator) {
      navigator.permissions
        .query({ name: 'camera' })
        .then((st) => {
          status = st;
          st.onchange = () => decide(st.state);
          decide(st.state);
        })
        .catch(() => decide('unknown'));
    } else decide('unknown');
    return () => {
      cancelled = true;
      if (status) status.onchange = null;
      stop();
    };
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
    <Flex
      vertical={!wide}
      gap={wide ? 32 : 16}
      align="center"
      justify="center"
      style={{ width: '100%' }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: wide ? 600 : 560,
          flex: wide ? '1 1 0' : undefined,
          minWidth: 0,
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

      <Flex
        vertical
        gap={16}
        align={wide ? 'stretch' : 'center'}
        style={{ width: wide ? 260 : '100%', flex: wide ? '0 0 260px' : undefined }}
      >
        {problem === 'needs-tap' && !shot && (
          <Flex vertical align="center" gap={8}>
            <Button
              type="primary"
              size="large"
              icon={<CameraOutlined />}
              style={{ minHeight: 64, minWidth: 240, fontSize: 20 }}
              onClick={() => void start()}
            >
              {allowCamera}
            </Button>
            <Typography.Text type="secondary">{allowHint}</Typography.Text>
          </Flex>
        )}
        {problem === 'denied' && !shot && (
          <Alert
            type="warning"
            showIcon
            title={deniedTitle}
            description={<span style={{ whiteSpace: 'pre-line' }}>{deniedSteps}</span>}
            action={
              <Button size="large" onClick={() => void start()}>
                {tryAgain}
              </Button>
            }
          />
        )}
        {(problem === 'notfound' ||
          problem === 'busy' ||
          problem === 'insecure' ||
          problem === 'other') &&
          !shot && (
            <Alert
              type="warning"
              showIcon
              title={
                problem === 'notfound'
                  ? notFound
                  : problem === 'busy'
                    ? busy
                    : problem === 'insecure'
                      ? insecure
                      : noCamera
              }
              action={
                problem === 'insecure' ? undefined : (
                  <Button size="large" onClick={() => void start()}>
                    {tryAgain}
                  </Button>
                )
              }
            />
          )}
        {error && <Alert type="error" showIcon title={error} />}
        {!shot && !cameraError && <Typography.Text type="secondary">{hint}</Typography.Text>}

        {shot ? (
          <Flex gap={12} wrap={!wide} vertical={wide} justify="center">
            <Button
              size="large"
              block={wide}
              icon={<RedoOutlined />}
              style={{ minHeight: 64, minWidth: 160 }}
              onClick={() => {
                setReady(false);
                setProblem(null);
                setShot(null);
              }}
            >
              {retake}
            </Button>
            <Button
              type="primary"
              size="large"
              block={wide}
              loading={uploading}
              style={{ minHeight: 64, minWidth: 200 }}
              onClick={() => onAccept(shot.blob)}
            >
              {use}
            </Button>
          </Flex>
        ) : (
          <Flex gap={12} wrap={!wide} vertical={wide} justify="center">
            <Button
              type="primary"
              size="large"
              block={wide}
              icon={<CameraOutlined />}
              disabled={!ready}
              style={{ minHeight: 64, minWidth: 220, fontSize: 20 }}
              onClick={() => void take()}
            >
              {capture}
            </Button>
            {cameraCount > 1 && !cameraError && (
              <Button
                size="large"
                block={wide}
                icon={<SwapOutlined />}
                style={{ minHeight: 64 }}
                onClick={flip}
              >
                {switchCamera}
              </Button>
            )}
            <Button
              size="large"
              block={wide}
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
    </Flex>
  );
}
