import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  inMemoryPersistence,
  initializeAuth,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

function createCachedFirestore(): Firestore {
  if (typeof window !== 'undefined') {
    try {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        firebaseConfig.firestoreDatabaseId
      );
    } catch {
      // Fallback when already initialized (e.g. HMR) or IndexedDB is restricted
    }
  }
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const db = createCachedFirestore();
export const auth = getAuth(app);

const PROVISIONER_APP_NAME = 'fm-admin-provisioner';
let provisionerAuthInstance: Auth | null = null;

function getProvisionerAuth(): Auth {
  if (provisionerAuthInstance) return provisionerAuthInstance;
  const existing = getApps().find((a) => a.name === PROVISIONER_APP_NAME);
  const secondaryApp = existing ?? initializeApp(firebaseConfig, PROVISIONER_APP_NAME);
  try {
    provisionerAuthInstance = initializeAuth(secondaryApp, {
      persistence: inMemoryPersistence,
    });
  } catch {
    provisionerAuthInstance = getAuth(secondaryApp);
  }
  return provisionerAuthInstance;
}

/**
 * Provisions a Firebase Email/Password account using an isolated in-memory secondary Auth
 * instance so the currently signed-in Super Admin is never signed out.
 */
export async function provisionAuthUserWithPassword(
  authEmail: string,
  password: string
): Promise<string> {
  const secAuth = getProvisionerAuth();
  try {
    const cred = await createUserWithEmailAndPassword(secAuth, authEmail, password);
    return cred.user.uid;
  } finally {
    await signOut(secAuth).catch(() => {});
  }
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}
