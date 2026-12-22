/**
 * @file features/invites/ShareDayListModal.tsx
 * @module web/features/invites
 *
 * Host: "Share day list" (ADR-055). The host picks a day, taps "Create PDF" (the API builds one
 * PDF of who is coming that day: time, name, mobile, company; and audits it), then
 * "Share" (the phone's share sheet: WhatsApp, e-mail…) or "Download". Two taps on purpose:
 * browsers (iPhone Safari above all) only open the share sheet straight from a tap, not after
 * the network wait of making the PDF.
 * The PDF is kept in memory only while the dialog is open (personal data, never cached).
 * A day without visitors makes no file: the API answers INVITE_DAY_EMPTY and the dialog says
 * "No visitors on this day" (an info notice, not an error), so there is nothing to download.
 * Props: `open`, `onClose`. Config: `invite.shareDayList` (the page hides the button when off).
 * Governing permission: invite.create (the host route); the API checks it again.
 */
import { useState } from 'react';
import { Alert, Button, Flex, Input, Modal, Typography, message } from 'antd';
import { DownloadOutlined, FilePdfOutlined, ShareAltOutlined } from '@ant-design/icons';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { fetchInviteDayPdf } from '@/api/invites';
import { useLabels } from '@/i18n/labels';
import { saveBlob } from '@/lib/download';
import { canShareFile, shareOrSaveFile } from '@/lib/shareFile';
import { localDate } from './inviteFormat';

/** Props of {@link ShareDayListModal}. */
export interface ShareDayListModalProps {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Close the dialog (the made PDF is dropped). */
  onClose: () => void;
}

/** The made file. */
interface MadePdf {
  blob: Blob;
  fileName: string;
}

/** True when the API found nobody to list on the chosen day. */
function isEmptyDay(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'INVITE_DAY_EMPTY';
}

/** Dialog to make and share the host's invite list of one day. */
export function ShareDayListModal({ open, onClose }: ShareDayListModalProps) {
  const t = useLabels();
  const [date, setDate] = useState(() => localDate());
  const [made, setMade] = useState<MadePdf | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [messageApi, holder] = message.useMessage();

  const close = () => {
    setMade(null);
    setError(null);
    onClose();
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(await fetchInviteDayPdf(date));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const share = async (pdf: MadePdf) => {
    const outcome = await shareOrSaveFile(pdf.blob, pdf.fileName, t('inv.share.title'));
    if (outcome === 'saved') void messageApi.success(t('inv.share.saved'));
  };

  const download = (pdf: MadePdf) => {
    saveBlob(pdf.blob, pdf.fileName);
    void messageApi.success(t('inv.share.saved'));
  };

  const shareable = made ? canShareFile(made.fileName, made.blob.type || 'application/pdf') : false;

  return (
    <Modal open={open} title={t('inv.share.title')} onCancel={close} footer={null} destroyOnHidden>
      {holder}
      <Flex vertical gap={12}>
        <Typography.Text type="secondary">{t('inv.share.hint')}</Typography.Text>
        {!made ? (
          <>
            <div>
              <label
                htmlFor="share-day"
                style={{ fontWeight: 600, display: 'block', marginBottom: 6 }}
              >
                {t('inv.share.date')}
              </label>
              <Input
                id="share-day"
                type="date"
                size="large"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setError(null);
                }}
              />
            </div>
            {error != null && (
              <Alert
                // An empty day is an answer, not a failure.
                type={isEmptyDay(error) ? 'info' : 'error'}
                showIcon
                title={t(errorLabelKey(error))}
                role="alert"
              />
            )}
            <Button
              type="primary"
              size="large"
              block
              icon={<FilePdfOutlined />}
              loading={busy}
              disabled={!date}
              style={{ minHeight: 48 }}
              onClick={() => void create()}
            >
              {t('inv.share.create')}
            </Button>
          </>
        ) : (
          <>
            <Alert type="success" showIcon title={t('inv.share.ready', { name: made.fileName })} />
            {shareable && (
              <Button
                type="primary"
                size="large"
                block
                icon={<ShareAltOutlined />}
                style={{ minHeight: 48 }}
                onClick={() => void share(made)}
              >
                {t('inv.share.share')}
              </Button>
            )}
            <Button
              size="large"
              block
              type={shareable ? 'default' : 'primary'}
              icon={<DownloadOutlined />}
              style={{ minHeight: 48 }}
              onClick={() => download(made)}
            >
              {t('inv.share.download')}
            </Button>
            <Button type="link" onClick={() => setMade(null)}>
              {t('inv.share.another')}
            </Button>
          </>
        )}
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {t('inv.share.privacy')}
        </Typography.Text>
      </Flex>
    </Modal>
  );
}
