// Шаг 1 переноса: Firestore и Firebase Auth → один JSON-файл. Только чтение, около 4 тыс. чтений Firestore.
//   npx tsx src/db/import/export-firestore.ts [файл]   (по умолчанию db/import/firestore-ГГГГ-ММ-ДД.json)
// В файле личные данные пользователей — db/import/ в .gitignore, никуда не отправлять.
import fs from 'node:fs';
import path from 'node:path';
import * as admin from 'firebase-admin';
import { adminAuth, db } from '../../config/firebase';

const COLLECTIONS = ['places', 'Users', 'collections', 'collectionGroups', 'placeCandidates'] as const;

/** Timestamp Firestore → ISO-строка, рекурсивно */
function plain(value: unknown): unknown {
  if (value instanceof admin.firestore.Timestamp) return value.toDate().toISOString();
  if (value instanceof admin.firestore.GeoPoint) return { lat: value.latitude, lng: value.longitude };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

async function main() {
  const file = process.argv[2] ?? path.join(__dirname, '../../../db/import', `firestore-${new Date().toISOString().slice(0, 10)}.json`);
  const out: Record<string, unknown> = { exportedAt: new Date().toISOString() };

  for (const name of COLLECTIONS) {
    const snap = await db.collection(name).get();
    out[name] = snap.docs.map((d) => ({ id: d.id, ...(plain(d.data()) as object) }));
    console.log(`${name}: ${snap.size}`);
  }

  // Аккаунты Auth: почта, подтверждение, custom claims (роль admin сейчас живёт там)
  const authUsers: unknown[] = [];
  let pageToken: string | undefined;
  do {
    const page = await adminAuth.listUsers(1000, pageToken);
    for (const u of page.users) {
      authUsers.push({
        uid: u.uid, email: u.email ?? null, emailVerified: u.emailVerified, displayName: u.displayName ?? null,
        photoURL: u.photoURL ?? null, customClaims: u.customClaims ?? {}, createdAt: u.metadata.creationTime,
        lastSignInAt: u.metadata.lastSignInTime ?? null, disabled: u.disabled,
      });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  out.authUsers = authUsers;
  console.log(`authUsers: ${authUsers.length}`);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
  console.log(`Сохранено: ${file}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
