import "dotenv/config";

const nodeEnv = process.env.NODE_ENV || "development";
const rawOrigins = (process.env.APP_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const appOrigin = rawOrigins[0] || "http://localhost:5173";

const TAILSCALE_ORIGIN_RE =
  /^https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|\[fd7a:115c:a1e0:[0-9a-f:]+\])(:\d+)?$/i;

export function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (rawOrigins.includes(origin)) return true;
  if (TAILSCALE_ORIGIN_RE.test(origin)) return true;
  if (
    nodeEnv !== "production" &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  ) {
    return true;
  }
  return false;
}

export const env = {
  nodeEnv,
  isProd: nodeEnv === "production",
  port: Number(process.env.PORT || 3000),
  appOrigin,
  frontendOrigin: appOrigin,
  cookieSecure:
    process.env.COOKIE_SECURE !== undefined
      ? String(process.env.COOKIE_SECURE) === "true"
      : appOrigin.startsWith("https://"),
  databaseUrl: process.env.DATABASE_URL,
  sessionSecret: process.env.SESSION_SECRET || "dev-change-me-session-secret",
  vmKeyEncryptionSecret:
    process.env.VM_KEY_ENCRYPTION_SECRET ||
    process.env.SESSION_SECRET ||
    "dev-vm-key-vault-secret-change-me",
  oneXmlrpcUrl:
    process.env.OPENNEBULA_XMLRPC_URL || "http://127.0.0.1:2633/RPC2",
  oneServerUser: process.env.OPENNEBULA_SERVER_AUTH_USER || "portal_server",
  oneServerSecret: process.env.OPENNEBULA_SERVER_AUTH_SECRET || "",
  oneDefaultGroupId: Number(process.env.OPENNEBULA_DEFAULT_GROUP_ID || 1),
  oneDefaultVnetId: Number(process.env.OPENNEBULA_DEFAULT_VNET_ID || 0),
  oneUiUrl: process.env.OPENNEBULA_UI_URL || "http://localhost:2616",
  smtpHost: process.env.SMTP_HOST || "smtp.gmail.com",
  smtpPort: Number(process.env.SMTP_PORT || 465),
  smtpSecure: String(process.env.SMTP_SECURE || "true") === "true",
  smtpUser: process.env.SMTP_USER || "",
  smtpPassword: process.env.SMTP_PASSWORD || "",
  smtpFrom:
    process.env.SMTP_FROM || process.env.SMTP_USER || "noreply@iaas.local",
  emailCodeTtlMinutes: Number(process.env.EMAIL_CODE_TTL_MINUTES || 10),
  emailCodeResendSeconds: Number(process.env.EMAIL_CODE_RESEND_SECONDS || 60),
  emailCodeMaxAttempts: Number(process.env.EMAIL_CODE_MAX_ATTEMPTS || 5),
  quotaUserCpuRatio: Number(process.env.QUOTA_USER_CPU_RATIO || 0.5),
  quotaUserMemoryRatio: Number(process.env.QUOTA_USER_MEMORY_RATIO || 0.5),
  quotaUserDiskRatio: Number(process.env.QUOTA_USER_DISK_RATIO || 0.3),
  quotaMinVmMemoryMb: Number(process.env.QUOTA_MIN_VM_MEMORY_MB || 512),
  quotaMinVmCpu: Number(process.env.QUOTA_MIN_VM_CPU || 0.5),
};
