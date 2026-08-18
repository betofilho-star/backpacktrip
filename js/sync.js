// =========================================================================
// sync.js — sincronizzazione realtime multi-dispositivo (opzionale) via
// Firebase Firestore. L'SDK viene caricato via CDN solo se l'utente attiva
// la sincronizzazione: l'app resta 100% offline-first senza questo modulo.
//
// Modello dati: collezione "trips", un documento per "codice viaggio"
// condiviso tra i dispositivi: { trip: {...}, updatedAt: serverTimestamp() }
// =========================================================================

const SDK_VERSION = "10.14.1";
let _fsMod = null;
let _authMod = null;
let _ref = null;
let _unsubscribe = null;

function loadSDK() {
  return Promise.all([
    import(/* @vite-ignore */ `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-app.js`),
    import(/* @vite-ignore */ `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-auth.js`),
    import(/* @vite-ignore */ `https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-firestore.js`),
  ]);
}

/**
 * Si connette a un documento condiviso "trips/{tripCode}".
 * handlers.onRemoteUpdate(tripObject) viene chiamato ogni volta che il
 * documento cambia (anche subito dopo la connessione, con lo stato attuale).
 * handlers.onStatus("connecting"|"connected"|"error") per lo stato UI.
 */
export async function connect(config, tripCode, handlers = {}) {
  disconnect();
  handlers.onStatus?.("connecting");
  const [appMod, authMod, fsMod] = await loadSDK();
  const app = appMod.initializeApp(config, "etc-sync-" + tripCode + "-" + Date.now());
  const auth = authMod.getAuth(app);
  await authMod.signInAnonymously(auth);
  const db = fsMod.getFirestore(app);
  const ref = fsMod.doc(db, "trips", tripCode);

  _fsMod = fsMod;
  _authMod = authMod;
  _ref = ref;

  _unsubscribe = fsMod.onSnapshot(
    ref,
    (snap) => {
      handlers.onStatus?.("connected");
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.trip) handlers.onRemoteUpdate?.(data.trip);
      }
    },
    (err) => {
      console.warn("Sync onSnapshot error", err);
      handlers.onStatus?.("error");
    }
  );

  return { exists: async () => (await fsMod.getDoc(ref)).exists() };
}

export async function push(tripObject) {
  if (!_fsMod || !_ref) return;
  await _fsMod.setDoc(_ref, { trip: tripObject, updatedAt: _fsMod.serverTimestamp() });
}

export function disconnect() {
  if (_unsubscribe) { _unsubscribe(); _unsubscribe = null; }
  _fsMod = null;
  _ref = null;
}

export function isConnected() {
  return !!_ref;
}
