import { Router } from 'express';
import * as usersController from '../controllers/users.controller';
import { authenticate, authenticateUnverified } from '../middleware/authenticate';
import { interestsSchema, profileSchema, validateBody } from '../middleware/validate';

const router = Router();

// POST /api/users/register — upsert профиля после Firebase Auth регистрации/первого входа
router.post('/register', authenticateUnverified, validateBody(profileSchema), usersController.register);

// GET /api/users/me — получить профиль текущего пользователя
router.get('/me', authenticate, usersController.getMe);

// PATCH /api/users/me — обновить профиль
router.patch('/me', authenticate, validateBody(profileSchema), usersController.updateMe);

// GET /api/users/me/interests — ответы онбординга, нужно ли его показывать, варианты для плиток
router.get('/me/interests', authenticate, usersController.getInterests);

// PUT /api/users/me/interests — сохранить ответы (онбординг и «Изменить интересы» на странице рекомендаций)
router.put('/me/interests', authenticate, validateBody(interestsSchema), usersController.putInterests);

export default router;
