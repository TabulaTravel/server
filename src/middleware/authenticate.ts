import { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../config/firebase';
import { sql } from '../db/client';

// Firebase проверяет только вход (токен). Кто админ и не забанен ли — из базы (users, user_roles)

export interface AuthUser {
  uid: string;
  /** users.id; null — профиля ещё нет (до POST /api/users/register) */
  id: string | null;
  email: string | undefined;
  emailVerified: boolean;
  role: 'admin' | 'user';
}

// Расширяем тип Request чтобы хранить user
declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

interface Account {
  id: string;
  status: 'active' | 'banned';
  admin: boolean;
}

/**
 * Профиль по uid держим в памяти недолго: роль и бан доходят до сервера не позже чем через ACCOUNT_TTL_MS.
 * «Профиля нет» не запоминаем: сразу после register следующий запрос должен его увидеть
 */
const ACCOUNT_TTL_MS = 30_000;
const accounts = new Map<string, { account: Account; at: number }>();

/** Сбросить запомненный профиль: после регистрации, бана, смены роли в этом процессе */
export function forgetAccount(uid: string) {
  accounts.delete(uid);
}

async function loadAccount(uid: string, email: string | undefined, emailVerified: boolean): Promise<Account | null> {
  const hit = accounts.get(uid);
  if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.account;

  const [row] = await sql<(Account & { email: string | null; email_verified: boolean; seen_recently: boolean })[]>`
    select u.id, u.status, u.email, u.email_verified,
      exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'admin') admin,
      coalesce(u.last_seen_at > now() - interval '1 hour', false) seen_recently
    from users u where u.firebase_uid = ${uid} and u.status <> 'deleted'`;
  if (!row) {
    accounts.delete(uid);
    return null;
  }
  // Почта и подтверждение — только из токена; время входа — не чаще раза в час. Ответ не ждёт этой записи
  if (row.email !== (email ?? null) || row.email_verified !== emailVerified || !row.seen_recently) {
    sql`update users set email = ${email ?? null}, email_verified = ${emailVerified}, last_seen_at = now() where id = ${row.id}`
      .catch((err) => console.error('[auth] last_seen_at', err));
  }
  const account: Account = { id: row.id, status: row.status, admin: row.admin };
  accounts.set(uid, { account, at: Date.now() });
  return account;
}

type Decoded = Awaited<ReturnType<typeof adminAuth.verifyIdToken>>;

async function userOf(decoded: Decoded): Promise<{ user: AuthUser; banned: boolean }> {
  const account = await loadAccount(decoded.uid, decoded.email, decoded.email_verified === true);
  return {
    user: {
      uid: decoded.uid, id: account?.id ?? null, email: decoded.email,
      emailVerified: decoded.email_verified === true, role: account?.admin ? 'admin' : 'user',
    },
    banned: account?.status === 'banned',
  };
}

/**
 * Обязательная авторизация — вернёт 401 если токен отсутствует или невалиден,
 * 403 если почта не подтверждена (кроме админов) или пользователь забанен.
 */
export function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  return verifyUser(req, res, next, false);
}

/**
 * Как authenticate, но пускает с неподтверждённой почтой: профиль создаётся до перехода по ссылке из письма.
 */
export function authenticateUnverified(req: Request, res: Response, next: NextFunction): Promise<void> {
  return verifyUser(req, res, next, true);
}

async function verifyUser(
  req: Request,
  res: Response,
  next: NextFunction,
  allowUnverified: boolean,
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }

  let decoded: Decoded;
  try {
    decoded = await adminAuth.verifyIdToken(authHeader.slice(7));
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  try {
    const { user, banned } = await userOf(decoded);
    if (banned) {
      res.status(403).json({ error: 'Account is banned' });
      return;
    }
    if (!allowUnverified && decoded.email_verified !== true && user.role !== 'admin') {
      res.status(403).json({ error: 'Email not verified' });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Только для администраторов — используй ПОСЛЕ authenticate.
 */
export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  next();
}

/**
 * Опциональная авторизация — не возвращает ошибку если токена нет,
 * но добавляет req.user если токен валиден и пользователь не забанен.
 * Используется для эндпоинтов которые доступны всем, но ведут себя
 * по-разному для авторизованных (например: полный список мест для админа)
 */
export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (authHeader?.startsWith('Bearer ')) {
    let decoded: Decoded | null = null;
    try {
      decoded = await adminAuth.verifyIdToken(authHeader.slice(7));
    } catch {
      // токен невалиден — просто игнорируем, req.user останется undefined
    }
    if (decoded) {
      try {
        const { user, banned } = await userOf(decoded);
        if (!banned) req.user = user;
      } catch (err) {
        next(err);
        return;
      }
    }
  }

  next();
}

/** Ошибка с HTTP-статусом и безопасным текстом (errorHandler отдаёт его как есть) */
export class HttpError extends Error {
  readonly expose = true;
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** users.id текущего пользователя; профиля нет (не вызывал register) — 404, как раньше без документа Users */
export function userIdOf(req: Request): string {
  const id = req.user?.id;
  if (!id) throw new HttpError(404, 'User not found');
  return id;
}
