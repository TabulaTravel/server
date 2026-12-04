import { Request, Response, NextFunction } from 'express';

/**
 * Подробности ошибки (тексты Firestore, Redis) пишем в лог, наружу — общий текст.
 * Исключения: ошибки разбора запроса с expose (битый JSON, слишком большое тело) — их текст безопасен;
 * админу (роль из токена) отдаём текст как есть: админка показывает его при сбое.
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: NextFunction,
) {
  console.error('[Error]', req.method, req.originalUrl, err);
  if (res.headersSent) return;

  const e = err as { status?: number; statusCode?: number; expose?: boolean; message?: string } | null;
  const raw = e?.status ?? e?.statusCode;
  const status = typeof raw === 'number' && raw >= 400 && raw < 600 ? raw : 500;

  let message = status < 500 ? 'Bad request' : 'Internal server error';
  if (e?.message && (e.expose === true || req.user?.role === 'admin')) message = e.message;

  res.status(status).json({ error: message });
}
