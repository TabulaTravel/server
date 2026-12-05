// Профиль пользователя из Postgres в прежнем формате User. Роль — из user_roles, премиум — действующая подписка,
// wishlist — избранное (favorites). Почта только из токена (её пишет authenticate при входе)
import type { Locale } from '../types';
import { sql } from '../db/client';
import { forgetAccount } from '../middleware/authenticate';
import { User } from '../types';

export interface CreateUserData {
  userID: string;
  name: string | null;
  surname: string | null;
  email: string;
  emailVerified: boolean;
  profilePicture: string | null;
  language?: Locale;
  colorTheme?: 'light' | 'dark';
}

export interface UpdateUserData {
  name?: string | null;
  surname?: string | null;
  profilePicture?: string | null;
  language?: Locale;
  colorTheme?: 'light' | 'dark';
}

interface UserRow {
  firebase_uid: string; first_name: string | null; last_name: string | null; email: string | null;
  avatar_url: string | null; locale: Locale; color_theme: 'light' | 'dark'; created_at: string;
  admin: boolean; premium: boolean; wishlist: string[];
}

const toUser = (r: UserRow): User => ({
  userID: r.firebase_uid,
  name: r.first_name,
  surname: r.last_name,
  email: r.email ?? '',
  premiumStatus: r.premium,
  profilePicture: r.avatar_url,
  joinDate: r.created_at,
  plans: [],
  wishlist: r.wishlist,
  role: r.admin ? 'admin' : 'user',
  language: r.locale,
  colorTheme: r.color_theme,
});

/** Профиль по Firebase uid; удалённые не находятся */
export async function getUserById(uid: string): Promise<User | null> {
  const [row] = await sql<UserRow[]>`
    select u.firebase_uid, u.first_name, u.last_name, u.email, u.avatar_url, u.locale, u.color_theme,
      to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') created_at,
      exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'admin') admin,
      exists (select 1 from subscriptions s where s.user_id = u.id
        and s.starts_at <= now() and now() < coalesce(s.ends_at, 'infinity')) premium,
      array(select f.place_id from favorites f where f.user_id = u.id order by f.created_at) wishlist
    from users u where u.firebase_uid = ${uid} and u.status <> 'deleted'`;
  return row ? toUser(row) : null;
}

/**
 * Создаёт профиль, если его нет; существующий не перезаписывает (как раньше).
 * Бан не обходится повторной регистрацией: строка с этим uid уже есть
 */
export async function createUserIfNotExists(data: CreateUserData): Promise<User> {
  await sql`
    insert into users ${sql({
      firebase_uid: data.userID,
      email: data.email || null,
      email_verified: data.emailVerified,
      first_name: data.name,
      last_name: data.surname,
      avatar_url: data.profilePicture,
      locale: data.language ?? 'en',
      color_theme: data.colorTheme ?? 'light',
      last_seen_at: new Date().toISOString(), // строкой: drizzle отключает сериализацию Date в общем клиенте
    })}
    on conflict (firebase_uid) do nothing`;
  forgetAccount(data.userID);
  return (await getUserById(data.userID))!;
}

/** Обновить разрешённые поля профиля; null — профиля нет */
export async function updateUser(uid: string, data: UpdateUserData): Promise<User | null> {
  const columns: Record<string, unknown> = {};
  // undefined — поле не прислали
  if (data.name !== undefined) columns.first_name = data.name;
  if (data.surname !== undefined) columns.last_name = data.surname;
  if (data.profilePicture !== undefined) columns.avatar_url = data.profilePicture;
  if (data.language !== undefined) columns.locale = data.language;
  if (data.colorTheme !== undefined) columns.color_theme = data.colorTheme;
  if (Object.keys(columns).length) {
    await sql`update users set ${sql(columns)} where firebase_uid = ${uid} and status <> 'deleted'`;
  }
  return getUserById(uid);
}
