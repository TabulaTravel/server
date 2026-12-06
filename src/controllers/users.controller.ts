import { Request, Response, NextFunction } from 'express';
import * as usersService from '../services/users.service';
import * as interestsService from '../services/interests.service';
import { userIdOf } from '../middleware/authenticate';


/**
 * POST /api/users/register
 * Создаёт профиль пользователя если не существует (upsert).
 * Вызывается сразу после регистрации/первого входа через Firebase Auth.
 * Требует валидного Bearer токена.
 */
export async function register(req: Request, res: Response, next: NextFunction) {
  try {
    const uid = req.user!.uid;
    const { name, surname, profilePicture, language, colorTheme } = req.body ?? {};

    const user = await usersService.createUserIfNotExists({
      userID: uid,
      name: name ?? null,
      surname: surname ?? null,
      email: req.user!.email ?? '', // только из токена: в теле можно прислать чужую почту
      emailVerified: req.user!.emailVerified,
      profilePicture: profilePicture ?? null,
      language,
      colorTheme,
    });

    res.status(200).json({ data: user });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/users/me
 * Возвращает профиль текущего пользователя.
 */
export async function getMe(req: Request, res: Response, next: NextFunction) {
  try {
    const uid = req.user!.uid;
    const user = await usersService.getUserById(uid);

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.json({ data: user });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/users/me
 * Обновляет разрешённые поля профиля (name, surname, profilePicture, language, colorTheme).
 */
export async function updateMe(req: Request, res: Response, next: NextFunction) {
  try {
    const uid = req.user!.uid;
    const { name, surname, profilePicture, language, colorTheme } = req.body ?? {};

    const updated = await usersService.updateUser(uid, {
      name,
      surname,
      profilePicture,
      language,
      colorTheme,
    });

    if (!updated) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/users/me/interests
 * { interests | null, onboarding: { needed, ratingCount, minRatings, ratingsNeeded }, options: { categories, religions } }.
 * interests = null — вопросы 1–4 не проходил; onboarding.needed — показывать онбординг на странице рекомендаций.
 */
export async function getInterests(req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: await interestsService.getInterests(userIdOf(req)) });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/users/me/interests — { categories?, companions?, religions?, transport? }; не присланное — пусто
 * («пропустил»). Ответ — как у GET.
 */
export async function putInterests(req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: await interestsService.saveInterests(userIdOf(req), req.body) });
  } catch (err) {
    next(err);
  }
}
