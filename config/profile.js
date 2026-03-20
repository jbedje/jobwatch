/**
 * VOTRE PROFIL PROFESSIONNEL
 * Modifiez ce fichier manuellement, ou envoyez votre CV en PDF à @Matifajob_bot
 * pour une mise à jour automatique via l'IA.
 */

const fs = require('fs');
const path = require('path');

// Charge les données extraites automatiquement depuis un CV PDF (via Telegram)
let _override = {};
const _overridePath = path.join(__dirname, 'profile-data.json');
if (fs.existsSync(_overridePath)) {
  try { _override = JSON.parse(fs.readFileSync(_overridePath, 'utf-8')); } catch(e) {}
}

const MY_PROFILE = {
  // Informations personnelles
  nom: _override.nom || 'Jeremie BEDJE',
  email: _override.email || 'jbedje@gmail.com',

  // Résumé professionnel (2-3 phrases)
  resume: _override.resume || `Développeur Full Stack avec 5 ans d'expérience dans la conception et le
développement d'applications web. Spécialisé en React, Node.js et Python, avec une
solide expérience sur AWS et les architectures microservices.`,

  // Compétences techniques
  competences_techniques: _override.competences_techniques || [
    'JavaScript', 'TypeScript', 'React', 'Node.js', 'Python',
    'SQL', 'PostgreSQL', 'MongoDB', 'AWS', 'Docker', 'Git'
  ],

  // Compétences douces
  competences_douces: _override.competences_douces || [
    'Communication', 'Travail en équipe', 'Gestion de projet', 'Adaptabilité'
  ],

  // Expérience en années
  annees_experience: _override.annees_experience || 10,

  // Types de contrats recherchés
  contrats_recherches: _override.contrats_recherches || ['CDI', 'Freelance'],

  // Lieux acceptés (villes, pays, ou "Remote")
  lieux_acceptes: _override.lieux_acceptes || ['Abidjan', 'Remote', 'Télétravail'],

  // Secteurs préférés
  secteurs_preferes: _override.secteurs_preferes || ['Tech', 'Fintech', 'SaaS', 'E-commerce'],

  // Salaire cible (annuel brut)
  salaire_min: _override.salaire_min || 50000,
  salaire_max: _override.salaire_max || 75000,
  devise: _override.devise || 'EUR',

  // Niveau d'expérience
  niveau: _override.niveau || 'Senior',

  // Langues
  langues: _override.langues || ['Français (natif)', 'Anglais (courant)'],

  // CV (texte brut — collez le contenu de votre CV ici, ou envoyez le PDF au bot)
  cv_texte: _override.cv_texte || `
[COLLEZ ICI LE CONTENU TEXTE DE VOTRE CV]

EXPÉRIENCE
- Développeur Senior, Entreprise XYZ (2022-2025)
  Développement d'une plateforme SaaS React/Node.js, 50k utilisateurs

- Développeur Full Stack, Startup ABC (2020-2022)
  Architecture microservices, migration vers AWS

FORMATION
- Master Informatique, Université de Paris (2020)
- Licence Mathématiques-Informatique (2018)

PROJETS
- Projet open source Y : 500 stars GitHub
  `.trim(),
};

// Construit un résumé textuel du profil pour les prompts Claude
function getProfileSummary() {
  return `
PROFIL CANDIDAT:
Nom: ${MY_PROFILE.nom}
Résumé: ${MY_PROFILE.resume}
Expérience: ${MY_PROFILE.annees_experience} ans (${MY_PROFILE.niveau})
Compétences: ${MY_PROFILE.competences_techniques.join(', ')}
Contrats recherchés: ${MY_PROFILE.contrats_recherches.join(', ')}
Lieux acceptés: ${MY_PROFILE.lieux_acceptes.join(', ')}
Secteurs préférés: ${MY_PROFILE.secteurs_preferes.join(', ')}
Salaire cible: ${MY_PROFILE.salaire_min.toLocaleString()} - ${MY_PROFILE.salaire_max.toLocaleString()} ${MY_PROFILE.devise}/an
Langues: ${MY_PROFILE.langues.join(', ')}
  `.trim();
}

module.exports = { MY_PROFILE, getProfileSummary };
