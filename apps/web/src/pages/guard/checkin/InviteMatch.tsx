/**
 * @file pages/guard/checkin/InviteMatch.tsx
 * @module web/pages/guard/checkin
 *
 * The check-in's number screen when the typed number has an invite today (ADR-056): the visitor
 * lookup returns `invites` (the same items as the guard's expected list), and this card offers
 * "Use invite", which opens the normal invite arrival (`/guard/check-in?invite=<visitId>&site=`):
 * details pre-filled from the invite, straight to the photo, host approval skipped when
 * `invite.autoApprove` is on. An invite outside its arrival window (too early / closed) is shown
 * with the time it opens or closed; the guard then checks the person in as a walk-in below.
 * Props: `invites`. Config: none of its own (the API applies the invite.* settings).
 * Governing permission: visit.checkin (the route).
 */
import { Alert, Button, Card, Flex, Typography } from 'antd';
import { CalendarOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import type { ExpectedVisit } from '@entrygate/shared';
import { TypeTag } from '@/components/VisitTags';
import { fmtTime, fmtWindow } from '@/features/invites/inviteFormat';
import { useLabels } from '@/i18n/labels';

/** Props of {@link InviteMatch}. */
export interface InviteMatchProps {
  /** Today's invites for the typed number (`VisitorLookupResponse.invites`). */
  invites: readonly ExpectedVisit[];
}

/** The URL of the invite arrival, the same one the expected list opens. */
export function inviteArrivalPath(item: Pick<ExpectedVisit, 'visitId' | 'site'>): string {
  return `/guard/check-in?invite=${item.visitId}&site=${item.site.id}`;
}

/** One card per invite waiting for the typed number. */
export function InviteMatch({ invites }: InviteMatchProps) {
  const t = useLabels();
  const navigate = useNavigate();
  return (
    <Flex vertical gap={12} style={{ marginBottom: 12 }}>
      {invites.map((item) => (
        <Card
          key={item.visitId}
          styles={{ body: { padding: 16 } }}
          aria-label={t('inv.match.title', { host: item.host.name })}
          data-testid="invite-match"
        >
          <Flex vertical gap={8}>
            <Flex align="center" gap={8}>
              <CalendarOutlined aria-hidden="true" style={{ fontSize: 20 }} />
              <Typography.Text strong style={{ fontSize: 18 }}>
                {t('inv.match.title', { host: item.host.name })}
              </Typography.Text>
            </Flex>
            <Typography.Text>
              {item.name} ·{' '}
              {t('inv.guard.expectedAt', {
                window: fmtWindow(item.expectedFrom, item.expectedTo, t('inv.anyTime')),
              })}
            </Typography.Text>
            <Flex gap={8} wrap align="center">
              <TypeTag type={item.visitorType} />
              <Typography.Text type="secondary">{item.purpose}</Typography.Text>
            </Flex>
            {item.note && (
              <Typography.Text type="secondary">
                {t('inv.guard.note')}: {item.note}
              </Typography.Text>
            )}
            {item.canArrive ? (
              <>
                <Typography.Text type="secondary">
                  {t(item.autoApprove ? 'inv.guard.noApproval' : 'inv.guard.needsApproval')}
                </Typography.Text>
                <Button
                  type="primary"
                  size="large"
                  block
                  style={{ minHeight: 56, fontSize: 18 }}
                  onClick={() => void navigate(inviteArrivalPath(item))}
                >
                  {t('inv.match.use')}
                </Button>
              </>
            ) : (
              <Alert
                type="warning"
                showIcon
                title={
                  item.arrival === 'TOO_EARLY'
                    ? t('inv.guard.opensAt', { time: fmtTime(item.arrivalOpensAt) })
                    : t('inv.guard.closedAt', { time: fmtTime(item.arrivalClosesAt) })
                }
                description={t('inv.match.walkinBelow')}
              />
            )}
          </Flex>
        </Card>
      ))}
    </Flex>
  );
}
