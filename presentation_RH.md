# JobWatch — Présentation du Projet
### Document de présentation à l'usage des professionnels RH

---

## 1. Qu'est-ce que JobWatch ?

**JobWatch** est un assistant personnel de veille emploi automatisé.

Il surveille en permanence des groupes WhatsApp dédiés aux offres d'emploi, analyse chaque offre grâce à l'intelligence artificielle, puis envoie une alerte personnalisée à chaque utilisateur uniquement si l'offre correspond à son profil.

> **En résumé** : JobWatch fait le travail de tri que le candidat ferait manuellement — mais 24h/24, 7j/7, en quelques secondes.

---

## 2. Le problème résolu

Dans de nombreux marchés africains (Côte d'Ivoire, etc.), les offres d'emploi circulent massivement via des **groupes WhatsApp**.

| Sans JobWatch | Avec JobWatch |
|---|---|
| Le candidat consulte manuellement des dizaines de messages par jour | Le système lit tous les messages automatiquement |
| Il doit juger lui-même si une offre lui correspond | L'IA compare l'offre à son profil et donne un score |
| Il rate des opportunités car il n'est pas toujours disponible | Aucune offre n'est manquée, même la nuit |
| Il perd du temps à rédiger des lettres de motivation | La lettre est générée automatiquement pour les meilleures offres |

---

## 3. Les acteurs du système

```
┌─────────────────────────────────────────────────────────┐
│                                                         │
│   SOURCES D'OFFRES          CANDIDATS (utilisateurs)    │
│                                                         │
│  ┌──────────────┐           ┌──────────────────────┐   │
│  │  Groupe      │           │  Candidat A          │   │
│  │  WhatsApp 1  │           │  (Profil: Dev Web)   │   │
│  └──────────────┘           └──────────────────────┘   │
│  ┌──────────────┐           ┌──────────────────────┐   │
│  │  Groupe      │    ───►   │  Candidat B          │   │
│  │  WhatsApp 2  │  JOBWATCH │  (Profil: Comptable) │   │
│  └──────────────┘           └──────────────────────┘   │
│  ┌──────────────┐           ┌──────────────────────┐   │
│  │  Groupe      │           │  Candidat C          │   │
│  │  WhatsApp 3  │           │  (Profil: RH)        │   │
│  └──────────────┘           └──────────────────────┘   │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

---

## 4. Comment fonctionne JobWatch ? — Vue d'ensemble

```
                    ┌─────────────────────────────────────┐
                    │         GROUPE WHATSAPP             │
                    │  "Offre CDI Comptable - Abidjan..." │
                    └──────────────┬──────────────────────┘
                                   │
                                   ▼
                    ┌─────────────────────────────────────┐
                    │       ÉTAPE 1 — DÉTECTION           │
                    │  Le système lit le message et        │
                    │  vérifie : est-ce une offre ?        │
                    └──────────────┬──────────────────────┘
                                   │
                    ┌──────────────┴──────────────┐
                    │                             │
                    ▼                             ▼
             [Oui, c'est une offre]     [Non, c'est autre chose]
                    │                             │
                    ▼                             ▼
     ┌──────────────────────────┐        [Ignoré, archivé]
     │   ÉTAPE 2 — ANALYSE IA  │
     │  Extraction des infos :  │
     │  • Poste                 │
     │  • Entreprise            │
     │  • Lieu                  │
     │  • Type de contrat       │
     │  • Date limite           │
     │  • Contact               │
     └──────────────┬───────────┘
                    │
                    ▼
     ┌──────────────────────────┐
     │  ÉTAPE 3 — DÉDUPLICATION│
     │  Cette offre a-t-elle    │
     │  déjà été vue ?          │
     └──────────────┬───────────┘
                    │
     ┌──────────────┴──────────────┐
     │                             │
     ▼                             ▼
[Nouvelle offre]           [Doublon → Ignoré]
     │
     ▼
     ┌──────────────────────────┐
     │  ÉTAPE 4 — SCORE         │
     │  Pour chaque candidat :  │
     │  L'IA compare l'offre    │
     │  à son profil → Score    │
     │       de 0 à 100         │
     └──────────────┬───────────┘
                    │
     ┌──────────────┴──────────────┐
     │                             │
     ▼                             ▼
[Score ≥ 60 : PERTINENT]    [Score < 60 : pas notifié]
     │                       (archivé en base)
     ▼
     ┌──────────────────────────┐
     │  ÉTAPE 5 — NOTIFICATION  │
     │  Alerte envoyée sur      │
     │  Telegram au candidat    │
     └──────────────┬───────────┘
                    │
     ┌──────────────┴──────────────┐
     │                             │
     ▼                             ▼
[Score ≥ 80 : TRÈS PERTINENT]  [Score 60-79 : Notification]
     │                             (candidat décide)
     ▼
     ┌──────────────────────────┐
     │ ÉTAPE 6 — LETTRE AUTO    │
     │ Génération automatique   │
     │ d'une lettre de          │
     │ motivation personnalisée │
     └──────────────────────────┘
```

---

## 5. L'expérience du candidat (côté utilisateur)

### Inscription en 3 étapes

```
CANDIDAT                          JOBWATCH BOT (Telegram)
   │                                       │
   │──── /start ──────────────────────────►│
   │                                       │
   │◄─── "Bienvenue ! Envoyez votre CV" ───│
   │                                       │
   │──── [Envoie son CV en PDF] ──────────►│
   │                                       │
   │  (L'IA lit le CV et extrait           │
   │   automatiquement le profil)          │
   │                                       │
   │◄─── "Profil enregistré ✅             │
   │      Vous recevrez des alertes        │
   │      dès qu'une offre correspond" ────│
   │                                       │
```

### Réception d'une alerte

```
┌────────────────────────────────────────────────┐
│  🔔 NOUVELLE OFFRE — Score : 87/100            │
│                                                │
│  Poste       : Responsable RH Senior           │
│  Entreprise  : Groupe Orange CI                │
│  Lieu        : Abidjan, Plateau                │
│  Contrat     : CDI                             │
│  Deadline    : 20 mars 2026                    │
│                                                │
│  Pourquoi cette offre vous correspond :        │
│  ✅ 8 ans d'expérience RH (requis : 5 ans)    │
│  ✅ Maîtrise SIRH                              │
│  ✅ Secteur télécom (expérience Moov)          │
│  ⚠️ Anglais requis (niveau B2 détecté)        │
│                                                │
│  [📋 Voir l'offre]  [✅ J'ai postulé]         │
│  [👍 Pertinent]     [👎 Pas intéressé]        │
└────────────────────────────────────────────────┘
```

---

## 6. Le profil candidat — Ce que l'IA analyse

Lorsqu'un candidat envoie son CV, le système en extrait automatiquement :

| Information | Exemple |
|---|---|
| **Compétences techniques** | Excel, SAGE, SIRH, Paie |
| **Compétences humaines** | Management, communication, négociation |
| **Années d'expérience** | 8 ans |
| **Niveau de séniorité** | Senior |
| **Secteurs préférés** | Finance, RH, Télécom |
| **Types de contrats** | CDI, CDD |
| **Localisation souhaitée** | Abidjan, Dakar |
| **Langues** | Français (courant), Anglais (B2) |
| **Prétentions salariales** | 500 000 – 700 000 FCFA |

Ce profil est ensuite utilisé pour **comparer chaque offre** et calculer un score de correspondance.

---

## 7. La lettre de motivation automatique

Pour les offres avec un score ≥ 80/100, le système génère automatiquement une lettre de motivation :

```
┌────────────────────────────────────────────────────────┐
│                                                        │
│  Objet : Candidature au poste de Responsable RH        │
│          – Groupe Orange CI                            │
│                                                        │
│  Madame, Monsieur,                                     │
│                                                        │
│  Fort de 8 années d'expérience en gestion des         │
│  ressources humaines acquises notamment au sein        │
│  du groupe Moov Africa, je me permets de vous          │
│  soumettre ma candidature...                           │
│                                                        │
│  [Lettre complète, personnalisée, prête à envoyer]     │
│                                                        │
└────────────────────────────────────────────────────────┘
```

> **Gain de temps estimé** : 20 à 45 minutes de rédaction économisées par candidature.

---

## 8. Le récapitulatif hebdomadaire

Chaque semaine (lundi matin), chaque candidat reçoit un bilan personnalisé :

```
┌────────────────────────────────────────────────────────┐
│  📊 VOTRE BILAN DE LA SEMAINE                          │
│                                                        │
│  • 47 offres analysées cette semaine                   │
│  • 6 offres correspondent à votre profil              │
│  • 2 lettres de motivation générées                    │
│                                                        │
│  🏆 TOP 3 DES MEILLEURES OFFRES CETTE SEMAINE :       │
│                                                        │
│  1. Responsable RH – Orange CI (87/100)               │
│  2. DRH Adjoint – NSIA Banque (74/100)                │
│  3. Chargé RH – CFAO Motors (68/100)                  │
│                                                        │
└────────────────────────────────────────────────────────┘
```

---

## 9. Vue globale de l'architecture

```
                    ┌───────────────────────────────────┐
                    │         SOURCES D'OFFRES          │
                    │                                   │
                    │  [WhatsApp Groupe 1]               │
                    │  [WhatsApp Groupe 2]               │
                    │  [WhatsApp Groupe 3]               │
                    └────────────────┬──────────────────┘
                                     │
                                     ▼
                    ┌───────────────────────────────────┐
                    │         MOTEUR JOBWATCH           │
                    │                                   │
                    │  Surveillance  →  Analyse IA      │
                    │       │               │           │
                    │       ▼               ▼           │
                    │  Déduplication   Scoring          │
                    │       │               │           │
                    │       └───────┬───────┘           │
                    │               ▼                   │
                    │           Base de données         │
                    │        (toutes les offres)        │
                    └────────────────┬──────────────────┘
                                     │
                                     ▼
                    ┌───────────────────────────────────┐
                    │         NOTIFICATIONS             │
                    │                                   │
                    │  Candidat A ← Alertes Telegram    │
                    │  Candidat B ← Alertes Telegram    │
                    │  Candidat C ← Alertes Telegram    │
                    │                                   │
                    │  + Lettres de motivation auto     │
                    │  + Bilans hebdomadaires           │
                    └───────────────────────────────────┘
```

---

## 10. Ce que JobWatch n'est pas

| Ce n'est PAS... | C'est... |
|---|---|
| Un cabinet de recrutement | Un outil d'aide à la candidature |
| Un service qui postule à la place du candidat | Un service qui alerte et prépare |
| Un accès aux offres d'entreprises privées | Un agrégateur de sources publiques |
| Une garantie d'emploi | Un gain de temps et de visibilité |

---

## 11. Données & Confidentialité

- Les CV et profils sont stockés localement, **non partagés** avec des tiers
- Les offres proviennent de groupes **publics** WhatsApp
- L'IA utilisée (Claude d'Anthropic) traite les données **sans les stocker** de façon permanente
- Chaque candidat peut **supprimer son profil** à tout moment

---

## 12. En chiffres (exemple d'un mois d'utilisation)

| Indicateur | Valeur observée |
|---|---|
| Messages WhatsApp analysés | ~1 400 / mois |
| Offres d'emploi détectées | ~180 / mois |
| Doublons évités | ~40 / mois |
| Alertes envoyées (par utilisateur) | ~15 à 30 / mois |
| Lettres générées automatiquement | ~5 à 10 / mois |
| Temps économisé estimé | 3 à 6 heures / mois / candidat |

---

*Document préparé pour présentation professionnelle — Mars 2026*
*Projet JobWatch — Outil de veille emploi intelligent*
