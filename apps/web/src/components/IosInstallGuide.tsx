/**
 * @file components/IosInstallGuide.tsx
 * @module web/components
 *
 * Step-by-step "Add to Home Screen" guide for iPhone/iPad, which have no install prompt API
 * (SYSTEM_DESIGN §9.2). Also explains that iOS push needs the Home Screen install (ADR-004).
 */
import { Modal, Steps, Typography } from 'antd';
import { useLabel } from '@/i18n/labels';

/** Props of {@link IosInstallGuide}. */
export interface IosInstallGuideProps {
  /** Whether the guide is visible. */
  open: boolean;
  /** Called when the user closes it. */
  onClose: () => void;
}

/** Modal with the three steps to add the app to the iOS Home Screen. */
export function IosInstallGuide({ open, onClose }: IosInstallGuideProps) {
  const steps = [useLabel('pwa.ios.step1'), useLabel('pwa.ios.step2'), useLabel('pwa.ios.step3')];
  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={onClose}
      cancelButtonProps={{ style: { display: 'none' } }}
      okText={useLabel('common.close')}
      okButtonProps={{ size: 'large' }}
      title={useLabel('pwa.ios.title')}
    >
      <Steps
        orientation="vertical"
        current={-1}
        items={steps.map((title) => ({ title }))}
        style={{ marginBottom: 16 }}
      />
      <Typography.Paragraph type="secondary">{useLabel('pwa.ios.note')}</Typography.Paragraph>
    </Modal>
  );
}
