import { Router } from 'express';
import * as wishlistController from '../controllers/wishlist.controller';
import { authenticate } from '../middleware/authenticate';
import { validateIdParam } from '../middleware/validate';

const router = Router();

// GET  /api/users/me/wishlist          — получить места из вишлиста
router.get('/', authenticate, wishlistController.getWishlist);

// POST /api/users/me/wishlist/:placeId — добавить
router.post('/:placeId', authenticate, validateIdParam('placeId'), wishlistController.add);

// DELETE /api/users/me/wishlist/:placeId — удалить
router.delete('/:placeId', authenticate, validateIdParam('placeId'), wishlistController.remove);

export default router;
