# Guide de démarrage rapide pour l'extension Coding Vibe

## Prérequis

- Node.js (v14 ou supérieur)
- npm (inclus avec Node.js)
- Visual Studio Code

## Installation

1. **Cloner le dépôt**

   ```bash
   git clone [URL_DU_REPO]
   cd coding-vibe
   ```

2. **Installer les dépendances**
   ```bash
   npm install
   ```

## Développement

1. **Compiler l'extension**

   ```bash
   npm run compile
   ```

2. **Lancer le serveur de développement**

   ```bash
   npm run dev-server
   ```

3. **Déboguer l'extension**
   - Appuyez sur F5 dans VS Code
   - Une nouvelle fenêtre VS Code s'ouvrira avec l'extension chargée
   - Utilisez la palette de commandes (Ctrl+Shift+P) et tapez "Coding Vibe" pour voir les commandes disponibles

## Structure du projet

- `src/` - Code source TypeScript de l'extension
- `out/` - Fichiers JavaScript compilés (générés automatiquement)
- `server/` - Code source du serveur
- `.vscode/` - Configuration VS Code pour le débogage

## Commandes disponibles

- `Coding Vibe: Start Session` - Démarrer une nouvelle session de collaboration
- `Coding Vibe: Join Session` - Rejoindre une session existante

## Tests

Pour exécuter les tests :

```bash
npm test
```

## Empaquetage

Pour créer un fichier VSIX pour la distribution :

```bash
npm run package
```

Le fichier `.vsix` sera créé dans le répertoire racine.
