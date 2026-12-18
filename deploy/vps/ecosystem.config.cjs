/**
 * @file deploy/vps/ecosystem.config.cjs
 *
 * PM2 process list for Entry Gate on the shared VPS (1 vCPU, 2 GB RAM, also runs cozyinvites).
 * Runs under its own Linux user `entrygate` with its own PM2 daemon (systemd unit pm2-entrygate),
 * so cozyinvites' `pm2 stop all` / restarts never touch it, and vice versa.
 *
 * Secrets come from /srv/entrygate/shared/api.env via Node's --env-file (real env vars win over
 * the API's own .env loader, which finds no .env in production anyway).
 * Fork mode, ONE instance: the API keeps in-process state that must not be duplicated (audit
 * access-log batching, the in-memory rate limiter and the scheduler poller, ADR-034).
 */
const ROOT = '/srv/entrygate';

module.exports = {
  apps: [
    {
      name: 'entrygate-api',
      cwd: `${ROOT}/current/apps/api`,
      script: 'dist/main.js',
      // 256 MB heap cap + PM2 restart at 300 MB: keeps us a good neighbour on the 2 GB box
      // (SYSTEM_DESIGN §12). sharp's native memory on photo uploads is outside the JS heap.
      node_args: `--env-file=${ROOT}/shared/api.env --max-old-space-size=256 --enable-source-maps`,
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '300M',
      // Graceful stop needs time: the scheduler finishes its running tick and the notification
      // sender its batch before exit (PM2's 1.6 s default would SIGKILL them mid-transaction).
      kill_timeout: 15000,
      time: true,
    },
  ],
};
