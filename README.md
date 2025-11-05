# 🚀 ROADMAP COMPLÈTE — Extension VS Code Collaborative (type CodeTogether + Audio)

---

### 🏗️ **Phase 1 – Base du projet et setup**

#### 🎯 Objectif

Créer le socle technique de ton extension VS Code et le serveur qui la supportera.

#### ✅ Tâches

* Installer **Node.js**, **TypeScript**, et **VS Code Extension Tools (`yo code`)**.
* Créer la structure de base (`package.json`, `extension.ts`, `manifest.json`).
* Configurer le **système de commandes** VS Code (pour exécuter des actions).
* Mettre en place une **WebView** (panneau latéral pour l’interface).
* Créer un **serveur Node.js + Express**.
* Mettre en place **Socket.IO** pour la communication temps réel.
* Établir une **connexion WebSocket** entre l’extension et le serveur.
* Gestion basique des **sessions utilisateur**.

#### Démarrer le serveur (rapide)

Après compilation TypeScript (voir la section Build), tu peux lancer le serveur Express localement :

```powershell
npm install
npm run build
npm run dev-server
# ou (après build) : npm start
```

Le serveur écoute par défaut sur http://localhost:3000 et expose :

- GET /status — endpoint de santé
- POST /sessions — créer une session (retourne { sessionId })
- Socket.IO au chemin /socket.io pour la communication temps réel

## Socket.IO — événements et exemple

Le serveur expose un serveur Socket.IO (chemin `/socket.io`) pour la communication temps réel entre la WebView et le backend. Voici le contrat d'événements minimal actuellement implémenté :

- Client -> serveur
  - `joinSession` { sessionId?: string, username?: string } : rejoint une session existante ou en crée une nouvelle si `sessionId` est absent.
  - `leaveSession` : quitte la session actuelle.
  - `session:message` { sessionId, text } : envoie un message textuel à tous les participants de la session.

- Serveur -> client
  - `session:created` { sessionId } : réponse lorsqu'une nouvelle session a été créée.
  - `session:users` { sessionId, users: [{id, username}] } : mise à jour de la liste des utilisateurs présents dans la session.
  - `session:message` { from, text } : retransmission d'un message de session à tous les participants.

Exemple minimal de client (WebView ou navigateur) :

```html
<script src="http://localhost:3000/socket.io/socket.io.js"></script>
<script>
  const socket = io('http://localhost:3000');
  socket.on('connect', () => {
    console.log('connected', socket.id);
    socket.emit('joinSession', { username: 'alice' });
  });

  socket.on('session:created', data => console.log('created', data));
  socket.on('session:users', data => console.log('users', data));
  socket.on('session:message', msg => console.log('msg', msg));

  // envoyer un message à la session connue
  // socket.emit('session:message', { sessionId: 'abcd1234', text: 'hello team' });
</script>
```

Remarque : dans la WebView fournie, le client charge dynamiquement le script Socket.IO depuis `http://localhost:3000/socket.io/socket.io.js` (pratique en développement). Pour la distribution finale, préfère empaqueter le client ou servir des assets sécurisés et ajouter une politique CSP appropriée.


---

### 👥 **Phase 2 – Collaboration de code en temps réel**

#### 🎯 Objectif

Permettre à plusieurs utilisateurs de travailler sur un même fichier simultanément.

#### ✅ Tâches

* Capture des **événements d’édition** (ajout/suppression de texte, déplacement du curseur).
* Envoi en temps réel de ces événements au serveur via WebSocket.
* Diffusion instantanée aux autres clients connectés à la même session.
* Application des changements reçus dans l’éditeur VS Code local.
* Synchronisation des **curseurs et sélections** (couleurs différentes par utilisateur).
* Implémentation d’un **mécanisme CRDT (Conflict-free Replicated Data Type)** ou **Operational Transform (OT)** pour éviter les conflits d’écriture.
* Système d’**undo/redo partagé**.
* Indicateur de présence des autres utilisateurs dans le fichier.

---

### 💬 **Phase 3 – Communication textuelle**

#### 🎯 Objectif

Intégrer un système de chat en direct entre collaborateurs.

#### ✅ Tâches

* Création d’un **panneau “Chat”** dans la WebView.
* Système de **messages en temps réel** via Socket.IO.
* Affichage des **avatars** et **noms d’utilisateurs**.
* Historique temporaire des conversations.
* Ajout de **notifications** (visuelles + sonores) pour nouveaux messages.
* Option pour **répondre en thread** ou citer un message.

---

### 🔒 **Phase 4 – Authentification et gestion des sessions**

#### 🎯 Objectif

Sécuriser et organiser les collaborations.

#### ✅ Tâches

* Authentification via **email / token / GitHub OAuth**.
* Gestion des **sessions de travail** (création, partage, fermeture).
* Génération de **liens d’invitation**.
* Système de **permissions** (owner, éditeur, lecteur).
* Déconnexion automatique en cas d’inactivité.
* Sauvegarde des sessions dans **Redis** ou **PostgreSQL**.

---

### 🔊 **Phase 5 – Partage audio en temps réel (WebRTC)**

#### 🎯 Objectif

Permettre aux utilisateurs de parler entre eux sans passer par un service tiers.

#### ✅ Tâches

* Intégration de **WebRTC** pour le streaming audio P2P.
* Utilisation de **Socket.IO** comme **serveur de signalisation**.
* Gestion des **permissions micro** via l’API Web Audio.
* Interface “Salon vocal” dans la WebView.
* Bouton **mute/unmute**, indicateur de **voix active** (barre de volume).
* Support des **groupes audio** par session.
* Option d’**enregistrement audio local** (pour debug ou replay).
* Optimisation de la bande passante et **réduction d’écho / bruit**.

---

### 📁 **Phase 6 – Gestion des fichiers et du projet**

#### 🎯 Objectif

Offrir une expérience complète de collaboration sur tout le projet, pas juste un fichier.

#### ✅ Tâches

* Synchronisation de **plusieurs fichiers ouverts**.
* Arborescence collaborative (affichage des fichiers en cours d’édition).
* Indicateurs “qui édite quoi”.
* Verrouillage de fichier (pour éviter double écriture).
* Synchronisation ponctuelle du contenu du projet (upload/download).
* Possibilité de **partager des snippets de code** instantanément.
* Intégration d’un **système de commentaires sur le code**.

---

### 📊 **Phase 7 – Tableau de bord et analytics**

#### 🎯 Objectif

Donner une vue d’ensemble et des outils de supervision.

#### ✅ Tâches

* Tableau de bord avec :

  * Liste des sessions actives.
  * Liste des utilisateurs connectés.
  * Statistiques de collaboration (temps, fichiers, messages, etc.).
* Logs d’activité (édition, connexion, audio, chat).
* Export CSV/JSON pour analyse.

---

### 🧠 **Phase 8 – Optimisation et UX**

#### 🎯 Objectif

Améliorer les performances et le confort d’utilisation.

#### ✅ Tâches

* Compression des messages WebSocket.
* Réduction du lag d’édition.
* Reconnexion automatique si perte de réseau.
* Gestion des erreurs (serveur, permissions, audio).
* Design UI/UX moderne (avec TailwindCSS dans la WebView).
* Thèmes clairs/sombres.
* Paramètres personnalisables :

  * Sons, apparence, raccourcis clavier, etc.

---

### 🧩 **Phase 9 – Build, test et publication**

#### 🎯 Objectif

Préparer la mise en production et la distribution.

#### ✅ Tâches

* Tests unitaires et e2e (avec Jest ou Mocha).
* Vérification de la stabilité audio et temps réel.
* Compilation avec `vsce package`.
* Publication sur le **Visual Studio Marketplace**.
* Création d’un site web vitrine et documentation utilisateur.
* Gestion des versions (`CHANGELOG`, `release notes`).

---

### 💡 Bonus – Extensions et intégrations futures

#### 🔮 Idées avancées

* **Partage vidéo / écran** via WebRTC.
* Intégration avec **Git** pour commits en direct.
* Support **multi-éditeur** (VS Code, JetBrains, Vim).
* Plugin mobile compagnon pour écouter les sessions audio.
* **IA d’assistance** collaborative (suggestions en groupe).

---

## ⚙️ Stack technique recommandée

| Domaine             | Technologie                            |
| ------------------- | -------------------------------------- |
| Extension           | TypeScript + VS Code API               |
| Temps réel          | Socket.IO / WebRTC                     |
| Backend             | Node.js + Express                      |
| Base de données     | Redis + PostgreSQL                     |
| Authentification    | JWT / OAuth                            |
| Audio               | WebRTC + Web Audio API                 |
| UI                  | HTML + TailwindCSS + React (optionnel) |
| Build & Déploiement | VSCE, Docker, Render/Vercel            |
