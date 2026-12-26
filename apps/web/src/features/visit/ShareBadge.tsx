/**
 * @file features/visit/ShareBadge.tsx
 * @module web/features/visit
 *
 * "Share PDF" beside "Print badge" (ADR-064). The tap asks the server (which checks the setting and
 * writes the audit record), makes the PDF of the pass, then offers "Share" (the device's share
 * sheet: WhatsApp, Telegram, e-mail…) and "Download". Sharing is a second tap on purpose: browsers
 * open the share sheet only straight from a tap, not after the wait of making the file.
 * The PDF is kept in memory only while the dialog is open (personal data, never cached).
 * Props: `visit` (CHECKED_IN, with a qrToken), `orgName`, `template`. Config: `badge.shareEnabled` (the page
 * leaves this out when off), `badge.signatureLines`. Governing permission: visit.checkin.
 */
import { useRef, useState } from 'react';
import { Alert, Button, Flex, Modal, Typography, message } from 'antd';
import { DownloadOutlined, ShareAltOutlined } from '@ant-design/icons';
import type { PrintBadgeTemplate } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useFileUrl } from '@/api/useFileUrl';
import { recordBadgePdf } from '@/api/visits';
import { useConfig } from '@/config/appConfig';
import { useLabels } from '@/i18n/labels';
import { saveBlob } from '@/lib/download';
import { canShareFile, shareOrSaveFile } from '@/lib/shareFile';
import { useBranding } from '@/theme/branding';
import type { PassVisit } from './BadgeCard';

/** Props of {@link ShareBadge}. */
export interface ShareBadgeProps {
  visit: PassVisit;
  /** The badge design, the same one the pass on the page uses. */
  template: PrintBadgeTemplate;
  /** Organisation name printed at the bottom of the pass. */
  orgName: string;
}

/** The made file. */
interface MadePdf {
  blob: Blob;
  fileName: string;
}

/** The button and its dialog. */
export function ShareBadge({ visit, orgName, template }: ShareBadgeProps) {
  const t = useLabels();
  const { appName, logoUrl } = useBranding();
  const { badgeSignatureLines: signatureLines, passInstructions: instructions } = useConfig();
  // The pass on the same screen shows this photo, so it is already downloaded.
  const photoUrl = useFileUrl(visit.visitor.photoFileId);
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<MadePdf | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [messageApi, holder] = message.useMessage();
  // Counts the runs: a file that is ready after the dialog was closed is dropped.
  const run = useRef(0);

  const create = async () => {
    const mine = ++run.current;
    setOpen(true);
    setMade(null);
    setError(null);
    try {
      await recordBadgePdf(visit.id);
      const { badgePdfName, makeBadgePdf } = await import('./badgePdf');
      const blob = await makeBadgePdf({
        visit,
        template,
        orgName,
        appName,
        logoUrl,
        photoUrl: photoUrl ?? null,
        signatureLines,
        instructions,
        labels: {
          host: t('badge.host'),
          date: t('badge.date'),
          inTime: t('badge.inTime'),
          validUntil: t('badge.validUntil'),
          badgeNo: t('badge.no'),
          returnNote: t('badge.returnNote'),
          instructions: t('badge.instructions'),
          signVisitor: t('badge.signVisitor'),
          signEmployee: t('badge.signEmployee'),
          yes: t('common.yes'),
          no: t('common.no'),
        },
      });
      if (run.current === mine) setMade({ blob, fileName: badgePdfName(visit) });
    } catch (err) {
      if (run.current === mine) setError(err);
    }
  };

  const close = () => {
    run.current++;
    setOpen(false);
    setMade(null);
    setError(null);
  };

  const share = async (pdf: MadePdf) => {
    const outcome = await shareOrSaveFile(pdf.blob, pdf.fileName, t('badge.title'));
    if (outcome === 'saved') void messageApi.success(t('badge.share.saved'));
  };

  const download = (pdf: MadePdf) => {
    saveBlob(pdf.blob, pdf.fileName);
    void messageApi.success(t('badge.share.saved'));
  };

  const shareable = made ? canShareFile(made.fileName, made.blob.type) : false;

  return (
    <>
      {holder}
      <Button
        size="large"
        icon={<ShareAltOutlined />}
        style={{ minHeight: 72, minWidth: 200, fontSize: 20 }}
        // Until the photo is here the PDF would show initials instead.
        loading={photoUrl === undefined}
        onClick={() => void create()}
      >
        {t('badge.share')}
      </Button>
      <Modal open={open} title={t('badge.share.title')} onCancel={close} footer={null}>
        <Flex vertical gap={12}>
          {error != null ? (
            <Alert
              type="error"
              showIcon
              role="alert"
              title={t(
                error instanceof ApiRequestError ? errorLabelKey(error) : 'badge.share.failed',
              )}
            />
          ) : made ? (
            <>
              <Alert
                type="success"
                showIcon
                title={t('badge.share.ready', { name: made.fileName })}
              />
              {shareable && (
                <Button
                  type="primary"
                  size="large"
                  block
                  icon={<ShareAltOutlined />}
                  style={{ minHeight: 56 }}
                  onClick={() => void share(made)}
                >
                  {t('badge.share.send')}
                </Button>
              )}
              <Button
                size="large"
                block
                type={shareable ? 'default' : 'primary'}
                icon={<DownloadOutlined />}
                style={{ minHeight: 56 }}
                onClick={() => download(made)}
              >
                {t('badge.share.download')}
              </Button>
            </>
          ) : (
            <Button size="large" block loading style={{ minHeight: 56 }}>
              {t('badge.share.making')}
            </Button>
          )}
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t('badge.share.privacy')}
          </Typography.Text>
        </Flex>
      </Modal>
    </>
  );
}
