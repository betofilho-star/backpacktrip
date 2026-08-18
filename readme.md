# Europe Travel Companion

PWA mobile-first, offline-capable, per il viaggio multi-città Berlino → Praga → Vienna (ed estendibile a viaggi futuri senza toccare il codice).

## Come installarla sul telefono (Android)

Una PWA richiede **HTTPS** (o `localhost`) per funzionare davvero — installazione, GPS, notifiche e modalità offline non funzionano se apri semplicemente il file `index.html` da file system. Bastano 2 minuti con uno di questi metodi gratuiti:

1. **GitHub Pages** (consigliato, gratis, permanente)
   - Crea un repository (anche privato), carica tutti i file di questa cartella nella root.
   - Impostazioni → Pages → Deploy from branch → `main` → salva.
   - Apri l'URL fornito (es. `https://tuonome.github.io/repo/`) dal telefono.
2. **Netlify Drop** — trascina la cartella su [app.netlify.com/drop](https://app.netlify.com/drop): ottieni un URL HTTPS in pochi secondi.
3. **Locale per test rapido**: `npx serve .` dentro la cartella, poi apri `http://localhost:3000` sul telefono connesso alla stessa rete (userai `http://IP-DEL-PC:3000`; per GPS/installazione reale serve comunque HTTPS, quindi va bene solo per un'occhiata veloce).

Una volta aperta su Chrome Android: menu ⋮ → **Aggiungi a schermata Home** → l'app si installa come qualsiasi altra app, con icona propria e senza barra degli indirizzi.

## Sincronizzazione tra due telefoni (opzionale, gratuita)

Di base l'app è **offline-first**: ogni telefono ha i propri dati locali (IndexedDB) e non li condivide automaticamente con altri dispositivi. Se vuoi che due telefoni vedano lo **stesso viaggio in tempo reale** (utile se siete in due a seguirlo), collega un progetto Firebase gratuito — 10 minuti, una volta sola:

1. Vai su [console.firebase.google.com](https://console.firebase.google.com) → **Aggiungi progetto** (nome libero, es. "europe-travel-companion") → crealo (puoi disattivare Google Analytics, non serve).
2. Nel menu a sinistra → **Build → Firestore Database** → **Crea database** → scegli una regione vicina a te → avvialo in **modalità di produzione**.
3. Sempre in Firestore, tab **Regole**, sostituisci il contenuto con:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /trips/{tripCode} {
         allow read, write: if request.auth != null;
       }
     }
   }
   ```
   Questo permette a chiunque conosca il "codice viaggio" (vedi sotto) e sia autenticato in modo anonimo di leggere/scrivere solo quel documento — sufficiente per un uso privato tra te e chi condivide il viaggio.
4. Menu a sinistra → **Build → Authentication** → **Get started** → nella tab **Sign-in method** attiva il provider **Anonimo**.
5. Icona ⚙️ in alto (Impostazioni progetto) → in basso, sezione "Le tue app" → **</> (Web)** → registra un'app (nome libero, non serve Hosting) → copia i valori mostrati: `apiKey`, `authDomain`, `projectId`, `appId`.
6. Nell'app, vai in **Impostazioni → Sincronizzazione tra dispositivi**, incolla questi 4 valori e premi **Salva configurazione**.
7. Sul primo telefono premi **Genera codice**, poi **Connetti**: il viaggio locale diventa quello condiviso.
8. Sul secondo telefono, ripeti i punti 6 e inserisci **lo stesso identico codice** generato al passo 7, poi premi **Connetti**: da quel momento entrambi i telefoni vedono e aggiornano lo stesso viaggio in tempo reale (basta connessione internet).

Note pratiche:
- Collegarsi a un codice che esiste già **sostituisce** il viaggio salvato in locale su quel telefono con quello condiviso — fallo solo sul secondo dispositivo, dopo aver creato il codice sul primo.
- Il piano gratuito di Firebase (Spark) copre ampiamente l'uso di due persone su un singolo viaggio.
- La sincronizzazione è "ultimo salvataggio vince": se entrambi modificate la stessa attività nello stesso istante offline, prevale l'ultimo che si riconnette.

## Cosa funziona davvero (non è un mockup)

- **Modifica ed elimina attività**: dal dettaglio di ogni tappa (tocca l'attività) puoi **✎ Modificare** tutti i campi (compresa la data, per spostarla su un altro giorno) o **🗑 Eliminare** l'attività, con conferma.
- **Trasferimento in uscita da ogni città**: in fondo alla pagina di ciascuna città trovi il box "Partenza da [città]" con il mezzo per raggiungere la tappa successiva (o il ritorno a Palermo per l'ultima città) — modificabile con **Modifica**. Compare anche nella timeline della home, subito sotto ogni città.
- **Multi-città / multi-viaggio**: tutte le città vivono in un unico documento JSON salvato in IndexedDB (`js/db.js`). Aggiungere Praga, Vienna o un viaggio futuro non richiede modifiche al codice.
- **Import/Export**: JSON, CSV, XLSX → schermata di validazione con riepilogo (città, giorni, attività, hotel) e scelta Unisci/Sostituisci/Crea copia. Trovi un JSON di esempio e un template CSV in `data/`.
- **"Dove devo andare adesso?"**: incrocia data, ora e stato delle attività per proporre la prossima tappa; "Portami lì" apre Google Maps con il mezzo di trasporto corretto.
- **Guida automatica**: se attivata, avvisa quando è ora di partire e — via geolocalizzazione — chiede conferma d'arrivo entro ~150 m dall'attrazione, poi la segna come visitata.
- **Mappa** (Leaflet + OpenStreetMap, nessuna API key): marker per hotel/attrazioni/posizione attuale, filtrabile per città.
- **Meteo**: Open-Meteo (gratuito, nessuna chiave), con avviso pioggia sulla prossima attività.
- **Vicino a me / Dove mangio?**: OpenStreetMap Overpass API per ristoranti, caffè, farmacie, ATM ecc., con suggerimento che minimizza la deviazione dal percorso verso la prossima tappa.
- **Biglietti digitali**: upload PDF/immagini, categorizzati, associabili a un'attività — compaiono in automatico dal dettaglio della tappa.
- **Budget**: nuova sezione "Budget" nella tab bar — imposta un budget totale, aggiungi spese per categoria (alloggio, trasporti, cibo, attività, shopping, altro), città e persona che ha pagato (Io / Partner / Condiviso). Mostra spesa totale vs budget con barra di avanzamento, riepilogo per categoria e per città, e un calcolo automatico di "chi deve a chi" quando le spese sono divise tra due persone. Un pulsante importa automaticamente i costi dei biglietti già inseriti nelle attività (`ticket.price`) come spese, senza doverli reinserire. Tutti i dati vivono nello stesso documento del viaggio, quindi si sincronizzano in automatico tra i due telefoni se la sincronizzazione Firebase è attiva.
- **Offline**: Service Worker per l'app-shell + IndexedDB per tutti i dati di viaggio, hotel, stato attività e biglietti.
- **Chiaro/scuro**: toggle in Impostazioni.

## Cosa richiede una configurazione aggiuntiva (facoltativa)

- **Orari in tempo reale BVG/PID/Wiener Linien**: non esiste un'API pubblica gratuita e senza chiave uniforme per tutte e tre; l'app usa i deep link di Google Maps (che già includono i trasporti pubblici locali) come da specifica. Se vuoi dati "live" aggiungerò l'integrazione con la API specifica quando avrai le chiavi.
- **Notifiche push in background** (a telefono chiuso): richiedono un server push (es. Firebase Cloud Messaging). Al momento le notifiche funzionano quando l'app è aperta o in background recente, coerente con "prima versione senza account".
- **Sync multi-dispositivo / account**: ✅ ora disponibile, opzionale, via Firebase Firestore (vedi sezione dedicata sopra) — realtime, senza account email, tramite un semplice "codice viaggio" condiviso.

## Struttura dei file

```
index.html          shell dell'app
manifest.webmanifest
sw.js                service worker (cache offline)
css/style.css
js/
  schema.js          schema dati standard + dataset iniziale di Berlino
  db.js               IndexedDB (viaggio, biglietti, impostazioni)
  geo.js              geolocalizzazione, distanze, deep link mappe
  weather.js          meteo (Open-Meteo)
  importExport.js     import JSON/CSV/XLSX, validazione, merge
  sync.js              sincronizzazione realtime opzionale (Firebase Firestore)
  app.js              router + tutte le viste + gestione eventi
data/                 esempio JSON e template CSV da dare in pasto a un'IA
icons/                icone PWA
```

Lo schema dati è documentato integralmente nei commenti in cima a `js/schema.js`: è il formato da passare a ChatGPT o altro assistente per generare Praga, Vienna o qualunque nuova città.
