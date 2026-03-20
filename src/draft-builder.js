const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs');
const path = require('path');
const { MY_PROFILE, getProfileSummary } = require('../config/profile');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const DRAFTS_DIR = path.join(__dirname, '..', 'drafts');

if (!fs.existsSync(DRAFTS_DIR)) {
  fs.mkdirSync(DRAFTS_DIR, { recursive: true });
}

/**
 * Construit un résumé textuel à partir d'un profil utilisateur JSON.
 */
function buildProfileSummary(profile) {
  return `
PROFIL CANDIDAT:
Nom: ${profile.nom || 'Non précisé'}
Expérience: ${profile.annees_experience || '?'} ans (${profile.niveau || '?'})
Compétences: ${(profile.competences_techniques || []).join(', ')}
Contrats recherchés: ${(profile.contrats_recherches || []).join(', ')}
Lieux acceptés: ${(profile.lieux_acceptes || []).join(', ')}
Secteurs préférés: ${(profile.secteurs_preferes || []).join(', ')}
Langues: ${(profile.langues || []).join(', ')}
  `.trim();
}

/**
 * Génère un email de candidature adapté à l'offre et au profil.
 * @param {Object} job - Infos de l'offre
 * @param {Object|null} userProfile - Profil utilisateur (null = utilise MY_PROFILE)
 * @returns {string|null} Contenu de l'email (texte brut), ou null si erreur
 */
async function generateApplicationEmail(job, userProfile = null) {
  const activeProfile = userProfile || MY_PROFILE;
  const profileSummary = userProfile ? buildProfileSummary(userProfile) : getProfileSummary();
  const cvTexte = activeProfile.cv_texte || activeProfile.cv_text || '[CV non renseigné]';

  const prompt = `Tu es un expert en rédaction de lettres de candidature professionnelles.

Génère un email de candidature percutant et personnalisé pour cette offre d'emploi.

${profileSummary}

CV DU CANDIDAT:
${cvTexte}

OFFRE D'EMPLOI:
- Poste: ${job.poste}
- Entreprise: ${job.entreprise}
- Lieu: ${job.lieu}
- Type de contrat: ${job.type_contrat}
- Résumé: ${job.resume}

INSTRUCTIONS:
- Ton professionnel mais humain, pas robotique
- Personnalise spécifiquement pour cette entreprise et ce poste
- Mets en avant les compétences correspondantes du CV
- Maximum 300 mots pour le corps de l'email
- Structure: Objet | Corps | Signature

FORMAT DE RÉPONSE (respecte exactement ce format):

OBJET: [objet de l'email]

CORPS:
[corps de l'email]

SIGNATURE:
[signature professionnelle]`;

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 1500,
      messages: [{ role: 'user', content: prompt }],
    });

    const emailContent = response.content[0].text;

    // Sauvegarde dans un fichier horodaté
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeName = (job.poste || 'offre').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30);
    const filename = `candidature_${safeName}_${timestamp}.txt`;
    const filepath = path.join(DRAFTS_DIR, filename);

    const fileContent = `
====================================================
BROUILLON DE CANDIDATURE — JobWatch Bot
====================================================
Offre ID: #${job.id}
Poste: ${job.poste}
Entreprise: ${job.entreprise}
Lieu: ${job.lieu}
Contrat: ${job.type_contrat}
Contact: ${job.contact}
Candidat: ${activeProfile.nom || '?'}
Généré le: ${new Date().toLocaleString('fr-FR')}
====================================================

${emailContent}

====================================================
MESSAGE ORIGINAL WHATSAPP:
====================================================
${job.message_original}
    `.trim();

    fs.writeFileSync(filepath, fileContent, 'utf-8');
    console.log(`[Draft] Brouillon créé: ${filename}`);
    // Retourner le contenu ET le chemin
    return { content: emailContent, path: filepath };

  } catch (err) {
    console.error('[Draft] Erreur génération brouillon:', err.message);
    return null;
  }
}

/**
 * Génère une lettre de motivation PDF-ready (format plus formel)
 */
async function generateCoverLetter(job) {
  const prompt = `Tu es expert en lettres de motivation.

Rédige une lettre de motivation formelle d'une page (400-500 mots) pour:
- Poste: ${job.poste}
- Entreprise: ${job.entreprise}

${getProfileSummary()}

CV: ${MY_PROFILE.cv_texte}

La lettre doit:
1. Accrocher dès la première phrase
2. Montrer la connaissance du secteur/entreprise
3. Lier les expériences aux besoins du poste
4. Terminer par un appel à l'action

Format: lettre formelle en français.`;

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2000,
      messages: [{ role: 'user', content: prompt }],
    });

    const letterContent = response.content[0].text;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeName = (job.poste || 'offre').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30);
    const filename = `lettre_motivation_${safeName}_${timestamp}.txt`;
    const filepath = path.join(DRAFTS_DIR, filename);

    fs.writeFileSync(filepath, letterContent, 'utf-8');
    console.log(`[Draft] Lettre de motivation créée: ${filename}`);
    return filepath;

  } catch (err) {
    console.error('[Draft] Erreur lettre de motivation:', err.message);
    return null;
  }
}

module.exports = { generateApplicationEmail, generateCoverLetter };
