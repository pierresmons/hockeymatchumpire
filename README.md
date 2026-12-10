# HockeyMatch (version web)

Version web (PWA) de HockeyMatchManager.
Étape 3 : sauvegarde en ligne (Supabase) et suivi en direct pour les parents.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Page unique de l'appli |
| `model.js` | Données et logique de match (traduction de `SDModels.swift` et `MatchHelpers.swift`) |
| `app.js` | Écrans Matchs, Nouveau match, Match en direct et feuilles (buteur, PC, stroke, carton, timeline, rapport) |
| `styles.css` | Mise en page |
| `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil |
| `sw.js` | Fonctionnement hors ligne |
| `calendar.js` | Import des matchs depuis le calendrier hockey.be (fichier du robot Pronos Hockey) |
| `colors.js` | Couleurs des équipes (d'après les logos des clubs, contraste, couleurs trop proches) |
| `data/club-colors.json` | Couleurs des clubs, recalculées chaque lundi par la tâche GitHub |
| `scripts/club_colors.py`, `.github/workflows/club-colors.yml` | Tâche GitHub « Couleurs des clubs » |
| `vendor/fonts/` | Police Oswald (chiffres du chrono et du score), pour marcher hors ligne |
| `config.js` | Adresse et clé publique du projet Supabase |
| `sync.js` | Compte arbitre, synchro des matchs, partage et direct |
| `suivi.html`, `suivi.js` | Page de suivi pour les parents (numéros uniquement) |
| `vendor/` | Bibliothèques Supabase et QR code (copiées pour marcher hors ligne) |
| `supabase/schema.sql` | Tables et règles de sécurité, à exécuter une fois dans Supabase |

## Tester sur ton Mac

Le service worker ne marche pas en ouvrant `index.html` par double-clic. Lance un petit serveur dans le dossier :

```
cd chemin/vers/hmm-web
python3 -m http.server 8000
```

Puis ouvre http://localhost:8000 dans Safari.

## Mettre en ligne sur GitHub Pages

1. Crée un dépôt sur github.com (par exemple `hockeymatch`).
2. Dépose tous les fichiers de ce dossier à la racine du dépôt (bouton « Add file » puis « Upload files »).
3. Dans le dépôt : Settings, puis Pages, puis « Deploy from a branch », branche `main`, dossier `/ (root)`.
4. Après une minute, l'appli est en ligne à `https://<ton-compte>.github.io/hockeymatch/`.
5. Sur l'iPhone, ouvre cette adresse dans Safari, puis Partager, puis « Sur l'écran d'accueil ».

À chaque nouvelle version : change `CACHE` dans `sw.js` (par exemple `hmm-v2` devient `hmm-v3`), sinon les téléphones gardent l'ancienne version. Après une mise à jour, ouvre l'appli, ferme-la, puis rouvre-la.

## Limites connues (web)

- Pas de Live Activity ni de Dynamic Island.
- Écran verrouillé : le chrono reste juste (calculé depuis l'heure de départ), mais l'alerte sonore de fin de période ne joue qu'au retour dans l'appli.
- L'appli demande à garder l'écran allumé pendant un match (si le navigateur le permet).
- Le son ne fonctionne qu'après un premier tap dans l'appli.
- Données stockées dans le navigateur. Safari peut effacer les données d'un site non installé après 7 jours sans visite : installe l'appli sur l'écran d'accueil.

## Tâche « Couleurs des clubs »

Le fichier de la tâche est rangé dans `github/workflows/club-colors.yml` (sans point : macOS cache les dossiers qui commencent par un point). GitHub l’attend dans `.github/workflows/`.
Crée le fichier une fois à la main dans GitHub : Add file, Create new file, nom `.github/workflows/club-colors.yml`,
colle le contenu du fichier, puis Commit. Ensuite : onglet Actions, « Couleurs des clubs », Run workflow.
