# Autour de moi — villes, villages et lieux-dits

Application web (HTML/CSS/JavaScript, sans étape de compilation) qui affiche une
carte de France, localise l'utilisateur s'il l'autorise, et liste les lieux
autour de lui dans un rayon choisi, avec une recherche approximative paramétrable.

## Lancer l'application

La géolocalisation et le chargement des données exigent une page servie en
`http://localhost` ou en `https` (pas en `file://`). Depuis ce dossier :

```sh
python3 -m http.server 8000
```

puis ouvrir <http://localhost:8000>.

N'importe quel serveur statique convient (`npx serve`, nginx, GitHub Pages…).
En production, servez la page en **https**, sinon le navigateur refusera la
géolocalisation.

## Fonctionnalités

- **Point de départ** : géolocalisation (demandée à l'ouverture), ou choix manuel
  par adresse/commune (suggestions de la Géoplateforme IGN), bouton « Choisir sur
  la carte », clic droit / appui long sur la carte, déplacement du repère rouge,
  ou « Partir de ce lieu » depuis la fiche d'un résultat. Si la géolocalisation
  échoue, le dernier point utilisé est repris.
- **Rayon** : curseur de 1 à 100 km, ou saisie libre de 0,1 à 500 km.
- **Recherche** : texte vide = tous les lieux du rayon. Paramètres :
  - correspondance *approximative*, *contient*, *commence par* ou *exacte* ;
  - tolérance aux fautes (distance d'édition de Damerau-Levenshtein) : *auto*
    selon la longueur du texte, ou de 0 à 5 lettres ; elle est plafonnée à la
    moitié du texte recherché ;
  - correspondance sur une partie du nom ou sur le nom entier ;
  - correspondance phonétique française (« Bolieu » → Beaulieu, « Sincir » → Saint-Cyr) ;
  - types de lieux, masquage des doublons, tri (pertinence, distance, nom, population).
  Majuscules, accents, espaces, tirets et apostrophes sont ignorés ; « St » = « Saint ».
- **Résultats** : liste (distance et direction depuis le départ) et points sur
  la carte, fiche avec liens OpenStreetMap, Géoportail et itinéraire, export CSV.

## Sources de données

| Données | Source | Mode |
|---|---|---|
| Communes et arrondissements municipaux (≈ 35 000) | [API Découpage administratif](https://geo.api.gouv.fr/) | fichier local `data/communes.json` |
| Villes, villages, hameaux, quartiers, lieux-dits, écarts | OpenStreetMap via [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) | à la demande, mis en cache 14 jours (IndexedDB) |
| Adresses (choix du départ) | [Géoplateforme IGN — géocodage](https://geoservices.ign.fr/documentation/services/services-geoplateforme/geocodage) | à la demande |
| Fonds de carte | Plan IGN, photographies aériennes IGN, OpenStreetMap | tuiles |

Les communes étant locales, leur recherche est instantanée quel que soit le rayon.
Les lieux OpenStreetMap sont chargés pour un cercle un peu plus large que le rayon
choisi (au moins 25 km, au plus 100 km), afin qu'agrandir le rayon ne relance pas
de requête. Les serveurs Overpass publics sont parfois lents ou saturés : l'appli
interroge plusieurs serveurs en relais, affiche les communes en attendant, et
propose de réessayer en cas d'échec. Les lieux-dits et écarts, très nombreux, sont
désactivés par défaut.

### Mettre à jour les communes

```sh
uv run tools/build_communes.py
```

## Organisation

```
index.html            page unique
css/style.css         styles (mise en page bureau et mobile)
js/app.js             interface et logique de l'application
js/map.js             carte Leaflet (départ, cercle, résultats)
js/data.js            chargement des données, Overpass, cache, géocodage
js/fuzzy.js           normalisation, phonétique, distances d'édition
js/geo.js             calculs géographiques et index spatial
data/communes.json    communes (généré par tools/build_communes.py)
vendor/leaflet/       Leaflet 1.9.4
tests/                tests du moteur de recherche (node --test tests/*.test.mjs)
```
