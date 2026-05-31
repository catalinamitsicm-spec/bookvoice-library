# BookVoice Library

Αυτή είναι η έκδοση για ανέβασμα ως web εφαρμογή/PWA.

## Τι ανεβάζεις

Ανέβασε τα αρχεία του πακέτου σε υπηρεσία που τρέχει Python web apps, όπως Render, Railway, Fly.io ή VPS.

Μην το ανεβάσεις σαν απλό static site στο Netlify, γιατί αυτή η εφαρμογή χρειάζεται backend για PDF upload, εξαγωγή κειμένου και αποθήκευση βιβλίων. Σε static hosting θα εμφανιστεί σφάλμα τύπου `Request failed` ή `Page not found`.

## Ρυθμίσεις

- Start command: `python server.py`
- Runtime: Python 3.12
- Environment:
  - `HOST=0.0.0.0`
  - `PORT` αφήνεται από την υπηρεσία hosting, αν το δίνει αυτόματα.

## Render

Στο Render διάλεξε:

- New Web Service
- Upload/deploy από repository ή zipped project
- Build command: `pip install -r requirements.txt`
- Start command: `python server.py`

Το αρχείο `render.yaml` υπάρχει ήδη στο πακέτο για αυτόματη ρύθμιση, όπου υποστηρίζεται.

## Μετά το ανέβασμα

1. Άνοιξε το link της εφαρμογής από iPhone/iPad/Android.
2. Στο Safari ή Chrome διάλεξε “Add to Home Screen” / “Προσθήκη στην αρχική οθόνη”.
3. Θα εμφανιστεί σαν εφαρμογή με εικονίδιο.

## Σημαντικό

Αυτή η έκδοση αποθηκεύει τα PDF στον server που θα τη φιλοξενεί. Για κανονική δημόσια εφαρμογή με πολλούς χρήστες χρειάζεται login και ασφαλής αποθήκευση ανά χρήστη.
