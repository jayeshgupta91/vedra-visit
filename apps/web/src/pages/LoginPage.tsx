/**
 * @file pages/LoginPage.tsx
 * @module web/pages
 *
 * The login screen for every role (SYSTEM_DESIGN §9), in the Vedra Tech brand: a dark navy page
 * with the Vedra mark, product name, tagline and selling points on the left and the login card on
 * the right (stacked on phones and small tablets, < 992 px). The logos are in public/brand/,
 * copied from the Vedra Tech brand kit. The card has two tabs.
 *   - "Staff login": email + password (admins, auditors, security admins, guards with a password);
 *   - "Employee PIN": organisation code (remembered on this device), employee code and a PIN
 *     field that opens the device's own number keyboard (hosts and guards on shared devices).
 * Errors come from the contract error code and are shown in plain language (INVALID_CREDENTIALS,
 * ACCOUNT_LOCKED, RATE_LIMITED, network). When the API answers 409 ACCOUNT_AMBIGUOUS (the same email
 * exists in several organisations, ADR-015) the Staff tab shows an "Organisation code" field,
 * pre-filled from the remembered organisation, and sends it as `tenantSlug`. The last used tab is remembered, so a tablet opens on
 * the right one. After login the user lands in the area of their role (auth/roles.ts), or back
 * on the page they wanted when it is in the same area.
 *
 * Permission: none (public). Config: `useConfig().pinMinLength/pinMaxLength` for the PIN field.
 */
import { type CSSProperties, useState } from 'react';
import { Alert, Button, Card, Flex, Form, Input, Tabs, Typography } from 'antd';
import { CheckCircleFilled, LockOutlined, MailOutlined, UserOutlined } from '@ant-design/icons';
import { useMutation } from '@tanstack/react-query';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { AuthUser } from '@entrygate/shared';
import { loadContracts } from '@/api/contracts';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useMockHint } from '@/api/mockHint';
import { useAuth } from '@/auth/authContext';
import { landingPathFor } from '@/auth/roles';
import { InstallButton } from '@/components/InstallButton';
import { PreferencesButton } from '@/components/PreferencesPanel';
import { useConfig } from '@/config/appConfig';
import { useLabels } from '@/i18n/labels';
import { useIsCompact } from '@/lib/useMediaQuery';
import { useBranding } from '@/theme/branding';

type LoginTab = 'staff' | 'pin';

/** Values of the Staff form; `tenantSlug` only exists after a 409 ACCOUNT_AMBIGUOUS. */
interface StaffValues {
  email: string;
  password: string;
  tenantSlug?: string;
}

const TAB_KEY = 'eg.loginTab';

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
const TENANT_KEY = 'eg.tenant';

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
  const landing = landingPathFor(user);
  return typeof from === 'string' && from.startsWith(landing) ? from : landing;
}

/** The login page (public route `/login`, lazy-loaded). */
export default function LoginPage() {
  const { status, user, login, pinLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const t = useLabels();
  const branding = useBranding();
  const { pinMinLength, pinMaxLength } = useConfig();
  const mockHint = useMockHint();
  const isCompact = useIsCompact();

  const [tab, setTab] = useState<LoginTab>(() => (readStored(TAB_KEY) === 'pin' ? 'pin' : 'staff'));
  const [tenant, setTenant] = useState(() => readStored(TENANT_KEY));
  const [editingTenant, setEditingTenant] = useState(() => readStored(TENANT_KEY) === '');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  // Set after a 409 ACCOUNT_AMBIGUOUS: the Staff tab then asks for the organisation code.
  const [askOrganisation, setAskOrganisation] = useState(false);
  const [staffForm] = Form.useForm<StaffValues>();

  const from = (location.state as { from?: unknown } | null)?.from;

  // The shared Zod schemas load on submit (api/contracts.ts), inside the mutation so the button
  // shows its spinner and cannot be double-tapped while they load.
  const staffLogin = useMutation({
    mutationFn: async (values: StaffValues) => {
      const { LoginRequestSchema } = await loadContracts();
      const tenantSlug = values.tenantSlug?.trim();
      const parsed = LoginRequestSchema.safeParse({
        email: values.email,
        password: values.password,
        ...(tenantSlug ? { tenantSlug } : {}),
      });
      if (!parsed.success) throw new ApiRequestError(400, 'VALIDATION_FAILED', 'Invalid input');
      return login(parsed.data);
    },
    onSuccess: (next, values) => {
      // Remember the organisation that disambiguated the email for the PIN tab and next time.
      const tenantSlug = values.tenantSlug?.trim().toLowerCase();
      if (tenantSlug) store(TENANT_KEY, tenantSlug);
      void navigate(targetAfterLogin(next, from), { replace: true });
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'ACCOUNT_AMBIGUOUS') {
        setAskOrganisation(true);
        // Pre-fill from the organisation this device remembers, unless the user already typed one.
        if (!staffForm.getFieldValue('tenantSlug')) {
          staffForm.setFieldValue('tenantSlug', readStored(TENANT_KEY));
        }
      }
      setFormError(t(errorLabelKey(error, 'login')));
    },
  });
  const employeeLogin = useMutation({
    mutationFn: async (values: { tenantSlug: string; employeeCode: string; pin: string }) => {
      const { PinLoginRequestSchema } = await loadContracts();
      const parsed = PinLoginRequestSchema.safeParse(values);
      if (!parsed.success) throw new ApiRequestError(400, 'VALIDATION_FAILED', 'Invalid input');
      return pinLogin(parsed.data);
    },
    onSuccess: (next, body) => {
      store(TENANT_KEY, body.tenantSlug.trim().toLowerCase());
      void navigate(targetAfterLogin(next, from), { replace: true });
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'VALIDATION_FAILED') {
        setEditingTenant(true); // show the field that is most likely wrong
      }
      setPin('');
      setFormError(t(errorLabelKey(error, 'pin')));
    },
  });

  // Already logged in (or just restored by the silent refresh): go straight to the home area.
  if (status === 'authenticated' && user && !staffLogin.isPending && !employeeLogin.isPending) {
    return <Navigate to={targetAfterLogin(user, from)} replace />;
  }

  const submitStaff = (values: StaffValues) => {
    setFormError(null);
    staffLogin.mutate(values);
  };

  const submitPin = () => {
    setFormError(null);
    employeeLogin.mutate({ tenantSlug: tenant, employeeCode: code, pin });
  };

  const staffTab = (
    <Form<StaffValues>
      form={staffForm}
      layout="vertical"
      size="large"
      requiredMark={false}
      onFinish={submitStaff}
      onValuesChange={() => setFormError(null)}
      disabled={staffLogin.isPending}
    >
      <Form.Item
        name="email"
        label={t('login.email')}
        rules={[{ required: true, type: 'email', message: t('login.validation.email') }]}
      >
        <Input
          prefix={<MailOutlined />}
          type="email"
          inputMode="email"
          autoComplete="username"
          placeholder={t('login.email.placeholder')}
          autoCapitalize="none"
          autoCorrect="off"
          autoFocus={tab === 'staff'}
        />
      </Form.Item>
      <Form.Item
        name="password"
        label={t('login.password')}
        rules={[{ required: true, message: t('login.validation.password') }]}
      >
        <Input.Password prefix={<LockOutlined />} autoComplete="current-password" />
      </Form.Item>
      {askOrganisation && (
        <Form.Item
          name="tenantSlug"
          label={t('login.tenant')}
          extra={t('login.tenant.help')}
          rules={[{ required: true, whitespace: true, message: t('login.validation.tenant') }]}
        >
          <Input autoComplete="organization" autoCapitalize="none" autoCorrect="off" autoFocus />
        </Form.Item>
      )}
      <Button type="primary" htmlType="submit" size="large" block loading={staffLogin.isPending}>
        {t('login.submit')}
      </Button>
    </Form>
  );

  const pinTab = (
    <Flex vertical gap={16}>
      {editingTenant ? (
        <div>
          <label htmlFor="eg-tenant">
            <Typography.Text strong>{t('login.tenant')}</Typography.Text>
          </label>
          <Input
            id="eg-tenant"
            size="large"
            value={tenant}
            onChange={(e) => {
              setTenant(e.target.value);
              setFormError(null);
            }}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="organization"
            style={{ marginTop: 6 }}
          />
          <Typography.Text type="secondary">{t('login.tenant.help')}</Typography.Text>
        </div>
      ) : (
        <Flex align="center" justify="space-between" gap={8}>
          <Typography.Text strong>
            {t('login.tenant')}: {tenant}
          </Typography.Text>
          <Button type="link" size="large" onClick={() => setEditingTenant(true)}>
            {t('login.changeOrganisation')}
          </Button>
        </Flex>
      )}

      <div>
        <label htmlFor="eg-code">
          <Typography.Text strong>{t('login.employeeCode')}</Typography.Text>
        </label>
        <Input
          id="eg-code"
          size="large"
          prefix={<UserOutlined />}
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            setFormError(null);
          }}
          placeholder={t('login.employeeCode.placeholder')}
          autoCapitalize="characters"
          autoCorrect="off"
          autoComplete="off"
          style={{ marginTop: 6 }}
        />
      </div>

      {/*
        A plain PIN field instead of an on-screen keypad: on phones the keypad and the system
        keyboard (opened by the employee-code field) overlapped. `inputMode="numeric"` brings up
        the phone's own number pad, which is familiar and never covers the form.
      */}
      <div>
        <label htmlFor="eg-pin">
          <Typography.Text strong>{t('login.pin')}</Typography.Text>
        </label>
        <Input.Password
          id="eg-pin"
          size="large"
          prefix={<LockOutlined />}
          value={pin}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, '').slice(0, pinMaxLength));
            setFormError(null);
          }}
          onPressEnter={() => {
            if (code && pin.length >= pinMinLength) submitPin();
          }}
          placeholder={t('login.pin.enter')}
          inputMode="numeric"
          pattern="[0-9]*"
          enterKeyHint="go"
          autoComplete="current-password"
          maxLength={pinMaxLength}
          style={{ marginTop: 6 }}
        />
      </div>

      <Button
        type="primary"
        size="large"
        block
        loading={employeeLogin.isPending}
        disabled={!code || pin.length < pinMinLength}
        onClick={submitPin}
      >
        {t('login.pin.submit')}
      </Button>
    </Flex>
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

      <Tabs
        centered
        size="large"
        activeKey={tab}
        onChange={(key) => {
          setTab(key as LoginTab);
          store(TAB_KEY, key);
          setFormError(null);
        }}
        items={[
          { key: 'staff', label: t('login.tab.staff'), children: staffTab },
          { key: 'pin', label: t('login.tab.pin'), children: pinTab },
        ]}
      />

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
