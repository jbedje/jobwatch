# JobWatch Bot 🤖

Assistant IA de veille emploi WhatsApp — Lit les offres de votre groupe WhatsApp, les analyse avec Claude, et vous notifie sur Telegram.

## Fonctionnement

```
WhatsApp Groupe → Pré-filtre → Claude IA → SQLite DB → Telegram
                                              ↓
                                       Brouillon email (si score > 80)
```

## Installation

### 1. Prérequis
- Node.js 18+
- Un compte Anthropic (clé API)
- Un bot Telegram

### 2. Installer les dépendances

```bash
cd jobwatch
npm install
```

### 3. Configurer

```bash
cp .env.example .env
# Éditez .env avec vos valeurs
```

### 4. Personnaliser votre profil

Éditez [config/profile.js](config/profile.js) :
- Vos compétences techniques
- Vos préférences (lieu, salaire, type de contrat)
- Le texte de votre CV

### 5. Lancer le bot

```bash
npm start
```

Scannez le QR code avec votre téléphone WhatsApp :
**WhatsApp → Appareils liés → Lier un appareil**

## Structure des fichiers

```
jobwatch/
├── index.js                 # Point d'entrée, orchestration
├── config/
│   └── profile.js           # ✏️  VOTRE PROFIL (à personnaliser)
├── src/
│   ├── whatsapp.js          # Connexion WhatsApp Web
│   ├── ai-processor.js      # Analyse Claude (détection + extraction)
│   ├── database.js          # Stockage SQLite
│   ├── notifier.js          # Notifications Telegram
│   └── draft-builder.js     # Génération email/LM
├── drafts/                  # Brouillons générés automatiquement
├── jobs.db                  # Base de données (auto-créée)
├── .env                     # Vos secrets (ne pas commiter)
└── .env.example             # Template de configuration
```

## Configuration Telegram (étapes détaillées)

1. Ouvrez Telegram, cherchez `@BotFather`
2. Envoyez `/newbot` et suivez les instructions
3. Copiez le **token** dans `.env` → `TELEGRAM_TOKEN`
4. Démarrez votre bot (cherchez son nom dans Telegram, cliquez Start)
5. Visitez `https://api.telegram.org/bot<TOKEN>/getUpdates`
6. Copiez votre `chat.id` dans `.env` → `TELEGRAM_CHAT_ID`

## Scores de pertinence

| Score | Signification | Action |
|-------|---------------|--------|
| 0-59  | Peu pertinent | Sauvegardé en base, pas de notification |
| 60-79 | Pertinent     | Notification Telegram |
| 80-100| Très pertinent| Notification + brouillon email généré automatiquement |

## Consulter les offres sauvegardées

```bash
# Voir les dernières offres (nécessite sqlite3 installé)
sqlite3 jobs.db "SELECT id, poste, entreprise, pertinence_score, created_at FROM jobs ORDER BY created_at DESC LIMIT 20;"

# Voir les statistiques
sqlite3 jobs.db "SELECT COUNT(*) as total, AVG(pertinence_score) as score_moyen FROM jobs;"
```

## Trouver le nom exact de votre groupe WhatsApp

Ajoutez temporairement ce code dans `index.js` après `whatsapp.init(...)` :

```js
setTimeout(async () => {
  const groups = await whatsapp.listGroups();
  console.log('Groupes disponibles:', groups);
}, 15000); // Attendre 15s que WhatsApp soit prêt
```

## Limitations connues

- `whatsapp-web.js` est une librairie non-officielle (pas d'API officielle WhatsApp pour lire les groupes)
- La session WhatsApp expire si votre téléphone est déconnecté d'internet trop longtemps
- Les messages avant le démarrage du bot ne sont pas analysés (export manuel possible)
