/**
 * @file pages/LoginPage.tsx
 * @module web/pages
 *
 * The login screen for every role (SYSTEM_DESIGN §9), in the Vedra Tech brand: a dark navy page
 * with the Vedra mark, product name, tagline and selling points on the left and the login card on
 * the right (stacked on phones and small tablets, < 992 px). The logos are in public/brand/,
 * copied from the Vedra Tech brand kit.
 *
 * ONE login for everybody (ADR-041): "Email or mobile number" and "Password". There is no
 * organisation field by default: the API finds the account across organisations. When the same
 * email or mobile number belongs to accounts in several organisations the API answers
 * 409 TENANT_REQUIRED (ADR-015): the form then reveals an "Organisation" field (prefilled from
 * this device when it remembers one), focuses it and lets the user retry. The organisation that
 * worked is remembered in localStorage (`eg.tenant`, not personal data) and sent with every later
 * sign-in on this device. Input is validated with the shared `LoginRequestSchema` (lazy-loaded on
 * submit). Errors come from the contract error code and are shown in plain language
 * (INVALID_CREDENTIALS, LOGIN_DELAYED with the wait, RATE_LIMITED, network). After login the user lands in the
 * area their role allows (auth/roles.ts), or back on the page they wanted when it is in the same
 * area.
 *
 * Permission: none (public).
 */
import { type CSSProperties, useState } from 'react';
import { Alert, Button, Card, Flex, Form, Input, Typography } from 'antd';
import { BankOutlined, CheckCircleFilled, LockOutlined, UserOutlined } from '@ant-design/icons';
import { useMutation } from '@tanstack/react-query';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { AuthUser } from '@entrygate/shared';
import { loadContracts } from '@/api/contracts';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey, loginDelaySeconds } from '@/api/errors';
import { useMockHint } from '@/api/mockHint';
import { useAuth } from '@/auth/authContext';
import { homePathFor } from '@/auth/roles';
import { InstallButton } from '@/components/InstallButton';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { useLabels } from '@/i18n/labels';
import { useIsCompact } from '@/lib/useMediaQuery';
import { useBranding } from '@/theme/branding';

/** Values of the login form; `tenantSlug` only exists once the organisation field is shown. */
interface LoginValues {
  login: string;
  password: string;
  tenantSlug?: string;
}

/** Cyan from the Vedra Tech mark gradient (#22d8ff to #2563eb), used for the tagline and ticks. */
const BRAND_CYAN = '#38bdf8';

/** The three selling points listed beside the form on wide screens. */
const FEATURE_KEYS = [
  'login.feature.fast',
  'login.feature.approve',
  'login.feature.audit',
] as const;

/**
 * Page background: the navy of the Vedra Tech app icon (#0c1322) with two soft glows in the
 * mark's cyan and blue, so the login looks like the rest of the Vedra Tech brand.
 */
const PAGE_STYLE: CSSProperties = {
  minHeight: '100dvh',
  background:
    'radial-gradient(ellipse 60% 50% at 10% 0%, rgba(34, 216, 255, 0.18), transparent 70%),' +
    'radial-gradient(ellipse 50% 50% at 100% 100%, rgba(37, 99, 235, 0.25), transparent 70%),' +
    '#0c1322',
};
/** The organisation code this device remembers (not personal data). */
const TENANT_KEY = 'eg.tenant';

/** Gap between an input's icon and its text (Ant Design's default 4 px looked cramped). */
const PREFIX_GAP: CSSProperties = { marginInlineEnd: 8, opacity: 0.65 };

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered in private mode.
  }
}

/** Only follow the "page I wanted" link when it is inside the user's own area. */
function targetAfterLogin(user: AuthUser, from: unknown): string {
  const landing = homePathFor(user);
  return typeof from === 'string' && from.startsWith(landing) ? from : landing;
}

/** The login page (public route `/login`, lazy-loaded). */
export default function LoginPage() {
  const { status, user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const t = useLabels();
  const branding = useBranding();
  const mockHint = useMockHint();
  const isCompact = useIsCompact();

  const [formError, setFormError] = useState<string | null>(null);
  const [form] = Form.useForm<LoginValues>();
  // Set after a 409 TENANT_REQUIRED: the form then asks for the organisation.
  const [askOrganisation, setAskOrganisation] = useState(false);
  const [tenantInvalid, setTenantInvalid] = useState(false);

  const from = (location.state as { from?: unknown } | null)?.from;

  // The shared Zod schema loads on submit (api/contracts.ts), inside the mutation so the button
  // shows its spinner and cannot be double-tapped while it loads.
  const signIn = useMutation({
    mutationFn: async (values: LoginValues) => {
      const { LoginRequestSchema } = await loadContracts();
      // The typed organisation when the field is shown, else the one this device remembers.
      const tenantSlug = (
        askOrganisation ? (values.tenantSlug ?? '') : readStored(TENANT_KEY)
      ).trim();
      const parsed = LoginRequestSchema.safeParse({
        login: values.login,
        password: values.password,
        ...(tenantSlug ? { tenantSlug } : {}),
      });
      if (!parsed.success) {
        // A malformed organisation code is the one mistake worth pointing at its field.
        if (parsed.error.issues.some((i) => i.path[0] === 'tenantSlug')) setTenantInvalid(true);
        throw new ApiRequestError(400, 'VALIDATION_FAILED', 'Invalid input');
      }
      return login(parsed.data);
    },
    onSuccess: (next, values) => {
      // Remember an organisation the user had to type, for the next sign-in on this device.
      const tenantSlug = askOrganisation ? values.tenantSlug?.trim().toLowerCase() : undefined;
      if (tenantSlug) store(TENANT_KEY, tenantSlug);
      void navigate(targetAfterLogin(next, from), { replace: true });
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'TENANT_REQUIRED') {
        // The sign-in exists in several organisations: ask for the organisation (field autofocuses).
        form.setFieldValue('tenantSlug', readStored(TENANT_KEY));
        setAskOrganisation(true);
        setTenantInvalid(true);
      }
      // Growing delay after wrong passwords (ADR-047): say how long to wait.
      const wait = loginDelaySeconds(error);
      if (wait !== null) {
        setFormError(
          wait >= 90
            ? t('error.LOGIN_DELAYED.minutes', { n: Math.ceil(wait / 60) })
            : t('error.LOGIN_DELAYED', { n: wait }),
        );
        return;
      }
      setFormError(t(errorLabelKey(error, 'login')));
    },
  });

  // Already logged in (or just restored by the silent refresh): go straight to the home area.
  if (status === 'authenticated' && user && !signIn.isPending) {
    return <Navigate to={targetAfterLogin(user, from)} replace />;
  }

  const submit = (values: LoginValues) => {
    setFormError(null);
    setTenantInvalid(false);
    signIn.mutate(values);
  };

  const loginForm = (
    <Form<LoginValues>
      form={form}
      layout="vertical"
      size="large"
      requiredMark={false}
      onFinish={submit}
      onValuesChange={() => {
        setFormError(null);
        setTenantInvalid(false);
      }}
      disabled={signIn.isPending}
    >
      <Form.Item
        name="login"
        label={t('login.id')}
        rules={[{ required: true, whitespace: true, message: t('login.validation.id') }]}
      >
        <Input
          prefix={<UserOutlined style={PREFIX_GAP} />}
          type="text"
          inputMode="email"
          autoComplete="username"
          autoFocus={!askOrganisation}
          placeholder={t('login.id.placeholder')}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </Form.Item>
      <Form.Item
        name="password"
        label={t('login.password')}
        rules={[{ required: true, message: t('login.validation.password') }]}
      >
        <Input.Password
          prefix={<LockOutlined style={PREFIX_GAP} />}
          autoComplete="current-password"
        />
      </Form.Item>
      {askOrganisation && (
        <Form.Item
          name="tenantSlug"
          label={t('login.tenant')}
          extra={t('login.tenant.help')}
          validateStatus={tenantInvalid ? 'error' : undefined}
        >
          <Input
            prefix={<BankOutlined style={PREFIX_GAP} />}
            autoComplete="organization"
            autoCapitalize="none"
            autoCorrect="off"
            autoFocus
          />
        </Form.Item>
      )}
      <Button type="primary" htmlType="submit" size="large" block loading={signIn.isPending}>
        {t('login.submit')}
      </Button>
    </Form>
  );

  const brandTitle = (
    <Flex align="center" gap={isCompact ? 12 : 16}>
      <img
        src="/brand/vedra-mark.svg"
        alt=""
        width={isCompact ? 44 : 64}
        height={isCompact ? 33 : 48}
        style={{ flex: 'none' }}
      />
      <div>
        <Typography.Title
          level={1}
          style={{
            color: '#f1f5f9',
            margin: 0,
            fontSize: isCompact ? 26 : 40,
            lineHeight: 1.1,
            fontWeight: 800,
            letterSpacing: '-0.02em',
          }}
        >
          {branding.appName}
        </Typography.Title>
        <Typography.Text style={{ color: BRAND_CYAN, fontSize: isCompact ? 14 : 18 }}>
          {t('app.tagline')}
        </Typography.Text>
      </div>
    </Flex>
  );

  const madeBy = (
    <Flex align="center" gap={10} style={{ color: '#94a3b8', fontSize: 13 }}>
      <span>{t('login.productOf')}</span>
      <img
        src="/brand/vedra-logo-horizontal-on-dark.svg"
        alt={branding.companyName}
        height={22}
        width={99}
      />
    </Flex>
  );

  const card = (
    <Card
      style={{ width: '100%', maxWidth: 440, boxShadow: '0 24px 60px rgba(2, 8, 23, 0.45)' }}
      styles={{ body: { padding: isCompact ? 20 : 32 } }}
    >
      <Flex justify="space-between" align="center">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('login.title')}
          </Typography.Title>
          <Typography.Text type="secondary">{t('login.subtitle')}</Typography.Text>
        </div>
        <PreferencesButton />
      </Flex>

      <div style={{ marginTop: 20 }}>{loginForm}</div>

      {formError && (
        <Alert type="error" showIcon role="alert" title={formError} style={{ marginTop: 16 }} />
      )}
    </Card>
  );

  return (
    <div style={PAGE_STYLE}>
      <Flex
        vertical={isCompact}
        align="center"
        justify="center"
        gap={isCompact ? 20 : 64}
        style={{
          minHeight: '100dvh',
          maxWidth: 1080,
          margin: '0 auto',
          padding: isCompact ? '24px 16px' : '48px 32px',
        }}
      >
        {/* Brand side: always on the dark navy of the Vedra Tech logo, in light and dark theme. */}
        <Flex
          vertical
          gap={isCompact ? 0 : 32}
          style={{ flex: isCompact ? 'none' : 1, width: '100%' }}
        >
          {brandTitle}
          {!isCompact && (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 14 }}>
              {FEATURE_KEYS.map((key) => (
                <li
                  key={key}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    color: '#cbd5e1',
                    fontSize: 16,
                  }}
                >
                  <CheckCircleFilled style={{ color: BRAND_CYAN, fontSize: 18 }} />
                  {t(key)}
                </li>
              ))}
            </ul>
          )}
          {!isCompact && madeBy}
        </Flex>

        <Flex
          vertical
          align="center"
          gap={16}
          style={{ flex: isCompact ? 'none' : '0 0 440px', width: '100%' }}
        >
          {card}
          {mockHint && <Alert type="info" showIcon style={{ maxWidth: 440 }} title={mockHint} />}
          <InstallButton />
          {isCompact && madeBy}
        </Flex>
      </Flex>
    </div>
  );
}
