import { Router } from 'express';
import * as usersController from '../controllers/users.controller';
import { authenticate, authenticateUnverified } from '../middleware/authenticate';
import { profileSchema, validateBody } from '../middleware/validate';

const router = Router();

// POST /api/users/register — upsert профиля после Firebase Auth регистрации/первого входа
router.post('/register', authenticateUnverified, validateBody(profileSchema), usersController.register);

// GET /api/users/me — получить профиль текущего пользователя
router.get('/me', authenticate, usersController.getMe);

// PATCH /api/users/me — обновить профиль
router.patch('/me', authenticate, validateBody(profileSchema), usersController.updateMe);

export default router;
