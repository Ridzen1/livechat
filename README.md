# Livechat

Ce bot Discord envoie les liens, textes et pièces jointes à [Livechat Overlay](https://github.com/Martin2Constant/livechat-overlay) par WebSocket.

## Utilisation

Dans **#livechat**, envoie directement une image, un GIF, une vidéo, un son, un message vocal ou un lien HTTP(S), avec ou sans légende. La commande `!livechat` est nécessaire uniquement pour le texte seul.

Le bot relaie le premier média admissible et conserve tout le texte en légende, y compris les liens. Sans fichier compatible, il utilise le premier lien valide et garde le reste du texte en légende. Il accepte aussi les liens entre chevrons ou au format Markdown.

| Message Discord | Affichage |
| --- | --- |
| `https://youtu.be/M7lc1UVf-VE?t=30` | Vidéo à partir de 30 secondes |
| `Regarde https://example.org/clip.mp4` | Vidéo avec la légende « Regarde » |
| `!livechat Bonjour les amis` | Texte seul |
| `Le replay` avec un PDF puis une vidéo | Vidéo avec la légende « Le replay » |
| Image, GIF ou vidéo sans texte | Premier média admissible, sans commande |
| Fichier audio ou message vocal | Lecture sans affichage sur les versions compatibles de Livechat Overlay 3.0.0 |
| `Bonjour les amis` ou PDF seul | Aucune diffusion |

Le relais automatique reste silencieux dans Discord. Il ignore les fichiers marqués comme spoilers et les messages contenant une balise de spoiler (`||`). Avec `!livechat`, le bot indique si un envoi a été mis en file ou si aucun overlay n’est connecté. La lecture dépend du format et de l’hébergeur. Un lien vers une page web ordinaire peut échouer.

Supprimer le dernier message transmis demande aux overlays compatibles de le masquer. Un nouveau message remplace le précédent. Le bot ne rejoue ni historique ni modifications.

## Choisir le salon et les destinataires

**Par défaut, toute personne connaissant l’adresse WebSocket peut recevoir le flux.** Tous les overlays connectés partagent le même flux, y compris les légendes, pseudos, avatars et liens des fichiers et des messages vocaux. Pour un groupe privé, configure les deux variables suivantes avant de partager du contenu.

- `LIVECHAT_CHANNEL_ID` limite les commandes et les envois automatiques à un seul salon, même renommé. Copie son identifiant numérique en mode développeur Discord. Sans cet identifiant, le relais automatique est actif dans les salons nommés exactement `livechat` sur tous les serveurs accessibles, hors fils. Les commandes explicites restent disponibles dans les autres salons.
- `LIVECHAT_TOKEN` restreint les connexions WebSocket. Définis le même secret sur le serveur et dans l’environnement de chaque overlay compatible, puis redémarre-les. Choisis un secret aléatoire distinct de `DISCORD_TOKEN` (1 à 256 caractères ASCII visibles sans espace). Exemple de génération locale avec `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.

Les messages privés, les messages système, les bots et les webhooks sont ignorés. Le bot filtre les URL avec identifiants, les adresses locales littérales et les domaines `.local` et `.localhost`. Il ne télécharge aucun média et ne vérifie ni DNS ni redirections.

## Installation

1. Utilise Node.js 22.12 ou ultérieur et lance `npm ci`.
2. Copie `.env.example` dans `.env` ou configure les variables chez l’hébergeur. Renseigne `DISCORD_TOKEN` uniquement sur le serveur. Le port HTTP et WebSocket est `PORT` (8080 par défaut).
3. Active **Message Content Intent** pour le bot Discord. Autorise-le à voir le salon et, pour les réponses aux commandes, à lire l’historique et à envoyer des messages.
4. Lance `npm start`. En production, expose le service en HTTPS et WSS. Le proxy doit transmettre la mise à niveau WebSocket et l’en-tête `Authorization`.

Pour mettre à jour un serveur existant, utilise `npm ci` à chaque déploiement. Installe l’overlay compatible avant d’activer l’accès privé. Les anciens clients peuvent continuer à recevoir `play_media` tant que le jeton reste absent.

Le relais reste ouvert pendant les tentatives de reconnexion à Discord. Si Discord signale une déconnexion définitive, le bot journalise le code, ferme le relais et quitte avec le code de sortie 1. Configure une alerte et limite les redémarrages automatiques chez l’hébergeur pour éviter une boucle en cas de configuration invalide.

## Protocole et vérification

Si un secret est configuré, le client envoie `Authorization: Bearer <secret>` à l’ouverture du WebSocket. Une valeur absente ou incorrecte entraîne un refus HTTP 401. N’insère aucun secret dans l’URL. Le point de santé HTTP reste public et renvoie 200 quand Discord est prêt, 503 sinon.

Exemples de trames envoyées au client, dans l’ordre de réception possible.

```json
{"type":"bot_status","online":true}
{"type":"play_media","messageId":"123","url":null,"text":"Bonjour","author":"Alice","avatar":"https://example.org/a.png"}
{"type":"play_media","messageId":"124","url":"https://example.org/clip.mp4","contentType":"video/mp4","text":"Regarde","author":"Alice","avatar":"https://example.org/a.png"}
{"type":"delete_media","messageId":"124"}
```

`bot_status` est envoyé à la connexion et lors des changements d’état de Discord. `messageId` est une chaîne décimale. Le bot ajoute `contentType` lorsque Discord fournit un type de média reconnu pour la pièce jointe. Par exemple, `audio/ogg` distingue un message vocal d’une vidéo Ogg. Les clients doivent ignorer les types inconnus. Le relais utilise les trames WebSocket Ping/Pong et déconnecte les clients inactifs ou engorgés.

Lance `npm test` pour tester le bot sans identifiants avec Discord simulé et de vrais clients WebSocket locaux. Lance `npm audit --omit=dev` pour vérifier les dépendances. Après déploiement, vérifie un lien seul, une image avec légende, une commande texte, la suppression du message et l’absence de relais automatique depuis un autre salon.
