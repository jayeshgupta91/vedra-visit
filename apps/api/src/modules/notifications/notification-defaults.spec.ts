/**
 * @file notification-defaults.spec.ts
 * @module notifications
 *
 * Keeps the default notification rules/templates and the data migration that installs them for
 * live tenants in sync (ADR-034): the migration SQL must be exactly what
 * notificationDefaultsSql() generates from the module the seed uses. Also guards the privacy
 * rule: default texts use only the whitelisted placeholders.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NOTIFICATION_RULES,
  DEFAULT_TEMPLATE_TEXTS,
  notificationDefaultsSql,
} from './notification-defaults.js';

/** The migration generated from this module (a later default change needs a NEW migration). */
const MIGRATION = new URL(
  '../../../prisma/migrations/20261218170000_notification_defaults/migration.sql',
  import.meta.url,
);

describe('notification defaults', () => {
  it('the defaults migration is generated from the shared module (no drift)', () => {
    // Git may check the file out with CRLF on Windows.
    const sql = readFileSync(MIGRATION, 'utf8').replaceAll('\r\n', '\n');
    expect(sql).toContain(notificationDefaultsSql());
  });

  it('never overwrites: skips tenants with rows and ignores key conflicts', () => {
    const sql = notificationDefaultsSql();
    expect(sql.match(/WHERE NOT EXISTS/g)).toHaveLength(2);
    expect(sql.match(/DO NOTHING;/g)).toHaveLength(2);
    expect(sql).not.toMatch(/DO UPDATE|DELETE|TRUNCATE/);
  });

  it('texts use only placeholders without personal data', () => {
    const allowed = new Set(['visitorType', 'gate', 'site', 'badgeNo', 'decision', 'minutes']);
    for (const byLocale of Object.values(DEFAULT_TEMPLATE_TEXTS)) {
      for (const { title, body } of Object.values(byLocale)) {
        for (const [, name] of `${title} ${body}`.matchAll(/\{\{(\w+)\}\}/g)) expect(allowed).toContain(name);
      }
    }
    expect(DEFAULT_NOTIFICATION_RULES.length).toBeGreaterThan(0);
  });
});
