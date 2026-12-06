import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { COMPANIONS, TRANSPORTS } from '../db/schema/recommendations';
import { LOCALES } from '../types';

/**
 * Проверка входа на пользовательских роутах записи. Лишние поля тела отбрасываются (z.object их срезает),
 * неверные — 400 с перечнем полей. Тексты ошибок zod не содержат внутренностей сервера.
 */

/** id мест в Firestore: автоматические id и id из пайплайна. Без '/', который адресует подколлекции. */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'invalid id');

const httpUrl = z.string().max(2048).refine((s) => s === '' || /^https?:\/\//i.test(s), 'must be an http(s) URL');

const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);

export const profileSchema = z.object({
  name: z.string().trim().max(100).nullable().optional(),
  surname: z.string().trim().max(100).nullable().optional(),
  profilePicture: httpUrl.nullable().optional(),
  // форма профиля шлёт '' для незаданных — это «не менять»
  language: z.preprocess(emptyToUndefined, z.enum(LOCALES).optional()),
  colorTheme: z.preprocess(emptyToUndefined, z.enum(['light', 'dark']).optional()),
});

export const ratingSchema = z.object({
  placeId: idSchema,
  rating: z.number().finite().min(1).max(10),
});

const localizedText = z.record(z.string().max(16), z.string().max(20_000));

export const collectionSchema = z.object({
  title: localizedText,
  shortDescription: localizedText,
  longDescription: localizedText,
  coverPhoto: httpUrl,
  collectionPhotos: z.array(httpUrl).max(50).optional(),
  placeIds: z.array(idSchema).max(500).optional(),
  isPublic: z.boolean().optional(),
});

/** Ответы онбординга (docs/recommendations.md, раздел 2). Ключи тегов проверяет сервис по справочнику */
const tagKey = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid tag');
export const interestsSchema = z.object({
  categories: z.array(tagKey).max(50).optional(),
  companions: z.array(z.enum(COMPANIONS)).max(COMPANIONS.length).optional(),
  religions: z.array(tagKey).max(50).optional(),
  transport: z.enum(TRANSPORTS).nullable().optional(),
});

function fail(res: Response, error: z.ZodError, root = 'body') {
  const fields = error.issues.map((i) => `${i.path.join('.') || root}: ${i.message}`);
  res.status(400).json({ error: 'Invalid request', fields });
}

/** Тело запроса по схеме; в req.body остаётся только разобранное. */
export function validateBody(schema: z.ZodType) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return fail(res, parsed.error);
    req.body = parsed.data;
    next();
  };
}

/** Параметр пути — id места или коллекции. */
export function validateIdParam(name: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = idSchema.safeParse(req.params[name]);
    if (!parsed.success) return fail(res, parsed.error, name);
    next();
  };
}
