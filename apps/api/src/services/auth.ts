import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";
import type { AuthUser, LoginRequest, RegisterRequest } from "@paperforge/shared";
import { DEV_ACCOUNT_DEFAULTS, type AppEnv } from "../config/env.js";
import { LOCKED_PASSWORD_HASH } from "../infrastructure/database/accounts.js";
import type { openLocalPersistence } from "../infrastructure/database/index.js";

type Repositories = Pick<
  ReturnType<typeof openLocalPersistence>["repositories"],
  "users" | "sessions"
>;
export const sessionSeconds = 7 * 24 * 60 * 60;

const params = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const prefix = `scrypt$${params.N}$${params.r}$${params.p}$`;
function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, params, (err, key) => (err ? reject(err) : resolve(key))),
  );
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return prefix + salt.toString("hex") + "$" + key.toString("hex");
}
export async function verifyPassword(password: string, hash?: string) {
  const parts = hash?.startsWith(prefix) ? hash.slice(prefix.length).split("$") : [];
  const valid =
    parts.length === 2 && /^[a-f0-9]{32}$/.test(parts[0]!) && /^[a-f0-9]{64}$/.test(parts[1]!);
  const actual = await derive(password, valid ? Buffer.from(parts[0]!, "hex") : randomBytes(16));
  return timingSafeEqual(actual, valid ? Buffer.from(parts[1]!, "hex") : Buffer.alloc(32)) && valid;
}
function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function devAccounts(env: AppEnv) {
  if (env.NODE_ENV === "production") throw new Error("Development accounts unavailable.");
  return [
    {
      label: "Educator",
      role: "educator" as const,
      email:
        env.PAPERFORGE_DEV_EDUCATOR_EMAIL ?? DEV_ACCOUNT_DEFAULTS.PAPERFORGE_DEV_EDUCATOR_EMAIL,
      password:
        env.PAPERFORGE_DEV_EDUCATOR_PASSWORD ??
        DEV_ACCOUNT_DEFAULTS.PAPERFORGE_DEV_EDUCATOR_PASSWORD,
    },
    {
      label: "Admin",
      role: "admin" as const,
      email: env.PAPERFORGE_ADMIN_EMAIL ?? DEV_ACCOUNT_DEFAULTS.PAPERFORGE_ADMIN_EMAIL,
      password: env.PAPERFORGE_ADMIN_PASSWORD ?? DEV_ACCOUNT_DEFAULTS.PAPERFORGE_ADMIN_PASSWORD,
    },
  ] as const;
}

export async function seedAccounts(env: AppEnv, { users, sessions }: Repositories) {
  sessions.prune();
  if (env.NODE_ENV === "production") {
    const email = env.PAPERFORGE_ADMIN_EMAIL;
    const password = env.PAPERFORGE_ADMIN_PASSWORD;
    const passwordHash = password ? await hashPassword(password) : undefined;
    const replacements = [];
    const candidates = new Set<string>([
      DEV_ACCOUNT_DEFAULTS.PAPERFORGE_ADMIN_EMAIL,
      DEV_ACCOUNT_DEFAULTS.PAPERFORGE_DEV_EDUCATOR_EMAIL,
    ]);
    if (email) candidates.add(email);
    for (const user of users.list())
      if (user.role === "admin" && !user.disabled) candidates.add(user.email);

    for (const address of candidates) {
      const account = users.byEmail(address);
      if (!account || account.passwordHash === LOCKED_PASSWORD_HASH) continue;
      for (const published of [
        DEV_ACCOUNT_DEFAULTS.PAPERFORGE_ADMIN_PASSWORD,
        DEV_ACCOUNT_DEFAULTS.PAPERFORGE_DEV_EDUCATOR_PASSWORD,
      ]) {
        if (address === email && password === published) continue;
        if (!(await verifyPassword(published, account.passwordHash))) continue;
        replacements.push({
          id: account.user.id,
          previousHash: account.passwordHash,
          passwordHash: (address === email ? passwordHash : undefined) ?? LOCKED_PASSWORD_HASH,
        });
        break;
      }
    }
    return users.seed({ email, passwordHash, reset: false }, undefined, replacements);
  }
  const [educator, admin] = devAccounts(env);
  async function credential({ email, password }: { email: string; password: string }) {
    const account = users.byEmail(email);
    const previous =
      account?.user.role === "educator" && email === admin.email
        ? undefined
        : account?.passwordHash;
    const reuse = previous && (await verifyPassword(password, previous));
    return { email, passwordHash: reuse ? previous : await hashPassword(password) };
  }
  const adminCredential = await credential(admin);
  const educatorCredential = await credential(educator);
  return users.seed(
    {
      ...adminCredential,
      reset: true,
    },
    educatorCredential,
  );
}

export function createAuthService({ users, sessions }: Repositories) {
  function issue(userId: AuthUser["id"], hash: string) {
    const token = randomBytes(32).toString("hex");
    const tokenHash = digest(token);
    sessions.prune();
    if (
      !sessions.create(
        userId,
        hash,
        tokenHash,
        new Date(Date.now() + sessionSeconds * 1000).toISOString(),
      )
    )
      return;
    const user = sessions.get(tokenHash);
    if (user) return { user, token };
  }
  return {
    authenticate(token?: string) {
      if (!token || !/^[0-9a-f]{64}$/.test(token)) return;
      const user = sessions.get(digest(token));
      if (!user) sessions.prune();
      return user;
    },
    async register(input: RegisterRequest) {
      const passwordHash = await hashPassword(input.password);
      const user = users.create({
        email: input.email,
        displayName: input.displayName,
        passwordHash,
        role: "educator",
      });
      return issue(user.id, passwordHash);
    },
    async login({ email, password }: LoginRequest) {
      const record = users.byEmail(email);
      if (!(await verifyPassword(password, record?.passwordHash)) || !record) return;
      if (record.user.disabled) return "disabled" as const;
      return issue(record.user.id, record.passwordHash);
    },
    logout(token?: string) {
      if (token) sessions.delete(digest(token));
    },
  };
}
export type AuthService = ReturnType<typeof createAuthService>;
