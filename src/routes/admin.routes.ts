import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, requireAdmin } from '../middleware/authenticate';
import {
  getModerationCandidates,
  moveCandidate,
  publishCandidate,
  PublishError,
  MODERATION_MOVES,
  MODERATION_PAGE_MAX,
  MODERATION_STATUSES,
  ModerationStatus,
} from '../services/candidates.service';

const router = Router();

/**
 * POST /api/admin/cache/clear — кэшей больше нет: всё читается из Postgres.
 * Оставлен, пока админка его вызывает; отвечает в прежнем формате, ничего не удаляя
 */
router.post('/cache/clear', authenticate, requireAdmin, (req: Request, res: Response) => {
  const keys: string[] = Array.isArray(req.body?.keys) ? req.body.keys.map(String) : [];
  res.json({ success: true, deleted: Object.fromEntries(keys.map((k) => [k, 0])) });
});

/**
 * GET /api/admin/moderation?status=moderation&limit=20&after=<id>
 * Страница мест из placeCandidates: status=moderation — на модерации, status=ready_for_translation — одобрены
 * и ждут перевода, status=translated — финальная проверка.
 * Ответ: { data, total, nextCursor }. Следующая страница: after=nextCursor.
 */
router.get(
  '/moderation',
  authenticate,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(Math.max(parseInt(String(req.query.limit), 10) || 20, 1), MODERATION_PAGE_MAX);
      const after = typeof req.query.after === 'string' && req.query.after ? req.query.after : undefined;
      const status = (req.query.status ?? 'moderation') as ModerationStatus;
      if (!MODERATION_STATUSES.includes(status)) {
        res.status(400).json({ success: false, error: `Неизвестный статус ${status}` });
        return;
      }
      res.json({ success: true, ...(await getModerationCandidates(status, limit, after)) });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/admin/moderation/:id/status
 * Body: { to: string }  — новый статус кандидата, см. MODERATION_MOVES.
 */
router.post(
  '/moderation/:id/status',
  authenticate,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { to } = req.body;
      if (!Object.prototype.hasOwnProperty.call(MODERATION_MOVES, to)) {
        res.status(400).json({ success: false, error: `Неизвестный статус ${to}` });
        return;
      }
      if (!(await moveCandidate(String(req.params.id), to))) {
        res.status(409).json({ success: false, error: 'Статус места уже изменился' });
        return;
      }
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/admin/moderation/:id/publish
 * Body: { collections: string[] } — коллекции из предложенных, которые админ подтвердил.
 * Место с готовым переводом становится документом places с тем же id.
 */
router.post(
  '/moderation/:id/publish',
  authenticate,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const collections = Array.isArray(req.body?.collections) ? req.body.collections.map(String) : [];
      res.json({ success: true, data: await publishCandidate(String(req.params.id), collections) });
    } catch (error) {
      if (error instanceof PublishError) {
        res.status(error.status).json({ success: false, error: error.message });
        return;
      }
      next(error);
    }
  }
);

export default router;
