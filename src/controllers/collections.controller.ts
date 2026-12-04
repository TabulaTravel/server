import { Request, Response, NextFunction } from 'express';
import {
  getAllCollections,
  getPublicCollections,
  getUserCollections,
  getCollectionById,
  createCollection,
  updateCollection,
  deleteCollection,
} from '../services/collections.service';
import { CreateCollectionData } from '../types';

/**
 * GET /api/collections
 * Публичные коллекции — доступны всем (без аутентификации).
 */
export async function listPublicCollections(req: Request, res: Response, next: NextFunction) {
  try {
    const collections = await getPublicCollections();
    res.json({ data: collections });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/collections/all
 * Все коллекции — только admin.
 */
export async function listAllCollections(req: Request, res: Response, next: NextFunction) {
  try {
    const collections = await getAllCollections();
    res.json({ data: collections });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/collections/my
 * Коллекции текущего пользователя.
 */
export async function listMyCollections(req: Request, res: Response, next: NextFunction) {
  try {
    const uid = (req as any).user.uid;
    const collections = await getUserCollections(uid);
    res.json({ data: collections });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/collections/:id
 */
export async function getCollection(req: Request, res: Response, next: NextFunction) {
  try {
    const collection = await getCollectionById(req.params.id as string);
    // приватную видят только автор и админ, остальным — как будто её нет
    const canSee = collection && (
      collection.isPublic === true ||
      req.user?.role === 'admin' ||
      (req.user && collection.createdBy === req.user.uid)
    );
    if (!collection || !canSee) {
      res.status(404).json({ error: 'Collection not found' });
      return;
    }
    res.json({ data: collection });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/collections
 * Создать коллекцию (авторизованный пользователь).
 */
export async function createCollectionHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const { uid, role } = req.user!;
    const body = req.body ?? {};
    // только поля коллекции, без createdBy/createdAt и прочего из тела.
    // Публиковать на сайте может только админ: у остальных коллекция всегда приватная
    const data: CreateCollectionData = {
      title: body.title,
      shortDescription: body.shortDescription,
      longDescription: body.longDescription,
      coverPhoto: body.coverPhoto,
      placeIds: Array.isArray(body.placeIds) ? body.placeIds.map(String) : [],
      isPublic: role === 'admin' && body.isPublic === true,
    };
    if (Array.isArray(body.collectionPhotos)) data.collectionPhotos = body.collectionPhotos.map(String);
    const collection = await createCollection(data, uid, role === 'admin');
    res.status(201).json({ data: collection });
  } catch (error) {
    next(error);
  }
}
/**
 * PATCH /api/collections/:id
 * Обновить коллекцию (только admin).
 */
export async function updateCollectionHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const updated = await updateCollection(req.params.id as string, req.body);
    if (!updated) {
      res.status(404).json({ error: 'Collection not found' });
      return;
    }
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /api/collections/:id
 * Удалить коллекцию (только admin).
 */
export async function deleteCollectionHandler(req: Request, res: Response, next: NextFunction) {
  try {
    await deleteCollection(req.params.id as string);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
}